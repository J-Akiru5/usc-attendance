import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, respond } from '../../../../../utils/http'
import { requireSettingsManager } from '../../../../../utils/retention'
import { auditContext, auditWrite } from '../../../../../utils/audit'

// ---------------------------------------------------------------------------
// DELETE /api/enrollment/courses/:id/prerequisites/:prerequisiteId
//
// `:prerequisiteId` is the prerequisite course id. For convenience an edge id
// is accepted too (a printed/old link may use it).
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'DELETE') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const courseId = getRouterParam(event, 'id') ?? ''
  const prerequisiteId = getRouterParam(event, 'prerequisiteId') ?? ''
  if (!courseId || !prerequisiteId) throw badRequest('Course and prerequisite ids are required')

  const course = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true } })
  if (!course) throw notFound('Course not found')

  const edge = await prisma.coursePrerequisite.findUnique({
    where: { courseId_prerequisiteCourseId: { courseId, prerequisiteCourseId: prerequisiteId } },
    include: { prerequisite: { select: { code: true, title: true } } }
  }) ?? await prisma.coursePrerequisite.findFirst({
    where: { id: prerequisiteId, courseId },
    include: { prerequisite: { select: { code: true, title: true } } }
  })
  if (!edge) throw notFound('Prerequisite not found')

  await prisma.coursePrerequisite.delete({ where: { id: edge.id } })
  await auditWrite(prisma, {
    actor: user,
    action: 'course_prerequisite_removed',
    targetType: 'course',
    targetId: courseId,
    details: {
      prerequisiteCourseId: edge.prerequisiteCourseId,
      prerequisiteCode: edge.prerequisite.code
    },
    ...auditContext(event)
  })
  return { deleted: true }
})
