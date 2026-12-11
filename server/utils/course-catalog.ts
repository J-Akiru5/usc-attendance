import type { H3Event } from 'h3'
import { getHeader, readMultipartFormData } from 'h3'
import ExcelJS from 'exceljs'
import { badRequest, HttpError, readJsonBody } from './http'
import {
  MAX_YEAR_LEVEL,
  normalizeCourseCode,
  normalizeCourseTitle,
  parseEnrollmentYearLevel,
  parseTerm,
  parseUnits,
  type Term
} from './enrollment-domain'

/**
 * Course catalog, curriculum and prerequisite rules (T-0017), plus the small
 * CSV/XLSX importer those routes share.
 *
 * The validation functions are pure: they take plain records and return a plan
 * the route can apply. That keeps the import preview honest (building a preview
 * cannot write anything) and lets the unit tests cover the rules without a
 * database.
 */

export const IMPORT_MAX_BYTES = 10 * 1024 * 1024
export const IMPORT_MAX_REQUEST_BYTES = 16 * 1024 * 1024
export const IMPORT_MAX_ROWS = 10_000
export const IMPORT_BATCH_SIZE = 500
export const MAX_COURSE_UNITS = 24
export const MAX_COURSE_DESCRIPTION = 2000

export interface CourseRecordLike {
  id: string
  code: string
  title: string
  units: number
  collegeId: string | null
  archived: boolean
}

export interface CollegeOption {
  id: string
  code: string
  archived: boolean
}

export interface ProgramOption {
  id: string
  code: string
  collegeId: string
  yearLevels: number
  archived: boolean
}

export interface CurriculumRecordLike {
  id: string
  programId: string
  courseId: string
  yearLevel: number
  term: string
  required: boolean
}

export interface CourseWrite {
  code: string
  title: string
  description: string | null
  units: number
  collegeId: string | null
}

export interface CoursePatch {
  code?: string
  title?: string
  description?: string | null
  units?: number
  collegeId?: string | null
  archived?: boolean
}

export interface CurriculumInput {
  programId: string
  courseId: string
  yearLevel: number
  term: Term
  required: boolean
}

// ---------------------------------------------------------------------------
// Course rules
// ---------------------------------------------------------------------------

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

export function normalizeCourseDescription(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') throw badRequest('Description must be text')
  const value = raw.replace(/\s+/g, ' ').trim()
  if (!value) return null
  if (value.length > MAX_COURSE_DESCRIPTION) {
    throw badRequest(`Description must be up to ${MAX_COURSE_DESCRIPTION} characters`)
  }
  return value
}

export function parseCourseInput(raw: Record<string, unknown>): CourseWrite {
  const units = raw.units === undefined || raw.units === null || raw.units === ''
    ? 3
    : parseUnits(raw.units, MAX_COURSE_UNITS)
  return {
    code: normalizeCourseCode(raw.code),
    title: normalizeCourseTitle(raw.title),
    description: normalizeCourseDescription(raw.description),
    units,
    collegeId: optionalId(raw.collegeId, 'collegeId')
  }
}

export function parseCoursePatch(raw: Record<string, unknown>): CoursePatch {
  const patch: CoursePatch = {}
  if ('code' in raw) patch.code = normalizeCourseCode(raw.code)
  if ('title' in raw) patch.title = normalizeCourseTitle(raw.title)
  if ('description' in raw) patch.description = normalizeCourseDescription(raw.description)
  if ('units' in raw) patch.units = parseUnits(raw.units, MAX_COURSE_UNITS)
  if ('collegeId' in raw) patch.collegeId = optionalId(raw.collegeId, 'collegeId')
  if ('archived' in raw) {
    if (typeof raw.archived !== 'boolean') throw badRequest('archived must be true or false')
    patch.archived = raw.archived
  }
  if (Object.keys(patch).length === 0) throw badRequest('Nothing to change')
  return patch
}

/** Course codes are unique across the campus (D-ENR-02). */
export function assertCourseCodeAvailable(code: string, existingCodes: Iterable<string>): void {
  const wanted = code.trim().toUpperCase()
  for (const existing of existingCodes) {
    if (existing.trim().toUpperCase() === wanted) {
      throw new HttpError(409, 'A course with that code already exists')
    }
  }
}

export interface CourseReferenceCounts {
  curriculum: number
  offerings: number
  prerequisites: number
  requiredBy: number
  transferred: number
  events: number
}

/**
 * A course may be archived while anything references it, but a hard delete is
 * only allowed when nothing does (AC5). The message names the first blocker so
 * the admin knows what to clean up first.
 */
export function courseDeleteProblem(counts: CourseReferenceCounts): string | null {
  if (counts.offerings > 0) return 'This course is offered in at least one semester - archive it instead'
  if (counts.curriculum > 0) return 'This course is in at least one curriculum - archive it instead'
  if (counts.prerequisites > 0) return 'This course depends on a prerequisite - remove that link first'
  if (counts.requiredBy > 0) return 'This course is a prerequisite of another course - remove that link first'
  if (counts.transferred > 0) return 'A transferee credit references this course - archive it instead'
  if (counts.events > 0) return 'An event audience references this course - archive it instead'
  return null
}

export function canHardDeleteCourse(counts: CourseReferenceCounts): boolean {
  return courseDeleteProblem(counts) === null
}

// ---------------------------------------------------------------------------
// Curriculum and prerequisite rules
// ---------------------------------------------------------------------------

export interface CurriculumReferences {
  program: ProgramOption | null
  course: CourseRecordLike | null
}

export function assertCurriculumReferences(
  refs: CurriculumReferences
): asserts refs is { program: ProgramOption, course: CourseRecordLike } {
  if (!refs.program) throw new HttpError(404, 'Program not found')
  if (refs.program.archived) throw badRequest('That program is archived')
  if (!refs.course) throw new HttpError(404, 'Course not found')
  if (refs.course.archived) throw badRequest('That course is archived')
}

export function parseCurriculumInput(raw: Record<string, unknown>, program?: ProgramOption | null): CurriculumInput {
  const programId = requiredId(raw.programId, 'programId')
  const courseId = requiredId(raw.courseId, 'courseId')
  const yearLevel = parseEnrollmentYearLevel(raw.yearLevel, program?.yearLevels ?? MAX_YEAR_LEVEL)
  const term = parseTerm(raw.term)
  return { programId, courseId, yearLevel, term, required: parseRequiredFlag(raw.required, true) }
}

export interface CurriculumPatch {
  courseId?: string
  yearLevel?: number
  term?: Term
  required?: boolean
}

export function parseCurriculumPatch(raw: Record<string, unknown>, program: ProgramOption): CurriculumPatch {
  const patch: CurriculumPatch = {}
  if ('courseId' in raw) patch.courseId = requiredId(raw.courseId, 'courseId')
  if ('yearLevel' in raw) patch.yearLevel = parseEnrollmentYearLevel(raw.yearLevel, program.yearLevels)
  if ('term' in raw) patch.term = parseTerm(raw.term)
  if ('required' in raw) patch.required = parseRequiredFlag(raw.required, true)
  if (Object.keys(patch).length === 0) throw badRequest('Nothing to change')
  return patch
}

export function curriculumKey(input: {
  programId: string
  courseId: string
  yearLevel: number
  term: string
}): string {
  return `${input.programId}|${input.courseId}|${input.yearLevel}|${input.term}`
}

/**
 * A course can appear in many programs and in several years of the same program
 * (AC2); only the exact program + course + year + term combination is unique
 * (AC3). The database has the same unique constraint.
 */
export function assertCurriculumAvailable(input: CurriculumInput, existing: CurriculumRecordLike[]): void {
  const wanted = curriculumKey(input)
  if (existing.some(entry => curriculumKey(entry) === wanted)) {
    throw new HttpError(409, 'That course is already in this program for that year and term')
  }
}

export function assertPrerequisiteEdge(
  courseId: string,
  prerequisiteCourseId: string,
  existing: Array<{ prerequisiteCourseId: string }>
): void {
  if (courseId === prerequisiteCourseId) {
    throw badRequest('A course cannot be its own prerequisite')
  }
  if (existing.some(edge => edge.prerequisiteCourseId === prerequisiteCourseId)) {
    throw new HttpError(409, 'That prerequisite is already recorded')
  }
}

export function assertPrerequisiteCourses(
  refs: { course: CourseRecordLike | null, prerequisite: CourseRecordLike | null }
): asserts refs is { course: CourseRecordLike, prerequisite: CourseRecordLike } {
  if (!refs.course) throw new HttpError(404, 'Course not found')
  if (refs.course.archived) throw badRequest('That course is archived')
  if (!refs.prerequisite) throw new HttpError(404, 'Prerequisite course not found')
  if (refs.prerequisite.archived) throw badRequest('That prerequisite course is archived')
}

// ---------------------------------------------------------------------------
// CSV / XLSX import parsing
// ---------------------------------------------------------------------------

export interface ImportError {
  row: number
  field: string
  message: string
}

export interface ImportTableRow {
  /** 1-based row number in the uploaded sheet/file. */
  row: number
  values: Record<string, string>
}

export interface ImportTable {
  headers: string[]
  rows: ImportTableRow[]
}

export interface ImportRowResult<T> {
  row: number
  action: 'create' | 'update' | 'invalid'
  data: T | null
  errors: ImportError[]
}

export interface ImportPreview<T> {
  total: number
  valid: number
  invalid: number
  rows: ImportRowResult<T>[]
  errors: ImportError[]
}

export type ImportKind = 'courses' | 'curriculum'
export type ImportFormat = 'csv' | 'xlsx'
export type ImportMode = 'preview' | 'commit'

export interface UploadedImport {
  fileName: string
  bytes: Uint8Array
  format: ImportFormat
  /** A JSON body may carry `mode`; multipart callers use the query string. */
  mode?: unknown
}

interface SourceRow {
  row: number
  values: unknown[]
}

function cellText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return String(value).trim()
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function buildTable(source: SourceRow[]): ImportTable {
  const headerIndex = source.findIndex(entry => entry.values.some(value => cellText(value) !== ''))
  if (headerIndex === -1) throw badRequest('The import file is empty')

  const headerRow = source[headerIndex]
  const headers = (headerRow?.values ?? []).map(value => normalizeHeader(cellText(value)))
  const seen = new Set<string>()
  for (const header of headers) {
    if (!header) continue
    if (seen.has(header)) throw badRequest(`The import file has two "${header}" columns`)
    seen.add(header)
  }

  const rows = source
    .slice(headerIndex + 1)
    .filter(entry => entry.values.some(value => cellText(value) !== ''))
    .map((entry) => {
      const values: Record<string, string> = {}
      headers.forEach((header, index) => {
        if (header) values[header] = cellText(entry.values[index])
      })
      return { row: entry.row, values }
    })

  return { headers: headers.filter(header => !!header), rows }
}

/**
 * A small RFC-4180 CSV reader: quoted fields, escaped quotes, CRLF and quoted
 * newlines. It never evaluates anything.
 */
export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let touched = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      touched = true
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      touched = true
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      touched = false
      continue
    }
    field += char
    if (char.trim()) touched = true
  }

  if (quoted) throw badRequest('The CSV has an unterminated quoted field')
  if (field.length > 0 || row.length > 0 || touched) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export function csvToTable(text: string): ImportTable {
  return buildTable(parseCsvRows(text).map((values, index) => ({ row: index + 1, values })))
}

/** Build a table from an already-read sheet matrix (the XLSX path and tests). */
export function tableFromMatrix(matrix: unknown[][]): ImportTable {
  return buildTable(matrix.map((values, index) => ({ row: index + 1, values })))
}

function xlsxCellText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (cell.type === ExcelJS.ValueType.Formula) return '=formula'
  if (value !== null && typeof value === 'object' && 'formula' in value) return '=formula'
  return (cell.text ?? '').trim()
}

/** First worksheet only, as the contract says. Formula cells are never evaluated. */
export async function xlsxToTable(bytes: Uint8Array): Promise<ImportTable> {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer)
  } catch {
    throw badRequest('That file is not a readable XLSX workbook')
  }
  const sheet = workbook.worksheets[0]
  if (!sheet) throw badRequest('The workbook has no worksheet')
  if (sheet.actualRowCount > IMPORT_MAX_ROWS + 1) {
    throw importRowLimitError()
  }

  const source: SourceRow[] = []
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber > IMPORT_MAX_ROWS + 1) throw importRowLimitError()
    const values: string[] = []
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      values[columnNumber - 1] = xlsxCellText(cell)
    })
    source.push({ row: rowNumber, values })
  })
  return buildTable(source)
}

function importRowLimitError(): HttpError {
  return new HttpError(413, `An import is limited to ${IMPORT_MAX_ROWS} rows`)
}

export function assertImportRowLimit(total: number): void {
  if (total > IMPORT_MAX_ROWS) throw importRowLimitError()
}

export function assertImportFileSize(bytes: number): void {
  if (bytes > IMPORT_MAX_BYTES) throw new HttpError(413, 'Import files are limited to 10 MB')
}

export function importFormatFor(fileName: string): ImportFormat {
  const lower = fileName.trim().toLowerCase()
  if (lower.endsWith('.csv')) return 'csv'
  if (lower.endsWith('.xlsx')) return 'xlsx'
  throw badRequest('Only .csv and .xlsx imports are supported')
}

export function parseImportMode(raw: unknown): ImportMode {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!value || value === 'preview') return 'preview'
  if (value === 'commit') return 'commit'
  throw badRequest('mode must be preview or commit')
}

/**
 * Reads the upload as multipart (`file` part, usually) or as JSON
 * `{ fileName, content | contentBase64, mode }`. Size and extension are checked
 * before anything is parsed.
 */
export async function readImportUpload(event: H3Event): Promise<UploadedImport> {
  const declaredLength = Number(getHeader(event, 'content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > IMPORT_MAX_REQUEST_BYTES) {
    throw new HttpError(413, 'Import files are limited to 10 MB')
  }

  const contentType = getHeader(event, 'content-type') ?? ''
  if (contentType.startsWith('multipart/form-data')) {
    let parts
    try {
      parts = await readMultipartFormData(event)
    } catch {
      throw badRequest('Send the import as multipart form data')
    }
    if (!parts) throw badRequest('Send the import as multipart form data')
    const file = parts.find(part => part.name === 'file' && !!part.filename)
      ?? parts.find(part => !!part.filename)
    if (!file?.data?.length) throw badRequest('Attach a .csv or .xlsx file')
    assertImportFileSize(file.data.length)
    const fileName = file.filename ?? ''
    const modePart = parts.find(part => part.name === 'mode' && !part.filename)
    return {
      fileName,
      bytes: file.data,
      format: importFormatFor(fileName),
      mode: modePart?.data.toString('utf8').trim()
    }
  }

  const body = await readJsonBody(event) ?? {}
  const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : ''
  if (!fileName) throw badRequest('fileName is required')
  const base64 = typeof body.contentBase64 === 'string' ? body.contentBase64 : ''
  const text = typeof body.content === 'string' ? body.content : ''
  if (!base64 && !text) throw badRequest('Send contentBase64 (or content for CSV)')
  const bytes = base64 ? Buffer.from(base64, 'base64') : Buffer.from(text, 'utf8')
  assertImportFileSize(bytes.length)
  return { fileName, bytes, format: importFormatFor(fileName), mode: body.mode }
}

export async function importTableFromUpload(upload: UploadedImport): Promise<ImportTable> {
  const table = upload.format === 'csv'
    ? csvToTable(Buffer.from(upload.bytes).toString('utf8'))
    : await xlsxToTable(upload.bytes)
  assertImportRowLimit(table.rows.length)
  return table
}

function requireColumns(table: ImportTable, required: string[]): void {
  const missing = required.filter(column => !table.headers.includes(column))
  if (missing.length > 0) {
    throw badRequest(`The import is missing required column(s): ${missing.join(', ')}`)
  }
}

/** Spreadsheet formulas are refused rather than evaluated or exported. */
export function formulaPayload(value: string): boolean {
  return /^[=+\-@]/.test(value.trim())
}

export function parseRequiredFlag(raw: unknown, fallback = true): boolean {
  const value = typeof raw === 'string'
    ? raw.trim().toLowerCase()
    : raw === true ? 'true' : raw === false ? 'false' : ''
  if (!value) return fallback
  if (['true', 'yes', 'y', '1', 'required'].includes(value)) return true
  if (['false', 'no', 'n', '0', 'elective'].includes(value)) return false
  throw badRequest('required must be true or false')
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Invalid value'
}

function capture<T>(
  errors: ImportError[],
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

function formulaErrors(row: ImportTableRow): ImportError[] {
  const errors: ImportError[] = []
  for (const [field, value] of Object.entries(row.values)) {
    if (formulaPayload(value)) {
      errors.push({ row: row.row, field, message: 'Formula cells are not allowed in an import' })
    }
  }
  return errors
}

// ---------------------------------------------------------------------------
// Course import
// ---------------------------------------------------------------------------

export interface CourseImportContext {
  colleges: CollegeOption[]
  existing: CourseRecordLike[]
}

export function validateCourseImport(
  table: ImportTable,
  context: CourseImportContext
): ImportPreview<CourseWrite> {
  requireColumns(table, ['code', 'title', 'units', 'collegecode'])

  const collegesByCode = new Map(context.colleges.map(college => [college.code.toUpperCase(), college]))
  const existingByCode = new Map(context.existing.map(course => [course.code.toUpperCase(), course]))
  const seenCodes = new Set<string>()

  const rows: ImportRowResult<CourseWrite>[] = table.rows.map((row) => {
    const errors = formulaErrors(row)

    const code = capture(errors, row.row, 'code', () => normalizeCourseCode(row.values.code))
    const title = capture(errors, row.row, 'title', () => normalizeCourseTitle(row.values.title))
    const units = capture(errors, row.row, 'units', () => parseUnits(row.values.units, MAX_COURSE_UNITS))
    const description = capture(errors, row.row, 'description', () => normalizeCourseDescription(row.values.description))

    let collegeId: string | null = null
    const collegeCode = (row.values.collegecode ?? '').trim()
    if (collegeCode) {
      const college = collegesByCode.get(collegeCode.toUpperCase())
      if (!college) {
        errors.push({ row: row.row, field: 'collegecode', message: `Unknown college code: ${collegeCode}` })
      } else if (college.archived) {
        errors.push({ row: row.row, field: 'collegecode', message: `That college is archived: ${collegeCode}` })
      } else {
        collegeId = college.id
      }
    }

    if (code) {
      if (seenCodes.has(code)) {
        errors.push({ row: row.row, field: 'code', message: `Duplicate course code in this file: ${code}` })
      } else {
        seenCodes.add(code)
      }
      const existing = existingByCode.get(code)
      if (existing?.archived) {
        errors.push({ row: row.row, field: 'code', message: `That course is archived; restore it before importing changes: ${code}` })
      }
    }

    let action: 'create' | 'update' | 'invalid' = 'invalid'
    let data: CourseWrite | null = null
    if (errors.length === 0 && code !== null && title !== null && units !== null) {
      data = { code, title, description, units, collegeId }
      action = existingByCode.has(code) ? 'update' : 'create'
    }

    return { row: row.row, action, data, errors }
  })

  return summarize(rows)
}

// ---------------------------------------------------------------------------
// Curriculum import
// ---------------------------------------------------------------------------

export interface CurriculumImportContext {
  programs: ProgramOption[]
  courses: CourseRecordLike[]
  existing: CurriculumRecordLike[]
}

export function validateCurriculumImport(
  table: ImportTable,
  context: CurriculumImportContext
): ImportPreview<CurriculumInput> {
  requireColumns(table, ['programcode', 'yearlevel', 'term', 'coursecode'])

  const programsByCode = new Map<string, ProgramOption[]>()
  for (const program of context.programs) {
    const code = program.code.toUpperCase()
    const list = programsByCode.get(code) ?? []
    list.push(program)
    programsByCode.set(code, list)
  }
  const coursesByCode = new Map(context.courses.map(course => [course.code.toUpperCase(), course]))
  const existingByKey = new Map(context.existing.map(entry => [curriculumKey(entry), entry]))
  const seen = new Set<string>()

  const rows: ImportRowResult<CurriculumInput>[] = table.rows.map((row) => {
    const errors = formulaErrors(row)

    let program: ProgramOption | null = null
    const programCode = (row.values.programcode ?? '').trim()
    if (!programCode) {
      errors.push({ row: row.row, field: 'programcode', message: 'programCode is required' })
    } else {
      const matches = programsByCode.get(programCode.toUpperCase()) ?? []
      if (matches.length === 0) {
        errors.push({ row: row.row, field: 'programcode', message: `Unknown program code: ${programCode}` })
      } else if (matches.length > 1) {
        errors.push({ row: row.row, field: 'programcode', message: `Program code is used by several colleges: ${programCode}` })
      } else {
        program = matches[0]!
        if (program.archived) {
          errors.push({ row: row.row, field: 'programcode', message: `That program is archived: ${programCode}` })
        }
      }
    }

    const courseCode = (row.values.coursecode ?? '').trim()
    const course = courseCode ? coursesByCode.get(courseCode.toUpperCase()) : undefined
    if (!courseCode) {
      errors.push({ row: row.row, field: 'coursecode', message: 'courseCode is required' })
    } else if (!course) {
      errors.push({ row: row.row, field: 'coursecode', message: `Unknown course code: ${courseCode}` })
    } else if (course.archived) {
      errors.push({ row: row.row, field: 'coursecode', message: `That course is archived: ${courseCode}` })
    }

    const yearLevel = capture(errors, row.row, 'yearlevel', () =>
      parseEnrollmentYearLevel(row.values.yearlevel, program?.yearLevels ?? MAX_YEAR_LEVEL))
    const term = capture(errors, row.row, 'term', () => parseTerm(row.values.term))
    const required = capture(errors, row.row, 'required', () => parseRequiredFlag(row.values.required, true))

    let action: 'create' | 'update' | 'invalid' = 'invalid'
    let data: CurriculumInput | null = null
    if (program && course && yearLevel !== null && term && required !== null && errors.length === 0) {
      const candidate: CurriculumInput = {
        programId: program.id,
        courseId: course.id,
        yearLevel,
        term,
        required
      }
      const key = curriculumKey(candidate)
      if (seen.has(key)) {
        errors.push({ row: row.row, field: 'courseCode', message: 'Duplicate curriculum entry in this file' })
      } else {
        seen.add(key)
        action = existingByKey.has(key) ? 'update' : 'create'
        data = candidate
      }
    }

    return { row: row.row, action, data: action === 'invalid' ? null : data, errors }
  })

  return summarize(rows)
}

function summarize<T>(rows: ImportRowResult<T>[]): ImportPreview<T> {
  const valid = rows.filter(row => row.action !== 'invalid').length
  return {
    total: rows.length,
    valid,
    invalid: rows.length - valid,
    rows,
    errors: rows.flatMap(row => row.errors)
  }
}

export function chunkRows<T>(rows: T[], size = IMPORT_BATCH_SIZE): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size))
  }
  return chunks
}
