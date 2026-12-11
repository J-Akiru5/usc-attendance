import type { PrismaClient } from '@prisma/client'
import { badRequest, HttpError, notFound } from './http'
import { validateSemester, type SemesterLike } from './retention'
import {
  enrollmentWindowState,
  parseMaxUnits,
  parseSemesterStatus,
  parseTerm,
  type SemesterStatus,
  type Term
} from './enrollment-domain'

/**
 * Semester configuration (T-0016). The existing Semester table still drives
 * signature retention and budgets; these helpers add the enrollment fields
 * without creating a second term table (D-ENR-08).
 */

export interface SemesterConfigInput {
  name: unknown
  startsOn: unknown
  endsOn: unknown
  academicYear?: unknown
  term?: unknown
  enrollmentOpensAt?: unknown
  enrollmentClosesAt?: unknown
  addDropDeadline?: unknown
  maxUnits?: unknown
  status?: unknown
}

export interface SemesterConfig {
  name: string
  startsOn: Date
  endsOn: Date
  academicYear: string | null
  term: Term | null
  enrollmentOpensAt: Date | null
  enrollmentClosesAt: Date | null
  addDropDeadline: Date | null
  maxUnits: number
  status: SemesterStatus
}

function optionalDate(raw: unknown, label: string): Date | null {
  if (raw === undefined || raw === null || raw === '') return null
  const date = new Date(String(raw))
  if (Number.isNaN(date.getTime())) throw badRequest(`${label} must be a valid date`)
  return date
}

function optionalAcademicYear(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  const value = String(raw).trim()
  if (!/^\d{4}(-\d{4})?$/.test(value)) {
    throw badRequest('Academic year must look like 2026 or 2026-2027')
  }
  return value
}

/**
 * Validates a create/update payload. For an update, pass the current row so a
 * partial PATCH keeps the fields it did not send. Date overlap is checked
 * against every other semester, excluding the row being edited.
 */
export function parseSemesterConfig(
  body: Record<string, unknown>,
  existing: SemesterConfig | null = null
): SemesterConfig {
  const merged = {
    name: body.name ?? existing?.name,
    startsOn: body.startsOn ?? existing?.startsOn,
    endsOn: body.endsOn ?? existing?.endsOn
  }
  const overlaps: SemesterLike[] = []
  const base = validateSemester(merged, overlaps)

  const academicYear = body.academicYear === undefined ? (existing?.academicYear ?? null) : optionalAcademicYear(body.academicYear)
  const term = body.term === undefined
    ? (existing?.term ?? null)
    : (body.term === null || body.term === '' ? null : parseTerm(body.term))
  const enrollmentOpensAt = body.enrollmentOpensAt === undefined
    ? (existing?.enrollmentOpensAt ?? null)
    : optionalDate(body.enrollmentOpensAt, 'Enrollment opening')
  const enrollmentClosesAt = body.enrollmentClosesAt === undefined
    ? (existing?.enrollmentClosesAt ?? null)
    : optionalDate(body.enrollmentClosesAt, 'Enrollment closing')
  const addDropDeadline = body.addDropDeadline === undefined
    ? (existing?.addDropDeadline ?? null)
    : optionalDate(body.addDropDeadline, 'Add/drop deadline')
  const maxUnits = body.maxUnits === undefined ? (existing?.maxUnits ?? 24) : parseMaxUnits(body.maxUnits)
  const status = body.status === undefined ? (existing?.status ?? 'planned') : parseSemesterStatus(body.status)

  if (enrollmentOpensAt && enrollmentClosesAt && enrollmentClosesAt <= enrollmentOpensAt) {
    throw badRequest('The enrollment window must close after it opens')
  }
  if (addDropDeadline && addDropDeadline > base.endsOn) {
    throw badRequest('The add/drop deadline cannot be after the semester ends')
  }
  if (addDropDeadline && addDropDeadline < base.startsOn) {
    throw badRequest('The add/drop deadline cannot be before the semester starts')
  }

  return {
    ...base,
    academicYear,
    term,
    enrollmentOpensAt,
    enrollmentClosesAt,
    addDropDeadline,
    maxUnits,
    status
  }
}

/** Overlap check against the database (the pure parser cannot query). */
export async function assertNoOverlap(
  db: PrismaClient,
  config: Pick<SemesterConfig, 'startsOn' | 'endsOn'>,
  excludeId?: string
): Promise<void> {
  const overlap = await db.semester.findFirst({
    where: {
      ...(excludeId ? { id: { not: excludeId } } : {}),
      startsOn: { lt: config.endsOn },
      endsOn: { gt: config.startsOn }
    },
    select: { name: true }
  })
  if (overlap) throw new HttpError(409, `Dates overlap with "${overlap.name}"`)
}

export interface CurrentSemester {
  id: string
  name: string
  startsOn: Date
  endsOn: Date
  academicYear: string | null
  term: string | null
  enrollmentOpensAt: Date | null
  enrollmentClosesAt: Date | null
  addDropDeadline: Date | null
  isCurrent: boolean
  maxUnits: number
  status: string
}

/** The current term: explicit `isCurrent` wins, then the date-covering row. */
export async function resolveCurrentSemester(
  db: PrismaClient,
  requestedId?: string | null
): Promise<CurrentSemester | null> {
  if (requestedId) {
    const row = await db.semester.findUnique({ where: { id: requestedId } })
    return row ?? null
  }
  const now = new Date()
  return db.semester.findFirst({
    where: {
      OR: [
        { isCurrent: true },
        { startsOn: { lte: now }, endsOn: { gt: now } }
      ]
    },
    orderBy: [{ isCurrent: 'desc' }, { startsOn: 'desc' }]
  })
}

export async function requireCurrentSemester(db: PrismaClient, requestedId?: string | null): Promise<CurrentSemester> {
  const semester = await resolveCurrentSemester(db, requestedId)
  if (!semester) throw notFound('No current semester is configured')
  return semester
}

/** Is the enrollment window open for this semester right now? */
export function canEnroll(semester: CurrentSemester, now: Date = new Date()): { open: boolean, reason: string | null } {
  return enrollmentWindowState(semester, now)
}

export interface SemesterSummary {
  offerings: number
  enrollments: number
  enrolledStudents: number
  waitlistedLines: number
  totalUnits: number
}

export async function semesterSummary(db: PrismaClient, semesterId: string): Promise<SemesterSummary> {
  const [offerings, enrollments, enrolledStudents, waitlistedLines, units] = await Promise.all([
    db.courseOffering.count({ where: { semesterId } }),
    db.enrollment.count({ where: { semesterId } }),
    db.enrollment.count({ where: { semesterId, status: 'enrolled' } }),
    db.enrollmentCourse.count({ where: { offering: { semesterId }, status: 'waitlisted' } }),
    db.enrollment.aggregate({ where: { semesterId, status: 'enrolled' }, _sum: { totalUnits: true } })
  ])
  return {
    offerings,
    enrollments,
    enrolledStudents,
    waitlistedLines,
    totalUnits: units._sum.totalUnits ?? 0
  }
}

/** Mark one semester current and every other one not current, atomically. */
export async function activateSemester(db: PrismaClient, id: string): Promise<CurrentSemester> {
  const target = await db.semester.findUnique({ where: { id } })
  if (!target) throw notFound('Semester not found')
  return db.$transaction(async (tx) => {
    await tx.semester.updateMany({ where: { isCurrent: true, id: { not: id } }, data: { isCurrent: false } })
    return tx.semester.update({
      where: { id },
      data: { isCurrent: true, status: target.status === 'planned' ? 'open' : target.status }
    })
  })
}

/** What removing a semester would touch; the route decides delete vs archive. */
export async function semesterReferenceCounts(db: PrismaClient, id: string): Promise<{
  offerings: number
  enrollments: number
  budgets: number
}> {
  const [offerings, enrollments, budgets] = await Promise.all([
    db.courseOffering.count({ where: { semesterId: id } }),
    db.enrollment.count({ where: { semesterId: id } }),
    db.budget.count({ where: { semesterId: id } })
  ])
  return { offerings, enrollments, budgets }
}
