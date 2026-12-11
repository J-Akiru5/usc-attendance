import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../../../utils/http'
import { requireSettingsManager } from '../../../../../utils/retention'
import { assertMeetingAvailable, parseMeetingPatch } from '../../../../../utils/offerings'
import { auditContext, auditWrite } from '../../../../../utils/audit'

const meetingSelect = {
  id: true,
  dayOfWeek: true,
  startMinute: true,
  endMinute: true,
  room: true
} as const

// ---------------------------------------------------------------------------
// /api/enrollment/offerings/:id/meetings/:meetingId
//   PATCH  { dayOfWeek?, startMinute?, endMinute?, room? } (manager)
//   DELETE — remove the meeting (manager)
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  requireSettingsManager(user)

  const offeringId = getRouterParam(event, 'id') ?? ''
  const meetingId = getRouterParam(event, 'meetingId') ?? ''
  if (!offeringId || !meetingId) throw badRequest('Offering and meeting ids are required')
  const method = getMethod(event)

  const offering = await prisma.courseOffering.findUnique({
    where: { id: offeringId },
    select: { id: true, archived: true }
  })
  if (!offering) throw notFound('Offering not found')
  if (offering.archived) throw badRequest('That offering is archived')

  const meeting = await prisma.courseMeeting.findFirst({
    where: { id: meetingId, offeringId },
    select: meetingSelect
  })
  if (!meeting) throw notFound('Meeting not found')

  if (method === 'PATCH') {
    const body = await readJsonBody(event) ?? {}
    const candidate = parseMeetingPatch(body, meeting)
    const others = await prisma.courseMeeting.findMany({
      where: { offeringId, id: { not: meetingId } },
      select: meetingSelect
    })
    assertMeetingAvailable(candidate, others)

    try {
      const updated = await prisma.courseMeeting.update({
        where: { id: meetingId },
        data: candidate,
        select: meetingSelect
      })
      await auditWrite(prisma, {
        actor: user,
        action: 'offering_meeting_updated',
        targetType: 'offering',
        targetId: offeringId,
        details: { meetingId, ...candidate },
        ...auditContext(event)
      })
      return updated
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'A meeting already starts at that time on that day')
      }
      throw err
    }
  }

  if (method === 'DELETE') {
    await prisma.courseMeeting.delete({ where: { id: meetingId } })
    await auditWrite(prisma, {
      actor: user,
      action: 'offering_meeting_removed',
      targetType: 'offering',
      targetId: offeringId,
      details: { meetingId, dayOfWeek: meeting.dayOfWeek, startMinute: meeting.startMinute },
      ...auditContext(event)
    })
    return { deleted: true }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
