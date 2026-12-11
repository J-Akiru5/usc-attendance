import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../utils/http'
import {
  addEnrollmentLine,
  EnrollmentValidationError,
  ENROLLMENT_SELECT,
  requireEnrollmentRead,
  requireEnrollmentWrite
} from '../../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// GET/POST /api/enrollment/enrollments/:id/lines
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Enrollment id is required')
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const enrollment = await prisma.enrollment.findUnique({ where: { id }, select: ENROLLMENT_SELECT })
    if (!enrollment) throw notFound('Enrollment not found')
    return { lines: enrollment.lines, totalUnits: enrollment.totalUnits }
  }

  if (method === 'POST') {
    requireEnrollmentWrite(actor)
    const body = await readJsonBody(event) ?? {}
    const offeringId = typeof body.offeringId === 'string' ? body.offeringId.trim() : ''
    if (!offeringId) throw badRequest('offeringId is required')

    try {
      const result = await addEnrollmentLine(prisma, id, {
        offeringId,
        overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : null
      })
      await auditWrite(prisma, {
        actor,
        action: result.waitlisted ? 'enrollment_line_waitlisted' : 'enrollment_line_added',
        targetType: 'enrollment',
        targetId: id,
        details: { lineId: result.line.id, offeringId },
        ...auditContext(event)
      })
      return respond(event, 201, result)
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
