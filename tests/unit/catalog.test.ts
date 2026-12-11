import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  assertCourseCodeAvailable,
  assertCurriculumAvailable,
  assertImportFileSize,
  assertImportRowLimit,
  assertPrerequisiteEdge,
  canHardDeleteCourse,
  chunkRows,
  courseDeleteProblem,
  csvToTable,
  formulaPayload,
  importFormatFor,
  parseCourseInput,
  parseCoursePatch,
  parseImportMode,
  tableFromMatrix,
  validateCourseImport,
  validateCurriculumImport,
  xlsxToTable,
  type CollegeOption,
  type CourseRecordLike,
  type CurriculumRecordLike,
  type ProgramOption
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

const college = (overrides: Partial<CollegeOption> = {}): CollegeOption => ({
  id: 'col-1',
  code: 'CICI',
  archived: false,
  ...overrides
})

const course = (overrides: Partial<CourseRecordLike> = {}): CourseRecordLike => ({
  id: 'course-1',
  code: 'IT101',
  title: 'Introduction to Computing',
  units: 3,
  collegeId: 'col-1',
  archived: false,
  ...overrides
})

const program = (overrides: Partial<ProgramOption> = {}): ProgramOption => ({
  id: 'program-1',
  code: 'BSIT',
  collegeId: 'col-1',
  yearLevels: 4,
  archived: false,
  ...overrides
})

const curriculum = (overrides: Partial<CurriculumRecordLike> = {}): CurriculumRecordLike => ({
  id: 'entry-1',
  programId: 'program-1',
  courseId: 'course-1',
  yearLevel: 1,
  term: 'first',
  required: true,
  ...overrides
})

describe('course input', () => {
  it('normalizes code and title and defaults units to 3', () => {
    expect(parseCourseInput({ code: ' it101 ', title: '  Introduction   to Computing ', description: '  A  course  ' }))
      .toEqual({
        code: 'IT101',
        title: 'Introduction to Computing',
        description: 'A course',
        units: 3,
        collegeId: null
      })
  })

  it('bounds units and rejects an empty description shape', () => {
    expect(parseCourseInput({ code: 'IT101', title: 'Intro', units: 5 }).units).toBe(5)
    expectHttpError(() => parseCourseInput({ code: 'IT101', title: 'Intro', units: 0 }), 400)
    expectHttpError(() => parseCourseInput({ code: 'IT101', title: 'Intro', units: 25 }), 400)
    expect(parseCourseInput({ code: 'IT101', title: 'Intro', description: '   ' }).description).toBeNull()
  })

  it('parses a partial patch and keeps archived a strict boolean', () => {
    expect(parseCoursePatch({ archived: true })).toEqual({ archived: true })
    expect(parseCoursePatch({ code: 'it102', units: '4' })).toEqual({ code: 'IT102', units: 4 })
    expectHttpError(() => parseCoursePatch({ archived: 'yes' }), 400)
    expectHttpError(() => parseCoursePatch({}), 400)
    expect(parseCoursePatch({ collegeId: '' }).collegeId).toBeNull()
  })

  it('AC1: refuses a duplicate course code, case-insensitively', () => {
    expectHttpError(() => assertCourseCodeAvailable('it101', ['IT101']), 409, 'already exists')
    expect(() => assertCourseCodeAvailable('IT202', ['IT101'])).not.toThrow()
  })

  it('AC5: archive is allowed while referenced; hard delete is refused', () => {
    const referenced = {
      curriculum: 2,
      offerings: 0,
      prerequisites: 0,
      requiredBy: 0,
      transferred: 0,
      events: 0
    }
    expect(courseDeleteProblem(referenced)).toContain('archive it instead')
    expect(canHardDeleteCourse(referenced)).toBe(false)
    expect(courseDeleteProblem({
      curriculum: 0,
      offerings: 0,
      prerequisites: 0,
      requiredBy: 0,
      transferred: 0,
      events: 0
    })).toBeNull()
    expect(canHardDeleteCourse({
      curriculum: 0,
      offerings: 0,
      prerequisites: 0,
      requiredBy: 0,
      transferred: 0,
      events: 0
    })).toBe(true)
    expect(courseDeleteProblem({
      curriculum: 0,
      offerings: 1,
      prerequisites: 0,
      requiredBy: 0,
      transferred: 0,
      events: 0
    })).toContain('offered')
    expect(courseDeleteProblem({
      curriculum: 0,
      offerings: 0,
      prerequisites: 1,
      requiredBy: 0,
      transferred: 0,
      events: 0
    })).toContain('depends on a prerequisite')
    expect(courseDeleteProblem({
      curriculum: 0,
      offerings: 0,
      prerequisites: 0,
      requiredBy: 1,
      transferred: 0,
      events: 0
    })).toContain('prerequisite of another')
  })
})

describe('curriculum and prerequisites', () => {
  it('AC2/AC3: only the exact program/course/year/term is unique', () => {
    const first = curriculum({ id: 'e1', programId: 'p1', courseId: 'c1', yearLevel: 1, term: 'first' })
    expect(() => assertCurriculumAvailable(
      { programId: 'p1', courseId: 'c1', yearLevel: 1, term: 'first', required: true },
      [first]
    )).toThrow(HttpError)

    // Same course, another program or another year/term: allowed.
    expect(() => assertCurriculumAvailable(
      { programId: 'p2', courseId: 'c1', yearLevel: 1, term: 'first', required: true },
      [first]
    )).not.toThrow()
    expect(() => assertCurriculumAvailable(
      { programId: 'p1', courseId: 'c1', yearLevel: 2, term: 'first', required: true },
      [first]
    )).not.toThrow()
    expect(() => assertCurriculumAvailable(
      { programId: 'p1', courseId: 'c1', yearLevel: 1, term: 'second', required: true },
      [first]
    )).not.toThrow()
  })

  it('refuses a duplicate curriculum key with 409', () => {
    const existing = [curriculum()]
    expectHttpError(() => assertCurriculumAvailable(
      { programId: 'program-1', courseId: 'course-1', yearLevel: 1, term: 'first', required: false },
      existing
    ), 409, 'already in this program')
  })

  it('refuses a self prerequisite and a duplicate edge', () => {
    expectHttpError(() => assertPrerequisiteEdge('c1', 'c1', []), 400, 'own prerequisite')
    expectHttpError(() => assertPrerequisiteEdge('c1', 'c2', [{ prerequisiteCourseId: 'c2' }]), 409, 'already recorded')
    expect(() => assertPrerequisiteEdge('c1', 'c3', [{ prerequisiteCourseId: 'c2' }])).not.toThrow()
  })
})

describe('import tables', () => {
  it('parses quoted CSV, escaped quotes, CRLF and a BOM', () => {
    const table = csvToTable(
      '\uFEFFcode,title,units,collegeCode,description\r\n'
      + 'IT101,"Introduction, Part 1",3,CICI,"A ""quoted"" description"\r\n'
    )
    expect(table.headers).toEqual(['code', 'title', 'units', 'collegecode', 'description'])
    expect(table.rows).toHaveLength(1)
    expect(table.rows[0]?.values).toEqual({
      code: 'IT101',
      title: 'Introduction, Part 1',
      units: '3',
      collegecode: 'CICI',
      description: 'A "quoted" description'
    })
  })

  it('keeps sheet row numbers and refuses missing required columns', () => {
    const table = tableFromMatrix([
      ['code', 'title', 'units'],
      [],
      ['IT101', 'Intro', 3]
    ])
    expect(table.rows).toEqual([
      { row: 3, values: { code: 'IT101', title: 'Intro', units: '3' } }
    ])
    expectHttpError(() => validateCourseImport(
      tableFromMatrix([['code', 'title'], ['IT101', 'Intro']]),
      { colleges: [], existing: [] }
    ), 400, 'missing required column')
  })

  it('detects spreadsheet formula payloads', () => {
    expect(formulaPayload('=SUM(A1:A2)')).toBe(true)
    expect(formulaPayload('+1')).toBe(true)
    expect(formulaPayload('-1')).toBe(true)
    expect(formulaPayload('@cmd')).toBe(true)
    expect(formulaPayload('Introduction')).toBe(false)
  })
})

describe('import limits', () => {
  it('accepts exactly 10,000 rows and 10 MB, and refuses one more', () => {
    expect(() => assertImportRowLimit(IMPORT_MAX_ROWS)).not.toThrow()
    expectHttpError(() => assertImportRowLimit(IMPORT_MAX_ROWS + 1), 413)
    expect(() => assertImportFileSize(IMPORT_MAX_BYTES)).not.toThrow()
    expectHttpError(() => assertImportFileSize(IMPORT_MAX_BYTES + 1), 413)
  })

  it('accepts only csv/xlsx and defaults to preview', () => {
    expect(importFormatFor('catalog.CSV')).toBe('csv')
    expect(importFormatFor('catalog.xlsx')).toBe('xlsx')
    expectHttpError(() => importFormatFor('catalog.xls'), 400)
    expect(parseImportMode(undefined)).toBe('preview')
    expect(parseImportMode('COMMIT')).toBe('commit')
    expectHttpError(() => parseImportMode('apply'), 400)
  })
})

describe('course import', () => {
  const context = () => ({
    colleges: [college()],
    existing: [course()]
  })

  it('AC4: preview produces create/update rows and writes nothing', () => {
    const before = JSON.stringify(context())
    const table = csvToTable(
      'code,title,units,collegeCode,description\n'
      + 'IT101,Introduction to Computing,3,CICI,Existing course\n'
      + 'IT102,Programming 1,4,CICI,New course\n'
    )
    const preview = validateCourseImport(table, context())
    expect(preview.total).toBe(2)
    expect(preview.valid).toBe(2)
    expect(preview.invalid).toBe(0)
    expect(preview.errors).toEqual([])
    expect(preview.rows.map(row => row.action)).toEqual(['update', 'create'])
    expect(preview.rows[1]?.data).toEqual({
      code: 'IT102',
      title: 'Programming 1',
      description: 'New course',
      units: 4,
      collegeId: 'col-1'
    })
    expect(JSON.stringify(context())).toBe(before)
  })

  it('reports duplicate codes inside the same file', () => {
    const preview = validateCourseImport(
      csvToTable('code,title,units,collegeCode\nIT101,First,3,\nit101,Second,3,\n'),
      { colleges: [], existing: [] }
    )
    expect(preview.invalid).toBe(1)
    expect(preview.rows[1]?.errors[0]?.field).toBe('code')
    expect(preview.rows[1]?.action).toBe('invalid')
  })

  it('rejects unknown/archived colleges and archived courses', () => {
    const unknown = validateCourseImport(
      csvToTable('code,title,units,collegeCode\nIT101,Intro,3,NOPE\n'),
      { colleges: [college()], existing: [] }
    )
    expect(unknown.rows[0]?.errors[0]?.field).toBe('collegecode')

    const archivedCollege = validateCourseImport(
      csvToTable('code,title,units,collegeCode\nIT101,Intro,3,CICI\n'),
      { colleges: [college({ archived: true })], existing: [] }
    )
    expect(archivedCollege.rows[0]?.action).toBe('invalid')

    const archivedCourse = validateCourseImport(
      csvToTable('code,title,units,collegeCode\nIT101,Intro,3,\n'),
      { colleges: [], existing: [course({ archived: true })] }
    )
    expect(archivedCourse.rows[0]?.action).toBe('invalid')
    expect(archivedCourse.rows[0]?.errors[0]?.message).toContain('archived')
  })

  it('rejects a formula row instead of evaluating it', () => {
    const preview = validateCourseImport(
      csvToTable('code,title,units,collegeCode\n=CONCAT("IT","999"),Formula,3,\n'),
      { colleges: [], existing: [] }
    )
    expect(preview.rows[0]?.action).toBe('invalid')
    expect(preview.errors.some(error => error.message.includes('Formula'))).toBe(true)
  })

  it('AC4: batches commit-sized work at 500 rows', () => {
    const rows = Array.from({ length: 1201 }, (_, index) => index)
    expect(chunkRows(rows).map(batch => batch.length)).toEqual([500, 500, 201])
  })
})

describe('curriculum import', () => {
  const context = () => ({
    programs: [program()],
    courses: [course({ id: 'course-1', code: 'IT101' })],
    existing: [] as CurriculumRecordLike[]
  })

  it('creates valid rows and refuses duplicates in the same file', () => {
    const preview = validateCurriculumImport(
      csvToTable(
        'programCode,yearLevel,term,courseCode,required\n'
        + 'BSIT,1,first,IT101,true\n'
        + 'BSIT,1,first,IT101,false\n'
      ),
      context()
    )
    expect(preview.total).toBe(2)
    expect(preview.valid).toBe(1)
    expect(preview.invalid).toBe(1)
    expect(preview.rows[0]?.action).toBe('create')
    expect(preview.rows[0]?.data).toEqual({
      programId: 'program-1',
      courseId: 'course-1',
      yearLevel: 1,
      term: 'first',
      required: true
    })
    expect(preview.rows[1]?.errors[0]?.message).toContain('Duplicate')
  })

  it('updates an existing entry without changing its identity', () => {
    const existing = [curriculum({ id: 'existing-1', required: true })]
    const preview = validateCurriculumImport(
      csvToTable('programCode,yearLevel,term,courseCode,required\nBSIT,1,first,IT101,false\n'),
      { ...context(), existing }
    )
    expect(preview.rows[0]?.action).toBe('update')
    expect(preview.rows[0]?.data?.required).toBe(false)
  })

  it('rejects an ambiguous program code, an unknown course and a bad year level', () => {
    const ambiguous = validateCurriculumImport(
      csvToTable('programCode,yearLevel,term,courseCode\nBSIT,1,first,IT101\n'),
      {
        programs: [program(), program({ id: 'program-2', collegeId: 'col-2' })],
        courses: [course()],
        existing: []
      }
    )
    expect(ambiguous.rows[0]?.errors[0]?.message).toContain('several colleges')

    const unknownCourse = validateCurriculumImport(
      csvToTable('programCode,yearLevel,term,courseCode\nBSIT,1,first,NOPE\n'),
      context()
    )
    expect(unknownCourse.rows[0]?.errors[0]?.field).toBe('coursecode')

    const badYear = validateCurriculumImport(
      csvToTable('programCode,yearLevel,term,courseCode\nBSIT,9,first,IT101\n'),
      context()
    )
    expect(badYear.rows[0]?.action).toBe('invalid')
    expect(badYear.rows[0]?.errors[0]?.field).toBe('yearlevel')
  })
})

describe('XLSX import', () => {
  it('reads the first worksheet and keeps a formula cell invalid', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Catalog')
    sheet.addRow(['code', 'title', 'units', 'collegeCode', 'description'])
    sheet.addRow(['IT101', 'Introduction to Computing', 3, 'CICI', ''])
    sheet.addRow(['placeholder', 'Formula course', 3, '', ''])
    sheet.getCell('A3').value = { formula: 'CONCAT("IT","999")' }
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())

    const table = await xlsxToTable(bytes)
    expect(table.rows).toHaveLength(2)
    expect(table.rows[0]?.values.code).toBe('IT101')
    expect(table.rows[1]?.values.code).toBe('=formula')

    const preview = validateCourseImport(table, { colleges: [college()], existing: [] })
    expect(preview.valid).toBe(1)
    expect(preview.invalid).toBe(1)
    expect(preview.rows[1]?.errors.some(error => error.message.includes('Formula'))).toBe(true)
  })
})
