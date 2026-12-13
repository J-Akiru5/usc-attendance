import { badRequest, HttpError, notFound } from './http'
import {
  MAX_YEAR_LEVEL,
  hasScheduleConflict,
  meetingsOverlap,
  parseEnrollmentYearLevel,
  parseMeeting,
  parseOfferingStatus,
  type MeetingInput,
  type OfferingStatus
} from './enrollment-domain'

/**
 * Course offering rules (T-0018): semester/course/section consistency, the
 * denormalized program/college/year snapshot, capacity and meeting conflicts.
 *
 * The checks are pure so the API, the future UI and the tests share one rule.
 * Meetings are minutes after midnight; the database has the same shape.
 */

export const MAX_OFFERING_CAPACITY = 1000
export const MAX_INSTRUCTOR_NAME = 120
export const MAX_OFFERING_NOTES = 1000

export interface OfferingFields {
  semesterId: string
  courseId: string
  sectionId: string | null
  programId: string | null
  collegeId: string | null
  yearLevel: number | null
  instructorName: string | null
  capacity: number | null
  status: OfferingStatus
  notes: string | null
  archived: boolean
}

function optionalId(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') throw badRequest(`${label} must be a string`)
  return raw.trim() || null
}

function requiredId(raw: unknown, label: string): string {
  const id = optionalId(raw, label)
  if (!id) throw badRequest(`${label} is required`)
  return id
}

export function parseCapacity(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(value) || value < 0 || value > MAX_OFFERING_CAPACITY) {
    throw badRequest(`Capacity must be a whole number between 0 and ${MAX_OFFERING_CAPACITY}`)
  }
  return value
}

export function parseInstructorName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') throw badRequest('Instructor name must be text')
  const value = raw.replace(/\s+/g, ' ').trim()
  if (!value) return null
  if (value.length > MAX_INSTRUCTOR_NAME) {
    throw badRequest(`Instructor name must be up to ${MAX_INSTRUCTOR_NAME} characters`)
  }
  return value
}

export function parseOfferingNotes(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') throw badRequest('Notes must be text')
  const value = raw.trim()
  if (!value) return null
  if (value.length > MAX_OFFERING_NOTES) {
    throw badRequest(`Notes must be up to ${MAX_OFFERING_NOTES} characters`)
  }
  return value
}

export function parseOfferingInput(raw: Record<string, unknown>): OfferingFields {
  return {
    semesterId: requiredId(raw.semesterId, 'semesterId'),
    courseId: requiredId(raw.courseId, 'courseId'),
    sectionId: optionalId(raw.sectionId, 'sectionId'),
    programId: optionalId(raw.programId, 'programId'),
    collegeId: optionalId(raw.collegeId, 'collegeId'),
    yearLevel: raw.yearLevel === undefined || raw.yearLevel === null || raw.yearLevel === ''
      ? null
      : parseEnrollmentYearLevel(raw.yearLevel),
    instructorName: parseInstructorName(raw.instructorName),
    capacity: parseCapacity(raw.capacity),
    status: raw.status === undefined || raw.status === null || raw.status === ''
      ? 'open'
      : parseOfferingStatus(raw.status),
    notes: parseOfferingNotes(raw.notes),
    archived: raw.archived === true
  }
}

/** PATCH: only the supplied fields move; the rest keep their stored value. */
export function parseOfferingPatch(raw: Record<string, unknown>, existing: OfferingFields): OfferingFields {
  const merged: OfferingFields = { ...existing }
  if ('semesterId' in raw) merged.semesterId = requiredId(raw.semesterId, 'semesterId')
  if ('courseId' in raw) merged.courseId = requiredId(raw.courseId, 'courseId')
  if ('sectionId' in raw) merged.sectionId = optionalId(raw.sectionId, 'sectionId')
  if ('programId' in raw) merged.programId = optionalId(raw.programId, 'programId')
  if ('collegeId' in raw) merged.collegeId = optionalId(raw.collegeId, 'collegeId')
  if ('yearLevel' in raw) {
    merged.yearLevel = raw.yearLevel === null || raw.yearLevel === ''
      ? null
      : parseEnrollmentYearLevel(raw.yearLevel)
  }
  if ('instructorName' in raw) merged.instructorName = parseInstructorName(raw.instructorName)
  if ('capacity' in raw) merged.capacity = parseCapacity(raw.capacity)
  if ('status' in raw) merged.status = parseOfferingStatus(raw.status)
  if ('notes' in raw) merged.notes = parseOfferingNotes(raw.notes)
  if ('archived' in raw) {
    if (typeof raw.archived !== 'boolean') throw badRequest('archived must be true or false')
    merged.archived = raw.archived
  }
  return merged
}

// ---------------------------------------------------------------------------
// References and denormalized placement
// ---------------------------------------------------------------------------

export interface OfferingReferences {
  semesterId: string
  courseId: string
  sectionId: string | null
  programId: string | null
  collegeId: string | null
  semester: { id: string, status: string } | null
  course: { id: string, archived: boolean, collegeId: string | null } | null
  section: { id: string, programId: string, yearLevel: number, archived: boolean } | null
  program: { id: string, collegeId: string, yearLevels: number, archived: boolean } | null
  college: { id: string, archived: boolean } | null
}

/**
 * An offering must point at an existing, non-archived semester and course. A
 * requested section, program or college that does not exist is a 404; an
 * archived one is a 400.
 */
export function assertOfferingReferences(refs: OfferingReferences): void {
  if (!refs.semester) throw notFound('Semester not found')
  if (refs.semester.status === 'archived') throw badRequest('That semester is archived')
  if (!refs.course) throw notFound('Course not found')
  if (refs.course.archived) throw badRequest('That course is archived')

  if (refs.sectionId && !refs.section) throw notFound('Section not found')
  if (refs.section?.archived) throw badRequest('That section is archived')

  if (refs.programId && !refs.program) throw notFound('Program not found')
  if (refs.program?.archived) throw badRequest('That program is archived')

  if (refs.collegeId && !refs.college) throw notFound('College not found')
  if (refs.college?.archived) throw badRequest('That college is archived')
}

export interface OfferingPlacement {
  sectionId: string | null
  programId: string | null
  collegeId: string | null
  yearLevel: number | null
}

/**
 * A block offering (it has a section) takes program, college and year level from
 * the section, and any explicit value must agree with it. An offering without a
 * section may name a program (college and year level derive from it) or state the
 * college/year level explicitly, which is how an irregular/transferee class is
 * modelled.
 */
export function resolveOfferingPlacement(
  fields: Pick<OfferingFields, 'sectionId' | 'programId' | 'collegeId' | 'yearLevel'>,
  refs: OfferingReferences
): OfferingPlacement {
  assertOfferingReferences(refs)

  const section = refs.section
  if (section) {
    const program = refs.program
    if (!program) throw notFound('Program not found')
    if (fields.programId && fields.programId !== section.programId) {
      throw badRequest('That section belongs to a different program')
    }
    if (fields.collegeId && fields.collegeId !== program.collegeId) {
      throw badRequest('That section belongs to a different college')
    }
    if (fields.yearLevel !== null && fields.yearLevel !== section.yearLevel) {
      throw badRequest('That section is for a different year level')
    }
    return {
      sectionId: section.id,
      programId: section.programId,
      collegeId: program.collegeId,
      yearLevel: section.yearLevel
    }
  }

  const program = refs.program
  if (program) {
    if (fields.collegeId && fields.collegeId !== program.collegeId) {
      throw badRequest('That program belongs to a different college')
    }
    return {
      sectionId: null,
      programId: program.id,
      collegeId: program.collegeId,
      yearLevel: fields.yearLevel === null
        ? null
        : parseEnrollmentYearLevel(fields.yearLevel, program.yearLevels)
    }
  }

  return {
    sectionId: null,
    programId: null,
    collegeId: fields.collegeId,
    yearLevel: fields.yearLevel === null
      ? null
      : parseEnrollmentYearLevel(fields.yearLevel, MAX_YEAR_LEVEL)
  }
}

// ---------------------------------------------------------------------------
// Meetings
// ---------------------------------------------------------------------------

/** Two meetings overlap on the same day when their minute ranges intersect. */
export function meetingConflict(candidate: MeetingInput, existing: MeetingInput[]): boolean {
  return existing.some(other => meetingsOverlap(candidate, other))
}

/**
 * Adding the same day/start twice or overlapping any existing meeting of the
 * same offering is a 409 (AC3). Adjacent meetings (end == next start) are fine.
 */
export function assertMeetingAvailable(candidate: MeetingInput, existing: MeetingInput[]): void {
  if (hasScheduleConflict([candidate], existing)) {
    throw new HttpError(409, 'That meeting overlaps another meeting of this offering')
  }
}

export function parseMeetingPatch(raw: Record<string, unknown>, existing: MeetingInput): MeetingInput {
  return parseMeeting({
    dayOfWeek: raw.dayOfWeek === undefined ? existing.dayOfWeek : raw.dayOfWeek,
    startMinute: raw.startMinute === undefined ? existing.startMinute : raw.startMinute,
    endMinute: raw.endMinute === undefined ? existing.endMinute : raw.endMinute,
    room: raw.room === undefined ? existing.room : raw.room
  })
}

// ---------------------------------------------------------------------------
// Capacity and roster
// ---------------------------------------------------------------------------

export interface CapacityState {
  capacity: number | null
  enrolled: number
  waitlisted: number
  seatsAvailable: number | null
  full: boolean
}

/** Capacity counts only `enrolled` lines, never waitlisted/dropped/completed (AC4). */
export function enrolledSeatCount(lines: Array<{ status: string }>): number {
  return lines.filter(line => line.status === 'enrolled').length
}

export function capacityState(
  capacity: number | null,
  lines: Array<{ status: string }>
): CapacityState {
  const enrolled = enrolledSeatCount(lines)
  const waitlisted = lines.filter(line => line.status === 'waitlisted').length
  return {
    capacity,
    enrolled,
    waitlisted,
    seatsAvailable: capacity === null ? null : Math.max(0, capacity - enrolled),
    full: capacity !== null && enrolled >= capacity
  }
}

/** Roster grouping: enrolled first, waitlisted second; dropped/completed stay out. */
export function groupRoster<T extends { status: string }>(lines: T[]): { enrolled: T[], waitlisted: T[] } {
  return {
    enrolled: lines.filter(line => line.status === 'enrolled'),
    waitlisted: lines.filter(line => line.status === 'waitlisted')
  }
}

export interface RosterLineLike {
  id: string
  status: string
  units: number
  createdAt: Date
  enrollment: {
    id: string
    user: {
      id: string
      name: string
      studentProfile: {
        studentNo: string
        yearLevel: number | null
        section: { name: string } | null
      } | null
    }
  }
}

export interface RosterEntry {
  lineId: string
  enrollmentId: string
  studentId: string
  studentNo: string | null
  name: string
  yearLevel: number | null
  section: string | null
  status: string
  units: number
  addedAt: Date
}

export function rosterEntry(line: RosterLineLike): RosterEntry {
  const profile = line.enrollment.user.studentProfile
  return {
    lineId: line.id,
    enrollmentId: line.enrollment.id,
    studentId: line.enrollment.user.id,
    studentNo: profile?.studentNo ?? null,
    name: line.enrollment.user.name,
    yearLevel: profile?.yearLevel ?? null,
    section: profile?.section?.name ?? null,
    status: line.status,
    units: line.units,
    addedAt: line.createdAt
  }
}
