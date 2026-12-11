import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, respond } from '../../../../utils/http'
import { requireEnrollmentWrite, transitionEnrollment } from '../../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// POST /api/enrollment/enrollments/:id/complete
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentWrite(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Enrollment id is required')
  const existing = await prisma.enrollment.findUnique({ where: { id } })
  if (!existing) throw notFound('Enrollment not found')

  const enrollment = await transitionEnrollment(prisma, id, { status: 'completed' })
  await auditWrite(prisma, {
    actor,
    action: 'enrollment_completed',
    targetType: 'enrollment',
    targetId: id,
    userId: existing.userId,
    ...auditContext(event)
  })
  return enrollment
})
