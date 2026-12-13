import { getMethod, getQuery } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../utils/prisma'
import { authenticate, requireStaff } from '../../utils/auth'
import { badRequest, defineApiHandler, respond } from '../../utils/http'
import { STUDENT_STATUSES } from '../../utils/enrollment-domain'
import { buildStudentWhere, STUDENT_LIST_SELECT } from '../../utils/students'
import { activeStudentPlacements } from '../../utils/audience'
import { parseDocumentAudienceFilters } from '../../utils/documents'

/**
 * GET /api/documents/audience?studentStatus=&collegeId=&programId=&yearLevel=
 *                              &sectionId=&semesterId=&courseId=&offeringId=&q=
 *
 * The canonical audience selector for a document that targets a class (T-0027).
 * It returns the student SSOT rows — there is no second student list — and the
 * same course/offering resolution the event audiences use. Staff only, bounded
 * to 500 rows.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  requireStaff(user)

  const filters = parseDocumentAudienceFilters({ ...getQuery(event) } as Record<string, unknown>)
  if (filters.studentStatus && !(STUDENT_STATUSES as readonly string[]).includes(filters.studentStatus)) {
    throw badRequest(`studentStatus must be one of ${STUDENT_STATUSES.join(', ')}`)
  }

  const where = buildStudentWhere({
    status: filters.studentStatus,
    collegeId: filters.collegeId,
    programId: filters.programId,
    yearLevel: filters.yearLevel,
    sectionId: filters.sectionId,
    q: filters.q
  }) as unknown as Prisma.UserWhereInput

  let rows = await prisma.user.findMany({
    where,
    orderBy: { name: 'asc' },
    take: 500,
    select: STUDENT_LIST_SELECT
  })

  if (filters.courseId || filters.offeringId) {
    const placements = await activeStudentPlacements(prisma, filters.semesterId ?? undefined)
    const matching = new Set(placements
      .filter(placement =>
        (!filters.courseId || placement.courseIds.includes(filters.courseId))
        && (!filters.offeringId || placement.offeringIds.includes(filters.offeringId))
      )
      .map(placement => placement.userId))
    rows = rows.filter(row => matching.has(row.id))
  }

  return {
    filters,
    total: rows.length,
    students: rows.map(row => ({
      id: row.id,
      name: row.name,
      email: row.email,
      active: row.active,
      studentNo: row.studentProfile?.studentNo ?? null,
      status: row.studentProfile?.status ?? null,
      studentType: row.studentProfile?.studentType ?? null,
      yearLevel: row.studentProfile?.yearLevel ?? null,
      college: row.studentProfile?.college ?? null,
      program: row.studentProfile?.programRef ?? null,
      section: row.studentProfile?.section ?? null
    }))
  }
})
