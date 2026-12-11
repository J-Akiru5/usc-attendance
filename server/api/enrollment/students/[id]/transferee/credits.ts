import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../../utils/http'
import { requireSettingsManager } from '../../../../../utils/retention'
import { normalizeCourseCode, normalizeCourseTitle, parseUnits } from '../../../../../utils/enrollment-domain'
import { auditContext, auditWrite } from '../../../../../utils/audit'

const STATUSES = ['credited', 'pending', 'rejected']

// ---------------------------------------------------------------------------
// GET/POST /api/enrollment/students/:id/transferee/credits
//   A credited course whose courseId matches a prerequisite satisfies it.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Student id is required')

  const method = getMethod(event)
  const record = await prisma.transfereeRecord.findUnique({ where: { userId: id }, select: { id: true } })
  if (!record) throw notFound('Create the transferee record first')

  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const credits = await prisma.transferredCourse.findMany({
      where: { transfereeRecordId: record.id },
      orderBy: { createdAt: 'desc' }
    })
    return { credits }
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(actor)

  const body = await readJsonBody(event) ?? {}
  const courseCode = normalizeCourseCode(body.courseCode)
  const courseTitle = normalizeCourseTitle(body.courseTitle)
  const units = parseUnits(body.units)
  const grade = typeof body.grade === 'string' ? body.grade.trim().slice(0, 10) || null : null
  const creditedTerm = typeof body.creditedTerm === 'string' ? body.creditedTerm.trim().slice(0, 20) || null : null
  const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : 'credited'
  if (!STATUSES.includes(status)) throw badRequest(`Status must be one of ${STATUSES.join(', ')}`)

  let courseId: string | null = null
  if (typeof body.courseId === 'string' && body.courseId.trim()) {
    const course = await prisma.course.findUnique({ where: { id: body.courseId.trim() }, select: { id: true } })
    if (!course) throw notFound('Course not found')
    courseId = course.id
  }

  const credit = await prisma.transferredCourse.create({
    data: {
      transfereeRecordId: record.id,
      courseId,
      courseCode,
      courseTitle,
      units,
      grade,
      creditedTerm,
      status
    }
  })

  await auditWrite(prisma, {
    actor,
    action: 'transferee_credit_added',
    targetType: 'student',
    targetId: id,
    userId: id,
    details: { creditId: credit.id, courseCode, units, status },
    ...auditContext(event)
  })

  return respond(event, 201, credit)
})
