import { badRequest } from './http'

/**
 * Pure enrollment domain rules (T-0014). Everything here is deterministic and
 * unit-tested; routes and the UI call these functions so the server and the
 * client cannot disagree about a rule.
 *
 * Money, grades and registrar policy are out of scope (D-ENR-01). Units are
 * whole numbers, schedules are minutes after midnight, and every error carries
 * a stable `code` the UI can map to a message.
 */

export const STUDENT_STATUSES = ['active', 'inactive', 'graduated', 'transferred', 'dropped'] as const
export type StudentStatus = typeof STUDENT_STATUSES[number]

export const STUDENT_TYPES = ['regular', 'irregular', 'transferee'] as const
export type StudentType = typeof STUDENT_TYPES[number]

export const ENROLLMENT_STATUSES = ['draft', 'enrolled', 'dropped', 'completed', 'cancelled'] as const
export type EnrollmentStatus = typeof ENROLLMENT_STATUSES[number]

export const ENROLLMENT_LINE_STATUSES = ['enrolled', 'waitlisted', 'dropped', 'completed'] as const
export type EnrollmentLineStatus = typeof ENROLLMENT_LINE_STATUSES[number]

export const TERMS = ['first', 'second', 'summer'] as const
export type Term = typeof TERMS[number]

export const OFFERING_STATUSES = ['open', 'closed', 'cancelled'] as const
export type OfferingStatus = typeof OFFERING_STATUSES[number]

export const SEMESTER_STATUSES = ['planned', 'open', 'closed', 'archived'] as const
export type SemesterStatus = typeof SEMESTER_STATUSES[number]

export const MAX_UNITS = 60
export const MAX_YEAR_LEVEL = 6

/** A stable error code + a human sentence + whether a manager may override it. */
export interface EnrollmentIssue {
  code: string
  message: string
  overrideable: boolean
}

function text(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** Course codes: letters, digits, spaces and dashes, 2–16 characters, upper-case. */
export function normalizeCourseCode(raw: unknown): string {
  const value = text(raw).replace(/\s+/g, ' ').toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9 -]{1,15}$/.test(value)) {
    throw badRequest('Course code must be 2 to 16 letters, digits, spaces or dashes')
  }
  return value
}

export function normalizeCourseTitle(raw: unknown): string {
  const value = text(raw).replace(/\s+/g, ' ')
  if (value.length < 3 || value.length > 120) throw badRequest('Course title must be 3 to 120 characters')
  return value
}

export function parseUnits(raw: unknown, max = 24): number {
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw badRequest(`Units must be a whole number between 1 and ${max}`)
  }
  return value
}

export function parseEnrollmentYearLevel(raw: unknown, max = MAX_YEAR_LEVEL): number {
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw badRequest(`Year level must be a whole number between 1 and ${max}`)
  }
  return value
}

export function parseTerm(raw: unknown): Term {
  const value = text(raw).toLowerCase()
  if (value === '1st' || value === 'first') return 'first'
  if (value === '2nd' || value === 'second') return 'second'
  if (value === 'summer') return 'summer'
  throw badRequest('Term must be first, second or summer')
}

function oneOf<T extends readonly string[]>(raw: unknown, allowed: T, label: string): T[number] {
  const value = text(raw).toLowerCase()
  if (!(allowed as readonly string[]).includes(value)) {
    throw badRequest(`${label} must be one of ${allowed.join(', ')}`)
  }
  return value as T[number]
}

export function parseStudentStatus(raw: unknown): StudentStatus {
  return oneOf(raw, STUDENT_STATUSES, 'Student status')
}

export function parseStudentType(raw: unknown): StudentType {
  return oneOf(raw, STUDENT_TYPES, 'Student type')
}

export function parseEnrollmentStatus(raw: unknown): EnrollmentStatus {
  return oneOf(raw, ENROLLMENT_STATUSES, 'Enrollment status')
}

export function parseLineStatus(raw: unknown): EnrollmentLineStatus {
  return oneOf(raw, ENROLLMENT_LINE_STATUSES, 'Enrollment line status')
}

export function parseOfferingStatus(raw: unknown): OfferingStatus {
  return oneOf(raw, OFFERING_STATUSES, 'Offering status')
}

export function parseSemesterStatus(raw: unknown): SemesterStatus {
  return oneOf(raw, SEMESTER_STATUSES, 'Semester status')
}

export function parseMaxUnits(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_UNITS) {
    throw badRequest(`Max units must be a whole number between 1 and ${MAX_UNITS}`)
  }
  return value
}

export interface SemesterWindowInput {
  status?: string | null
  enrollmentOpensAt?: Date | null
  enrollmentClosesAt?: Date | null
  addDropDeadline?: Date | null
}

export interface WindowState {
  open: boolean
  reason: string | null
}

/**
 * Is the enrollment window open at `now`? No configured window means open, so
 * terms created before this feature keep working; an archived/closed term is
 * always closed. The add/drop deadline is a separate check.
 */
export function enrollmentWindowState(semester: SemesterWindowInput, now: Date = new Date()): WindowState {
  if (semester.status === 'archived') return { open: false, reason: 'That semester is archived' }
  if (semester.status === 'closed') return { open: false, reason: 'That semester is closed' }
  if (semester.enrollmentOpensAt && now.getTime() < semester.enrollmentOpensAt.getTime()) {
    return { open: false, reason: 'Enrollment has not opened yet' }
  }
  if (semester.enrollmentClosesAt && now.getTime() > semester.enrollmentClosesAt.getTime()) {
    return { open: false, reason: 'Enrollment has closed' }
  }
  return { open: true, reason: null }
}

/** After the add/drop deadline only an explicit manager override is allowed. */
export function addDropClosed(semester: Pick<SemesterWindowInput, 'addDropDeadline'>, now: Date = new Date()): boolean {
  return !!semester.addDropDeadline && now.getTime() > semester.addDropDeadline.getTime()
}

export interface MeetingInput {
  dayOfWeek: number
  startMinute: number
  endMinute: number
  room?: string | null
}

export function parseMeeting(raw: Record<string, unknown>): MeetingInput {
  const dayOfWeek = Number(raw.dayOfWeek)
  const startMinute = Number(raw.startMinute)
  const endMinute = Number(raw.endMinute)
  const room = text(raw.room) || null
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 1 || dayOfWeek > 7) {
    throw badRequest('Day of week must be 1 (Monday) to 7 (Sunday)')
  }
  if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute)
    || startMinute < 0 || endMinute > 1440 || startMinute >= endMinute) {
    throw badRequest('Meeting times must be valid minutes after midnight, with the start before the end')
  }
  if (room && room.length > 40) throw badRequest('Room must be up to 40 characters')
  return { dayOfWeek, startMinute, endMinute, room }
}

export function meetingsOverlap(a: MeetingInput, b: MeetingInput): boolean {
  return a.dayOfWeek === b.dayOfWeek && a.startMinute < b.endMinute && b.startMinute < a.endMinute
}

export function hasScheduleConflict(candidate: MeetingInput[], existing: MeetingInput[]): boolean {
  return candidate.some(one => existing.some(other => meetingsOverlap(one, other)))
}

export interface LineLike {
  offeringId: string
  courseId: string
  status: string
  units: number
  meetings?: MeetingInput[]
}

export interface LineOffering {
  id: string
  courseId: string
  units: number
  capacity: number | null
  status: string
  archived: boolean
  yearLevel: number | null
  meetings: MeetingInput[]
}

export interface LineValidationInput {
  offering: LineOffering
  enrollment: {
    totalUnits: number
    semesterMaxUnits: number
    status: string
  }
  existingLines: LineLike[]
  enrolledCount: number
  student: {
    status: string
    yearLevel: number | null
    studentType: string
  }
  completedCourseIds?: string[]
  creditedCourseIds?: string[]
  prerequisiteCourseIds?: string[]
  /** True when the actor supplied an override reason. */
  override?: boolean
}

export interface LineValidationResult {
  issues: EnrollmentIssue[]
  /** Issues that still block even with an override. */
  blocking: EnrollmentIssue[]
  /** The line should be waitlisted rather than enrolled. */
  waitlist: boolean
}

/**
 * The one place that decides whether a course line may be added. It returns
 * every issue, plus the subset that blocks even an override. Capacity is special:
 * a full offering does not block a waitlist entry.
 */
export function validateEnrollmentLine(input: LineValidationInput): LineValidationResult {
  const issues: EnrollmentIssue[] = []
  const { offering, enrollment, existingLines, student } = input

  if (!['active'].includes(student.status)) {
    issues.push({
      code: 'student_not_active',
      message: `Student status is ${student.status}; only an active student can be enrolled`,
      overrideable: false
    })
  }

  if (offering.archived) {
    issues.push({ code: 'offering_archived', message: 'That offering is archived', overrideable: false })
  }
  if (offering.status === 'cancelled') {
    issues.push({ code: 'offering_cancelled', message: 'That offering was cancelled', overrideable: false })
  }
  if (offering.status === 'closed') {
    issues.push({ code: 'offering_closed', message: 'That offering is closed', overrideable: true })
  }
  if (enrollment.status !== 'draft' && enrollment.status !== 'enrolled') {
    issues.push({ code: 'enrollment_not_open', message: 'This enrollment is not open for changes', overrideable: false })
  }

  const duplicate = existingLines.some(line =>
    line.status !== 'dropped' && line.courseId === offering.courseId
  )
  if (duplicate) {
    issues.push({
      code: 'duplicate_course',
      message: 'The student already has a line for this course in this term',
      overrideable: false
    })
  }

  const existingMeetings = existingLines
    .filter(line => line.status === 'enrolled' || line.status === 'waitlisted')
    .flatMap(line => line.meetings ?? [])
  if (hasScheduleConflict(offering.meetings, existingMeetings)) {
    issues.push({
      code: 'schedule_conflict',
      message: 'This schedule overlaps another course in the term',
      overrideable: true
    })
  }

  const nextUnits = enrollment.totalUnits + offering.units
  if (nextUnits > enrollment.semesterMaxUnits) {
    issues.push({
      code: 'max_units',
      message: `Adding this course would exceed the ${enrollment.semesterMaxUnits}-unit limit`,
      overrideable: true
    })
  }

  const completed = new Set(input.completedCourseIds ?? [])
  const credited = new Set(input.creditedCourseIds ?? [])
  const missing = (input.prerequisiteCourseIds ?? []).filter(id => !completed.has(id) && !credited.has(id))
  if (missing.length > 0) {
    issues.push({
      code: 'prerequisite_missing',
      message: `Missing prerequisite${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`,
      overrideable: true
    })
  }

  if (student.yearLevel !== null && offering.yearLevel !== null && student.yearLevel !== offering.yearLevel) {
    issues.push({
      code: 'year_level_mismatch',
      message: `This offering is for year ${offering.yearLevel}, but the student is in year ${student.yearLevel}`,
      overrideable: true
    })
  }

  const seatCount = input.enrolledCount
  const full = offering.capacity !== null && seatCount >= offering.capacity
  if (full) {
    issues.push({
      code: 'capacity_full',
      message: 'This offering is full; the student will be waitlisted',
      overrideable: false
    })
  }

  // A full offering is a waitlist, not a hard refusal. The route decides whether
  // waitlisting is enabled; if it is not, it turns `capacity_full` into a refusal.
  const blocking = issues.filter(issue =>
    issue.code !== 'capacity_full'
    && (!issue.overrideable || !input.override || issue.code === 'student_not_active')
  )
  return { issues, blocking, waitlist: full }
}

export function sumUnits(lines: Array<{ status: string, units: number }>): number {
  return lines
    .filter(line => line.status === 'enrolled' || line.status === 'completed')
    .reduce((total, line) => total + line.units, 0)
}

export const ENROLLMENT_TRANSITIONS: Record<EnrollmentStatus, EnrollmentStatus[]> = {
  draft: ['enrolled', 'cancelled'],
  enrolled: ['dropped', 'completed', 'cancelled'],
  dropped: [],
  completed: [],
  cancelled: []
}

export function canTransitionEnrollment(from: string, to: string): boolean {
  if (!(ENROLLMENT_STATUSES as readonly string[]).includes(from)) return false
  if (!(ENROLLMENT_STATUSES as readonly string[]).includes(to)) return false
  return ENROLLMENT_TRANSITIONS[from as EnrollmentStatus].includes(to as EnrollmentStatus)
}

export interface GeofenceTag {
  distanceMeters: number
  status: 'inside' | 'outside' | 'unknown'
}

/**
 * Tags a scan against the event geofence. `accuracy` widens the inside radius
 * exactly like the existing authorization helper, so the tag matches the rule
 * that allowed the scan.
 */
export function classifyGeofence(input: {
  distanceMeters: number | null
  radiusMeters: number
  accuracyMeters?: number | null
}): GeofenceTag {
  if (input.distanceMeters === null || !Number.isFinite(input.distanceMeters)) {
    return { distanceMeters: 0, status: 'unknown' }
  }
  const allowance = Math.min(Math.max(input.accuracyMeters ?? 0, 0), 100)
  return {
    distanceMeters: Math.round(input.distanceMeters * 10) / 10,
    status: input.distanceMeters <= input.radiusMeters + allowance ? 'inside' : 'outside'
  }
}

/** The next waitlisted line, oldest first; ties break on id for determinism. */
export function nextWaitlistedLine<T extends { createdAt: Date, id: string }>(lines: T[]): T | null {
  const sorted = [...lines].sort((a, b) =>
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  )
  return sorted[0] ?? null
}

/** A human label for a term, used by the UI and exports. */
export function describeTerm(semester: {
  name: string
  academicYear?: string | null
  term?: string | null
}): string {
  const term = semester.term ? semester.term[0]!.toUpperCase() + semester.term.slice(1) : null
  if (semester.academicYear && term) return `${semester.academicYear} — ${term}`
  return semester.name
}
