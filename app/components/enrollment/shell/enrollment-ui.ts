import { ApiError, api } from '@/lib/api'

/**
 * Shared types, labels and small pure helpers for the enrollment admin UI.
 * Kept next to the shell components so the pages and dialogs agree on the
 * API shape and the display rules (term labels, status badges, dates).
 */

export type EnrollmentTerm = 'first' | 'second' | 'summer'
export type SemesterStatus = 'planned' | 'open' | 'closed' | 'archived'

export interface SemesterCounts {
  offerings?: number
  enrollments?: number
  budgets?: number
}

export interface Semester {
  id: string
  name: string
  startsOn: string
  endsOn: string
  academicYear: string | null
  term: EnrollmentTerm | string | null
  enrollmentOpensAt: string | null
  enrollmentClosesAt: string | null
  addDropDeadline: string | null
  isCurrent: boolean
  maxUnits: number
  status: string
  createdAt?: string
  updatedAt?: string
  _count?: SemesterCounts
}

export interface SemesterSummary {
  offerings: number
  enrollments: number
  enrolledStudents: number
  waitlistedLines: number
  totalUnits: number
}

export interface CourseCollege {
  id: string
  code: string
  name: string
}

export interface Course {
  id: string
  code: string
  title: string
  description?: string | null
  units: number
  collegeId?: string | null
  archived: boolean
  college?: CourseCollege | null
  prerequisites?: CoursePrerequisiteEdge[]
  _count?: { prerequisites?: number, offerings?: number, curriculum?: number }
}

export interface CoursePrerequisiteEdge {
  id: string
  courseId?: string
  prerequisiteCourseId: string
  prerequisite?: Course | null
  prerequisiteCourse?: Course | null
}

export interface CurriculumEntry {
  id: string
  programId: string
  courseId: string
  yearLevel: number
  term: EnrollmentTerm | string
  required: boolean
  course?: Course | null
}

export interface CurriculumColumn {
  term: EnrollmentTerm
  entries: CurriculumEntry[]
  loading: boolean
  error: string
}

export interface AcademicSection {
  id: string
  yearLevel: number
  name: string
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

export interface EnrollmentActor {
  role?: string
  canDelegate?: boolean
  canConfigure?: boolean
  capabilities?: string[]
}

export const TERMS: Array<{ value: EnrollmentTerm, label: string }> = [
  { value: 'first', label: 'First semester' },
  { value: 'second', label: 'Second semester' },
  { value: 'summer', label: 'Summer' }
]

export const SEMESTER_STATUSES: Array<{ value: SemesterStatus, label: string }> = [
  { value: 'planned', label: 'Planned' },
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'archived', label: 'Archived' }
]

export function termLabel(term: string | null | undefined): string {
  return TERMS.find(item => item.value === term)?.label ?? 'Term not set'
}

export function semesterStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Planned'
  const known = SEMESTER_STATUSES.find(item => item.value === status)
  if (known) return known.label
  return status.replace(/_/g, ' ').replace(/^./, character => character.toUpperCase())
}

export function semesterStatusVariant(status: string | null | undefined): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'open') return 'success'
  if (status === 'closed') return 'warning'
  if (status === 'archived') return 'default'
  return 'default'
}

export function isEnrollmentManager(user: EnrollmentActor | null | undefined): boolean {
  if (!user) return false
  return user.role === 'super_admin'
    || user.capabilities?.includes('settings.manage') === true
    || user.canDelegate === true
    || user.canConfigure === true
}

export function pickCurrentSemester(semesters: Semester[], now: Date = new Date()): Semester | null {
  const flagged = semesters.find(semester => semester.isCurrent)
  if (flagged) return flagged
  return semesters.find((semester) => {
    const startsOn = new Date(semester.startsOn)
    const endsOn = new Date(semester.endsOn)
    return !Number.isNaN(startsOn.getTime())
      && !Number.isNaN(endsOn.getTime())
      && startsOn <= now
      && now < endsOn
  }) ?? null
}

export type EnrollmentWindowState = 'open' | 'upcoming' | 'closed' | 'unset'

export function enrollmentWindowState(
  semester: Pick<Semester, 'enrollmentOpensAt' | 'enrollmentClosesAt'>,
  now: Date = new Date()
): { state: EnrollmentWindowState, label: string } {
  const opens = semester.enrollmentOpensAt ? new Date(semester.enrollmentOpensAt) : null
  const closes = semester.enrollmentClosesAt ? new Date(semester.enrollmentClosesAt) : null
  if (!opens && !closes) return { state: 'unset', label: 'No enrollment window set' }
  if (opens && !Number.isNaN(opens.getTime()) && now < opens) {
    return { state: 'upcoming', label: 'Enrollment opens later' }
  }
  if (closes && !Number.isNaN(closes.getTime()) && now > closes) {
    return { state: 'closed', label: 'Enrollment window closed' }
  }
  return { state: 'open', label: 'Enrollment window open' }
}

function validDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDate(value: string | null | undefined): string {
  const date = validDate(value)
  if (!date) return '—'
  return date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function formatDateTime(value: string | null | undefined): string {
  const date = validDate(value)
  if (!date) return '—'
  return date.toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

/** `endsOn` is an exclusive boundary, so show the last included day. */
export function formatDateRange(startsOn: string | null | undefined, endsOn: string | null | undefined): string {
  const start = validDate(startsOn)
  const end = validDate(endsOn)
  if (!start || !end) return '—'
  const lastDay = new Date(end.getTime() - 86_400_000)
  if (lastDay < start) return formatDate(startsOn)
  return `${formatDate(startsOn)} – ${formatDate(lastDay.toISOString())}`
}

export function toDateInput(value: string | null | undefined): string {
  const date = validDate(value)
  if (!date) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function toDateTimeInput(value: string | null | undefined): string {
  const date = validDate(value)
  if (!date) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fromDateInput(value: string): string | null {
  if (!value) return null
  return new Date(`${value}T00:00:00`).toISOString()
}

export function fromDateTimeInput(value: string): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Normalise the documented list envelopes and the common alternatives. */
export function readList<T>(payload: unknown, ...keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[]
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[]
  }
  if (Array.isArray(record.rows)) return record.rows as T[]
  if (Array.isArray(record.data)) return record.data as T[]
  if (Array.isArray(record.items)) return record.items as T[]
  return []
}

/**
 * Server tables return `{ rows, total, page, pageSize }`; some return a bare
 * array. This is the one helper that normalizes both. Do not call `.rows` on a
 * `readList` result — it is an array.
 */
export function readTable<T>(payload: unknown, ...keys: string[]): {
  rows: T[]
  total: number
  page: number
  pageSize: number
} {
  const rows = readList<T>(payload, ...keys)
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}
  const total = typeof record.total === 'number' && Number.isFinite(record.total) ? record.total : rows.length
  const page = typeof record.page === 'number' && Number.isFinite(record.page) ? record.page : 1
  const pageSize = typeof record.pageSize === 'number' && Number.isFinite(record.pageSize)
    ? record.pageSize
    : (rows.length || 1)
  return { rows, total, page, pageSize }
}

export function readEntity<T>(payload: unknown, ...keys: string[]): T | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = payload as Record<string, unknown>
  for (const key of keys) {
    const value = record[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as T
  }
  return payload as T
}

export function readTotal(payload: unknown, fallback: number): number {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return fallback
  const value = (payload as Record<string, unknown>).total
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function readSummary(payload: unknown): SemesterSummary | null {
  const candidate = readEntity<Record<string, unknown>>(payload, 'summary')
  if (!candidate || typeof candidate.offerings !== 'number') return null
  return {
    offerings: candidate.offerings,
    enrollments: typeof candidate.enrollments === 'number' ? candidate.enrollments : 0,
    enrolledStudents: typeof candidate.enrolledStudents === 'number' ? candidate.enrolledStudents : 0,
    waitlistedLines: typeof candidate.waitlistedLines === 'number' ? candidate.waitlistedLines : 0,
    totalUnits: typeof candidate.totalUnits === 'number' ? candidate.totalUnits : 0
  }
}

/**
 * The catalog endpoints cap a page at 100 rows. The prerequisite picker and the
 * duplicate-code check need the whole catalog, so walk the pages (bounded).
 */
export async function fetchAllCourses(archived: 'all' | 'true' | 'false' = 'all'): Promise<Course[]> {
  const courses: Course[] = []
  for (let page = 1; page <= 10; page += 1) {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: '100',
      archived
    })
    const payload = await api.get<unknown>(`/enrollment/courses?${params.toString()}`)
    const rows = readList<Course>(payload, 'courses')
    courses.push(...rows)
    const total = readTotal(payload, courses.length)
    if (rows.length === 0 || courses.length >= total) break
  }
  return courses
}

/**
 * The curriculum list may be flat or grouped by term (either is a reasonable
 * reading of "list by program/year/term"), so accept both.
 */
export function readTermEntries(payload: unknown, term: EnrollmentTerm): CurriculumEntry[] {
  const flat = readList<CurriculumEntry>(payload, 'curriculum', 'entries', 'rows')
  if (flat.length > 0) return flat
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const grouped = (payload as Record<string, unknown>).curriculum
    if (grouped && typeof grouped === 'object' && !Array.isArray(grouped)) {
      const list = (grouped as Record<string, unknown>)[term]
      if (Array.isArray(list)) return list as CurriculumEntry[]
    }
  }
  return flat
}

export function resolveEntryCourse(entry: CurriculumEntry, courses: Course[]): Course | null {
  return entry.course ?? courses.find(course => course.id === entry.courseId) ?? null
}

export function resolvePrerequisiteCourse(edge: CoursePrerequisiteEdge, courses: Course[]): Course | null {
  return edge.prerequisite
    ?? edge.prerequisiteCourse
    ?? courses.find(course => course.id === edge.prerequisiteCourseId)
    ?? null
}

export function apiStatus(error: unknown): number {
  return error instanceof ApiError ? error.status : 0
}

export function enrollmentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Your session has expired. Sign in again to continue.'
    if (error.status === 403) return 'You do not have permission to do that. Enrollment reads are available to staff; changes require a super admin or settings manager.'
    if (error.status === 404) return 'That record no longer exists. Refresh the page and try again.'
    if (error.status === 0) return error.message
    return error.message || fallback
  }
  return error instanceof Error ? error.message : fallback
}

export function focusById(id: string): void {
  if (typeof document === 'undefined') return
  document.getElementById(id)?.focus()
}
