import type { PrismaClient } from '@prisma/client'
import { rate, type AttendanceLike } from './analytics'
import { activeStudentPlacements, type StudentPlacement } from './audience'

/**
 * The rows the analytics routes share (plan §8.3). Kept apart from
 * `analytics.ts` (pure maths) so the routes stay thin and every number is
 * computed by tested functions.
 */
export interface SemesterWindow {
  id: string | null
  name: string | null
  startsOn: Date | null
  endsOn: Date | null
}

/** The semester asked for, or the current one; null window = all time. */
export async function resolveSemester(db: PrismaClient, requested?: string): Promise<SemesterWindow> {
  if (requested) {
    const row = await db.semester.findUnique({ where: { id: requested } })
    if (!row) return { id: null, name: null, startsOn: null, endsOn: null }
    return { id: row.id, name: row.name, startsOn: row.startsOn, endsOn: row.endsOn }
  }

  // ARCHITECTURE §1.4: the `isCurrent` flag wins, then the date-covering term.
  const flagged = await db.semester.findFirst({
    where: { isCurrent: true },
    orderBy: { startsOn: 'desc' }
  })
  if (flagged) return { id: flagged.id, name: flagged.name, startsOn: flagged.startsOn, endsOn: flagged.endsOn }

  const now = new Date()
  const covering = await db.semester.findFirst({
    where: { startsOn: { lte: now }, endsOn: { gt: now } },
    orderBy: { startsOn: 'desc' }
  })
  if (!covering) return { id: null, name: null, startsOn: null, endsOn: null }
  return { id: covering.id, name: covering.name, startsOn: covering.startsOn, endsOn: covering.endsOn }
}

export interface EventWindowRow {
  id: string
  title: string
  date: Date
  registrationRequired: boolean
  audienceType: string
  audienceCollegeId: string | null
  audienceYearLevel: number | null
  audienceSectionId: string | null
  audienceSemesterId: string | null
  audienceCourseId: string | null
  audienceOfferingId: string | null
  category: { id: string, name: string, color: string | null } | null
}

export async function eventsInWindow(db: PrismaClient, window: SemesterWindow): Promise<EventWindowRow[]> {
  return db.event.findMany({
    where: window.startsOn && window.endsOn ? { date: { gte: window.startsOn, lt: window.endsOn } } : {},
    orderBy: { date: 'desc' },
    select: {
      id: true,
      title: true,
      date: true,
      registrationRequired: true,
      audienceType: true,
      audienceCollegeId: true,
      audienceYearLevel: true,
      audienceSectionId: true,
      audienceSemesterId: true,
      audienceCourseId: true,
      audienceOfferingId: true,
      category: { select: { id: true, name: true, color: true } }
    }
  })
}

/** Attendance of the given events, with just enough to test for a signature. */
export async function attendanceRows(db: PrismaClient, eventIds: string[]): Promise<Array<AttendanceLike & { eventId: string | null }>> {
  if (eventIds.length === 0) return []
  const rows = await db.attendance.findMany({
    where: { eventId: { in: eventIds } },
    select: { userId: true, method: true, createdAt: true, eventId: true, signature: { select: { signedAt: true } } }
  })
  return rows.map(row => ({
    userId: row.userId,
    method: row.method,
    createdAt: row.createdAt,
    eventId: row.eventId,
    hasSignature: row.signature !== null
  }))
}

/** Registrants per event, for the events that take registrations. */
export async function registrationsByEvent(db: PrismaClient, eventIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  if (eventIds.length === 0) return map
  const rows = await db.eventRegistration.findMany({
    where: { eventId: { in: eventIds }, status: 'registered' },
    select: { eventId: true, userId: true }
  })
  for (const row of rows) {
    const list = map.get(row.eventId) ?? []
    list.push(row.userId)
    map.set(row.eventId, list)
  }
  return map
}

/**
 * Active students with their canonical placement — the live audience (see
 * `audience.ts`). The selected term drives course/offering membership; omit it
 * for the current term.
 */
export async function activeAudience(db: PrismaClient, semesterId?: string | null): Promise<StudentPlacement[]> {
  return activeStudentPlacements(db, semesterId ?? undefined)
}

/** The group keys analytics offers: the old placement keys plus enrollment. */
export const ANALYTICS_GROUP_KEYS = ['collegeId', 'yearLevel', 'sectionId', 'programId', 'courseId'] as const
export type AnalyticsGroupKey = typeof ANALYTICS_GROUP_KEYS[number]

/**
 * Rate per group, using the canonical placement. `courseId` is a many-to-many
 * grouping — a student enrolled in three courses is expected in each of them —
 * while every other key is one group per student (unplaced under `unplaced`).
 */
export function groupAttendanceRates(
  members: StudentPlacement[],
  attended: Set<string>,
  key: AnalyticsGroupKey
): Array<{ key: string, expected: number, attended: number, rate: number }> {
  const groups = new Map<string, { expected: number, attended: number }>()

  const add = (raw: string | number | null | undefined, userId: string) => {
    const group = raw === null || raw === undefined || raw === '' ? 'unplaced' : String(raw)
    const entry = groups.get(group) ?? { expected: 0, attended: 0 }
    entry.expected += 1
    if (attended.has(userId)) entry.attended += 1
    groups.set(group, entry)
  }

  for (const member of members) {
    if (key === 'courseId') {
      const courseIds = [...new Set(member.courseIds ?? [])]
      if (courseIds.length === 0) add(null, member.userId)
      else for (const courseId of courseIds) add(courseId, member.userId)
    } else {
      add(member[key], member.userId)
    }
  }

  return [...groups.entries()]
    .map(([groupKey, entry]) => ({ key: groupKey, ...entry, rate: rate(entry.attended, entry.expected) }))
    .sort((a, b) => b.expected - a.expected || a.key.localeCompare(b.key))
}
