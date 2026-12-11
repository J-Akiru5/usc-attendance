import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../../utils/prisma'
import { authenticate } from '../../../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../../../utils/http'
import { requireSettingsManager } from '../../../../../../utils/retention'
import { normalizeCourseCode, normalizeCourseTitle, parseUnits } from '../../../../../../utils/enrollment-domain'
import { auditContext, auditWrite } from '../../../../../../utils/audit'

const STATUSES = ['credited', 'pending', 'rejected']

// ---------------------------------------------------------------------------
// PATCH/DELETE /api/enrollment/students/:id/transferee/credits/:creditId
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  requireSettingsManager(actor)

  const id = getRouterParam(event, 'id') ?? ''
  const creditId = getRouterParam(event, 'creditId') ?? ''
  if (!id || !creditId) throw badRequest('Student and credit ids are required')

  const record = await prisma.transfereeRecord.findUnique({ where: { userId: id }, select: { id: true } })
  if (!record) throw notFound('Transferee record not found')

  const existing = await prisma.transferredCourse.findFirst({
    where: { id: creditId, transfereeRecordId: record.id }
  })
  if (!existing) throw notFound('Credit not found')

  const method = getMethod(event)
  if (method === 'DELETE') {
    await prisma.transferredCourse.delete({ where: { id: creditId } })
    await auditWrite(prisma, {
      actor,
      action: 'transferee_credit_removed',
      targetType: 'student',
      targetId: id,
      userId: id,
      details: { creditId, courseCode: existing.courseCode },
      ...auditContext(event)
    })
    return { deleted: true }
  }

  if (method !== 'PATCH') return respond(event, 405, { error: 'Method not allowed' })
  const body = await readJsonBody(event) ?? {}
  const data: Record<string, unknown> = {}
  if (body.courseCode !== undefined) data.courseCode = normalizeCourseCode(body.courseCode)
  if (body.courseTitle !== undefined) data.courseTitle = normalizeCourseTitle(body.courseTitle)
  if (body.units !== undefined) data.units = parseUnits(body.units)
  if (body.grade !== undefined) data.grade = typeof body.grade === 'string' ? body.grade.trim().slice(0, 10) || null : null
  if (body.creditedTerm !== undefined) data.creditedTerm = typeof body.creditedTerm === 'string' ? body.creditedTerm.trim().slice(0, 20) || null : null
  if (body.status !== undefined) {
    const status = String(body.status).trim().toLowerCase()
    if (!STATUSES.includes(status)) throw badRequest(`Status must be one of ${STATUSES.join(', ')}`)
    data.status = status
  }
  if (body.courseId !== undefined) {
    if (body.courseId === null || body.courseId === '') {
      data.courseId = null
    } else {
      const course = await prisma.course.findUnique({ where: { id: String(body.courseId) }, select: { id: true } })
      if (!course) throw notFound('Course not found')
      data.courseId = course.id
    }
  }

  const updated = await prisma.transferredCourse.update({ where: { id: creditId }, data })
  await auditWrite(prisma, {
    actor,
    action: 'transferee_credit_updated',
    targetType: 'student',
    targetId: id,
    userId: id,
    details: { creditId, fields: Object.keys(data) },
    ...auditContext(event)
  })
  return updated
})
