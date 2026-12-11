import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { auditContext, auditWrite } from '../../../utils/audit'

// ---------------------------------------------------------------------------
// PATCH /api/events/:id/geofence — calibrate the venue centre and radius
// (D-ENR-23). Only the three geofence fields change; the rest of the event is
// untouched, so a calibration can never wipe capacity or registration settings.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const method = getMethod(event)
  if (method !== 'PATCH' && method !== 'POST') {
    return respond(event, 405, { error: 'Method not allowed' })
  }
  const actor = await authenticate(event)
  requireSettingsManager(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Event id is required')
  const existing = await prisma.event.findUnique({
    where: { id },
    select: { id: true, lat: true, lng: true, radiusMeters: true }
  })
  if (!existing) throw notFound('Event not found')

  const body = await readJsonBody(event) ?? {}
  for (const [key, label] of [['lat', 'Latitude'], ['lng', 'Longitude'], ['radiusMeters', 'Radius']] as const) {
    if (body[key] === null || body[key] === undefined || body[key] === '') {
      throw badRequest(`${label} is required`)
    }
  }
  const lat = Number(body.lat)
  const lng = Number(body.lng)
  const radiusMeters = Number(body.radiusMeters)
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw badRequest('Latitude must be between -90 and 90')
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) throw badRequest('Longitude must be between -180 and 180')
  if (!Number.isInteger(radiusMeters) || radiusMeters < 10 || radiusMeters > 5000) {
    throw badRequest('Radius must be a whole number from 10 to 5000 metres')
  }

  const updated = await prisma.event.update({
    where: { id },
    data: { lat, lng, radiusMeters },
    select: { id: true, lat: true, lng: true, radiusMeters: true }
  })
  await auditWrite(prisma, {
    actor,
    action: 'event_geofence_calibrated',
    targetType: 'event',
    targetId: id,
    details: { from: existing, to: updated },
    ...auditContext(event)
  })
  return updated
})
