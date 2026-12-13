import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { activateSemester } from '../../../../utils/semesters'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// POST /api/enrollment/semesters/:id/activate — exactly one current term
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireSettingsManager(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Semester id is required')

  const semester = await activateSemester(prisma, id)
  await auditWrite(prisma, {
    actor,
    action: 'enrollment_semester_activated',
    targetType: 'semester',
    targetId: id,
    details: { name: semester.name },
    ...auditContext(event)
  })
  return semester
})
