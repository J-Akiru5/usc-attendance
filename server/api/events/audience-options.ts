import { getMethod, getQuery } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate, requireStaff } from '../../utils/auth'
import { defineApiHandler, respond } from '../../utils/http'

/**
 * GET /api/events/audience-options?semesterId= — the catalog rows the event
 * audience picker needs (T-0026). Staff only; it is reference data, not a
 * student list.
 *
 * Courses are limited to those with an offering in the selected semester (or
 * any semester when none is selected), because that is what an audience can
 * actually resolve.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  requireStaff(user)

  const query = getQuery(event)
  const semesterId = typeof query.semesterId === 'string' && query.semesterId ? query.semesterId : null

  const [semesters, offerings] = await Promise.all([
    prisma.semester.findMany({
      orderBy: { startsOn: 'desc' },
      select: { id: true, name: true, isCurrent: true, startsOn: true, endsOn: true }
    }),
    prisma.courseOffering.findMany({
      where: {
        archived: false,
        status: { not: 'cancelled' },
        ...(semesterId ? { semesterId } : {})
      },
      orderBy: [{ semesterId: 'desc' }, { course: { code: 'asc' } }],
      take: 1000,
      select: {
        id: true,
        semesterId: true,
        courseId: true,
        yearLevel: true,
        section: { select: { id: true, name: true } },
        course: { select: { id: true, code: true, title: true } }
      }
    })
  ])

  const courseById = new Map<string, { id: string, code: string, title: string }>()
  for (const offering of offerings) {
    if (!courseById.has(offering.courseId)) {
      courseById.set(offering.courseId, offering.course)
    }
  }

  return {
    semesters,
    courses: [...courseById.values()].sort((a, b) => a.code.localeCompare(b.code)),
    offerings: offerings.map(offering => ({
      id: offering.id,
      semesterId: offering.semesterId,
      courseId: offering.courseId,
      courseCode: offering.course.code,
      courseTitle: offering.course.title,
      yearLevel: offering.yearLevel,
      section: offering.section
    }))
  }
})
