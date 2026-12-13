import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { courseDeleteProblem, parseCoursePatch } from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

const courseSelect = {
  id: true,
  code: true,
  title: true,
  description: true,
  units: true,
  collegeId: true,
  archived: true,
  createdAt: true,
  updatedAt: true,
  college: { select: { id: true, code: true, name: true } }
} as const

const relatedCourseSelect = {
  id: true,
  code: true,
  title: true,
  units: true,
  archived: true
} as const

// ---------------------------------------------------------------------------
// /api/enrollment/courses/:id
//   GET    — the course, its curriculum entries and prerequisite edges (staff).
//   PATCH  { code?, title?, units?, collegeId?, description?, archived? } (manager)
//   DELETE — only when nothing references it; otherwise archive it (manager).
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Course id is required')
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const course = await prisma.course.findUnique({
      where: { id },
      include: {
        college: { select: { id: true, code: true, name: true } },
        curriculum: {
          orderBy: [{ yearLevel: 'asc' }, { term: 'asc' }],
          include: { program: { select: { id: true, code: true, name: true, collegeId: true, archived: true } } }
        },
        prerequisites: {
          orderBy: { createdAt: 'asc' },
          include: { prerequisite: { select: relatedCourseSelect } }
        },
        requiredBy: {
          orderBy: { createdAt: 'asc' },
          include: { course: { select: relatedCourseSelect } }
        },
        _count: { select: { offerings: true, transferred: true } }
      }
    })
    if (!course) throw notFound('Course not found')
    return { course }
  }

  requireSettingsManager(user)

  if (method === 'PATCH') {
    const body = await readJsonBody(event) ?? {}
    const patch = parseCoursePatch(body)

    if (patch.collegeId) {
      const college = await prisma.college.findUnique({ where: { id: patch.collegeId } })
      if (!college) throw notFound('College not found')
      if (college.archived) throw badRequest('That college is archived')
    }

    if (patch.code) {
      const duplicate = await prisma.course.findUnique({ where: { code: patch.code }, select: { id: true } })
      if (duplicate && duplicate.id !== id) throw new HttpError(409, 'A course with that code already exists')
    }

    try {
      const updated = await prisma.course.update({ where: { id }, data: patch, select: courseSelect })
      const action = patch.archived === true
        ? 'course_archived'
        : patch.archived === false ? 'course_restored' : 'course_updated'
      await auditWrite(prisma, {
        actor: user,
        action,
        targetType: 'course',
        targetId: id,
        details: { changes: patch },
        ...auditContext(event)
      })
      return updated
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'A course with that code already exists')
      throw err
    }
  }

  if (method === 'DELETE') {
    const existing = await prisma.course.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            curriculum: true,
            offerings: true,
            prerequisites: true,
            requiredBy: true,
            transferred: true,
            eventsAsAudience: true
          }
        }
      }
    })
    if (!existing) throw notFound('Course not found')

    const problem = courseDeleteProblem({
      curriculum: existing._count.curriculum,
      offerings: existing._count.offerings,
      prerequisites: existing._count.prerequisites,
      requiredBy: existing._count.requiredBy,
      transferred: existing._count.transferred,
      events: existing._count.eventsAsAudience
    })
    if (problem) throw new HttpError(409, problem)

    await prisma.course.delete({ where: { id } })
    await auditWrite(prisma, {
      actor: user,
      action: 'course_deleted',
      targetType: 'course',
      targetId: id,
      details: { code: existing.code, title: existing.title },
      ...auditContext(event)
    })
    return { deleted: true }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
