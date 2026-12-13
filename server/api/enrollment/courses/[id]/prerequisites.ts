import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../utils/enrollment'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { assertPrerequisiteCourses, assertPrerequisiteEdge } from '../../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../../utils/audit'

const relatedCourseSelect = {
  id: true,
  code: true,
  title: true,
  units: true,
  collegeId: true,
  archived: true
} as const

// ---------------------------------------------------------------------------
// /api/enrollment/courses/:id/prerequisites
//   GET  — prerequisite courses of this course (staff).
//   POST { prerequisiteCourseId } — add an edge (manager).
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const courseId = getRouterParam(event, 'id') ?? ''
  if (!courseId) throw badRequest('Course id is required')
  const method = getMethod(event)

  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: relatedCourseSelect
  })
  if (!course) throw notFound('Course not found')

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const rows = await prisma.coursePrerequisite.findMany({
      where: { courseId },
      orderBy: { createdAt: 'asc' },
      include: { prerequisite: { select: relatedCourseSelect } }
    })
    return { courseId, rows, total: rows.length }
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(user)

  const body = await readJsonBody(event) ?? {}
  const prerequisiteCourseId = typeof body.prerequisiteCourseId === 'string'
    ? body.prerequisiteCourseId.trim()
    : ''
  if (!prerequisiteCourseId) throw badRequest('prerequisiteCourseId is required')

  const prerequisite = await prisma.course.findUnique({
    where: { id: prerequisiteCourseId },
    select: relatedCourseSelect
  })
  const refs = { course, prerequisite }
  assertPrerequisiteCourses(refs)

  const existing = await prisma.coursePrerequisite.findMany({
    where: { courseId },
    select: { prerequisiteCourseId: true }
  })
  assertPrerequisiteEdge(courseId, prerequisiteCourseId, existing)

  try {
    const created = await prisma.coursePrerequisite.create({
      data: { courseId, prerequisiteCourseId },
      include: { prerequisite: { select: relatedCourseSelect } }
    })
    await auditWrite(prisma, {
      actor: user,
      action: 'course_prerequisite_added',
      targetType: 'course',
      targetId: courseId,
      details: { prerequisiteCourseId, prerequisiteCode: refs.prerequisite.code },
      ...auditContext(event)
    })
    return respond(event, 201, created)
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'That prerequisite is already recorded')
    throw err
  }
})
