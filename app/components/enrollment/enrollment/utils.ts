import type { CollegeRef, Meeting, ProgramRef, SectionRef } from '../offering/utils'
import { meetingsOverlap, semesterLabel } from '../offering/utils'
import { asRecord, unwrapRecord } from '../offering/api'

/**
 * Enrollment UI types and presentation helpers. The API is authoritative for
 * validation; `enrollmentIssues` is a read-only summary of what can be checked
 * from an already loaded term enrollment.
 */

export interface EnrollmentStudent {
  id: string
  name: string
  email?: string | null
  status?: string | null
  studentType?: string | null
  studentProfile?: {
    studentNo?: string | null
    yearLevel?: number | null
    status?: string | null
    studentType?: string | null
    contactNumber?: string | null
    college?: CollegeRef | null
    programRef?: ProgramRef | null
    section?: SectionRef | null
  } | null
}

export interface EnrollmentSemester {
  id: string
  name: string
  academicYear?: string | null
  term?: string | null
  status?: string
  isCurrent?: boolean
  maxUnits?: number
}

export interface EnrollmentOffering {
  id: string
  capacity?: number | null
  status?: string
  archived?: boolean
  instructorName?: string | null
  enrolledCount?: number
  waitlistedCount?: number
  course?: {
    id: string
    code: string
    title: string
    units: number
  } | null
  section?: SectionRef | null
  program?: ProgramRef | null
  meetings?: Meeting[]
}

export interface EnrollmentLine {
  id: string
  status: string
  units: number
  overrideReason?: string | null
  droppedAt?: string | null
  dropReason?: string | null
  createdAt?: string | null
  offering?: EnrollmentOffering | null
}

export interface EnrollmentSummary {
  id: string
  status: string
  totalUnits: number
  isIrregular?: boolean
  overrideReason?: string | null
  enrolledAt?: string | null
  droppedAt?: string | null
  dropReason?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  yearLevel?: number | null
  user?: EnrollmentStudent | null
  student?: EnrollmentStudent | null
  semester?: EnrollmentSemester | null
  program?: ProgramRef | null
  college?: CollegeRef | null
  section?: SectionRef | null
  lines?: EnrollmentLine[]
  _count?: { lines?: number }
}

export interface EnrollmentDetail extends EnrollmentSummary {
  lines: EnrollmentLine[]
}

export interface AdvisoryIssue {
  key: string
  severity: 'error' | 'warning'
  message: string
}

export const ENROLLMENT_STATUSES = ['draft', 'enrolled', 'dropped', 'completed', 'cancelled'] as const
export const LINE_STATUSES = ['enrolled', 'waitlisted', 'dropped', 'completed'] as const

export function enrollmentStudentOf(enrollment: EnrollmentSummary): EnrollmentStudent | null {
  return enrollment.user ?? enrollment.student ?? null
}

export function enrollmentStudentProfile(enrollment: EnrollmentSummary) {
  return enrollmentStudentOf(enrollment)?.studentProfile ?? null
}

export function studentStatusOf(enrollment: EnrollmentSummary): string {
  const student = enrollmentStudentOf(enrollment)
  return student?.status ?? student?.studentProfile?.status ?? 'active'
}

export function studentTypeOf(enrollment: EnrollmentSummary): string {
  const student = enrollmentStudentOf(enrollment)
  return student?.studentType ?? student?.studentProfile?.studentType ?? 'regular'
}

export function studentNoOf(enrollment: EnrollmentSummary): string {
  const student = enrollmentStudentOf(enrollment)
  return student?.studentProfile?.studentNo ?? ''
}

export function lineCountOf(enrollment: EnrollmentSummary): number {
  return enrollment.lines?.length ?? enrollment._count?.lines ?? 0
}

export function enrollmentStatusLabel(status: string): string {
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function enrollmentStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'enrolled') return 'success'
  if (status === 'draft') return 'warning'
  if (status === 'dropped' || status === 'cancelled') return 'danger'
  if (status === 'completed') return 'default'
  return 'default'
}

export function lineStatusLabel(status: string): string {
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function lineStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'enrolled') return 'success'
  if (status === 'waitlisted') return 'warning'
  if (status === 'dropped') return 'danger'
  return 'default'
}

export function enrollmentTermLabel(semester: EnrollmentSemester | null | undefined): string {
  return semesterLabel(semester)
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' })
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short'
  })
}

/** Handles `{ enrollment: {...} }` and a bare detail object. */
export function unwrapEnrollment(payload: unknown): EnrollmentDetail | null {
  const body = unwrapRecord(payload, 'enrollment')
  if (typeof body.id !== 'string') return null
  return {
    ...body,
    lines: Array.isArray(body.lines) ? body.lines as EnrollmentLine[] : []
  } as unknown as EnrollmentDetail
}

export function createdEnrollmentId(payload: unknown): string {
  const body = asRecord(payload)
  const nested = asRecord(body.enrollment)
  if (typeof nested.id === 'string') return nested.id
  if (typeof body.id === 'string') return body.id
  return ''
}

/**
 * A read-only summary of checks the UI can see without re-asking the server.
 * The API remains the source of truth when a line is added or changed.
 */
export function enrollmentIssues(enrollment: EnrollmentDetail): AdvisoryIssue[] {
  const issues: AdvisoryIssue[] = []
  const lines = enrollment.lines.filter(line => line.status === 'enrolled' || line.status === 'waitlisted')
  const studentStatus = studentStatusOf(enrollment)

  if (studentStatus !== 'active') {
    issues.push({
      key: 'student-status',
      severity: 'error',
      message: `Student status is ${studentStatus}. Only an active student can hold an enrollment.`
    })
  }

  const byCourse = new Map<string, EnrollmentLine[]>()
  for (const line of lines) {
    const courseId = line.offering?.course?.id ?? line.offering?.id ?? line.id
    const current = byCourse.get(courseId) ?? []
    current.push(line)
    byCourse.set(courseId, current)
  }
  for (const group of byCourse.values()) {
    if (group.length < 2) continue
    const label = group[0]?.offering?.course?.code ?? 'A course'
    issues.push({
      key: `duplicate-${label}`,
      severity: 'error',
      message: `${label} appears in ${group.length} lines. A student may only have one line per course.`
    })
  }

  const maxUnits = enrollment.semester?.maxUnits
  if (typeof maxUnits === 'number' && enrollment.totalUnits > maxUnits) {
    issues.push({
      key: 'max-units',
      severity: 'error',
      message: `The term load is ${enrollment.totalUnits} units, above the ${maxUnits}-unit limit.`
    })
  }

  const scheduled = lines.filter(line => line.status === 'enrolled' || line.status === 'waitlisted')
  const seenPairs = new Set<string>()
  for (let first = 0; first < scheduled.length; first += 1) {
    for (let second = first + 1; second < scheduled.length; second += 1) {
      const a = scheduled[first]
      const b = scheduled[second]
      if (!a || !b) continue
      const overlap = (a.offering?.meetings ?? []).find(one =>
        (b.offering?.meetings ?? []).some(other => meetingsOverlap(one, other))
      )
      if (!overlap) continue
      const pair = [a.id, b.id].sort().join(':')
      if (seenPairs.has(pair)) continue
      seenPairs.add(pair)
      const aCode = a.offering?.course?.code ?? 'One class'
      const bCode = b.offering?.course?.code ?? 'another class'
      issues.push({
        key: `overlap-${pair}`,
        severity: 'warning',
        message: `${aCode} and ${bCode} have an overlapping meeting.`
      })
    }
  }

  for (const line of lines) {
    const offering = line.offering
    if (!offering || typeof offering.capacity !== 'number') continue
    const enrolled = offering.enrolledCount
    if (typeof enrolled === 'number' && enrolled > offering.capacity && line.status === 'enrolled') {
      issues.push({
        key: `over-capacity-${line.id}`,
        severity: 'warning',
        message: `${offering.course?.code ?? 'This class'} is over capacity (${enrolled}/${offering.capacity}).`
      })
    }
  }

  return issues
}
