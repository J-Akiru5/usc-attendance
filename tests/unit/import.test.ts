import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import {
  EXPORT_COLUMNS,
  MAX_STUDENT_PHOTO_BYTES,
  buildCsvDocument,
  buildStudentCreateTable,
  csvExportField,
  describeImportRow,
  exportFileName,
  parseExportFormat,
  parseExportKind,
  parseImportFlag,
  photoStudentNo,
  readPhotoZip,
  safeExportCell,
  studentPhotoStorageKey,
  studentPhotoStorageProblem,
  validateEnrollmentImport,
  validatePhotoEntries,
  validateStudentImport,
  type EnrollmentImportContext,
  type PhotoStudentRef,
  type StudentImportContext
} from '../../server/utils/enrollment-import'
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  assertImportFileSize,
  assertImportRowLimit,
  csvToTable,
  tableFromMatrix,
  xlsxToTable
} from '../../server/utils/course-catalog'
import { HttpError } from '../../server/utils/http'

function expectHttpError(run: () => unknown, status: number, message?: string) {
  try {
    run()
    expect.unreachable('expected the call to throw')
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).status).toBe(status)
    if (message) expect((err as HttpError).message).toContain(message)
  }
}

const STUDENT_HEADERS = [
  'studentNo',
  'name',
  'email',
  'collegeCode',
  'programCode',
  'yearLevel',
  'sectionName',
  'status',
  'studentType',
  'contactNumber'
]

const ENROLLMENT_HEADERS = ['studentNo', 'semesterName', 'courseCode', 'sectionName', 'status']

function studentTable(rows: Array<Record<string, string>>) {
  return tableFromMatrix([
    STUDENT_HEADERS,
    ...rows.map(row => STUDENT_HEADERS.map(header => row[header] ?? ''))
  ])
}

function enrollmentTable(rows: Array<Record<string, string>>) {
  return tableFromMatrix([
    ENROLLMENT_HEADERS,
    ...rows.map(row => ENROLLMENT_HEADERS.map(header => row[header] ?? ''))
  ])
}

const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46])
const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00])
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])

function studentContext(overrides: Partial<StudentImportContext> = {}): StudentImportContext {
  return {
    colleges: [{ id: 'col-1', code: 'CICT', archived: false }],
    programs: [{ id: 'prog-1', code: 'BSIT', collegeId: 'col-1', yearLevels: 4, archived: false }],
    sections: [{ id: 'sec-1', name: 'BSIT 1-A', programId: 'prog-1', yearLevel: 1, archived: false }],
    students: [{
      id: 'user-1',
      studentNo: '2024-0001',
      email: 'juan@example.invalid',
      name: 'Juan Dela Cruz',
      collegeId: 'col-1',
      programId: 'prog-1',
      yearLevel: 1,
      sectionId: 'sec-1',
      status: 'active',
      studentType: 'regular',
      contactNumber: null
    }],
    emails: [{ id: 'user-1', email: 'juan@example.invalid' }],
    allowNew: false,
    ...overrides
  }
}

function enrollmentContext(overrides: Partial<EnrollmentImportContext> = {}): EnrollmentImportContext {
  return {
    students: [{
      id: 'user-1',
      studentNo: '2024-0001',
      collegeId: 'col-1',
      programId: 'prog-1',
      yearLevel: 1,
      sectionId: 'sec-1',
      studentType: 'regular'
    }],
    semesters: [{ id: 'sem-1', name: '2026-2027 — First' }],
    courses: [{ id: 'course-1', code: 'IT101', units: 3, archived: false }],
    sections: [
      { id: 'sec-1', name: 'BSIT 1-A', programId: 'prog-1', yearLevel: 1, archived: false },
      { id: 'sec-2', name: 'BSIT 1-B', programId: 'prog-1', yearLevel: 1, archived: false }
    ],
    offerings: [
      { id: 'off-1', semesterId: 'sem-1', courseId: 'course-1', sectionId: 'sec-1', status: 'open' },
      { id: 'off-2', semesterId: 'sem-1', courseId: 'course-1', sectionId: 'sec-2', status: 'open' }
    ],
    enrollments: [],
    lines: [],
    ...overrides
  }
}

const photoStudents: PhotoStudentRef[] = [
  { id: 'user-1', studentNo: '2024-0001', name: 'Juan Dela Cruz' }
]

describe('shared import parsing', () => {
  it('AC1: parses a CSV with quoted commas and CRLF line endings', () => {
    const table = csvToTable('studentNo,name\r\n2024-0001,"Dela Cruz, Juan"\r\n')
    expect(table.headers).toEqual(['studentno', 'name'])
    expect(table.rows).toEqual([
      { row: 2, values: { studentno: '2024-0001', name: 'Dela Cruz, Juan' } }
    ])
  })

  it('parses a quoted newline as one field, not two rows', () => {
    const table = csvToTable('code,title\nIT101,"Introduction\nto Computing"\n')
    expect(table.rows).toHaveLength(1)
    expect(table.rows[0]!.values.title).toBe('Introduction\nto Computing')
  })

  it('reads the first worksheet of an XLSX file', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Students')
    sheet.addRow(['studentNo', 'name'])
    sheet.addRow(['2024-0001', 'Juan Dela Cruz'])
    const buffer = await workbook.xlsx.writeBuffer()

    const table = await xlsxToTable(new Uint8Array(buffer as ArrayBuffer))
    expect(table.rows[0]!.values).toEqual({ studentno: '2024-0001', name: 'Juan Dela Cruz' })
  })

  it('AC3: refuses files over 10 MB and sheets over 10,000 rows', () => {
    expectHttpError(() => assertImportFileSize(IMPORT_MAX_BYTES + 1), 413, '10 MB')
    expectHttpError(() => assertImportRowLimit(IMPORT_MAX_ROWS + 1), 413, '10000')
    expect(() => assertImportFileSize(IMPORT_MAX_BYTES)).not.toThrow()
    expect(() => assertImportRowLimit(IMPORT_MAX_ROWS)).not.toThrow()
  })

  it('parses the allowNew flag conservatively', () => {
    expect(parseImportFlag(true)).toBe(true)
    expect(parseImportFlag('true')).toBe(true)
    expect(parseImportFlag('1')).toBe(true)
    expect(parseImportFlag('yes')).toBe(true)
    expect(parseImportFlag('false')).toBe(false)
    expect(parseImportFlag(undefined)).toBe(false)
    expect(parseImportFlag('maybe')).toBe(false)
  })
})

describe('student import', () => {
  it('AC1: updates an existing student and leaves blank cells unchanged', () => {
    const preview = validateStudentImport(studentTable([
      { studentNo: '2024-0001', contactNumber: '+63 912 345 6789' }
    ]), studentContext())

    expect(preview.valid).toBe(1)
    expect(preview.invalid).toBe(0)
    expect(preview.rows[0]!.action).toBe('update')
    expect(preview.rows[0]!.data).toMatchObject({
      userId: 'user-1',
      studentNo: '2024-0001',
      name: null,
      email: null,
      collegeId: 'col-1',
      programId: 'prog-1',
      yearLevel: 1,
      sectionId: 'sec-1',
      status: 'active',
      studentType: 'regular',
      contactNumber: '+63 912 345 6789',
      statusChanged: false
    })
  })

  it('reports every invalid row in the preview (nothing is written by the pure validator)', () => {
    const preview = validateStudentImport(studentTable([
      { studentNo: '2024-0001', collegeCode: 'NOPE' },
      { studentNo: '!!', name: 'Bad Id' },
      { studentNo: '2024-0001', name: '=cmd|calc' }
    ]), studentContext())

    expect(preview.total).toBe(3)
    expect(preview.valid).toBe(0)
    expect(preview.invalid).toBe(3)
    const messages = preview.errors.map(error => error.message).join(' | ')
    expect(messages).toContain('Unknown college code')
    expect(messages).toContain('Student ID must be')
    expect(messages).toContain('Formula cells are not allowed')
    expect(messages).toContain('Duplicate student number')
  })

  it('only provisions a new student when allowNew and an email are present', () => {
    const row = {
      studentNo: '2024-0002',
      name: 'Maria Santos',
      email: 'maria@example.invalid',
      collegeCode: 'CICT',
      programCode: 'BSIT',
      yearLevel: '1',
      sectionName: 'BSIT 1-A',
      status: 'active',
      studentType: 'regular'
    }

    const refused = validateStudentImport(studentTable([row]), studentContext())
    expect(refused.invalid).toBe(1)
    expect(refused.errors.some(error => error.message.includes('allow new students'))).toBe(true)

    const missingEmail = validateStudentImport(studentTable([{ ...row, email: '' }]), studentContext({ allowNew: true }))
    expect(missingEmail.invalid).toBe(1)
    expect(missingEmail.errors.some(error => error.message.includes('needs an email'))).toBe(true)

    const accepted = validateStudentImport(studentTable([row]), studentContext({ allowNew: true }))
    expect(accepted.valid).toBe(1)
    expect(accepted.rows[0]!.action).toBe('create')
    expect(accepted.rows[0]!.data).toMatchObject({
      userId: null,
      studentNo: '2024-0002',
      name: 'Maria Santos',
      email: 'maria@example.invalid',
      collegeId: 'col-1',
      programId: 'prog-1',
      yearLevel: 1,
      sectionId: 'sec-1',
      status: 'active',
      studentType: 'regular'
    })
  })

  it('rejects an email that already belongs to another user and duplicate emails in the file', () => {
    const foreign = validateStudentImport(studentTable([
      { studentNo: '2024-0002', name: 'Maria Santos', email: 'juan@example.invalid' }
    ]), studentContext({ allowNew: true }))
    expect(foreign.invalid).toBe(1)
    expect(foreign.errors.some(error => error.message.includes('already belongs to another user'))).toBe(true)

    const duplicate = validateStudentImport(studentTable([
      { studentNo: '2024-0002', name: 'Maria Santos', email: 'maria@example.invalid' },
      { studentNo: '2024-0003', name: 'Pedro Reyes', email: 'maria@example.invalid' }
    ]), studentContext({ allowNew: true }))
    expect(duplicate.valid).toBe(1)
    expect(duplicate.invalid).toBe(1)
    expect(duplicate.errors.some(error => error.message.includes('Duplicate email in this file'))).toBe(true)
  })

  it('reports a section that does not match the resolved year level', () => {
    const preview = validateStudentImport(studentTable([
      { studentNo: '2024-0001', yearLevel: '2', sectionName: 'BSIT 1-A' }
    ]), studentContext())

    expect(preview.invalid).toBe(1)
    expect(preview.errors.some(error => error.message.includes('year 1, not year 2'))).toBe(true)
  })

  it('drops a stale section when the import moves the student to another year', () => {
    const preview = validateStudentImport(studentTable([
      { studentNo: '2024-0001', yearLevel: '2' }
    ]), studentContext())

    expect(preview.valid).toBe(1)
    expect(preview.rows[0]!.data?.sectionId).toBeNull()
    expect(preview.rows[0]!.data?.yearLevel).toBe(2)
  })

  it('describes a row without exposing the whole record', () => {
    const preview = validateStudentImport(studentTable([
      { studentNo: '2024-0001', contactNumber: '+63 912 345 6789' }
    ]), studentContext())
    const label = describeImportRow(preview.rows[0]!)
    expect(label).toContain('2024-0001')
  })
})

describe('staff single-student create payload', () => {
  it('builds the documented one-row import table from the JSON fields', () => {
    const table = buildStudentCreateTable({
      studentNo: ' 2024-0002 ',
      name: 'Maria Santos',
      email: 'MARIA@example.invalid',
      collegeCode: 'CICT',
      programCode: 'BSIT',
      yearLevel: 1,
      sectionName: 'BSIT 1-A',
      status: 'active',
      studentType: 'regular',
      contactNumber: '+63 912 345 6789'
    })

    expect(table.headers).toEqual(STUDENT_HEADERS.map(header => header.toLowerCase()))
    expect(table.rows).toHaveLength(1)
    expect(table.rows[0]!.values).toEqual({
      studentno: '2024-0002',
      name: 'Maria Santos',
      email: 'MARIA@example.invalid',
      collegecode: 'CICT',
      programcode: 'BSIT',
      yearlevel: '1',
      sectionname: 'BSIT 1-A',
      status: 'active',
      studenttype: 'regular',
      contactnumber: '+63 912 345 6789'
    })

    const preview = validateStudentImport(table, studentContext({ allowNew: true, students: [], emails: [] }))
    expect(preview.rows[0]!.action).toBe('create')
    expect(preview.rows[0]!.data).toMatchObject({
      userId: null,
      studentNo: '2024-0002',
      email: 'maria@example.invalid',
      yearLevel: 1,
      sectionId: 'sec-1'
    })
  })

  it('refuses unknown fields, non-object bodies and non-text values', () => {
    expectHttpError(
      () => buildStudentCreateTable({ studentNo: '2024-0002', nickname: 'M' }),
      400,
      'Unknown field'
    )
    expectHttpError(() => buildStudentCreateTable([]), 400, 'JSON object')
    expectHttpError(
      () => buildStudentCreateTable({ studentNo: { value: '2024-0002' } }),
      400,
      'studentNo'
    )

    const missing = buildStudentCreateTable({ studentNo: '2024-0002' })
    expect(missing.rows[0]!.values).toMatchObject({ name: '', email: '', yearlevel: '', contactnumber: '' })
  })
})

describe('enrollment import', () => {
  it('matches a student, semester, course and block section offering', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'it101', sectionName: 'BSIT 1-A' }
    ]), enrollmentContext())

    expect(preview.valid).toBe(1)
    expect(preview.rows[0]!.action).toBe('create')
    expect(preview.rows[0]!.data).toMatchObject({
      userId: 'user-1',
      enrollmentId: null,
      semesterId: 'sem-1',
      offeringId: 'off-1',
      courseId: 'course-1',
      courseCode: 'IT101',
      sectionName: 'BSIT 1-A',
      lineStatus: 'enrolled',
      units: 3,
      isIrregular: false
    })
  })

  it('uses the student block section to disambiguate an offering', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101' }
    ]), enrollmentContext())

    expect(preview.valid).toBe(1)
    expect(preview.rows[0]!.data?.offeringId).toBe('off-1')
  })

  it('reports an ambiguous offering when the student has no block section', () => {
    const context = enrollmentContext({
      students: [{
        id: 'user-1',
        studentNo: '2024-0001',
        collegeId: 'col-1',
        programId: 'prog-1',
        yearLevel: 1,
        sectionId: null,
        studentType: 'irregular'
      }]
    })
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101' }
    ]), context)

    expect(preview.invalid).toBe(1)
    expect(preview.errors.some(error => error.message.includes('several sections'))).toBe(true)
  })

  it('reports unknown students, semesters and courses', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-9999', semesterName: '2026-2027 — First', courseCode: 'IT101' },
      { studentNo: '2024-0001', semesterName: '2099', courseCode: 'IT101' },
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT999' }
    ]), enrollmentContext())

    expect(preview.invalid).toBe(3)
    const messages = preview.errors.map(error => error.message).join(' | ')
    expect(messages).toContain('Unknown student number')
    expect(messages).toContain('Unknown semester')
    expect(messages).toContain('Unknown course code')
  })

  it('reuses an existing term and line, reporting an update', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A', status: 'waitlisted' }
    ]), enrollmentContext({
      enrollments: [{ id: 'enr-1', userId: 'user-1', semesterId: 'sem-1', status: 'enrolled' }],
      lines: [{ enrollmentId: 'enr-1', offeringId: 'off-1', courseId: 'course-1', status: 'enrolled' }]
    }))

    expect(preview.valid).toBe(1)
    expect(preview.rows[0]!.action).toBe('update')
    expect(preview.rows[0]!.data).toMatchObject({
      enrollmentId: 'enr-1',
      offeringId: 'off-1',
      lineStatus: 'waitlisted'
    })
  })

  it('refuses a second line for the same course in the term and a closed term', () => {
    const duplicateCourse = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A' }
    ]), enrollmentContext({
      enrollments: [{ id: 'enr-1', userId: 'user-1', semesterId: 'sem-1', status: 'enrolled' }],
      lines: [{ enrollmentId: 'enr-1', offeringId: 'off-2', courseId: 'course-1', status: 'enrolled' }]
    }))
    expect(duplicateCourse.invalid).toBe(1)
    expect(duplicateCourse.errors.some(error => error.message.includes('already has'))).toBe(true)

    const closedTerm = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A' }
    ]), enrollmentContext({
      enrollments: [{ id: 'enr-1', userId: 'user-1', semesterId: 'sem-1', status: 'completed' }],
      lines: []
    }))
    expect(closedTerm.invalid).toBe(1)
    expect(closedTerm.errors.some(error => error.message.includes('completed'))).toBe(true)
  })

  it('refuses a duplicate row inside the same file', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A' },
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A' }
    ]), enrollmentContext())

    expect(preview.valid).toBe(1)
    expect(preview.invalid).toBe(1)
    expect(preview.errors.some(error => error.message.includes('Duplicate student/course/section'))).toBe(true)
  })

  it('parses the line status and defaults it to enrolled', () => {
    const preview = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A', status: 'completed' }
    ]), enrollmentContext())
    expect(preview.rows[0]!.data?.lineStatus).toBe('completed')

    const invalid = validateEnrollmentImport(enrollmentTable([
      { studentNo: '2024-0001', semesterName: '2026-2027 — First', courseCode: 'IT101', sectionName: 'BSIT 1-A', status: 'maybe' }
    ]), enrollmentContext())
    expect(invalid.invalid).toBe(1)
    expect(invalid.errors.some(error => error.message.includes('status must be one of'))).toBe(true)
  })
})

describe('exports', () => {
  it('AC4: neutralizes cells that a spreadsheet would treat as a formula', () => {
    expect(safeExportCell('=1+1')).toBe('\'=1+1')
    expect(safeExportCell('+63 912')).toBe('\'+63 912')
    expect(safeExportCell('-drop table')).toBe('\'-drop table')
    expect(safeExportCell('@sum')).toBe('\'@sum')
    expect(safeExportCell('\t=1')).toBe('\'\t=1')
    expect(safeExportCell('Juan Dela Cruz')).toBe('Juan Dela Cruz')
    expect(safeExportCell(42)).toBe('42')
    expect(safeExportCell(null)).toBe('')
  })

  it('quotes CSV fields that contain commas, quotes or newlines', () => {
    expect(csvExportField('Dela Cruz, Juan')).toBe('"Dela Cruz, Juan"')
    expect(csvExportField('say "hello"')).toBe('"say ""hello"""')
    expect(csvExportField('line\nbreak')).toBe('"line\nbreak"')
    expect(csvExportField('=1+1')).toBe('\'=1+1')
  })

  it('builds a CSV document with a BOM, header row and safe values', () => {
    const csv = buildCsvDocument(['studentNo', 'name'], [
      ['2024-0001', '=HYPERLINK("http://example.invalid")']
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('studentNo,name')
    expect(csv).toContain('\'=HYPERLINK')
    expect(csv.endsWith('\r\n')).toBe(true)
  })

  it('AC4: exposes data columns only, never auth ids, tokens or storage keys', () => {
    const forbidden = ['authid', 'token', 'secret', 'storagekey', 'password', 'photo']
    for (const columns of Object.values(EXPORT_COLUMNS)) {
      const text = columns.join(',').toLowerCase()
      for (const word of forbidden) expect(text).not.toContain(word)
    }
    expect(EXPORT_COLUMNS.students).toContain('studentNo')
    expect(EXPORT_COLUMNS.enrollments).toContain('courseCode')
  })

  it('validates the kind and format, and builds a safe file name', () => {
    expect(parseExportKind('students')).toBe('students')
    expect(parseExportFormat(undefined)).toBe('csv')
    expect(parseExportFormat('XLSX')).toBe('xlsx')
    expectHttpError(() => parseExportKind('photos'), 400, 'kind must be')
    expectHttpError(() => parseExportFormat('pdf'), 400, 'format must be')
    expect(exportFileName('students', 'csv', new Date('2026-12-11T00:00:00Z'))).toBe('enrollment-students-2026-12-11.csv')
  })
})

describe('bulk student photos', () => {
  it('accepts JPEG, PNG and WebP bytes named by student number', () => {
    const preview = validatePhotoEntries([
      { fileName: '2024-0001.jpg', bytes: jpeg },
      { fileName: '2024-0001.png', bytes: png },
      { fileName: '2024-0001.webp', bytes: webp }
    ], photoStudents)

    // The same student cannot appear twice, but each image itself is valid.
    expect(preview.rows[0]!.action).toBe('create')
    expect(preview.rows[0]!.data).toMatchObject({ studentNo: '2024-0001', mime: 'image/jpeg', size: jpeg.length })
    expect(preview.rows[1]!.errors.some(error => error.message.includes('appears twice'))).toBe(true)
    expect(preview.rows[2]!.errors.some(error => error.message.includes('appears twice'))).toBe(true)
  })

  it('reports unknown students, bad magic bytes, mismatched extensions and oversize files', () => {
    const preview = validatePhotoEntries([
      { fileName: '2024-9999.jpg', bytes: jpeg },
      { fileName: '2024-0001.jpg', bytes: new TextEncoder().encode('not an image') },
      { fileName: '2024-0001.png', bytes: jpeg },
      { fileName: '2024-0001.jpg', bytes: new Uint8Array(MAX_STUDENT_PHOTO_BYTES + 1) }
    ], photoStudents)

    expect(preview.valid).toBe(0)
    const messages = preview.errors.map(error => error.message).join(' | ')
    expect(messages).toContain('Unknown student number')
    expect(messages).toContain('Only JPEG, PNG or WebP')
    expect(messages).toContain('extension does not match')
    expect(messages).toContain('5 MB')
  })

  it('derives the student number from a path and accepts an explicit mapping', () => {
    expect(photoStudentNo('folder/2024-0001.jpg')).toBe('2024-0001')
    expectHttpError(() => photoStudentNo('x.jpg'), 400, 'Student ID')

    const preview = validatePhotoEntries(
      [{ fileName: 'anything.bin', bytes: jpeg }],
      photoStudents,
      { studentNoByFileName: { 'anything.bin': '2024-0001' } }
    )
    expect(preview.valid).toBe(1)
    expect(preview.rows[0]!.data?.studentNo).toBe('2024-0001')
  })

  it('reads a ZIP and its optional mapping.csv, ignoring directories and junk', async () => {
    const archive = new JSZip()
    archive.file('photos/', new Uint8Array(), { dir: true })
    archive.file('photos/2024-0001.jpg', jpeg)
    archive.file('__MACOSX/._2024-0001.jpg', new Uint8Array([1, 2, 3]))
    archive.file('mapping.csv', 'studentNo,fileName\n2024-0001,2024-0001.jpg\n')
    const bytes = await archive.generateAsync({ type: 'uint8array' })

    const entries = await readPhotoZip(bytes)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.fileName).toBe('2024-0001.jpg')
    expect(entries[0]!.studentNo).toBe('2024-0001')
    expect(Array.from(entries[0]!.bytes)).toEqual(Array.from(jpeg))
  })

  it('refuses a ZIP that is not readable or has no entries at all', async () => {
    await expect(readPhotoZip(new TextEncoder().encode('not a zip'))).rejects.toBeInstanceOf(HttpError)

    const empty = new JSZip()
    const bytes = await empty.generateAsync({ type: 'uint8array' })
    await expect(readPhotoZip(bytes)).rejects.toBeInstanceOf(HttpError)
  })

  it('returns non-image entries so validation can report them', async () => {
    const archive = new JSZip()
    archive.file('readme.txt', 'nothing here')
    const bytes = await archive.generateAsync({ type: 'uint8array' })

    const entries = await readPhotoZip(bytes)
    const preview = validatePhotoEntries(entries, photoStudents)
    expect(preview.invalid).toBe(1)
    expect(preview.errors.some(error => error.message.includes('Only JPEG, PNG or WebP'))).toBe(true)
  })

  it('keeps bulk photos in the same private student-photo key space', () => {
    expect(studentPhotoStorageKey('user-1', 'photo-1', 'image/jpeg')).toBe('student-photos/user-1/photo-1.jpg')
    expect(studentPhotoStorageKey('user-1', 'photo-2', 'image/png')).toBe('student-photos/user-1/photo-2.png')
    expect(studentPhotoStorageProblem({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toBeNull()
    expect(studentPhotoStorageProblem({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toContain('not configured')
  })
})
