import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../utils/http'
import { parsePlacement, resolvePlacement } from '../../../utils/academic'
import {
  EnrollmentValidationError,
  ENROLLMENT_SELECT,
  requireEnrollmentRead,
  requireEnrollmentWrite,
  transitionEnrollment
} from '../../../utils/enrollment'
import { auditContext, auditWrite } from '../../../utils/audit'

// ---------------------------------------------------------------------------
// GET/PATCH/DELETE /api/enrollment/enrollments/:id
//   GET    — detail (read)
//   PATCH  — placement or status transition (manager)
//   DELETE — cancel, with a reason (manager)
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
    return enrollment
  }

  if (method === 'PATCH') {
    requireEnrollmentWrite(actor)
    const existing = await prisma.enrollment.findUnique({ where: { id } })
    if (!existing) throw notFound('Enrollment not found')

    const body = await readJsonBody(event) ?? {}
    const touchesPlacement = ['collegeId', 'programId', 'yearLevel', 'sectionId'].some(key => body[key] !== undefined)
    if (touchesPlacement) {
      const resolved = await resolvePlacement(prisma, parsePlacement(body))
      await prisma.enrollment.update({
        where: { id },
        data: resolved
          ? {
              collegeId: resolved.collegeId,
              programId: resolved.programId,
              yearLevel: resolved.yearLevel,
              sectionId: resolved.sectionId
            }
          : { collegeId: null, programId: null, yearLevel: null, sectionId: null }
      })
    }

    if (body.status !== undefined) {
      try {
        await transitionEnrollment(prisma, id, {
          status: String(body.status),
          reason: typeof body.reason === 'string' ? body.reason : null,
          override: body.override === true
        })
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

    const enrollment = await prisma.enrollment.findUnique({ where: { id }, select: ENROLLMENT_SELECT })
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_updated',
      targetType: 'enrollment',
      targetId: id,
      userId: existing.userId,
      details: { fields: Object.keys(body) },
      ...auditContext(event)
    })
    return enrollment
  }

  if (method === 'DELETE') {
    requireEnrollmentWrite(actor)
    const existing = await prisma.enrollment.findUnique({ where: { id } })
    if (!existing) throw notFound('Enrollment not found')
    const body = await readJsonBody(event) ?? {}
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (!reason) throw badRequest('A cancellation reason is required')

    const enrollment = await transitionEnrollment(prisma, id, {
      status: 'cancelled',
      reason,
      override: body.override === true
    })
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_cancelled',
      targetType: 'enrollment',
      targetId: id,
      userId: existing.userId,
      details: { reason },
      ...auditContext(event)
    })
    return enrollment
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
