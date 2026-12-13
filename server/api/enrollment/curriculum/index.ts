import { getMethod, getQuery } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { parseEnrollmentYearLevel, parseTerm } from '../../../utils/enrollment-domain'
import {
  assertCurriculumAvailable,
  assertCurriculumReferences,
  parseCurriculumInput,
  type CurriculumRecordLike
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

function strParam(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

// ---------------------------------------------------------------------------
// /api/enrollment/curriculum — which course sits in which program/year/term.
//   GET  ?programId=&yearLevel=&term=&courseId=&q=   (staff)
//        A program is required; the response is the matrix rows for that program.
//   POST { programId, courseId, yearLevel, term, required? }   (manager)
//        Unique per program/course/year/term (AC2/AC3).
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const query = getQuery(event)
    const programId = strParam(query.programId)
    if (!programId) throw badRequest('programId is required')

    const program = await prisma.program.findUnique({ where: { id: programId }, select: programSelect })
    if (!program) throw notFound('Program not found')

    const yearLevel = strParam(query.yearLevel)
      ? parseEnrollmentYearLevel(query.yearLevel, program.yearLevels)
      : null
    const term = strParam(query.term) ? parseTerm(query.term) : null
    const courseId = strParam(query.courseId)
    const q = strParam(query.q)

    const where: Prisma.ProgramCurriculumWhereInput = { programId }
    if (yearLevel !== null) where.yearLevel = yearLevel
    if (term !== null) where.term = term
    if (courseId) where.courseId = courseId
    if (q) {
      where.course = {
        OR: [
          { code: { contains: q, mode: 'insensitive' } },
          { title: { contains: q, mode: 'insensitive' } }
        ]
      }
    }

    const rows = await prisma.programCurriculum.findMany({
      where,
      orderBy: [{ yearLevel: 'asc' }, { term: 'asc' }, { course: { code: 'asc' } }],
      include: { course: { select: courseSelect } }
    })
    return { program, yearLevel, term, rows, total: rows.length }
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(user)

  const body = await readJsonBody(event) ?? {}
  const rawProgramId = typeof body.programId === 'string' ? body.programId.trim() : ''
  const program = rawProgramId
    ? await prisma.program.findUnique({ where: { id: rawProgramId }, select: programSelect })
    : null
  const input = parseCurriculumInput(body, program)
  const course = await prisma.course.findUnique({ where: { id: input.courseId }, select: courseSelect })

  assertCurriculumReferences({ program, course })

  const existing = await prisma.programCurriculum.findMany({
    where: { programId: input.programId },
    select: { id: true, programId: true, courseId: true, yearLevel: true, term: true, required: true }
  })
  assertCurriculumAvailable(input, existing as CurriculumRecordLike[])

  try {
    const created = await prisma.programCurriculum.create({
      data: input,
      include: { course: { select: courseSelect } }
    })
    await auditWrite(prisma, {
      actor: user,
      action: 'curriculum_added',
      targetType: 'curriculum',
      targetId: created.id,
      details: {
        programId: input.programId,
        courseId: input.courseId,
        yearLevel: input.yearLevel,
        term: input.term,
        required: input.required
      },
      ...auditContext(event)
    })
    return respond(event, 201, created)
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'That course is already in this program for that year and term')
    }
    throw err
  }
})
