import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, respond } from '../../../../utils/http'
import { capacityState, groupRoster, rosterEntry, type RosterLineLike } from '../../../../utils/offerings'

// ---------------------------------------------------------------------------
// GET /api/enrollment/offerings/:id/roster
//
// Enrolled and waitlisted students only (AC5), with student number, name, year
// and section. Dropped/completed lines stay out of the roster; the seat count
// counts only `enrolled` (AC4). Staff read.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireEnrollmentRead(user)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Offering id is required')

  const offering = await prisma.courseOffering.findUnique({
    where: { id },
    include: {
      semester: { select: { id: true, name: true, academicYear: true, term: true, status: true } },
      course: { select: { id: true, code: true, title: true, units: true } },
      section: { select: { id: true, name: true, yearLevel: true } },
      program: { select: { id: true, code: true, name: true } },
      college: { select: { id: true, code: true, name: true } },
      meetings: {
        orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
        select: { id: true, dayOfWeek: true, startMinute: true, endMinute: true, room: true }
      },
      lines: {
        where: { status: { in: ['enrolled', 'waitlisted'] } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          status: true,
          units: true,
          createdAt: true,
          enrollment: {
            select: {
              id: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  studentProfile: {
                    select: {
                      studentNo: true,
                      yearLevel: true,
                      section: { select: { name: true } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  })
  if (!offering) throw notFound('Offering not found')

  const { lines: rosterLines, ...detail } = offering
  const lines = rosterLines as RosterLineLike[]
  const grouped = groupRoster(lines)
  const counts = capacityState(offering.capacity, lines)

  return {
    offering: detail,
    counts,
    enrolled: grouped.enrolled.map(rosterEntry),
    waitlisted: grouped.waitlisted.map(rosterEntry)
  }
})
