import { randomUUID } from 'node:crypto'
import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { HttpError, defineApiHandler, isUniqueViolation, readJsonBody, respond } from '../../../utils/http'
import { requireAnyCapability } from '../../../utils/rbac'
import {
  buildStudentCreateTable,
  normalizeImportEmail,
  validateStudentImport,
  type StudentImportData,
  type StudentImportRecord
} from '../../../utils/enrollment-import'
import { auditContext, auditWrite } from '../../../utils/audit'
import { buildStudentWhere, normalizeStudentNo, STUDENT_LIST_SELECT } from '../../../utils/students'
import { orderBy as orderByFor, parseTableQuery, skipTake } from '../../../utils/pagination'

/**
 * GET /api/enrollment/students
 * The canonical student list (D-ENR-10). Staff read-only; writes live on the
 * status/placement/transferee routes.
 *
 * Filters: status, studentType, collegeId, programId, yearLevel, sectionId,
 * active, q, page, pageSize, sort, dir.
 *
 * POST /api/enrollment/students
 * Provision one student before enrollment. Staff (`staff.access`) and managers
 * (`settings.manage`) may create; the row follows the same validation as the
 * student import. Creation only: an existing student number is a 409 and is
 * never updated through this route.
 */

function normalizedStudentNo(value: string): string | null {
  try {
    return normalizeStudentNo(value)
  } catch {
    return null
  }
}

function normalizedEmail(value: string): string | null {
  try {
    return normalizeImportEmail(value)
  } catch {
    return null
  }
}

/** `target` is a column list or an index name, so match either spelling. */
function uniqueViolationTarget(err: unknown): string {
  const target = (err as { meta?: { target?: unknown } }).meta?.target
  const text = Array.isArray(target) ? target.map(String).join(',') : String(target ?? '')
  return text.toLowerCase()
}

export default defineApiHandler(async (event) => {
  const method = getMethod(event)
  if (method !== 'GET' && method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })

  if (method === 'GET') {
    const actor = await authenticate(event)
    requireEnrollmentRead(actor)

    const query = getQuery(event)
    const table = parseTableQuery(query, {
      allowedSort: ['name', 'email', 'createdAt', 'studentNo', 'yearLevel', 'status', 'studentType'],
      defaultSort: 'name',
      defaultDir: 'asc'
    })

    const yearLevel = Number.parseInt(String(query.yearLevel ?? ''), 10)
    const activeRaw = String(query.active ?? '')
    const where = buildStudentWhere({
      status: typeof query.status === 'string' ? query.status : null,
      studentType: typeof query.studentType === 'string' ? query.studentType : null,
      collegeId: typeof query.collegeId === 'string' ? query.collegeId : null,
      programId: typeof query.programId === 'string' ? query.programId : null,
      yearLevel: Number.isInteger(yearLevel) && yearLevel > 0 ? yearLevel : null,
      sectionId: typeof query.sectionId === 'string' ? query.sectionId : null,
      active: activeRaw === 'true' ? true : activeRaw === 'false' ? false : null,
      q: table.q
    })

    const order = table.sort === 'studentNo'
      ? { studentProfile: { studentNo: table.dir } }
      : table.sort === 'yearLevel'
        ? { studentProfile: { yearLevel: table.dir } }
        : table.sort === 'status'
          ? { studentProfile: { status: table.dir } }
          : table.sort === 'studentType'
            ? { studentProfile: { studentType: table.dir } }
            : orderByFor(table, { name: 'asc' })

    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        select: STUDENT_LIST_SELECT,
        orderBy: order,
        ...skipTake(table)
      })
    ])

    return { total, page: table.page, pageSize: table.pageSize, students: rows }
  }

  const actor = await authenticate(event)
  requireAnyCapability(actor, ['staff.access', 'settings.manage'])

  const body = await readJsonBody<Record<string, unknown>>(event) ?? {}
  const table = buildStudentCreateTable(body)
  const row = table.rows[0]!
  const studentNo = normalizedStudentNo(row.values.studentno ?? '')
  const email = normalizedEmail(row.values.email ?? '')

  const [colleges, programs, sections, existingProfile, emailOwner] = await Promise.all([
    prisma.college.findMany({ select: { id: true, code: true, archived: true } }),
    prisma.program.findMany({ select: { id: true, code: true, collegeId: true, yearLevels: true, archived: true } }),
    prisma.section.findMany({ select: { id: true, name: true, programId: true, yearLevel: true, archived: true } }),
    studentNo
      ? prisma.studentProfile.findUnique({
          where: { studentNo },
          select: {
            studentNo: true,
            status: true,
            studentType: true,
            contactNumber: true,
            collegeId: true,
            programId: true,
            yearLevel: true,
            sectionId: true,
            user: { select: { id: true, email: true, name: true } }
          }
        })
      : Promise.resolve(null),
    email
      ? prisma.user.findUnique({ where: { email }, select: { id: true, email: true } })
      : Promise.resolve(null)
  ])

  const matchingStudent: StudentImportRecord | null = existingProfile
    ? {
        id: existingProfile.user.id,
        studentNo: existingProfile.studentNo,
        email: existingProfile.user.email,
        name: existingProfile.user.name,
        collegeId: existingProfile.collegeId,
        programId: existingProfile.programId,
        yearLevel: existingProfile.yearLevel,
        sectionId: existingProfile.sectionId,
        status: existingProfile.status,
        studentType: existingProfile.studentType,
        contactNumber: existingProfile.contactNumber
      }
    : null

  // Create-only: an existing student number is never updated through this route.
  if (existingProfile) {
    throw new HttpError(409, 'A student with that student number already exists')
  }

  const preview = validateStudentImport(table, {
    colleges,
    programs,
    sections,
    students: matchingStudent ? [matchingStudent] : [],
    emails: emailOwner ? [emailOwner] : [],
    allowNew: true
  })

  const result = preview.rows[0]
  if (!result || result.action !== 'create' || !result.data) {
    if (result?.action === 'update') {
      throw new HttpError(409, 'A student with that student number already exists')
    }
    return respond(event, 400, {
      error: 'The student could not be created. Fix the highlighted fields and try again.',
      errors: preview.errors
    })
  }

  const data: StudentImportData = result.data
  const name = data.name
  const studentEmail = data.email
  if (!name || !studentEmail) {
    return respond(event, 400, {
      error: 'A new student needs a full name and an email address.',
      errors: preview.errors
    })
  }

  const now = new Date()
  try {
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          id: randomUUID(),
          email: studentEmail,
          name,
          position: 'Student',
          role: 'student',
          authId: null,
          provisioned: true,
          active: true,
          studentProfile: {
            create: {
              studentNo: data.studentNo,
              status: data.status,
              studentType: data.studentType,
              collegeId: data.collegeId,
              programId: data.programId,
              yearLevel: data.yearLevel,
              sectionId: data.sectionId,
              contactNumber: data.contactNumber,
              statusChangedAt: now,
              statusNote: 'Created from the enrollment portal',
              graduatedAt: data.status === 'graduated' ? now : null
            }
          }
        },
        select: { id: true }
      })

      await auditWrite(tx, {
        actor,
        action: 'student_created',
        targetType: 'student',
        targetId: user.id,
        details: {
          studentNo: data.studentNo,
          collegeId: data.collegeId,
          programId: data.programId,
          yearLevel: data.yearLevel,
          sectionId: data.sectionId,
          status: data.status,
          studentType: data.studentType
        },
        ...auditContext(event)
      })

      return user
    })

    return respond(event, 201, {
      id: created.id,
      studentNo: data.studentNo,
      name,
      email: studentEmail
    })
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      const target = uniqueViolationTarget(err)
      if (target.includes('email')) throw new HttpError(409, 'That email address is already in use')
      throw new HttpError(409, 'A student with that student number already exists')
    }
    throw err
  }
})
