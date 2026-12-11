import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../utils/enrollment'
import { badRequest, defineApiHandler, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { parseMeeting } from '../../../../utils/enrollment-domain'
import { assertMeetingAvailable } from '../../../../utils/offerings'
import { auditContext, auditWrite } from '../../../../utils/audit'

const meetingSelect = {
  id: true,
  dayOfWeek: true,
  startMinute: true,
  endMinute: true,
  room: true
} as const

// ---------------------------------------------------------------------------
// /api/enrollment/offerings/:id/meetings
//   GET  — the weekly meetings of this offering (staff).
//   POST { dayOfWeek, startMinute, endMinute, room? } (manager)
//         409 when it overlaps another meeting of the same offering.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const offeringId = getRouterParam(event, 'id') ?? ''
  if (!offeringId) throw badRequest('Offering id is required')
  const method = getMethod(event)

  const offering = await prisma.courseOffering.findUnique({
    where: { id: offeringId },
    select: { id: true, archived: true }
  })
  if (!offering) throw notFound('Offering not found')

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const meetings = await prisma.courseMeeting.findMany({
      where: { offeringId },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
      select: meetingSelect
    })
    return { offeringId, meetings }
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(user)
  if (offering.archived) throw badRequest('That offering is archived')

  const body = await readJsonBody(event) ?? {}
  const candidate = parseMeeting(body)
  const existing = await prisma.courseMeeting.findMany({
    where: { offeringId },
    select: meetingSelect
  })
  assertMeetingAvailable(candidate, existing)

  try {
    const created = await prisma.courseMeeting.create({
      data: { offeringId, ...candidate },
      select: meetingSelect
    })
    await auditWrite(prisma, {
      actor: user,
      action: 'offering_meeting_added',
      targetType: 'offering',
      targetId: offeringId,
      details: candidate,
      ...auditContext(event)
    })
    return respond(event, 201, created)
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'A meeting already starts at that time on that day')
    }
    throw err
  }
})
