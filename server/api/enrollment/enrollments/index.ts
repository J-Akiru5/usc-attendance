import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { badRequest, defineApiHandler, readJsonBody, respond } from '../../../utils/http'
import { parseTableQuery, skipTake } from '../../../utils/pagination'
import {
  createEnrollment,
  EnrollmentValidationError,
  ENROLLMENT_SELECT,
  requireEnrollmentRead,
  requireEnrollmentWrite
} from '../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../utils/audit'

// ---------------------------------------------------------------------------
// GET  /api/enrollment/enrollments — list/filter (staff or managers)
// POST /api/enrollment/enrollments — create a term enrollment (managers)
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const query = getQuery(event)
    const table = parseTableQuery(query, {
      allowedSort: ['createdAt', 'status', 'totalUnits'],
      defaultSort: 'createdAt',
      defaultDir: 'desc'
    })

    const semesterId = typeof query.semesterId === 'string' ? query.semesterId : ''
    const status = typeof query.status === 'string' ? query.status : ''
    const programId = typeof query.programId === 'string' ? query.programId : ''
    const sectionId = typeof query.sectionId === 'string' ? query.sectionId : ''
    const yearLevel = Number.parseInt(String(query.yearLevel ?? ''), 10)
    const q = table.q?.trim()

    const where = {
      ...(semesterId ? { semesterId } : {}),
      ...(status ? { status } : {}),
      ...(programId ? { programId } : {}),
      ...(sectionId ? { sectionId } : {}),
      ...(Number.isInteger(yearLevel) && yearLevel > 0 ? { yearLevel } : {}),
      ...(q
        ? {
            user: {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { studentProfile: { is: { studentNo: { contains: q, mode: 'insensitive' as const } } } }
              ]
            }
          }
        : {})
    }

    const order = table.sort === 'status'
      ? { status: table.dir }
      : table.sort === 'totalUnits'
        ? { totalUnits: table.dir }
        : { createdAt: table.dir }

    const [total, enrollments] = await Promise.all([
      prisma.enrollment.count({ where }),
      prisma.enrollment.findMany({
        where,
        select: ENROLLMENT_SELECT,
        orderBy: order,
        ...skipTake(table)
      })
    ])
    return { total, page: table.page, pageSize: table.pageSize, enrollments }
  }

  if (method === 'POST') {
    requireEnrollmentWrite(actor)
    const body = await readJsonBody(event) ?? {}
    const userId = typeof body.userId === 'string' ? body.userId.trim() : ''
    const semesterId = typeof body.semesterId === 'string' ? body.semesterId.trim() : ''
    if (!userId || !semesterId) throw badRequest('userId and semesterId are required')

    try {
      const enrollment = await createEnrollment(prisma, {
        userId,
        semesterId,
        collegeId: typeof body.collegeId === 'string' ? body.collegeId : null,
        programId: typeof body.programId === 'string' ? body.programId : null,
        yearLevel: body.yearLevel ? Number(body.yearLevel) : null,
        sectionId: typeof body.sectionId === 'string' ? body.sectionId : null,
        isIrregular: body.isIrregular === true,
        autoFill: body.autoFill === true,
        overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : null
      })
      await auditWrite(prisma, {
        actor,
        action: 'enrollment_created',
        targetType: 'enrollment',
        targetId: enrollment.id,
        userId: enrollment.userId,
        details: { semesterId, autoFill: body.autoFill === true },
        ...auditContext(event)
      })
      return respond(event, 201, enrollment)
    } catch (err) {
      if (err instanceof EnrollmentValidationError) {
        return respond(event, 409, {
          error: 'Enrollment validation failed',
          code: 'enrollment_validation_failed',
          issues: err.issues
        })
      }
      throw err
    }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
