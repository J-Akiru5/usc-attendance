import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireEnrollmentWrite, transitionEnrollment } from '../../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// POST /api/enrollment/enrollments/:id/drop  { reason, override? }
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentWrite(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Enrollment id is required')
  const existing = await prisma.enrollment.findUnique({ where: { id } })
  if (!existing) throw notFound('Enrollment not found')

  const body = await readJsonBody(event) ?? {}
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!reason) throw badRequest('A drop reason is required')

  const enrollment = await transitionEnrollment(prisma, id, {
    status: 'dropped',
    reason,
    override: body.override === true
  })
  await auditWrite(prisma, {
    actor,
    action: 'enrollment_dropped',
    targetType: 'enrollment',
    targetId: id,
    userId: existing.userId,
    details: { reason },
    ...auditContext(event)
  })
  return enrollment
})
