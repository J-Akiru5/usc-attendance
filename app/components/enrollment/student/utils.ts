import type { CollegeRef, ProgramRef, SectionRef } from '../offering/utils'
import { asRecord } from '../offering/api'

/** Canonical student UI types (one record, five statuses, one type). */

export const STUDENT_STATUS_TABS = [
  { key: '', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'graduated', label: 'Alumni' },
  { key: 'transferred', label: 'Transferred' },
  { key: 'dropped', label: 'Dropped' }
] as const

export const STUDENT_STATUSES = ['active', 'inactive', 'graduated', 'transferred', 'dropped'] as const
export const STUDENT_TYPES = ['regular', 'irregular', 'transferee'] as const

/** The exact JSON body POST /api/enrollment/students accepts (codes, not ids). */
export interface StudentCreatePayload {
  studentNo: string
  name: string
  email: string
  collegeCode: string | null
  programCode: string | null
  yearLevel: number | null
  sectionName: string | null
  status: string
  studentType: string
  contactNumber: string | null
}

export interface StudentProfile {
  studentNo?: string | null
  yearLevel?: number | null
  status?: string | null
  studentType?: string | null
  statusChangedAt?: string | null
  statusNote?: string | null
  graduatedAt?: string | null
  graduationYear?: string | null
  contactNumber?: string | null
  college?: CollegeRef | null
  programRef?: ProgramRef | null
  section?: SectionRef | null
}

export interface StudentRow {
  id: string
  name: string
  email?: string | null
  active?: boolean
  status?: string | null
  studentType?: string | null
  createdAt?: string | null
  studentProfile?: StudentProfile | null
  transfereeRecord?: TransfereeRecord | null
  qrCredential?: QrSummary | null
}

export interface EnrollmentHistoryRow {
  id: string
  status: string
  totalUnits?: number
  yearLevel?: number | null
  createdAt?: string | null
  semester?: {
    id: string
    name: string
    academicYear?: string | null
    term?: string | null
  } | null
  program?: ProgramRef | null
  section?: SectionRef | null
  lines?: Array<{ id: string, status: string }>
  _count?: { lines?: number }
}

export interface TransferredCourse {
  id: string
  courseId?: string | null
  courseCode: string
  courseTitle: string
  units: number
  grade?: string | null
  creditedTerm?: string | null
  status?: string
}

export interface TransfereeRecord {
  id: string
  previousSchool: string
  previousProgram?: string | null
  transferDate?: string | null
  notes?: string | null
  credits?: TransferredCourse[]
}

export interface FinanceSummary {
  cleared?: boolean
  unpaidPesos?: string
  unpaidCentavos?: number
  fines?: Array<{
    id: string
    kind?: string
    amountCentavos?: number
    status?: string
  }>
  clearance?: {
    code?: string
    issuedAt?: string
    revokedAt?: string | null
  } | null
}

export interface QrSummary {
  version?: number
  issuedAt?: string | null
  revokedAt?: string | null
  active?: boolean
  hasCredential?: boolean
}

export interface Student360 {
  student: StudentRow
  enrollments: EnrollmentHistoryRow[]
  currentEnrollment: EnrollmentHistoryRow | null
  transferee: TransfereeRecord | null
  finances: FinanceSummary | null
  qr: QrSummary | null
  semester: {
    id: string
    name: string
    academicYear?: string | null
    term?: string | null
  } | null
}

export function profileOf(student: StudentRow | null | undefined): StudentProfile | null {
  return student?.studentProfile ?? null
}

export function statusOf(student: StudentRow | null | undefined): string {
  if (!student) return 'active'
  return student.status ?? student.studentProfile?.status ?? (student.active === false ? 'inactive' : 'active')
}

export function typeOf(student: StudentRow | null | undefined): string {
  return student?.studentType ?? student?.studentProfile?.studentType ?? 'regular'
}

export function studentNoOf(student: StudentRow | null | undefined): string {
  return student?.studentProfile?.studentNo ?? ''
}

export function studentStatusLabel(status: string): string {
  if (status === 'graduated') return 'Alumni'
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function studentStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'active') return 'success'
  if (status === 'inactive') return 'warning'
  if (status === 'transferred') return 'warning'
  if (status === 'dropped') return 'danger'
  return 'default'
}

export function studentTypeLabel(type: string): string {
  if (type === 'transferee') return 'Transferee'
  if (type === 'irregular') return 'Irregular'
  return 'Regular'
}

export function historyStatusLabel(status: string): string {
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function historyStatusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' {
  if (status === 'enrolled') return 'success'
  if (status === 'draft') return 'warning'
  if (status === 'dropped' || status === 'cancelled') return 'danger'
  return 'default'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Accepts the Student 360 response and the flatter variants used in tests. */
export function readStudent360(payload: unknown): Student360 | null {
  const body = asRecord(payload)
  const studentSource = isRecord(body.student)
    ? body.student
    : isRecord(body.user)
      ? body.user
      : body
  const student = studentSource as unknown as StudentRow
  if (typeof student.id !== 'string') return null

  const enrollmentsRaw = body.history
    ?? body.enrollments
    ?? body.enrollmentHistory
    ?? studentSource.history
    ?? studentSource.enrollments
  const transfereeRaw = studentSource.transfereeRecord
    ?? body.transferee
    ?? body.transfereeRecord
    ?? studentSource.transferee
  const financesRaw = body.finances ?? studentSource.finances
  const qrRaw = studentSource.qrCredential ?? body.qr ?? body.qrCredential ?? studentSource.qr
  const semesterRaw = body.currentSemester ?? body.semester ?? studentSource.currentSemester ?? studentSource.semester
  const currentRaw = body.enrollment ?? studentSource.enrollment

  const transferee = isRecord(transfereeRaw)
    ? {
        ...(transfereeRaw as unknown as TransfereeRecord),
        credits: Array.isArray(transfereeRaw.credits)
          ? transfereeRaw.credits as TransferredCourse[]
          : []
      }
    : null

  return {
    student,
    enrollments: Array.isArray(enrollmentsRaw) ? enrollmentsRaw as EnrollmentHistoryRow[] : [],
    currentEnrollment: isRecord(currentRaw) ? currentRaw as unknown as EnrollmentHistoryRow : null,
    transferee,
    finances: isRecord(financesRaw) ? financesRaw as FinanceSummary : null,
    qr: isRecord(qrRaw) ? qrRaw as QrSummary : null,
    semester: isRecord(semesterRaw)
      ? semesterRaw as unknown as Student360['semester']
      : null
  }
}
