import { getMethod, getQuery } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate } from '../../utils/auth'
import { requireEnrollmentRead } from '../../utils/enrollment'
import { defineApiHandler, respond } from '../../utils/http'
import { buildStudentWhere, STUDENT_LIST_SELECT } from '../../utils/students'
import { parseTableQuery, skipTake } from '../../utils/pagination'

/**
 * GET /api/enrollment/alumni — graduated students (D-ENR-20).
 * Filters: collegeId, programId, graduationYear, q, page, pageSize.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentRead(actor)

  const query = getQuery(event)
  const table = parseTableQuery(query, {
    allowedSort: ['name', 'studentNo', 'yearLevel', 'graduationYear'],
    defaultSort: 'name',
    defaultDir: 'asc'
  })

  const where = buildStudentWhere({
    status: 'graduated',
    collegeId: typeof query.collegeId === 'string' ? query.collegeId : null,
    programId: typeof query.programId === 'string' ? query.programId : null,
    graduationYear: typeof query.graduationYear === 'string' ? query.graduationYear : null,
    q: table.q
  })

  const order = table.sort === 'studentNo'
    ? { studentProfile: { studentNo: table.dir } }
    : table.sort === 'yearLevel'
      ? { studentProfile: { yearLevel: table.dir } }
      : table.sort === 'graduationYear'
        ? { studentProfile: { graduationYear: table.dir } }
        : { name: table.dir }

  const [total, students] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      select: STUDENT_LIST_SELECT,
      orderBy: order,
      ...skipTake(table)
    })
  ])

  return { total, page: table.page, pageSize: table.pageSize, students }
})
