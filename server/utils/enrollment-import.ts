import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { getHeader, readMultipartFormData, type H3Event } from 'h3'
import JSZip from 'jszip'
import { DeleteObjectsCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { badRequest, HttpError, readJsonBody } from './http'
import { r2Client, r2Credentials } from './r2'
import { detectAttendancePhotoMime, type AttendancePhotoMime } from './attendance-photo'
import { MAX_YEAR_LEVEL, parseEnrollmentYearLevel, parseLineStatus, parseStudentStatus, parseStudentType, type EnrollmentLineStatus, type StudentStatus, type StudentType } from './enrollment-domain'
import { formulaPayload, parseCsvRows } from './course-catalog'
import { normalizeName, normalizeStudentNo } from './students'
import { normalizeContactNumber } from './academic'
import type { ImportError, ImportRowResult, ImportPreview, ImportTable, ImportTableRow } from './course-catalog'

/**
 * Import/export support (T-0028).
 *
 * The parsers are shared with the course catalog importer so there is exactly
 * one CSV reader, one XLSX reader and one row limit. Everything that decides
 * what a row means is a pure function, which keeps the preview honest: building
 * a preview cannot write anything because the preview path has no database
 * access at all.
 */

const MAX_EMAIL_LENGTH = 254

/** The same 5 MB cap the student photo route enforces for one profile photo. */
export const MAX_STUDENT_PHOTO_BYTES = 5 * 1024 * 1024
/** A bulk photo upload is bounded so one request cannot exhaust memory/disk. */
export const MAX_BULK_PHOTO_BYTES = 50 * 1024 * 1024
export const MAX_BULK_PHOTO_FILES = 1000
/** Multipart overhead (boundaries and field headers) on top of the photo bytes. */
export const MAX_BULK_PHOTO_REQUEST_BYTES = MAX_BULK_PHOTO_BYTES + 4 * 1024 * 1024

/* ------------------------------------------------------------------ normalise */

export function normalizeImportEmail(raw: unknown): string {
  const email = (typeof raw === 'string' ? raw : '').trim().toLowerCase()
  if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badRequest('Enter a valid email address')
  }
  return email
}

export function parseImportFlag(raw: unknown): boolean {
  if (raw === true) return true
  if (raw === false || raw === undefined || raw === null) return false
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return value === 'true' || value === '1' || value === 'yes' || value === 'y'
}

/** A compact, human label for an imported row; the UI uses it in the preview. */
export function describeImportRow(row: ImportRowResult<unknown>): string {
  const data = row.data && typeof row.data === 'object' ? row.data as Record<string, unknown> : {}
  const parts: string[] = []
  for (const key of ['studentNo', 'name', 'code', 'title', 'programCode', 'courseCode', 'semesterName', 'sectionName']) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) parts.push(value.trim())
  }
  return parts.join(' · ')
}

type CaptureErrors = ImportError[]

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Invalid value'
}

function capture<T>(
  errors: CaptureErrors,
  row: number,
  field: string,
  read: () => T
): T | null {
  try {
    return read()
  } catch (error) {
    errors.push({ row, field, message: messageOf(error) })
    return null
  }
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function requireColumns(table: ImportTable, required: string[]): void {
  const missing = required.filter(column => !table.headers.includes(column))
  if (missing.length > 0) {
    throw badRequest(`The import is missing required column(s): ${missing.join(', ')}`)
  }
}

function formulaErrors(row: ImportTableRow): ImportError[] {
  const errors: ImportError[] = []
  for (const [field, value] of Object.entries(row.values)) {
    if (!formulaPayload(value)) continue
    // A phone number legitimately starts with "+"; it is data, not a formula.
    if (field === 'contactnumber' && /^\+[0-9()\s-]{6,19}$/.test(value.trim())) continue
    errors.push({ row: row.row, field, message: 'Formula cells are not allowed in an import' })
  }
  return errors
}

export function summarizeImportRows<T>(rows: ImportRowResult<T>[]): ImportPreview<T> {
  const valid = rows.filter(row => row.action !== 'invalid').length
  return {
    total: rows.length,
    valid,
    invalid: rows.length - valid,
    rows,
    errors: rows.flatMap(row => row.errors)
  }
}

/* ---------------------------------------------------------------- students */

export interface ImportCollegeOption {
  id: string
  code: string
  archived: boolean
}

export interface ImportProgramOption {
  id: string
  code: string
  collegeId: string
  yearLevels: number
  archived: boolean
}

export interface ImportSectionOption {
  id: string
  name: string
  programId: string
  yearLevel: number
  archived: boolean
}

export interface StudentImportRecord {
  id: string
  studentNo: string
  email: string
  name: string
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  status: string
  studentType: string
  contactNumber: string | null
}

export interface StudentImportContext {
  colleges: ImportCollegeOption[]
  programs: ImportProgramOption[]
  sections: ImportSectionOption[]
  students: StudentImportRecord[]
  /** Every user's email, so the preview catches an address that belongs to staff or another student. */
  emails: Array<{ id: string, email: string }>
  allowNew: boolean
}

export interface StudentImportData {
  /** Set for an update; null for a row that will be provisioned. */
  userId: string | null
  studentNo: string
  /** Null means "leave unchanged" on an update. */
  name: string | null
  /** Null means "leave unchanged" on an update; required for a new student. */
  email: string | null
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  status: StudentStatus
  studentType: StudentType
  contactNumber: string | null
  statusChanged: boolean
}

export const STUDENT_IMPORT_COLUMNS = ['studentno', 'name', 'email', 'collegecode', 'programcode', 'yearlevel', 'sectionname', 'status', 'studenttype', 'contactnumber']

/** The JSON field names the single-student create endpoint accepts, in sheet-column form. */
const STUDENT_CREATE_FIELDS = {
  studentNo: 'studentno',
  name: 'name',
  email: 'email',
  collegeCode: 'collegecode',
  programCode: 'programcode',
  yearLevel: 'yearlevel',
  sectionName: 'sectionname',
  status: 'status',
  studentType: 'studenttype',
  contactNumber: 'contactnumber'
} as const

export type StudentCreateField = keyof typeof STUDENT_CREATE_FIELDS

function createCell(value: unknown, field: StudentCreateField): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  throw badRequest(`${field} must be a text or number value`)
}

/**
 * Turn one JSON create request into the documented one-row student import
 * table. The create route reuses `validateStudentImport`, so codes, names,
 * emails, placement and status follow exactly the same rules as a CSV/XLSX
 * import; unknown fields are refused rather than silently ignored.
 */
export function buildStudentCreateTable(body: unknown): ImportTable {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('Send a JSON object with the student fields')
  }

  const record = body as Record<string, unknown>
  const allowed = new Set<string>(Object.keys(STUDENT_CREATE_FIELDS))
  const unknown = Object.keys(record).filter(field => !allowed.has(field))
  if (unknown.length > 0) throw badRequest(`Unknown field(s): ${unknown.join(', ')}`)

  const values: Record<string, string> = {}
  for (const [field, column] of Object.entries(STUDENT_CREATE_FIELDS)) {
    values[column] = createCell(record[field], field as StudentCreateField)
  }

  return {
    headers: [...STUDENT_IMPORT_COLUMNS],
    rows: [{ row: 1, values }]
  }
}

function findProgram(
  code: string,
  programs: ImportProgramOption[],
  collegeId: string | null
): { program: ImportProgramOption | null, error: string | null } {
  const matches = programs.filter(program => program.code.toUpperCase() === code.toUpperCase())
  if (matches.length === 0) return { program: null, error: `Unknown program code: ${code}` }
  const scoped = collegeId ? matches.filter(program => program.collegeId === collegeId) : matches
  if (scoped.length === 0) return { program: null, error: `That program does not belong to the selected college: ${code}` }
  if (scoped.length > 1) return { program: null, error: `Program code is used by several colleges: ${code}` }
  return { program: scoped[0]!, error: null }
}

function findSection(
  name: string,
  sections: ImportSectionOption[],
  programId: string | null,
  yearLevel: number | null
): { section: ImportSectionOption | null, error: string | null } {
  let matches = sections.filter(section => section.name.toUpperCase() === name.toUpperCase())
  if (programId) {
    const inProgram = matches.filter(section => section.programId === programId)
    if (inProgram.length > 0) matches = inProgram
  }
  if (yearLevel !== null) {
    const inYear = matches.filter(section => section.yearLevel === yearLevel)
    if (inYear.length > 0) matches = inYear
  }
  if (matches.length === 0) return { section: null, error: `Unknown section for that program and year: ${name}` }
  if (matches.length > 1) return { section: null, error: `Section name is used by several programs: ${name}` }
  return { section: matches[0]!, error: null }
}

/**
 * Validate the documented student sheet. Existing students are matched by
 * student number; creation is opt-in (`allowNew`) and needs an email because the
 * `User` row cannot exist without one. A blank cell on an update leaves the
 * existing value alone rather than clearing it by accident.
 */
export function validateStudentImport(
  table: ImportTable,
  context: StudentImportContext
): ImportPreview<StudentImportData> {
  requireColumns(table, STUDENT_IMPORT_COLUMNS)

  const collegesByCode = new Map(context.colleges.map(college => [college.code.toUpperCase(), college]))
  const programsById = new Map(context.programs.map(program => [program.id, program]))
  const byStudentNo = new Map(context.students.map(student => [student.studentNo.toUpperCase(), student]))
  const emailOwners = new Map(context.emails.map(user => [user.email.toLowerCase(), user]))

  const seenStudentNos = new Set<string>()
  const seenEmails = new Set<string>()

  const rows: ImportRowResult<StudentImportData>[] = table.rows.map((row) => {
    const errors = formulaErrors(row)

    const studentNo = capture(errors, row.row, 'studentNo', () => normalizeStudentNo(row.values.studentno))
    const existing = studentNo ? byStudentNo.get(studentNo) : undefined
    if (studentNo) {
      if (seenStudentNos.has(studentNo)) {
        errors.push({ row: row.row, field: 'studentNo', message: `Duplicate student number in this file: ${studentNo}` })
      } else {
        seenStudentNos.add(studentNo)
      }
    }

    const emailRaw = (row.values.email ?? '').trim()
    const email = emailRaw ? capture(errors, row.row, 'email', () => normalizeImportEmail(emailRaw)) : null
    if (email) {
      if (seenEmails.has(email)) {
        errors.push({ row: row.row, field: 'email', message: `Duplicate email in this file: ${email}` })
      } else {
        seenEmails.add(email)
      }
      const owner = emailOwners.get(email)
      if (owner && owner.id !== existing?.id) {
        errors.push({ row: row.row, field: 'email', message: `That email already belongs to another user: ${email}` })
      }
    }

    if (!existing) {
      if (!context.allowNew) {
        errors.push({ row: row.row, field: 'studentNo', message: 'No student has that number; enable "allow new students" to provision the row' })
      }
      if (!email) {
        errors.push({ row: row.row, field: 'email', message: 'A new student needs an email address' })
      }
    }

    const nameRaw = (row.values.name ?? '').trim()
    if (!nameRaw && !existing) {
      errors.push({ row: row.row, field: 'name', message: 'name is required for a new student' })
    }
    const name = nameRaw ? capture(errors, row.row, 'name', () => normalizeName(nameRaw)) : null

    let collegeId = existing?.collegeId ?? null
    const collegeCode = (row.values.collegecode ?? '').trim()
    if (collegeCode) {
      const college = collegesByCode.get(collegeCode.toUpperCase())
      if (!college) {
        errors.push({ row: row.row, field: 'collegeCode', message: `Unknown college code: ${collegeCode}` })
      } else if (college.archived) {
        errors.push({ row: row.row, field: 'collegeCode', message: `That college is archived: ${collegeCode}` })
      } else {
        collegeId = college.id
      }
    }

    let programId = existing?.programId ?? null
    let program = programId ? programsById.get(programId) ?? null : null
    const programCodeRaw = (row.values.programcode ?? '').trim()
    if (programCodeRaw) {
      const found = findProgram(programCodeRaw, context.programs, collegeId)
      if (found.error) {
        errors.push({ row: row.row, field: 'programCode', message: found.error })
      } else if (found.program) {
        program = found.program
        programId = program.id
        if (program.archived) {
          errors.push({ row: row.row, field: 'programCode', message: `That program is archived: ${programCodeRaw}` })
        }
        if (!collegeId) collegeId = program.collegeId
        if (collegeId && program.collegeId !== collegeId) {
          errors.push({ row: row.row, field: 'programCode', message: 'That program does not belong to the selected college' })
        }
      }
    } else if (program && collegeId && program.collegeId !== collegeId) {
      errors.push({ row: row.row, field: 'collegeCode', message: 'The existing program does not belong to the selected college; include a program code' })
    }

    const yearLevelRaw = (row.values.yearlevel ?? '').trim()
    const yearMax = program?.yearLevels ?? MAX_YEAR_LEVEL
    const yearLevel = yearLevelRaw
      ? capture(errors, row.row, 'yearLevel', () => parseEnrollmentYearLevel(yearLevelRaw, yearMax))
      : existing?.yearLevel ?? null

    let sectionId = existing?.sectionId ?? null
    const sectionNameRaw = (row.values.sectionname ?? '').trim()
    if (sectionNameRaw) {
      const found = findSection(sectionNameRaw, context.sections, programId, yearLevel)
      if (found.error) {
        errors.push({ row: row.row, field: 'sectionName', message: found.error })
      } else if (found.section) {
        if (found.section.archived) {
          errors.push({ row: row.row, field: 'sectionName', message: `That section is archived: ${sectionNameRaw}` })
        }
        sectionId = found.section.id
        if (!programId) {
          programId = found.section.programId
          program = programsById.get(programId) ?? null
          if (program && !collegeId) collegeId = program.collegeId
        }
      }
    } else if (sectionId && (
      programId !== (existing?.programId ?? null) || yearLevel !== (existing?.yearLevel ?? null)
    )) {
      // A changed program/year can invalidate the old block section; drop it
      // instead of silently writing an inconsistent placement.
      sectionId = null
    }

    const status = (row.values.status ?? '').trim()
      ? capture(errors, row.row, 'status', () => parseStudentStatus(row.values.status))
      : (existing?.status as StudentStatus | undefined) ?? 'active'
    const studentType = (row.values.studenttype ?? '').trim()
      ? capture(errors, row.row, 'studentType', () => parseStudentType(row.values.studenttype))
      : (existing?.studentType as StudentType | undefined) ?? 'regular'
    const contactRaw = (row.values.contactnumber ?? '').trim()
    const contactNumber = contactRaw
      ? capture(errors, row.row, 'contactNumber', () => normalizeContactNumber(contactRaw))
      : existing?.contactNumber ?? null

    const resolvedYearLevel = yearLevel === null && sectionId
      ? context.sections.find(section => section.id === sectionId)?.yearLevel ?? null
      : yearLevel
    if (yearLevel !== null && sectionId) {
      const section = context.sections.find(entry => entry.id === sectionId)
      if (section && section.yearLevel !== yearLevel) {
        errors.push({ row: row.row, field: 'sectionName', message: `That section is for year ${section.yearLevel}, not year ${yearLevel}` })
      }
    }

    let action: 'create' | 'update' | 'invalid' = 'invalid'
    let data: StudentImportData | null = null
    if (errors.length === 0 && studentNo !== null && status !== null && studentType !== null) {
      data = {
        userId: existing?.id ?? null,
        studentNo,
        name,
        email,
        collegeId,
        programId,
        yearLevel: resolvedYearLevel,
        sectionId,
        status,
        studentType,
        contactNumber,
        statusChanged: !existing || existing.status !== status
      }
      action = existing ? 'update' : 'create'
    }

    return { row: row.row, action, data, errors }
  })

  return summarizeImportRows(rows)
}

/* --------------------------------------------------------------- enrollments */

export interface EnrollmentStudentOption {
  id: string
  studentNo: string
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  studentType: string
}

export interface EnrollmentSemesterOption {
  id: string
  name: string
}

export interface EnrollmentCourseOption {
  id: string
  code: string
  units: number
  archived: boolean
}

export interface EnrollmentOfferingOption {
  id: string
  semesterId: string
  courseId: string
  sectionId: string | null
  /** open | closed | cancelled — a cancelled class is never matched. */
  status: string
}

export interface EnrollmentRecordOption {
  id: string
  userId: string
  semesterId: string
  status: string
}

export interface EnrollmentLineOption {
  enrollmentId: string
  offeringId: string
  courseId: string
  status: string
}

export interface EnrollmentImportContext {
  students: EnrollmentStudentOption[]
  semesters: EnrollmentSemesterOption[]
  courses: EnrollmentCourseOption[]
  sections: ImportSectionOption[]
  offerings: EnrollmentOfferingOption[]
  enrollments: EnrollmentRecordOption[]
  lines: EnrollmentLineOption[]
}

export interface EnrollmentImportData {
  userId: string
  studentNo: string
  enrollmentId: string | null
  enrollmentStatus: string | null
  semesterId: string
  semesterName: string
  offeringId: string
  courseId: string
  courseCode: string
  sectionName: string | null
  lineStatus: EnrollmentLineStatus
  units: number
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  isIrregular: boolean
}

const ENROLLMENT_IMPORT_COLUMNS = ['studentno', 'semestername', 'coursecode', 'sectionname', 'status']

function normalizedName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Validate the documented enrollment sheet. A row is valid only when the
 * student, semester, course and (when several blocks offer the subject) the
 * matching offering can all be resolved. Nothing here writes; the route applies
 * the returned plan in batches.
 */
export function validateEnrollmentImport(
  table: ImportTable,
  context: EnrollmentImportContext
): ImportPreview<EnrollmentImportData> {
  requireColumns(table, ENROLLMENT_IMPORT_COLUMNS)

  const studentsByNo = new Map(context.students.map(student => [student.studentNo.toUpperCase(), student]))
  const semestersByName = new Map<string, EnrollmentSemesterOption[]>()
  for (const semester of context.semesters) {
    const key = normalizedName(semester.name)
    const list = semestersByName.get(key) ?? []
    list.push(semester)
    semestersByName.set(key, list)
  }
  const coursesByCode = new Map(context.courses.map(course => [course.code.toUpperCase(), course]))
  const enrollmentByKey = new Map(context.enrollments.map(entry => [`${entry.userId}|${entry.semesterId}`, entry]))
  const lineByKey = new Map(context.lines.map(line => [`${line.enrollmentId}|${line.offeringId}`, line]))
  const seenRows = new Set<string>()

  const rows: ImportRowResult<EnrollmentImportData>[] = table.rows.map((row) => {
    const errors = formulaErrors(row)

    const studentNo = capture(errors, row.row, 'studentNo', () => normalizeStudentNo(row.values.studentno))
    const student = studentNo ? studentsByNo.get(studentNo) : undefined
    if (studentNo && !student) {
      errors.push({ row: row.row, field: 'studentNo', message: `Unknown student number: ${studentNo}` })
    }

    const semesterNameRaw = (row.values.semestername ?? '').trim()
    let semester: EnrollmentSemesterOption | null = null
    if (!semesterNameRaw) {
      errors.push({ row: row.row, field: 'semesterName', message: 'semesterName is required' })
    } else {
      const matches = semestersByName.get(normalizedName(semesterNameRaw)) ?? []
      if (matches.length === 0) {
        errors.push({ row: row.row, field: 'semesterName', message: `Unknown semester: ${semesterNameRaw}` })
      } else if (matches.length > 1) {
        errors.push({ row: row.row, field: 'semesterName', message: `Several semesters share that name: ${semesterNameRaw}` })
      } else {
        semester = matches[0]!
      }
    }

    const courseCodeRaw = (row.values.coursecode ?? '').trim()
    const courseCode = courseCodeRaw ? courseCodeRaw.toUpperCase() : ''
    const course = courseCode ? coursesByCode.get(courseCode) : undefined
    if (!courseCode) {
      errors.push({ row: row.row, field: 'courseCode', message: 'courseCode is required' })
    } else if (!course) {
      errors.push({ row: row.row, field: 'courseCode', message: `Unknown course code: ${courseCodeRaw}` })
    } else if (course.archived) {
      errors.push({ row: row.row, field: 'courseCode', message: `That course is archived: ${courseCodeRaw}` })
    }

    let sectionName: string | null = (row.values.sectionname ?? '').trim() || null
    let offering: EnrollmentOfferingOption | null = null
    if (student && semester && course && !errors.length) {
      let candidates = context.offerings.filter(entry =>
        entry.semesterId === semester!.id
        && entry.courseId === course!.id
        && entry.status !== 'cancelled')

      if (sectionName) {
        let sections = context.sections.filter(entry => entry.name.toUpperCase() === sectionName!.toUpperCase())
        if (student.programId) {
          const inProgram = sections.filter(entry => entry.programId === student.programId)
          if (inProgram.length > 0) sections = inProgram
        }
        if (student.yearLevel !== null) {
          const inYear = sections.filter(entry => entry.yearLevel === student.yearLevel)
          if (inYear.length > 0) sections = inYear
        }
        if (sections.length === 0) {
          errors.push({ row: row.row, field: 'sectionName', message: `Unknown section for that student: ${sectionName}` })
        } else if (sections.length > 1) {
          errors.push({ row: row.row, field: 'sectionName', message: `Section name is used by several programs: ${sectionName}` })
        } else {
          const section = sections[0]!
          sectionName = section.name
          candidates = candidates.filter(entry => entry.sectionId === section.id)
          if (candidates.length === 0) {
            errors.push({ row: row.row, field: 'sectionName', message: `No offering for ${courseCodeRaw} in that section this semester` })
          }
        }
      } else if (student.sectionId) {
        const inSection = candidates.filter(entry => entry.sectionId === student.sectionId)
        if (inSection.length > 0) candidates = inSection
      }

      if (candidates.length === 0 && errors.length === 0) {
        errors.push({ row: row.row, field: 'courseCode', message: `No offering for ${courseCodeRaw} in that semester` })
      } else if (candidates.length > 1) {
        errors.push({ row: row.row, field: 'sectionName', message: `${courseCodeRaw} is offered in several sections; add sectionName` })
      } else {
        offering = candidates[0]!
      }
    }

    const statusRaw = (row.values.status ?? '').trim()
    const lineStatus = statusRaw
      ? capture(errors, row.row, 'status', () => parseLineStatus(statusRaw))
      : 'enrolled'

    let enrollment: EnrollmentRecordOption | null = null
    let line: EnrollmentLineOption | null = null
    if (student && semester) {
      enrollment = enrollmentByKey.get(`${student.id}|${semester.id}`) ?? null
      if (enrollment && enrollment.status !== 'draft' && enrollment.status !== 'enrolled') {
        errors.push({ row: row.row, field: 'studentNo', message: `That student's ${semester.name} enrollment is ${enrollment.status}; only a draft or enrolled term can take lines` })
      }
      if (enrollment && offering) {
        line = lineByKey.get(`${enrollment.id}|${offering.id}`) ?? null
        const duplicateCourse = context.lines.find(entry =>
          entry.enrollmentId === enrollment!.id
          && entry.courseId === offering!.courseId
          && entry.offeringId !== offering!.id
          && entry.status !== 'dropped')
        if (duplicateCourse) {
          errors.push({ row: row.row, field: 'courseCode', message: `The student already has a ${courseCodeRaw} line in this term` })
        }
      }
    }

    const rowKey = student && semester && offering ? `${student.id}|${semester.id}|${offering.id}` : null
    if (rowKey) {
      if (seenRows.has(rowKey)) {
        errors.push({ row: row.row, field: 'courseCode', message: 'Duplicate student/course/section row in this file' })
      } else {
        seenRows.add(rowKey)
      }
    }

    let action: 'create' | 'update' | 'invalid' = 'invalid'
    let data: EnrollmentImportData | null = null
    if (
      errors.length === 0
      && student && semester && offering && course
      && lineStatus !== null
    ) {
      data = {
        userId: student.id,
        studentNo: student.studentNo,
        enrollmentId: enrollment?.id ?? null,
        enrollmentStatus: enrollment?.status ?? null,
        semesterId: semester.id,
        semesterName: semester.name,
        offeringId: offering.id,
        courseId: course.id,
        courseCode: course.code,
        sectionName,
        lineStatus,
        units: course.units,
        collegeId: student.collegeId,
        programId: student.programId,
        yearLevel: student.yearLevel,
        sectionId: student.sectionId,
        isIrregular: student.studentType !== 'regular'
      }
      action = line ? 'update' : 'create'
    }

    return { row: row.row, action, data, errors }
  })

  return summarizeImportRows(rows)
}

/* -------------------------------------------------------------------- export */

export type EnrollmentExportKind = 'students' | 'courses' | 'curriculum' | 'enrollments'
export type EnrollmentExportFormat = 'csv' | 'xlsx'

export const ENROLLMENT_EXPORT_KINDS: readonly EnrollmentExportKind[] = ['students', 'courses', 'curriculum', 'enrollments']

export const EXPORT_COLUMNS: Record<EnrollmentExportKind, readonly string[]> = {
  students: ['studentNo', 'name', 'email', 'status', 'studentType', 'collegeCode', 'programCode', 'yearLevel', 'sectionName', 'contactNumber', 'active', 'createdAt'],
  courses: ['code', 'title', 'units', 'collegeCode', 'description', 'archived'],
  curriculum: ['programCode', 'collegeCode', 'yearLevel', 'term', 'courseCode', 'courseTitle', 'required'],
  enrollments: ['studentNo', 'studentName', 'semesterName', 'enrollmentStatus', 'courseCode', 'courseTitle', 'sectionName', 'lineStatus', 'units', 'totalUnits']
}

export function parseExportKind(raw: unknown): EnrollmentExportKind {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if ((ENROLLMENT_EXPORT_KINDS as readonly string[]).includes(value)) return value as EnrollmentExportKind
  throw badRequest(`kind must be one of: ${ENROLLMENT_EXPORT_KINDS.join(', ')}`)
}

export function parseExportFormat(raw: unknown): EnrollmentExportFormat {
  if (raw === undefined || raw === null || raw === '') return 'csv'
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (value === 'csv' || value === 'xlsx') return value
  throw badRequest('format must be csv or xlsx')
}

/**
 * Neutralise spreadsheet formula injection. A cell that starts with `=`, `+`,
 * `-`, `@`, tab or CR gets a leading apostrophe so Excel and Sheets treat it as
 * text. Applied to every CSV and XLSX cell the export writes.
 */
export function safeExportCell(value: unknown): string {
  const text = value === undefined || value === null
    ? ''
    : value instanceof Date
      ? value.toISOString()
      : String(value)
  // A formula can hide behind leading whitespace, tabs or a newline; prefix any
  // such cell so Excel/LibreOffice treats it as text, not a formula.
  return /^\s*[=+\-@]/.test(text) ? `'${text}` : text
}

export function csvExportField(value: unknown): string {
  const text = safeExportCell(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function buildCsvDocument(headers: readonly string[], rows: Iterable<readonly unknown[]>): string {
  const lines = [headers.map(csvExportField).join(',')]
  for (const row of rows) lines.push(row.map(csvExportField).join(','))
  // BOM so Excel opens UTF-8 names (e.g. "Aquiño") correctly.
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

export function exportFileName(kind: EnrollmentExportKind, format: EnrollmentExportFormat, now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 10)
  return `enrollment-${kind}-${stamp}.${format}`
}

/* ---------------------------------------------------------------- photos */

export const STUDENT_PHOTO_PREFIX = 'student-photos/'

const PHOTO_EXTENSION_MIME: Record<string, AttendancePhotoMime> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
}

const PHOTO_MIME_EXTENSION: Record<AttendancePhotoMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
}

export function photoExtensionOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  const match = /\.([A-Za-z0-9]+)$/.exec(base)
  return match ? match[1]!.toLowerCase() : ''
}

/** The student number is the file name without its extension and directory. */
export function photoStudentNo(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[A-Za-z0-9]+$/, '')
  return normalizeStudentNo(stem)
}

export interface PhotoEntryInput {
  fileName: string
  bytes: Uint8Array
  /** A JSON mapping can name the student explicitly; a ZIP uses the file name. */
  studentNo?: string | null
}

export interface PhotoStudentRef {
  id: string
  studentNo: string
  name: string
}

export interface PhotoImportData {
  userId: string
  studentNo: string
  fileName: string
  mime: AttendancePhotoMime
  size: number
}

export interface PhotoImportRow extends ImportRowResult<PhotoImportData> {
  fileName: string
  studentNo: string | null
}

export interface PhotoImportPreview {
  total: number
  valid: number
  invalid: number
  rows: PhotoImportRow[]
  errors: ImportError[]
}

/**
 * Validate photo files before anything touches storage. Unknown students,
 * duplicate student numbers, bad magic bytes and anything over 5 MB are reported
 * per file.
 */
export function validatePhotoEntries(
  entries: PhotoEntryInput[],
  students: PhotoStudentRef[],
  options: { studentNoByFileName?: Record<string, string> } = {}
): PhotoImportPreview {
  const byNo = new Map(students.map(student => [student.studentNo.toUpperCase(), student]))
  const mappedNames = new Map(
    Object.entries(options.studentNoByFileName ?? {}).map(([fileName, studentNo]) => [fileName.toLowerCase(), studentNo])
  )
  const seen = new Set<string>()

  const rows: PhotoImportRow[] = entries.map((entry, index) => {
    const row = index + 1
    const errors: ImportError[] = []
    const hint = entry.studentNo?.trim()
      || mappedNames.get(entry.fileName.toLowerCase())
      || null

    const studentNo: string | null = hint
      ? capture(errors, row, 'studentNo', () => normalizeStudentNo(hint))
      : capture(errors, row, 'fileName', () => photoStudentNo(entry.fileName))

    const student = studentNo ? byNo.get(studentNo) : undefined
    if (studentNo && !student) {
      errors.push({ row, field: 'studentNo', message: `Unknown student number: ${studentNo}` })
    }
    if (studentNo) {
      if (seen.has(studentNo)) {
        errors.push({ row, field: 'studentNo', message: `This student appears twice in the upload: ${studentNo}` })
      } else {
        seen.add(studentNo)
      }
    }

    if (entry.bytes.length === 0) {
      errors.push({ row, field: 'file', message: 'That file is empty' })
    } else if (entry.bytes.length > MAX_STUDENT_PHOTO_BYTES) {
      errors.push({ row, field: 'file', message: 'Each photo is limited to 5 MB' })
    }

    const mime = detectAttendancePhotoMime(entry.bytes)
    if (!mime) {
      errors.push({ row, field: 'file', message: 'Only JPEG, PNG or WebP photos are accepted' })
    } else {
      const extension = photoExtensionOf(entry.fileName)
      const expected = PHOTO_EXTENSION_MIME[extension]
      if (expected && expected !== mime) {
        errors.push({ row, field: 'file', message: 'The file extension does not match the image type' })
      }
    }

    const valid = !!student && !!mime && errors.length === 0
    const data: PhotoImportData | null = valid && student && mime
      ? { userId: student.id, studentNo: studentNo!, fileName: entry.fileName, mime, size: entry.bytes.length }
      : null

    return {
      row,
      fileName: entry.fileName,
      studentNo,
      action: valid ? 'create' : 'invalid',
      data,
      errors
    }
  })

  const valid = rows.filter(row => row.action !== 'invalid').length
  return {
    total: rows.length,
    valid,
    invalid: rows.length - valid,
    rows,
    errors: rows.flatMap(row => row.errors)
  }
}

function parsePhotoMapping(text: string): Record<string, string> {
  const matrix = parseCsvRows(text)
  if (matrix.length === 0) throw badRequest('The mapping.csv in the ZIP is empty')
  const headers = (matrix[0] ?? []).map(value => normalizeHeader(value))
  const studentIndex = headers.indexOf('studentno')
  const fileIndex = headers.indexOf('filename')
  if (studentIndex === -1 || fileIndex === -1) {
    throw badRequest('mapping.csv needs studentNo and fileName columns')
  }
  const mapping: Record<string, string> = {}
  for (const row of matrix.slice(1)) {
    const studentNo = (row[studentIndex] ?? '').trim()
    const fileName = (row[fileIndex] ?? '').trim()
    if (!studentNo || !fileName) continue
    mapping[fileName.toLowerCase()] = studentNo
  }
  return mapping
}

/** First worksheet of a ZIP as photo candidates (mapping.csv is understood). */
export async function readPhotoZip(bytes: Uint8Array): Promise<PhotoEntryInput[]> {
  let archive: JSZip
  try {
    archive = await JSZip.loadAsync(bytes)
  } catch {
    throw badRequest('That file is not a readable ZIP archive')
  }

  const names = Object.keys(archive.files)
    .filter(name => !archive.files[name]!.dir)
    .filter(name => !name.startsWith('__MACOSX/'))
    .filter(name => !(name.split(/[\\/]/).pop() ?? '').startsWith('.'))
    .sort()

  const mappingEntry = names.find(name => (name.split(/[\\/]/).pop() ?? '').toLowerCase() === 'mapping.csv')
  let mapping: Record<string, string> = {}
  if (mappingEntry) {
    mapping = parsePhotoMapping(await archive.files[mappingEntry]!.async('string'))
  }

  const entries: PhotoEntryInput[] = []
  for (const name of names) {
    if (name === mappingEntry) continue
    const fileName = name.split(/[\\/]/).pop() ?? ''
    if (!fileName || fileName.toLowerCase() === 'mapping.csv') continue
    if (entries.length >= MAX_BULK_PHOTO_FILES) {
      throw new HttpError(413, `A photo upload is limited to ${MAX_BULK_PHOTO_FILES} files`)
    }
    const data = await archive.files[name]!.async('uint8array')
    entries.push({
      fileName,
      bytes: data,
      studentNo: mapping[fileName.toLowerCase()] ?? null
    })
  }
  if (entries.length === 0) throw badRequest('The ZIP contains no photo files')
  return entries
}

function decodeBase64(value: unknown, label: string): Uint8Array {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${label} needs base64 content`)
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0) throw badRequest(`${label} is empty`)
  return new Uint8Array(bytes)
}

export interface PhotoUpload {
  fileName: string
  mode: unknown
  entries: PhotoEntryInput[]
}

function photoEntriesFromJson(body: Record<string, unknown>): PhotoEntryInput[] {
  const entries: PhotoEntryInput[] = []
  let total = 0

  const reserve = (bytes: Uint8Array) => {
    total += bytes.length
    if (total > MAX_BULK_PHOTO_BYTES) {
      throw new HttpError(413, 'A bulk photo upload is limited to 50 MB')
    }
  }

  if (Array.isArray(body.files)) {
    if (body.files.length > MAX_BULK_PHOTO_FILES) {
      throw new HttpError(413, `A photo upload is limited to ${MAX_BULK_PHOTO_FILES} files`)
    }
    body.files.forEach((item, index) => {
      const record = (item ?? {}) as Record<string, unknown>
      const studentNo = typeof record.studentNo === 'string' ? record.studentNo.trim() : ''
      const fileName = typeof record.fileName === 'string' && record.fileName.trim()
        ? record.fileName.trim()
        : `${studentNo || `photo-${index + 1}`}.jpg`
      const bytes = decodeBase64(record.contentBase64, `files[${index}]`)
      reserve(bytes)
      entries.push({ fileName, bytes, studentNo: studentNo || null })
    })
  } else if (body.mapping && typeof body.mapping === 'object' && !Array.isArray(body.mapping)) {
    const mapping = body.mapping as Record<string, unknown>
    const keys = Object.keys(mapping)
    if (keys.length > MAX_BULK_PHOTO_FILES) {
      throw new HttpError(413, `A photo upload is limited to ${MAX_BULK_PHOTO_FILES} files`)
    }
    for (const studentNo of keys) {
      const bytes = decodeBase64(mapping[studentNo], `mapping.${studentNo}`)
      reserve(bytes)
      entries.push({ fileName: `${studentNo}.jpg`, bytes, studentNo })
    }
  }

  if (entries.length === 0) {
    throw badRequest('Send a .zip file or JSON { files: [{ studentNo, contentBase64 }] }')
  }
  return entries
}

/**
 * Read a bulk photo upload: multipart `file` (.zip) or JSON
 * `{ files: [{ studentNo, fileName?, contentBase64 }] }` / `{ mapping }`.
 */
export async function readPhotoImportUpload(event: H3Event): Promise<PhotoUpload> {
  const declaredLength = Number(getHeader(event, 'content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BULK_PHOTO_REQUEST_BYTES) {
    throw new HttpError(413, 'A bulk photo upload is limited to 50 MB')
  }

  const contentType = getHeader(event, 'content-type') ?? ''
  if (contentType.startsWith('multipart/form-data')) {
    let parts
    try {
      parts = await readMultipartFormData(event)
    } catch {
      throw badRequest('Send the photo upload as multipart form data')
    }
    if (!parts) throw badRequest('Send the photo upload as multipart form data')
    const file = parts.find(part => part.name === 'file' && !!part.filename)
      ?? parts.find(part => !!part.filename)
    if (!file?.data?.length) throw badRequest('Attach a .zip of photos')
    if (file.data.length > MAX_BULK_PHOTO_BYTES) {
      throw new HttpError(413, 'A bulk photo upload is limited to 50 MB')
    }
    const fileName = file.filename ?? 'photos.zip'
    if (!fileName.toLowerCase().endsWith('.zip')) throw badRequest('Attach a .zip of photos')
    const modePart = parts.find(part => part.name === 'mode' && !part.filename)
    return {
      fileName,
      mode: modePart?.data.toString('utf8').trim(),
      entries: await readPhotoZip(new Uint8Array(file.data))
    }
  }

  const body = await readJsonBody<Record<string, unknown>>(event) ?? {}
  return { fileName: 'mapping.json', mode: body.mode, entries: photoEntriesFromJson(body) }
}

/* ------------------------------------------------------------- photo storage */

export interface StudentPhotoStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  delete(keys: string[]): Promise<void>
}

type StudentPhotoBackend = 'r2' | 'filesystem'

function storageBackend(env: NodeJS.ProcessEnv): StudentPhotoBackend | null {
  const explicit = env.STUDENT_PHOTO_STORAGE?.trim()
  if (explicit === 'r2' || explicit === 'filesystem') return explicit
  if (explicit) return null
  if (env.STUDENT_PHOTO_BUCKET?.trim()) return 'r2'
  if (env.NODE_ENV === 'production' && env.ATTENDANCE_PHOTO_BUCKET?.trim()) return 'r2'
  return env.NODE_ENV === 'production' ? null : 'filesystem'
}

function bucketName(env: NodeJS.ProcessEnv): string | null {
  const dedicated = env.STUDENT_PHOTO_BUCKET?.trim()
  if (dedicated) return dedicated
  const fallback = env.ATTENDANCE_PHOTO_BUCKET?.trim()
  if (!fallback) return null
  // An identity photo must never be reachable through the public event bucket.
  return fallback === env.R2_BUCKET_NAME?.trim() ? null : fallback
}

/** Why bulk photo storage cannot be used, or `null` when it can. */
export function studentPhotoStorageProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const backend = storageBackend(env)
  if (backend === null) {
    return env.STUDENT_PHOTO_STORAGE?.trim()
      ? `Unknown STUDENT_PHOTO_STORAGE value: ${env.STUDENT_PHOTO_STORAGE.trim()}`
      : 'Student photo storage is not configured'
  }
  if (backend === 'filesystem') return null
  if (!bucketName(env)) {
    return env.STUDENT_PHOTO_BUCKET?.trim()
      ? 'STUDENT_PHOTO_BUCKET must not be the public event-photo bucket'
      : 'STUDENT_PHOTO_BUCKET (or a private ATTENDANCE_PHOTO_BUCKET fallback) is not configured'
  }
  if (!r2Credentials()) return 'R2 credentials are not configured'
  return null
}

function filesystemStore(env: NodeJS.ProcessEnv): StudentPhotoStore {
  const root = resolve(env.STUDENT_PHOTO_STORAGE_DIR?.trim() || '.local/student-photos')
  const pathOf = (key: string) => {
    const target = resolve(root, key)
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error('Refusing to access a photo outside the student-photo store')
    }
    return target
  }
  return {
    async put(key, bytes) {
      const target = pathOf(key)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, bytes)
    },
    async delete(keys) {
      for (const key of keys) await rm(pathOf(key), { force: true })
    }
  }
}

function r2Store(bucket: string): StudentPhotoStore | null {
  const config = r2Credentials()
  if (!config) return null
  const client = r2Client(config)
  return {
    async put(key, bytes, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }))
    },
    async delete(keys) {
      if (keys.length === 0) return
      await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: keys.map(Key => ({ Key })) }
      }))
    }
  }
}

/** The same private store the single-photo route reads: student-photos/ under the student env. */
export function studentPhotoStore(env: NodeJS.ProcessEnv = process.env): StudentPhotoStore | null {
  const backend = storageBackend(env)
  if (backend === 'filesystem') return filesystemStore(env)
  if (backend === 'r2' && !studentPhotoStorageProblem(env)) return r2Store(bucketName(env)!)
  return null
}

export function studentPhotoStorageKey(
  userId: string,
  photoId: string,
  mime: AttendancePhotoMime
): string {
  return `${STUDENT_PHOTO_PREFIX}${userId}/${photoId}.${PHOTO_MIME_EXTENSION[mime]}`
}

export function newPhotoId(): string {
  return randomUUID()
}
