import { getMethod, getQuery, setResponseHeader } from 'h3'
import type { Prisma } from '@prisma/client'
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib'
import QRCode from 'qrcode'
import { prisma } from '../../utils/prisma'
import { authenticate } from '../../utils/auth'
import { badRequest, defineApiHandler, HttpError, notFound, respond } from '../../utils/http'
import { auditContext, auditWrite } from '../../utils/audit'
import { requireCapability } from '../../utils/rbac'
import { issueStudentQrToken, studentQrSecret } from '../../utils/student-qr'
import { resolveCurrentSemester } from '../../utils/semesters'

/**
 * GET /api/enrollment/qr-sheet?format=pdf|png&semesterId=&sectionId=&courseId=&studentId=
 *
 * Manager-only printable student-ID QR sheets (D-ENR-07). A label carries the
 * student's name, student number, program/year/section, the QR and the line
 * "USC Student ID — scan in the portal". Contact details, fines and grades are
 * deliberately absent: a sheet is left on a desk, photographed and reprinted.
 *
 * PDF is a Letter sheet of 3 × 8 labels (24 per page). PNG is a single student's
 * QR, for a reprint at the desk. Credentials are issued on demand so a sheet is
 * never generated with a blank QR; revoked credentials are skipped (PDF) or
 * refused (PNG) until they are regenerated.
 */

const MAX_SHEET_STUDENTS = 500
const COLUMNS = 3
const ROWS = 8
const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 24
const GUTTER = 8
const LABEL_WIDTH = (PAGE_WIDTH - MARGIN * 2 - GUTTER * (COLUMNS - 1)) / COLUMNS
const LABEL_HEIGHT = (PAGE_HEIGHT - MARGIN * 2 - GUTTER * (ROWS - 1)) / ROWS
const QR_SIZE = 62

const QR_OPTIONS = {
  type: 'png' as const,
  errorCorrectionLevel: 'M' as const,
  margin: 1,
  width: 320
}

/** Only the characters pdf-lib's WinAnsi fonts can draw; common punctuation is kept. */
function printable(value: string): string {
  return value.replace(/[^\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2026\u00B7]/g, '?')
}

/** A line that fits a label column, with a plain three-dot ellipsis when it does not. */
function fitText(font: PDFFont, value: string, size: number, maxWidth: number): string {
  const text = printable(value)
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text
  let cut = text
  while (cut.length > 0 && font.widthOfTextAtSize(`${cut}...`, size) > maxWidth) {
    cut = cut.slice(0, -1)
  }
  return `${cut}...`
}

function placementLine(profile: {
  yearLevel: number | null
  programRef: { code: string, name: string } | null
  section: { name: string } | null
}): string {
  const program = profile.programRef?.code ?? null
  const year = profile.yearLevel ? `Year ${profile.yearLevel}` : null
  const section = profile.section?.name ?? null
  return [program, year, section].filter((part): part is string => !!part).join(' · ')
}

interface SheetStudent {
  id: string
  name: string
  credential: { version: number, issuedAt: Date, revokedAt: Date | null }
}

function idQuery(value: unknown, label: string): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text.length > 64) throw badRequest(`${label} is not valid`)
  return text
}

export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const actor = await authenticate(event)
  requireCapability(actor, 'settings.manage')

  const secret = studentQrSecret()
  if (!secret) {
    console.error('[student-qr] STUDENT_QR_SECRET and QR_SECRET are both unset — refusing to generate a sheet')
    throw new HttpError(503, 'Student QR signing is not configured on this server.')
  }

  const query = getQuery(event)
  const format = typeof query.format === 'string' ? query.format.trim().toLowerCase() : 'pdf'
  if (format !== 'pdf' && format !== 'png') throw badRequest('format must be "pdf" or "png"')

  const studentId = idQuery(query.studentId, 'studentId')
  const sectionId = idQuery(query.sectionId, 'sectionId')
  if (format === 'png' && !studentId) throw badRequest('A PNG export needs a studentId')

  let semesterId = idQuery(query.semesterId, 'semesterId')
  const courseId = idQuery(query.courseId, 'courseId')
  if (!semesterId && courseId) {
    // A course belongs to a semester; default to the current term so a course
    // picker cannot silently mix terms.
    semesterId = (await resolveCurrentSemester(prisma))?.id ?? ''
  }

  const profileFilter: Prisma.StudentProfileWhereInput = { status: 'active' }
  if (sectionId) profileFilter.sectionId = sectionId

  const enrollmentFilter: Prisma.UserWhereInput = semesterId || courseId
    ? {
        enrollments: {
          some: {
            status: 'enrolled',
            ...(semesterId ? { semesterId } : {}),
            ...(courseId
              ? { lines: { some: { status: 'enrolled', offering: { courseId } } } }
              : {})
          }
        }
      }
    : {}

  const where: Prisma.UserWhereInput = {
    role: 'student',
    active: true,
    studentProfile: { is: profileFilter },
    ...(studentId ? { id: studentId } : {}),
    ...enrollmentFilter
  }

  const total = await prisma.user.count({ where })
  if (total === 0) throw notFound('No active students match that sheet')
  if (total > MAX_SHEET_STUDENTS) {
    throw badRequest(`That sheet matches ${total} students. Narrow it to ${MAX_SHEET_STUDENTS} or fewer (add a section, semester or course).`)
  }

  const rows = await prisma.user.findMany({
    where,
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      studentProfile: {
        select: {
          studentNo: true,
          yearLevel: true,
          programRef: { select: { code: true, name: true } },
          section: { select: { name: true } }
        }
      },
      qrCredential: { select: { version: true, issuedAt: true, revokedAt: true } }
    }
  })

  // Issue credentials on demand so a sheet never carries a blank QR.
  const missing = rows.filter(row => !row.qrCredential).map(row => row.id)
  if (missing.length > 0) {
    await prisma.studentQrCredential.createMany({
      data: missing.map(userId => ({
        userId,
        version: 1,
        issuedAt: new Date(),
        issuedBy: actor.id
      })),
      skipDuplicates: true
    })
  }
  const credentials = missing.length > 0
    ? await prisma.studentQrCredential.findMany({
        where: { userId: { in: missing } },
        select: { userId: true, version: true, issuedAt: true, revokedAt: true }
      })
    : []
  const credentialByUser = new Map(credentials.map(row => [row.userId, row]))

  const sheets: SheetStudent[] = []
  let skippedRevoked = 0
  for (const row of rows) {
    const credential = row.qrCredential ?? credentialByUser.get(row.id) ?? null
    if (!credential) continue
    if (credential.revokedAt) {
      skippedRevoked += 1
      continue
    }
    sheets.push({
      id: row.id,
      name: row.name,
      credential: { version: credential.version, issuedAt: credential.issuedAt, revokedAt: credential.revokedAt }
    })
  }

  if (sheets.length === 0) {
    if (studentId) throw new HttpError(409, 'That student QR is revoked — regenerate it before printing.')
    throw new HttpError(409, 'Every matching student QR is revoked — regenerate one before printing.')
  }

  const byId = new Map(rows.map(row => [row.id, row]))
  const tokenFor = (student: SheetStudent) => issueStudentQrToken(
    { userId: student.id, version: student.credential.version, issuedAt: student.credential.issuedAt },
    secret
  )

  const audit = () => auditWrite(prisma, {
    actor,
    action: 'student_qr_sheet_generated',
    targetType: 'qr_sheet',
    targetId: studentId || sectionId || semesterId || courseId || 'all',
    details: {
      format,
      count: sheets.length,
      skippedRevoked,
      issuedCredentials: missing.length,
      filters: {
        semester: !!semesterId,
        section: !!sectionId,
        course: !!courseId,
        student: !!studentId
      }
    },
    ...auditContext(event)
  })

  if (format === 'png') {
    const student = sheets[0]!
    const png = await QRCode.toBuffer(tokenFor(student), QR_OPTIONS)
    await audit()
    setResponseHeader(event, 'Content-Type', 'image/png')
    setResponseHeader(event, 'Content-Disposition', 'attachment; filename="student-qr.png"')
    setResponseHeader(event, 'Cache-Control', 'private, no-store, max-age=0')
    setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
    return respond(event, 200, png)
  }

  const pdf = await PDFDocument.create()
  pdf.setTitle('USC Student ID QR sheet')
  pdf.setCreator('USC Attendance Portal')
  pdf.setProducer('USC Attendance Portal')
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)

  const textX = QR_SIZE + 11
  const textWidth = LABEL_WIDTH - textX - 5
  const labelsPerPage = COLUMNS * ROWS

  for (let index = 0; index < sheets.length; index += 1) {
    const slot = index % labelsPerPage
    if (slot === 0) pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    const page = pdf.getPage(pdf.getPageCount() - 1)
    const student = sheets[index]!
    const profile = byId.get(student.id)?.studentProfile

    const column = slot % COLUMNS
    const row = Math.floor(slot / COLUMNS)
    const x = MARGIN + column * (LABEL_WIDTH + GUTTER)
    const y = PAGE_HEIGHT - MARGIN - (row + 1) * LABEL_HEIGHT - row * GUTTER

    page.drawRectangle({
      x,
      y,
      width: LABEL_WIDTH,
      height: LABEL_HEIGHT,
      borderColor: rgb(0.85, 0.84, 0.8),
      borderWidth: 0.6
    })

    const qrPng = await QRCode.toBuffer(tokenFor(student), QR_OPTIONS)
    const image = await pdf.embedPng(qrPng)
    page.drawImage(image, {
      x: x + 5,
      y: y + (LABEL_HEIGHT - QR_SIZE) / 2,
      width: QR_SIZE,
      height: QR_SIZE
    })

    page.drawText(fitText(bold, student.name, 8.4, textWidth), {
      x: x + textX,
      y: y + 72,
      size: 8.4,
      font: bold,
      color: rgb(0.08, 0.16, 0.31)
    })
    page.drawText(fitText(regular, profile?.studentNo ?? 'No student number', 7.4, textWidth), {
      x: x + textX,
      y: y + 60,
      size: 7.4,
      font: regular,
      color: rgb(0.11, 0.11, 0.11)
    })
    page.drawText(fitText(regular, profile ? placementLine(profile) : '', 6.5, textWidth), {
      x: x + textX,
      y: y + 48,
      size: 6.5,
      font: regular,
      color: rgb(0.36, 0.4, 0.45)
    })
    page.drawText(fitText(regular, 'USC Student ID — scan in the portal', 5.2, textWidth), {
      x: x + textX,
      y: y + 9,
      size: 5.2,
      font: regular,
      color: rgb(0.54, 0.47, 0.29)
    })
  }

  const bytes = await pdf.save()
  await audit()
  setResponseHeader(event, 'Content-Type', 'application/pdf')
  setResponseHeader(event, 'Content-Disposition', 'attachment; filename="student-qr-sheet.pdf"')
  setResponseHeader(event, 'Cache-Control', 'private, no-store, max-age=0')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'X-Qr-Sheet-Count', String(sheets.length))
  setResponseHeader(event, 'X-Qr-Sheet-Skipped-Revoked', String(skippedRevoked))
  return respond(event, 200, bytes)
})
