import { getMethod, getQuery } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { orderBy as orderByFor, pageOf, parseTableQuery, skipTake } from '../../../utils/pagination'
import { assertCourseCodeAvailable, parseCourseInput } from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

const SORTABLE = ['code', 'title', 'units', 'createdAt'] as const

function strParam(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

// ---------------------------------------------------------------------------
// /api/enrollment/courses — the course catalog.
//   GET  ?q=&collegeId=&archived=true|false|all&page=&pageSize=&sort=&dir=
//        Staff read. Archived courses are hidden unless `archived=true|all`.
//   POST { code, title, units?, collegeId?, description? }
//        Settings managers write. Codes are unique across the campus.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const query = getQuery(event)
    const table = parseTableQuery(
      { pageSize: '50', ...query },
      { allowedSort: [...SORTABLE], defaultSort: 'code' }
    )

    const where: Prisma.CourseWhereInput = {}
    const collegeId = strParam(query.collegeId)
    if (collegeId) where.collegeId = collegeId

    const archived = strParam(query.archived).toLowerCase()
    if (archived === 'true') where.archived = true
    else if (archived !== 'all') where.archived = false

    if (table.q) {
      where.OR = [
        { code: { contains: table.q, mode: 'insensitive' } },
        { title: { contains: table.q, mode: 'insensitive' } }
      ]
    }

    const { skip, take } = skipTake(table)
    const [total, rows] = await Promise.all([
      prisma.course.count({ where }),
      prisma.course.findMany({
        where,
        orderBy: orderByFor(table, { code: 'asc' }),
        skip,
        take,
        select: {
          id: true,
          code: true,
          title: true,
          description: true,
          units: true,
          collegeId: true,
          archived: true,
          createdAt: true,
          updatedAt: true,
          college: { select: { id: true, code: true, name: true } },
          _count: { select: { curriculum: true, offerings: true, prerequisites: true } }
        }
      })
    ])
    return pageOf(rows, total, table)
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(user)

  const body = await readJsonBody(event) ?? {}
  const input = parseCourseInput(body)

  if (input.collegeId) {
    const college = await prisma.college.findUnique({ where: { id: input.collegeId } })
    if (!college) throw notFound('College not found')
    if (college.archived) throw badRequest('That college is archived')
  }

  const existing = await prisma.course.findUnique({
    where: { code: input.code },
    select: { code: true }
  })
  assertCourseCodeAvailable(input.code, existing ? [existing.code] : [])

  try {
    const created = await prisma.course.create({ data: input })
    await auditWrite(prisma, {
      actor: user,
      action: 'course_added',
      targetType: 'course',
      targetId: created.id,
      details: { code: created.code, title: created.title, units: created.units, collegeId: created.collegeId },
      ...auditContext(event)
    })
    return respond(event, 201, created)
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'A course with that code already exists')
    throw err
  }
})
