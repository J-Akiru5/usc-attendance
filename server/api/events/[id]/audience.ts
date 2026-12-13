import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, HttpError, respond } from '../../../utils/http'
import { hasEventScope } from '../../../utils/delegation'
import { describeAudience, resolveAudiencePlacements, specFromEvent } from '../../../utils/audience'

/**
 * GET /api/events/:id/audience — who is required to attend (plan §8.2).
 * Staff, or an officer holding `view_roster` for this event. This is the same
 * resolver that analytics counts as "expected" and that absence fines generate
 * from, so the door, the dashboard and the fines cannot disagree.
 *
 * The response carries the canonical placement (current term's enrollment,
 * profile fallback), not a second student list.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  const eventId = getRouterParam(event, 'id') ?? ''

  const { allowed } = await hasEventScope(prisma, user, eventId, 'view_roster')
  if (!allowed) throw new HttpError(403, 'Access denied. Roster access required.')

  const row = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      audienceType: true,
      audienceCollegeId: true,
      audienceYearLevel: true,
      audienceSectionId: true,
      audienceSemesterId: true,
      audienceCourseId: true,
      audienceOfferingId: true,
      audienceCollege: { select: { id: true, code: true, name: true } },
      audienceSection: { select: { id: true, name: true } },
      audienceSemester: { select: { id: true, name: true } },
      audienceCourse: { select: { id: true, code: true, title: true } },
      audienceOffering: {
        select: {
          id: true,
          section: { select: { name: true } },
          course: { select: { code: true, title: true } }
        }
      }
    }
  })
  if (!row) throw new HttpError(404, 'Event not found')

  const spec = specFromEvent(row)
  const members = await resolveAudiencePlacements(prisma, spec)
  const ids = members.map(member => member.userId)
  const memberById = new Map(members.map(member => [member.userId, member]))

  const students = ids.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: ids } },
        orderBy: { name: 'asc' },
        take: 500,
        select: {
          id: true,
          name: true,
          studentProfile: {
            select: {
              studentNo: true,
              status: true,
              yearLevel: true,
              college: { select: { id: true, code: true, name: true } },
              programRef: { select: { id: true, code: true, name: true } },
              section: { select: { id: true, name: true } }
            }
          }
        }
      })
    : []

  const offeringLabel = row.audienceOffering
    ? [row.audienceOffering.course?.code, row.audienceOffering.section?.name].filter(Boolean).join(' · ')
    : null

  return {
    eventId: row.id,
    spec,
    description: describeAudience(spec, {
      college: row.audienceCollege ? (row.audienceCollege.code || row.audienceCollege.name) : null,
      section: row.audienceSection?.name ?? null,
      semester: row.audienceSemester?.name ?? null,
      course: row.audienceCourse ? `${row.audienceCourse.code} · ${row.audienceCourse.title}` : null,
      offering: offeringLabel
    }),
    count: ids.length,
    students: students.map((student) => {
      const placement = memberById.get(student.id)
      return {
        id: student.id,
        name: student.name,
        studentNo: student.studentProfile?.studentNo ?? null,
        status: student.studentProfile?.status ?? null,
        college: student.studentProfile?.college ?? null,
        program: student.studentProfile?.programRef ?? null,
        yearLevel: placement?.yearLevel ?? student.studentProfile?.yearLevel ?? null,
        section: student.studentProfile?.section?.name ?? null,
        courseCount: placement?.courseIds.length ?? 0
      }
    })
  }
})
