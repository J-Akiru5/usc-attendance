import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { getMethod, getQuery, getRouterParam, setResponseHeader } from 'h3'
import ExcelJS from 'exceljs'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, respond } from '../../../utils/http'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import {
  EXPORT_COLUMNS,
  buildCsvDocument,
  exportFileName,
  parseExportFormat,
  parseExportKind,
  safeExportCell,
  type EnrollmentExportFormat,
  type EnrollmentExportKind
} from '../../../utils/enrollment-import'
import { auditContext, auditWrite } from '../../../utils/audit'

const PAGE_SIZE = 500

type RowGenerator = AsyncGenerator<unknown[]>

const CONTENT_TYPES: Record<EnrollmentExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

function dateText(value: Date | null | undefined): string {
  return value ? value.toISOString() : ''
}

async function* studentRows(): RowGenerator {
  let cursor: string | null = null
  while (true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows: any[] = await prisma.user.findMany({
      where: { role: 'student' },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        name: true,
        email: true,
        active: true,
        createdAt: true,
        studentProfile: {
          select: {
            studentNo: true,
            status: true,
            studentType: true,
            yearLevel: true,
            contactNumber: true,
            college: { select: { code: true } },
            programRef: { select: { code: true } },
            section: { select: { name: true } }
          }
        }
      }
    })
    for (const row of rows) {
      const profile = row.studentProfile
      yield [
        profile?.studentNo ?? '',
        row.name,
        row.email,
        profile?.status ?? '',
        profile?.studentType ?? '',
        profile?.college?.code ?? '',
        profile?.programRef?.code ?? '',
        profile?.yearLevel ?? '',
        profile?.section?.name ?? '',
        profile?.contactNumber ?? '',
        row.active ? 'true' : 'false',
        dateText(row.createdAt)
      ]
    }
    if (rows.length < PAGE_SIZE) break
    cursor = rows[rows.length - 1]!.id
  }
}

async function* courseRows(): RowGenerator {
  let cursor: string | null = null
  while (true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows: any[] = await prisma.course.findMany({
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        code: true,
        title: true,
        units: true,
        description: true,
        archived: true,
        college: { select: { code: true } }
      }
    })
    for (const row of rows) {
      yield [
        row.code,
        row.title,
        row.units,
        row.college?.code ?? '',
        row.description ?? '',
        row.archived ? 'true' : 'false'
      ]
    }
    if (rows.length < PAGE_SIZE) break
    cursor = rows[rows.length - 1]!.id
  }
}

async function* curriculumRows(): RowGenerator {
  let cursor: string | null = null
  while (true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows: any[] = await prisma.programCurriculum.findMany({
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        yearLevel: true,
        term: true,
        required: true,
        program: { select: { code: true, college: { select: { code: true } } } },
        course: { select: { code: true, title: true } }
      }
    })
    for (const row of rows) {
      yield [
        row.program.code,
        row.program.college?.code ?? '',
        row.yearLevel,
        row.term,
        row.course.code,
        row.course.title,
        row.required ? 'true' : 'false'
      ]
    }
    if (rows.length < PAGE_SIZE) break
    cursor = rows[rows.length - 1]!.id
  }
}

async function* enrollmentRows(): RowGenerator {
  let cursor: string | null = null
  while (true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows: any[] = await prisma.enrollmentCourse.findMany({
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        status: true,
        units: true,
        enrollment: {
          select: {
            status: true,
            totalUnits: true,
            user: {
              select: {
                name: true,
                studentProfile: { select: { studentNo: true } }
              }
            },
            semester: { select: { name: true } }
          }
        },
        offering: {
          select: {
            course: { select: { code: true, title: true } },
            section: { select: { name: true } }
          }
        }
      }
    })
    for (const row of rows) {
      yield [
        row.enrollment.user.studentProfile?.studentNo ?? '',
        row.enrollment.user.name,
        row.enrollment.semester.name,
        row.enrollment.status,
        row.offering.course.code,
        row.offering.course.title,
        row.offering.section?.name ?? '',
        row.status,
        row.units,
        row.enrollment.totalUnits
      ]
    }
    if (rows.length < PAGE_SIZE) break
    cursor = rows[rows.length - 1]!.id
  }
}

function rowsFor(kind: EnrollmentExportKind): RowGenerator {
  if (kind === 'students') return studentRows()
  if (kind === 'courses') return courseRows()
  if (kind === 'curriculum') return curriculumRows()
  return enrollmentRows()
}

async function buildXlsx(headers: readonly string[], rows: RowGenerator): Promise<{ body: Buffer, rows: number }> {
  const stream = new PassThrough()
  const chunks: Buffer[] = []
  stream.on('data', (chunk: Buffer) => chunks.push(chunk))

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true })
  const sheet = workbook.addWorksheet('Export', { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = headers.map(header => ({ width: Math.min(40, Math.max(12, header.length + 4)) }))

  const header = sheet.addRow([...headers])
  header.font = { bold: true }
  header.commit()

  let count = 0
  for await (const row of rows) {
    sheet.addRow(row.map(safeExportCell)).commit()
    count += 1
  }
  sheet.commit()
  await workbook.commit()
  await once(stream, 'end')

  return { body: Buffer.concat(chunks), rows: count }
}

/**
 * GET /api/enrollment/export/:kind?format=csv|xlsx
 *
 * `kind` is students, courses, curriculum or enrollments. The caller must hold
 * enrollment read access. Rows are read in pages of 500; CSV/XLSX cells are
 * passed through `safeExportCell`, so a value that starts with `=`, `+`, `-` or
 * `@` can never become a formula. The exports contain no tokens, storage keys
 * or auth identifiers.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentRead(actor)

  const kind = parseExportKind(getRouterParam(event, 'kind'))
  const format = parseExportFormat(getQuery(event).format)
  const headers = EXPORT_COLUMNS[kind]

  let body: Buffer
  let rows: number
  if (format === 'xlsx') {
    const built = await buildXlsx(headers, rowsFor(kind))
    body = built.body
    rows = built.rows
  } else {
    const collected: unknown[][] = []
    for await (const row of rowsFor(kind)) {
      collected.push(row)
    }
    body = Buffer.from(buildCsvDocument(headers, collected), 'utf8')
    rows = collected.length
  }

  await auditWrite(prisma, {
    actor,
    action: 'enrollment_export_downloaded',
    targetType: 'export',
    targetId: kind,
    details: { kind, format, rows },
    ...auditContext(event)
  })

  // h3 keeps a preset Content-Type, so the CSV/XLSX type survives the send.
  setResponseHeader(event, 'Content-Type', CONTENT_TYPES[format])
  setResponseHeader(event, 'Content-Disposition', `attachment; filename="${exportFileName(kind, format)}"`)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')

  return body
})
