import type { EnrollmentCourse, Prisma, PrismaClient } from '@prisma/client'
import { badRequest, forbidden, HttpError, notFound } from './http'
import type { AuthUser } from './auth'
import { hasCapability } from './rbac'
import {
  addDropClosed,
  canTransitionEnrollment,
  enrollmentWindowState,
  nextWaitlistedLine,
  parseEnrollmentStatus,
  sumUnits,
  validateEnrollmentLine,
  type EnrollmentIssue,
  type LineLike,
  type MeetingInput
} from './enrollment-domain'
import { resolvePlacement, parsePlacement } from './academic'

/**
 * The enrollment engine (T-0019). All rule decisions live in
 * `enrollment-domain.ts`; this file loads the database context, applies the
 * decisions in a transaction and records audit rows at the route layer.
 */

type Db = PrismaClient | Prisma.TransactionClient

export class EnrollmentValidationError extends Error {
  readonly issues: EnrollmentIssue[]
  constructor(issues: EnrollmentIssue[]) {
    super(issues[0]?.message ?? 'Enrollment validation failed')
    this.name = 'EnrollmentValidationError'
    this.issues = issues
  }
}

export function requireEnrollmentRead(user: AuthUser): void {
  if (!hasCapability(user.capabilities, 'staff.access') && !hasCapability(user.capabilities, 'settings.manage')) {
    throw forbidden('Access denied. Enrollment read access required.')
  }
}

export function requireEnrollmentWrite(user: AuthUser): void {
  if (!hasCapability(user.capabilities, 'settings.manage')) {
    throw forbidden('Access denied. Enrollment management required.')
  }
}

/** The shape every enrollment list/detail route returns. */
export const ENROLLMENT_SELECT = {
  id: true,
  userId: true,
  semesterId: true,
  collegeId: true,
  programId: true,
  yearLevel: true,
  sectionId: true,
  status: true,
  totalUnits: true,
  isIrregular: true,
  source: true,
  overrideReason: true,
  enrolledAt: true,
  droppedAt: true,
  dropReason: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      studentProfile: {
        select: {
          studentNo: true,
          status: true,
          studentType: true,
          yearLevel: true,
          college: { select: { id: true, code: true, name: true } },
          programRef: { select: { id: true, code: true, name: true } },
          section: { select: { id: true, name: true, yearLevel: true } }
        }
      }
    }
  },
  semester: {
    select: {
      id: true,
      name: true,
      academicYear: true,
      term: true,
      startsOn: true,
      endsOn: true,
      isCurrent: true,
      maxUnits: true,
      status: true,
      enrollmentOpensAt: true,
      enrollmentClosesAt: true,
      addDropDeadline: true
    }
  },
  college: { select: { id: true, code: true, name: true } },
  program: { select: { id: true, code: true, name: true } },
  section: { select: { id: true, name: true, yearLevel: true } },
  lines: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      offeringId: true,
      status: true,
      units: true,
      overrideReason: true,
      droppedAt: true,
      dropReason: true,
      createdAt: true,
      offering: {
        select: {
          id: true,
          instructorName: true,
          capacity: true,
          status: true,
          course: { select: { id: true, code: true, title: true, units: true } },
          section: { select: { id: true, name: true, yearLevel: true } },
          meetings: { select: { dayOfWeek: true, startMinute: true, endMinute: true, room: true } }
        }
      }
    }
  }
} as const

export interface EnrollmentLineInput {
  offeringId: string
  overrideReason?: string | null
}

function meetingOf(row: { dayOfWeek: number, startMinute: number, endMinute: number, room: string | null }): MeetingInput {
  return {
    dayOfWeek: row.dayOfWeek,
    startMinute: row.startMinute,
    endMinute: row.endMinute,
    room: row.room
  }
}

function lineLike(row: {
  offeringId: string
  status: string
  units: number
  offering: {
    courseId: string
    meetings: Array<{ dayOfWeek: number, startMinute: number, endMinute: number, room: string | null }>
  }
}): LineLike {
  return {
    offeringId: row.offeringId,
    courseId: row.offering.courseId,
    status: row.status,
    units: row.units,
    meetings: row.offering.meetings.map(meetingOf)
  }
}

async function completedCourseIds(db: Db, userId: string): Promise<string[]> {
  const rows = await db.enrollmentCourse.findMany({
    where: { enrollment: { userId }, status: 'completed' },
    select: { offering: { select: { courseId: true } } }
  })
  return [...new Set(rows.map(row => row.offering.courseId))]
}

async function creditedCourseIds(db: Db, userId: string): Promise<string[]> {
  const rows = await db.transferredCourse.findMany({
    where: { record: { userId }, status: 'credited', courseId: { not: null } },
    select: { courseId: true }
  })
  return [...new Set(rows.map(row => row.courseId!).filter(Boolean))]
}

async function prerequisiteCourseIds(db: Db, courseId: string): Promise<string[]> {
  const rows = await db.coursePrerequisite.findMany({
    where: { courseId },
    select: { prerequisiteCourseId: true }
  })
  return rows.map(row => row.prerequisiteCourseId)
}

async function enrolledCount(db: Db, offeringId: string): Promise<number> {
  return db.enrollmentCourse.count({ where: { offeringId, status: 'enrolled' } })
}

async function assertWindow(semester: {
  status: string
  enrollmentOpensAt: Date | null
  enrollmentClosesAt: Date | null
  addDropDeadline: Date | null
}, override: boolean, action: 'add' | 'drop'): Promise<void> {
  const window = enrollmentWindowState(semester)
  if (!window.open && !override) throw forbidden(window.reason ?? 'Enrollment is closed')
  if (action === 'drop' && addDropClosed(semester) && !override) {
    throw forbidden('The add/drop deadline has passed; a manager override is required')
  }
}

/**
 * Validate one line against the live database. Shared by the write path and the
 * dry-run `validate` route, so the UI sees exactly the rules the server applies.
 */
export async function validateLine(
  db: Db,
  input: {
    enrollment: { id: string, userId: string, semesterId: string, totalUnits: number, status: string }
    offeringId: string
    override?: boolean
    /** Import-update support: the line being replaced must not count as a duplicate or a seat. */
    excludeLineId?: string
  }
): Promise<{
  offering: {
    id: string
    courseId: string
    units: number
    capacity: number | null
    status: string
    archived: boolean
    yearLevel: number | null
    meetings: MeetingInput[]
  }
  student: { status: string, yearLevel: number | null, studentType: string }
  existingLines: LineLike[]
  result: ReturnType<typeof validateEnrollmentLine>
}> {
  const [enrollment, offering, student] = await Promise.all([
    db.enrollment.findUnique({
      where: { id: input.enrollment.id },
      include: {
        semester: true,
        lines: {
          include: {
            offering: {
              select: {
                courseId: true,
                meetings: { select: { dayOfWeek: true, startMinute: true, endMinute: true, room: true } }
              }
            }
          }
        }
      }
    }),
    db.courseOffering.findUnique({
      where: { id: input.offeringId },
      include: {
        course: { select: { id: true, units: true } },
        meetings: { select: { dayOfWeek: true, startMinute: true, endMinute: true, room: true } }
      }
    }),
    db.user.findUnique({
      where: { id: input.enrollment.userId },
      select: {
        studentProfile: { select: { status: true, yearLevel: true, studentType: true } }
      }
    })
  ])

  if (!enrollment) throw notFound('Enrollment not found')
  if (!offering) throw notFound('Offering not found')
  if (!student?.studentProfile) throw notFound('Student profile not found')
  if (offering.semesterId !== enrollment.semesterId) throw badRequest('That offering belongs to a different semester')

  const [completed, credited, prerequisites, rawSeats] = await Promise.all([
    completedCourseIds(db, input.enrollment.userId),
    creditedCourseIds(db, input.enrollment.userId),
    prerequisiteCourseIds(db, offering.courseId),
    enrolledCount(db, offering.id)
  ])

  const excluded = input.excludeLineId
    ? enrollment.lines.find(line => line.id === input.excludeLineId)
    : undefined
  const existingLines = enrollment.lines
    .filter(line => line.id !== input.excludeLineId)
    .map(lineLike)
  const seats = Math.max(0, rawSeats - (excluded?.status === 'enrolled' ? 1 : 0))
  const result = validateEnrollmentLine({
    offering: {
      id: offering.id,
      courseId: offering.courseId,
      units: offering.course.units,
      capacity: offering.capacity,
      status: offering.status,
      archived: offering.archived,
      yearLevel: offering.yearLevel,
      meetings: offering.meetings.map(meetingOf)
    },
    enrollment: {
      totalUnits: enrollment.totalUnits,
      semesterMaxUnits: enrollment.semester.maxUnits,
      status: enrollment.status
    },
    existingLines,
    enrolledCount: seats,
    student: {
      status: student.studentProfile.status,
      yearLevel: student.studentProfile.yearLevel,
      studentType: student.studentProfile.studentType
    },
    completedCourseIds: completed,
    creditedCourseIds: credited,
    prerequisiteCourseIds: prerequisites,
    override: input.override === true
  })

  return {
    offering: {
      id: offering.id,
      courseId: offering.courseId,
      units: offering.course.units,
      capacity: offering.capacity,
      status: offering.status,
      archived: offering.archived,
      yearLevel: offering.yearLevel,
      meetings: offering.meetings.map(meetingOf)
    },
    student: {
      status: student.studentProfile.status,
      yearLevel: student.studentProfile.yearLevel,
      studentType: student.studentProfile.studentType
    },
    existingLines,
    result
  }
}

async function addLineInTx(
  tx: Prisma.TransactionClient,
  enrollmentId: string,
  input: EnrollmentLineInput
): Promise<{ line: EnrollmentCourse, waitlisted: boolean }> {
  const enrollment = await tx.enrollment.findUnique({
    where: { id: enrollmentId },
    include: { semester: true }
  })
  if (!enrollment) throw notFound('Enrollment not found')
  if (enrollment.status !== 'draft' && enrollment.status !== 'enrolled') {
    throw badRequest('This enrollment is not open for changes')
  }

  const override = typeof input.overrideReason === 'string' && input.overrideReason.trim().length > 0
  await assertWindow(enrollment.semester, override, 'add')

  // Serialize adds for this offering inside the transaction so two officers
  // cannot both pass the capacity check and oversubscribe the class.
  await tx.$queryRaw`SELECT id FROM "course_offerings" WHERE id = ${input.offeringId} FOR UPDATE`

  const preview = await validateLine(tx, {
    enrollment: {
      id: enrollment.id,
      userId: enrollment.userId,
      semesterId: enrollment.semesterId,
      totalUnits: enrollment.totalUnits,
      status: enrollment.status
    },
    offeringId: input.offeringId,
    override
  })

  if (preview.result.blocking.length > 0) throw new EnrollmentValidationError(preview.result.blocking)

  const status = preview.result.waitlist ? 'waitlisted' : 'enrolled'
  const line = await tx.enrollmentCourse.create({
    data: {
      enrollmentId: enrollment.id,
      offeringId: input.offeringId,
      status,
      units: preview.offering.units,
      overrideReason: input.overrideReason?.trim() || null
    }
  })

  const totalUnits = sumUnits([
    ...preview.existingLines,
    { status, units: preview.offering.units }
  ])
  await tx.enrollment.update({ where: { id: enrollment.id }, data: { totalUnits } })

  return { line, waitlisted: status === 'waitlisted' }
}

export async function addEnrollmentLine(
  db: PrismaClient,
  enrollmentId: string,
  input: EnrollmentLineInput
): Promise<{ line: EnrollmentCourse, waitlisted: boolean }> {
  return db.$transaction(tx => addLineInTx(tx, enrollmentId, input))
}

/** Dry-run validation for the UI; never writes. */
export async function previewEnrollmentLines(
  db: PrismaClient,
  enrollmentId: string,
  offeringIds: string[],
  override = false
): Promise<Array<{ offeringId: string, issues: EnrollmentIssue[], blocking: EnrollmentIssue[], waitlist: boolean }>> {
  const enrollment = await db.enrollment.findUnique({ where: { id: enrollmentId } })
  if (!enrollment) throw notFound('Enrollment not found')
  const out = []
  for (const offeringId of offeringIds) {
    const preview = await validateLine(db, {
      enrollment: {
        id: enrollment.id,
        userId: enrollment.userId,
        semesterId: enrollment.semesterId,
        totalUnits: enrollment.totalUnits,
        status: enrollment.status
      },
      offeringId,
      override
    })
    out.push({
      offeringId,
      issues: preview.result.issues,
      blocking: preview.result.blocking,
      waitlist: preview.result.waitlist
    })
  }
  return out
}

async function promoteWaitlistInTx(
  tx: Prisma.TransactionClient,
  offeringId: string
): Promise<EnrollmentCourse | null> {
  const offering = await tx.courseOffering.findUnique({
    where: { id: offeringId },
    select: { capacity: true }
  })
  if (!offering) return null
  const current = await tx.enrollmentCourse.count({ where: { offeringId, status: 'enrolled' } })
  if (offering.capacity !== null && current >= offering.capacity) return null

  const waitlisted = await tx.enrollmentCourse.findMany({
    where: { offeringId, status: 'waitlisted' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, createdAt: true, enrollmentId: true }
  })
  const next = nextWaitlistedLine(waitlisted)
  if (!next) return null

  const promoted = await tx.enrollmentCourse.update({
    where: { id: next.id },
    data: { status: 'enrolled' }
  })
  const lines = await tx.enrollmentCourse.findMany({
    where: { enrollmentId: next.enrollmentId },
    select: { status: true, units: true }
  })
  await tx.enrollment.update({
    where: { id: next.enrollmentId },
    data: { totalUnits: sumUnits(lines) }
  })
  return promoted
}

export async function dropEnrollmentLine(
  db: PrismaClient,
  enrollmentId: string,
  lineId: string,
  input: { reason: string, override?: boolean }
): Promise<{ line: EnrollmentCourse, promoted: EnrollmentCourse | null }> {
  return db.$transaction(async (tx) => {
    const line = await tx.enrollmentCourse.findFirst({
      where: { id: lineId, enrollmentId },
      include: { enrollment: { include: { semester: true } }, offering: true }
    })
    if (!line) throw notFound('Enrollment line not found')
    if (line.status !== 'enrolled' && line.status !== 'waitlisted') {
      throw badRequest('Only an enrolled or waitlisted line can be dropped')
    }
    await assertWindow(line.enrollment.semester, input.override === true, 'drop')
    const reason = input.reason.trim()
    if (!reason) throw badRequest('A drop reason is required')

    const dropped = await tx.enrollmentCourse.update({
      where: { id: line.id },
      data: { status: 'dropped', droppedAt: new Date(), dropReason: reason }
    })
    const remaining = await tx.enrollmentCourse.findMany({
      where: { enrollmentId },
      select: { status: true, units: true }
    })
    await tx.enrollment.update({
      where: { id: enrollmentId },
      data: { totalUnits: sumUnits(remaining) }
    })
    const promoted = line.status === 'enrolled'
      ? await promoteWaitlistInTx(tx, line.offeringId)
      : null
    return { line: dropped, promoted }
  })
}

export async function completeEnrollmentLine(
  db: PrismaClient,
  enrollmentId: string,
  lineId: string
): Promise<EnrollmentCourse> {
  return db.$transaction(async (tx) => {
    const line = await tx.enrollmentCourse.findFirst({ where: { id: lineId, enrollmentId } })
    if (!line) throw notFound('Enrollment line not found')
    if (line.status !== 'enrolled') throw badRequest('Only an enrolled line can be completed')
    const updated = await tx.enrollmentCourse.update({
      where: { id: lineId },
      data: { status: 'completed' }
    })
    const lines = await tx.enrollmentCourse.findMany({
      where: { enrollmentId },
      select: { status: true, units: true }
    })
    await tx.enrollment.update({ where: { id: enrollmentId }, data: { totalUnits: sumUnits(lines) } })
    return updated
  })
}

export interface CreateEnrollmentInput {
  userId: string
  semesterId: string
  collegeId?: string | null
  programId?: string | null
  yearLevel?: number | null
  sectionId?: string | null
  isIrregular?: boolean
  autoFill?: boolean
  overrideReason?: string | null
}

export async function createEnrollment(
  db: PrismaClient,
  input: CreateEnrollmentInput
): Promise<Prisma.EnrollmentGetPayload<{ select: typeof ENROLLMENT_SELECT }>> {
  const student = await db.user.findFirst({
    where: { id: input.userId, role: 'student' },
    include: { studentProfile: true }
  })
  if (!student?.studentProfile) throw notFound('Student not found')

  const semester = await db.semester.findUnique({ where: { id: input.semesterId } })
  if (!semester) throw notFound('Semester not found')

  const override = typeof input.overrideReason === 'string' && input.overrideReason.trim().length > 0
  await assertWindow(semester, override, 'add')

  const existing = await db.enrollment.findUnique({
    where: { userId_semesterId: { userId: input.userId, semesterId: input.semesterId } }
  })
  if (existing) throw new HttpError(409, 'This student already has an enrollment for that semester')

  // Explicit placement wins; otherwise use the canonical profile.
  const placement = input.collegeId || input.programId || input.yearLevel || input.sectionId
    ? await resolvePlacement(db, parsePlacement(input as unknown as Record<string, unknown>))
    : null

  const created = await db.$transaction(async (tx) => {
    const enrollment = await tx.enrollment.create({
      data: {
        userId: input.userId,
        semesterId: input.semesterId,
        collegeId: placement?.collegeId ?? student.studentProfile?.collegeId ?? null,
        programId: placement?.programId ?? student.studentProfile?.programId ?? null,
        yearLevel: placement?.yearLevel ?? student.studentProfile?.yearLevel ?? null,
        sectionId: placement?.sectionId ?? student.studentProfile?.sectionId ?? null,
        status: 'draft',
        isIrregular: input.isIrregular === true || student.studentProfile?.studentType !== 'regular',
        source: 'manual',
        overrideReason: input.overrideReason?.trim() || null
      }
    })

    if (input.autoFill) {
      const programId = enrollment.programId
      const yearLevel = enrollment.yearLevel
      const term = semester.term
      if (!programId || !yearLevel) throw badRequest('Auto-fill needs a program and year level')
      // Auto-fill the required curriculum only; electives are added by the
      // manager after the term record exists.
      const curriculum = await tx.programCurriculum.findMany({
        where: {
          programId,
          yearLevel,
          required: true,
          ...(term ? { term } : {})
        },
        select: { courseId: true }
      })
      if (curriculum.length === 0) throw badRequest('No curriculum is defined for this program/year/term')

      const offerings = await tx.courseOffering.findMany({
        where: {
          semesterId: semester.id,
          courseId: { in: curriculum.map(row => row.courseId) },
          archived: false,
          status: { not: 'cancelled' },
          ...(enrollment.sectionId ? { OR: [{ sectionId: enrollment.sectionId }, { sectionId: null }] } : {})
        },
        orderBy: { courseId: 'asc' }
      })
      if (offerings.length === 0) throw badRequest('No offerings match the curriculum for this semester')

      // One line per course: if several sections offer the same subject, the
      // first (stable by courseId) wins.
      const seenCourses = new Set<string>()
      for (const offering of offerings) {
        if (seenCourses.has(offering.courseId)) continue
        seenCourses.add(offering.courseId)
        await addLineInTx(tx, enrollment.id, { offeringId: offering.id })
      }
      await tx.enrollment.update({
        where: { id: enrollment.id },
        data: { status: 'enrolled', enrolledAt: new Date() }
      })
    }

    return tx.enrollment.findUniqueOrThrow({
      where: { id: enrollment.id },
      select: ENROLLMENT_SELECT
    })
  })

  return created
}

export async function transitionEnrollment(
  db: PrismaClient,
  enrollmentId: string,
  input: { status: string, reason?: string | null, override?: boolean }
): Promise<Prisma.EnrollmentGetPayload<{ select: typeof ENROLLMENT_SELECT }>> {
  const status = parseEnrollmentStatus(input.status)
  return db.$transaction(async (tx) => {
    const enrollment = await tx.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { semester: true, lines: true }
    })
    if (!enrollment) throw notFound('Enrollment not found')
    if (!canTransitionEnrollment(enrollment.status, status)) {
      throw badRequest(`Cannot move an enrollment from ${enrollment.status} to ${status}`)
    }

    if (status === 'completed') {
      await tx.enrollmentCourse.updateMany({
        where: { enrollmentId, status: 'enrolled' },
        data: { status: 'completed' }
      })
    }
    if (status === 'dropped' || status === 'cancelled') {
      if (!input.reason?.trim()) throw badRequest('A reason is required')
      await assertWindow(enrollment.semester, input.override === true, 'drop')
      await tx.enrollmentCourse.updateMany({
        where: { enrollmentId, status: { in: ['enrolled', 'waitlisted'] } },
        data: { status: 'dropped', droppedAt: new Date(), dropReason: input.reason.trim() }
      })
    }

    return tx.enrollment.update({
      where: { id: enrollmentId },
      data: {
        status,
        ...(status === 'enrolled' ? { enrolledAt: new Date() } : {}),
        ...(status === 'dropped' || status === 'cancelled'
          ? { droppedAt: new Date(), dropReason: input.reason?.trim() || null }
          : {}),
        totalUnits: status === 'dropped' || status === 'cancelled' ? 0 : undefined
      },
      select: ENROLLMENT_SELECT
    })
  })
}
