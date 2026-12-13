import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody } from '../../../../../utils/http'
import {
  completeEnrollmentLine,
  dropEnrollmentLine,
  requireEnrollmentWrite
} from '../../../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../../../utils/audit'

// ---------------------------------------------------------------------------
// PATCH/DELETE /api/enrollment/enrollments/:id/lines/:lineId
//   PATCH { status: 'dropped'|'completed', reason?, override? }
//   DELETE is an alias for a drop with a reason.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  requireEnrollmentWrite(actor)

  const enrollmentId = getRouterParam(event, 'id') ?? ''
  const lineId = getRouterParam(event, 'lineId') ?? ''
  if (!enrollmentId || !lineId) throw badRequest('Enrollment and line ids are required')

  const line = await prisma.enrollmentCourse.findFirst({
    where: { id: lineId, enrollmentId },
    include: { enrollment: { select: { userId: true } } }
  })
  if (!line) throw notFound('Enrollment line not found')

  const method = getMethod(event)
  const body = method === 'DELETE' ? (await readJsonBody(event) ?? {}) : (await readJsonBody(event) ?? {})
  const status = method === 'DELETE' ? 'dropped' : String(body.status ?? '')
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''

  if (status === 'completed') {
    const completed = await completeEnrollmentLine(prisma, enrollmentId, lineId)
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_line_completed',
      targetType: 'enrollment',
      targetId: enrollmentId,
      userId: line.enrollment.userId,
      details: { lineId },
      ...auditContext(event)
    })
    return completed
  }

  if (status !== 'dropped') throw badRequest('status must be dropped or completed')
  if (!reason) throw badRequest('A drop reason is required')

  const result = await dropEnrollmentLine(prisma, enrollmentId, lineId, {
    reason,
    override: body.override === true
  })
  await auditWrite(prisma, {
    actor,
    action: 'enrollment_line_dropped',
    targetType: 'enrollment',
    targetId: enrollmentId,
    userId: line.enrollment.userId,
    details: { lineId, reason, promotedLineId: result.promoted?.id ?? null },
    ...auditContext(event)
  })
  return result
})
