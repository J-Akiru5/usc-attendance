import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, readJsonBody, respond } from '../../../../utils/http'
import { previewEnrollmentLines, requireEnrollmentWrite } from '../../../../utils/enrollment'

// ---------------------------------------------------------------------------
// POST /api/enrollment/enrollments/:id/validate
//   { offeringIds: string[], override?: boolean } — dry run, no writes
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentWrite(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Enrollment id is required')
  const body = await readJsonBody(event) ?? {}
  const offeringIds = Array.isArray(body.offeringIds)
    ? body.offeringIds.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    : []
  if (offeringIds.length === 0) throw badRequest('offeringIds must be a non-empty array')

  return {
    enrollmentId: id,
    results: await previewEnrollmentLines(prisma, id, offeringIds, body.override === true)
  }
})
