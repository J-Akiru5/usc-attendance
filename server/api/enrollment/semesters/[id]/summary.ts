import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, respond } from '../../../../utils/http'
import { semesterSummary } from '../../../../utils/semesters'

// ---------------------------------------------------------------------------
// GET /api/enrollment/semesters/:id/summary — counts for the overview
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentRead(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Semester id is required')
  const semester = await prisma.semester.findUnique({ where: { id }, select: { id: true } })
  if (!semester) throw notFound('Semester not found')

  return semesterSummary(prisma, id)
})
