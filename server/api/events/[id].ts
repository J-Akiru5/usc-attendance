import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate, requireStaff } from '../../utils/auth'
import { badRequest, defineApiHandler, HttpError, noContent, notFound, readJsonBody, respond } from '../../utils/http'
import { hasEventScope } from '../../utils/delegation'
import { planOccurrences, syncOccurrences } from '../../utils/event-series'
import { audienceColumns, parseAudience, specFromEvent } from '../../utils/audience'
import { requireSettingsManager } from '../../utils/retention'
import { auditContext, auditWrite } from '../../utils/audit'

/** The calendar/registration fields (plan §8.2) an update may carry. */
async function parseExtras(body: Record<string, unknown>) {
  const data: { categoryId?: string | null, capacity?: number | null, registrationRequired?: boolean } = {}

  if (body.categoryId !== undefined) {
    if (body.categoryId === null || body.categoryId === '') {
      data.categoryId = null
    } else {
      if (typeof body.categoryId !== 'string') throw badRequest('categoryId must be text')
      const category = await prisma.eventCategory.findUnique({ where: { id: body.categoryId } })
      if (!category) throw notFound('Event category not found')
      if (category.archived) throw badRequest('That event category is archived')
      data.categoryId = category.id
    }
  }

  if (body.capacity !== undefined) {
    if (body.capacity === null || body.capacity === '') {
      data.capacity = null
    } else {
      const value = Number(body.capacity)
      if (!Number.isInteger(value) || value < 1 || value > 100000) {
        throw badRequest('Capacity must be a whole number of at least 1 (or empty for unlimited)')
      }
      data.capacity = value
    }
  }

  if (body.registrationRequired !== undefined) data.registrationRequired = body.registrationRequired === true

  return data
}

// ---------------------------------------------------------------------------
// GET/PUT/DELETE /api/events/:id
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''

  if (getMethod(event) === 'GET') {
    // The attendance roster is only included for staff or a "view_roster" grant.
    const { allowed: canViewRoster } = await hasEventScope(prisma, user, id, 'view_roster')

    const eventRow = await prisma.event.findUnique({
      where: { id },
      include: {
        creator: { select: { id: true, name: true, position: true, role: true } },
        category: { select: { id: true, code: true, name: true, color: true } },
        _count: { select: { attendance: true, occurrences: true } },
        // Cancellation (benchmark BC-7), with who called it off.
        canceller: { select: { id: true, name: true } },
        // Required audience (plan §8.2) with the labels the page shows.
        audienceCollege: { select: { id: true, code: true, name: true } },
        audienceSection: { select: { id: true, name: true } },
        audienceSemester: { select: { id: true, name: true } },
        audienceCourse: { select: { id: true, code: true, title: true } },
        audienceOffering: {
          select: {
            id: true,
            semesterId: true,
            courseId: true,
            section: { select: { id: true, name: true } },
            course: { select: { id: true, code: true, title: true } }
          }
        },
        // Recurring series (plan §8.2): a master carries the rule, an instance
        // points back at the master.
        series: { select: { id: true, date: true, rrule: true, _count: { select: { occurrences: true } } } },
        ...(canViewRoster && {
          attendance: {
            include: {
              user: { select: { id: true, name: true, position: true, role: true } },
              recorder: { select: { id: true, name: true, position: true } }
            },
            orderBy: { createdAt: 'desc' as const }
          }
        })
      }
    })

    if (!eventRow) {
      return respond(event, 404, { error: 'Event not found' })
    }

    return eventRow
  }

  if (getMethod(event) === 'PUT' || getMethod(event) === 'PATCH') {
    requireStaff(user)

    const body = await readJsonBody(event) ?? {}
    const { title, date, lat, lng, radiusMeters } = body

    // Geofence changes are manager-only and audited by the dedicated route.
    // The general event edit must not become a side door around that control.
    if (lat !== undefined || lng !== undefined || radiusMeters !== undefined) {
      requireSettingsManager(user)
    }

    const extras = await parseExtras(body)

    const existing = await prisma.event.findUnique({
      where: { id },
      select: {
        audienceType: true,
        audienceCollegeId: true,
        audienceYearLevel: true,
        audienceSectionId: true,
        audienceSemesterId: true,
        audienceCourseId: true,
        audienceOfferingId: true
      }
    })
    const audience = await parseAudience(prisma, body, existing ? specFromEvent(existing) : undefined)
    const audienceFields = audienceColumns(audience, { includeEnrollment: true })

    const eventRow = await prisma.event.update({
      where: { id },
      data: {
        ...(title && { title }),
        ...(date && { date: new Date(date) }),
        ...(lat !== undefined && { lat: parseFloat(lat) }),
        ...(lng !== undefined && { lng: parseFloat(lng) }),
        ...(radiusMeters !== undefined && { radiusMeters: parseInt(radiusMeters) }),
        ...extras,
        ...audienceFields
      },
      include: {
        creator: { select: { id: true, name: true, position: true, role: true } },
        category: { select: { id: true, code: true, name: true, color: true } },
        _count: { select: { attendance: true, occurrences: true } }
      }
    })

    await auditWrite(prisma, {
      actor: user,
      action: 'event_updated',
      targetType: 'event',
      targetId: id,
      details: { fields: Object.keys(body) },
      ...auditContext(event)
    })

    // A rule change re-writes the series (plan §8.2); instances that already hold
    // attendance or registrations are kept and reported instead of deleted.
    if (body.rrule !== undefined) {
      if (eventRow.seriesId) throw badRequest('This is one instance of a recurring series — edit the series itself')

      const template = {
        title: eventRow.title,
        lat: eventRow.lat,
        lng: eventRow.lng,
        radiusMeters: eventRow.radiusMeters,
        categoryId: eventRow.categoryId,
        capacity: eventRow.capacity,
        registrationRequired: eventRow.registrationRequired,
        createdBy: eventRow.createdBy,
        ...audienceFields
      }

      const rruleText = typeof body.rrule === 'string' ? body.rrule.trim() : ''
      if (!rruleText) {
        const sync = await syncOccurrences(prisma, id, [eventRow.date], template)
        const cleared = await prisma.event.update({
          where: { id },
          data: { rrule: null, recurrenceIndex: 0 },
          include: { category: { select: { id: true, code: true, name: true, color: true } } }
        })
        await auditWrite(prisma, {
          actor: user,
          action: 'event_series_updated',
          targetType: 'event',
          targetId: id,
          details: { cleared: true, ...sync },
          ...auditContext(event)
        })
        return { ...cleared, occurrenceCount: 1, seriesChange: sync }
      }

      const { dates, rrule } = planOccurrences(rruleText, eventRow.date)
      const sync = await syncOccurrences(prisma, id, dates, template)
      const master = await prisma.event.update({
        where: { id },
        data: { rrule, recurrenceIndex: 0 },
        include: { category: { select: { id: true, code: true, name: true, color: true } } }
      })
      await auditWrite(prisma, {
        actor: user,
        action: 'event_series_updated',
        targetType: 'event',
        targetId: id,
        details: { rrule, occurrences: dates.length, ...sync },
        ...auditContext(event)
      })
      return { ...master, occurrenceCount: dates.length, seriesChange: sync }
    }

    return eventRow
  }

  if (getMethod(event) === 'DELETE') {
    requireStaff(user)

    // A series master takes its occurrences with it (cascade); count them first
    // so the audit says how much went, and refuse rather than trip the
    // attendance foreign key when there is history to lose.
    const attendance = await prisma.attendance.count({ where: { OR: [{ eventId: id }, { event: { seriesId: id } }] } })
    if (attendance > 0) {
      throw new HttpError(409, 'This event has recorded attendance — it cannot be deleted')
    }

    const occurrences = await prisma.event.count({ where: { seriesId: id } })
    await prisma.event.delete({ where: { id } })
    await auditWrite(prisma, {
      actor: user,
      action: 'event_deleted',
      targetType: 'event',
      targetId: id,
      details: { occurrences },
      ...auditContext(event)
    })
    return noContent(event, 204)
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
