/**
 * Offering UI types and pure presentation helpers. The server is authoritative;
 * these helpers only format what it returns and compute advisory conflict
 * warnings for the admin.
 */

export const DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
] as const

export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

export const OFFERING_STATUSES = ['open', 'closed', 'cancelled'] as const
export type OfferingStatus = typeof OFFERING_STATUSES[number]

export interface Meeting {
  id?: string
  dayOfWeek: number
  startMinute: number
  endMinute: number
  room: string | null
}

export interface CourseRef {
  id: string
  code: string
  title: string
  units: number
}

export interface SectionRef {
  id: string
  name: string
  yearLevel?: number | null
}

export interface ProgramRef {
  id: string
  code: string
  name: string
}

export interface CollegeRef {
  id: string
  code: string
  name: string
}

export interface Offering {
  id: string
  semesterId: string
  courseId: string
  sectionId: string | null
  programId: string | null
  collegeId: string | null
  yearLevel: number | null
  instructorName: string | null
  capacity: number | null
  status: string
  notes: string | null
  archived: boolean
  course?: CourseRef | null
  section?: SectionRef | null
  program?: ProgramRef | null
  college?: CollegeRef | null
  meetings?: Meeting[]
  enrolledCount?: number
  waitlistedCount?: number
  lines?: Array<{ status: string }>
  _count?: { lines?: number }
}

export interface Semester {
  id: string
  name: string
  academicYear: string | null
  term: string | null
  status: string
  isCurrent: boolean
  maxUnits: number
  startsOn?: string | null
  endsOn?: string | null
  enrollmentOpensAt?: string | null
  enrollmentClosesAt?: string | null
  addDropDeadline?: string | null
}

export interface CourseOption {
  id: string
  code: string
  title: string
  units: number
  archived?: boolean
  collegeId?: string | null
}

export interface AcademicSection {
  id: string
  name: string
  yearLevel: number
}

export interface AcademicProgram {
  id: string
  code: string
  name: string
  yearLevels: number
  sections: AcademicSection[]
}

export interface AcademicCollege {
  id: string
  code: string
  name: string
  programs: AcademicProgram[]
}

export interface OfferingStudent {
  id: string
  name: string
  email?: string | null
  studentNo?: string | null
  studentProfile?: {
    studentNo?: string | null
    yearLevel?: number | null
    college?: CollegeRef | null
    programRef?: ProgramRef | null
    section?: SectionRef | null
  } | null
}

export interface RosterEntry {
  id?: string
  lineId?: string
  enrollmentId?: string
  studentId?: string
  studentNo?: string | null
  name?: string
  yearLevel?: number | null
  section?: string | null
  status?: string
  lineStatus?: string
  units?: number
  user?: OfferingStudent | null
  student?: OfferingStudent | null
}

export interface OfferingPayload {
  courseId: string
  sectionId: string | null
  programId: string | null
  collegeId: string | null
  yearLevel: number | null
  instructorName: string | null
  capacity: number | null
  status: string
  notes: string | null
  meetings: Meeting[]
}

export function dayLabel(dayOfWeek: number): string {
  return DAY_NAMES[dayOfWeek - 1] ?? `Day ${dayOfWeek}`
}

export function dayShort(dayOfWeek: number): string {
  return DAY_SHORT[dayOfWeek - 1] ?? `D${dayOfWeek}`
}

export function minutesToTime(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const total = Math.max(0, Math.min(1440, Math.round(value)))
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

export function timeToMinutes(value: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return Number.NaN
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 24 || minutes > 59) {
    return Number.NaN
  }
  return Math.min(1440, hours * 60 + minutes)
}

export function formatMeeting(meeting: Meeting): string {
  const time = `${minutesToTime(meeting.startMinute)}–${minutesToTime(meeting.endMinute)}`
  return `${dayShort(meeting.dayOfWeek)} ${time}${meeting.room ? ` · ${meeting.room}` : ''}`
}

export function formatMeetings(meetings: Meeting[] | null | undefined): string {
  if (!meetings || meetings.length === 0) return 'No schedule yet'
  return meetings.map(formatMeeting).join(' • ')
}

export function meetingsOverlap(a: Meeting, b: Meeting): boolean {
  return a.dayOfWeek === b.dayOfWeek
    && a.startMinute < b.endMinute
    && b.startMinute < a.endMinute
}

/** Other live offerings whose meetings overlap this one (advisory only). */
export function conflictingOfferings(offering: Offering, all: Offering[]): Offering[] {
  const own = offering.meetings ?? []
  if (own.length === 0) return []
  return all.filter((other) => {
    if (other.id === offering.id || other.archived || other.status === 'cancelled') return false
    return (other.meetings ?? []).some(candidate => own.some(meeting => meetingsOverlap(meeting, candidate)))
  })
}

export function offeringStatusLabel(status: string): string {
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function offeringStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'open') return 'success'
  if (status === 'closed') return 'warning'
  if (status === 'cancelled') return 'danger'
  return 'default'
}

export function courseLabel(course: CourseRef | null | undefined): string {
  if (!course) return 'Course'
  return `${course.code} — ${course.title}`
}

export interface CapacityLike {
  capacity?: number | null
  enrolledCount?: number
  lines?: Array<{ status: string }>
  _count?: { lines?: number }
}

export function enrolledCountOf(offering: CapacityLike): number | null {
  if (typeof offering.enrolledCount === 'number') return offering.enrolledCount
  if (typeof offering._count?.lines === 'number') return offering._count.lines
  if (Array.isArray(offering.lines)) {
    return offering.lines.filter(line => line.status === 'enrolled').length
  }
  return null
}

export function capacityLabel(offering: CapacityLike): string {
  const enrolled = enrolledCountOf(offering)
  if (offering.capacity === null || offering.capacity === undefined) {
    return enrolled === null ? 'Unlimited' : `${enrolled} enrolled`
  }
  const occupied = enrolled ?? 0
  return `${occupied} / ${offering.capacity}`
}

export function semesterLabel(semester: { name: string, academicYear?: string | null, term?: string | null } | null | undefined): string {
  if (!semester) return 'Semester'
  const term = semester.term
    ? semester.term.charAt(0).toUpperCase() + semester.term.slice(1)
    : null
  if (semester.academicYear && term) return `${semester.academicYear} — ${term}`
  return semester.name
}

export function yearLabel(yearLevel: number | null | undefined): string {
  return yearLevel ? `Year ${yearLevel}` : 'Year —'
}
