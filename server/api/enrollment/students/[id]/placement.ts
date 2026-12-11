import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { parsePlacement, resolvePlacement } from '../../../../utils/academic'
import { parseStudentType } from '../../../../utils/enrollment-domain'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// PATCH /api/enrollment/students/:id/placement
//   { collegeId, programId, yearLevel, sectionId, studentType? }
//   Managers only. Clearing every placement field wipes it; a transferee may
//   have no block section.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'PATCH') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireSettingsManager(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Student id is required')

  const existing = await prisma.user.findFirst({
    where: { id, role: 'student' },
    include: { studentProfile: true }
  })
  if (!existing?.studentProfile) throw notFound('Student not found')

  const body = await readJsonBody(event) ?? {}
  const placement = parsePlacement(body)
  const resolved = await resolvePlacement(prisma, placement)

  const data: {
    collegeId: string | null
    programId: string | null
    yearLevel: number | null
    sectionId: string | null
    studentType?: string
  } = resolved
    ? {
        collegeId: resolved.collegeId,
        programId: resolved.programId,
        yearLevel: resolved.yearLevel,
        sectionId: resolved.sectionId
      }
    : { collegeId: null, programId: null, yearLevel: null, sectionId: null }

  if (body.studentType !== undefined) data.studentType = parseStudentType(body.studentType)

  const updated = await prisma.studentProfile.update({ where: { userId: id }, data })
  await auditWrite(prisma, {
    actor,
    action: 'student_placement_updated',
    targetType: 'student',
    targetId: id,
    userId: id,
    details: { placement: data },
    ...auditContext(event)
  })
  return updated
})
