import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { defineApiHandler, respond } from '../../../utils/http'
import { buildStudentWhere, STUDENT_LIST_SELECT } from '../../../utils/students'
import { orderBy as orderByFor, parseTableQuery, skipTake } from '../../../utils/pagination'

/**
 * GET /api/enrollment/students
 * The canonical student list (D-ENR-10). Staff read-only; writes live on the
 * status/placement/transferee routes.
 *
 * Filters: status, studentType, collegeId, programId, yearLevel, sectionId,
 * active, q, page, pageSize, sort, dir.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentRead(actor)

  const query = getQuery(event)
  const table = parseTableQuery(query, {
    allowedSort: ['name', 'email', 'createdAt', 'studentNo', 'yearLevel', 'status', 'studentType'],
    defaultSort: 'name',
    defaultDir: 'asc'
  })

  const yearLevel = Number.parseInt(String(query.yearLevel ?? ''), 10)
  const activeRaw = String(query.active ?? '')
  const where = buildStudentWhere({
    status: typeof query.status === 'string' ? query.status : null,
    studentType: typeof query.studentType === 'string' ? query.studentType : null,
    collegeId: typeof query.collegeId === 'string' ? query.collegeId : null,
    programId: typeof query.programId === 'string' ? query.programId : null,
    yearLevel: Number.isInteger(yearLevel) && yearLevel > 0 ? yearLevel : null,
    sectionId: typeof query.sectionId === 'string' ? query.sectionId : null,
    active: activeRaw === 'true' ? true : activeRaw === 'false' ? false : null,
    q: table.q
  })

  const order = table.sort === 'studentNo'
    ? { studentProfile: { studentNo: table.dir } }
    : table.sort === 'yearLevel'
      ? { studentProfile: { yearLevel: table.dir } }
      : table.sort === 'status'
        ? { studentProfile: { status: table.dir } }
        : table.sort === 'studentType'
          ? { studentProfile: { studentType: table.dir } }
          : orderByFor(table, { name: 'asc' })

  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      select: STUDENT_LIST_SELECT,
      orderBy: order,
      ...skipTake(table)
    })
  ])

  return { total, page: table.page, pageSize: table.pageSize, students: rows }
})
