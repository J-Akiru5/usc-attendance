import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import type { Term } from '../../../utils/enrollment-domain'
import {
  assertCurriculumAvailable,
  assertCurriculumReferences,
  parseCurriculumPatch,
  type CurriculumInput
} from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

const programSelect = {
  id: true,
  code: true,
  name: true,
  collegeId: true,
  yearLevels: true,
  archived: true
} as const

const courseSelect = {
  id: true,
  code: true,
  title: true,
  units: true,
  collegeId: true,
  archived: true
} as const

// ---------------------------------------------------------------------------
// /api/enrollment/curriculum/:id
//   PATCH  { courseId?, yearLevel?, term?, required? } (manager)
//   DELETE — remove the entry (manager)
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  requireSettingsManager(user)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Curriculum entry id is required')
  const method = getMethod(event)

  const entry = await prisma.programCurriculum.findUnique({
    where: { id },
    include: { program: { select: programSelect } }
  })
  if (!entry) throw notFound('Curriculum entry not found')

  if (method === 'PATCH') {
    const body = await readJsonBody(event) ?? {}
    if (entry.program.archived) throw badRequest('That program is archived')
    const patch = parseCurriculumPatch(body, entry.program)

    if (patch.courseId && patch.courseId !== entry.courseId) {
      const course = await prisma.course.findUnique({ where: { id: patch.courseId }, select: courseSelect })
      assertCurriculumReferences({ program: entry.program, course })
    }

    const next: CurriculumInput = {
      programId: entry.programId,
      courseId: patch.courseId ?? entry.courseId,
      yearLevel: patch.yearLevel ?? entry.yearLevel,
      term: (patch.term ?? entry.term) as Term,
      required: patch.required ?? entry.required
    }

    const others = await prisma.programCurriculum.findMany({
      where: { programId: entry.programId, id: { not: id } },
      select: { id: true, programId: true, courseId: true, yearLevel: true, term: true, required: true }
    })
    assertCurriculumAvailable(next, others)

    try {
      const updated = await prisma.programCurriculum.update({
        where: { id },
        data: {
          courseId: next.courseId,
          yearLevel: next.yearLevel,
          term: next.term,
          required: next.required
        },
        include: { course: { select: courseSelect } }
      })
      await auditWrite(prisma, {
        actor: user,
        action: 'curriculum_updated',
        targetType: 'curriculum',
        targetId: id,
        details: {
          programId: next.programId,
          courseId: next.courseId,
          yearLevel: next.yearLevel,
          term: next.term,
          required: next.required
        },
        ...auditContext(event)
      })
      return updated
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'That course is already in this program for that year and term')
      }
      throw err
    }
  }

  if (method === 'DELETE') {
    await prisma.programCurriculum.delete({ where: { id } })
    await auditWrite(prisma, {
      actor: user,
      action: 'curriculum_removed',
      targetType: 'curriculum',
      targetId: id,
      details: {
        programId: entry.programId,
        courseId: entry.courseId,
        yearLevel: entry.yearLevel,
        term: entry.term
      },
      ...auditContext(event)
    })
    return { deleted: true }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
