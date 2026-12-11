import { getMethod } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate } from '../../utils/auth'
import { badRequest, defineApiHandler, forbidden, HttpError, isUniqueViolation, notFound, readJsonBody, respond } from '../../utils/http'
import { auditContext, auditWrite } from '../../utils/audit'
import { authorizeScanLocation, haversine } from '../../utils/attendance-rules'
import { auditDelegationUse, requireEventScope } from '../../utils/delegation'
import { assertCheckInOpen } from '../../utils/retention'
import { hasExplicitScanTime, resolveScanTime, TOKEN_CLOCK_SKEW_SECONDS } from '../../utils/offline'
import { decideDeviceTime, idempotencyKeyProblem, normalizeIdempotencyKey } from '../../utils/attendance'
import { assertScanBudget } from '../../utils/rate-limit'
import { classifyGeofence } from '../../utils/enrollment-domain'
import {
  idQrCheckInProblem,
  studentQrCredentialProblem,
  studentQrSecret,
  verifyStudentQrToken
} from '../../utils/student-qr'

const ALREADY_CHECKED_IN = 'Already checked in. Check out before checking in again.'
const CONFIRM_PHOTO = 'Confirm the student\'s identity against the photo before checking in.'

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseFloat(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

// ---------------------------------------------------------------------------
// POST /api/attendance/id-qr — check in with the persistent student-ID QR
//
// The officer has already scanned the printed code and confirmed the profile
// photo match on the scanner. This endpoint re-checks everything server-side:
// the token signature, the credential version and revocation, the student's
// status, the event window and cancellation, the geofence, the officer's grant
// and the duplicate open record. The token carries no event, so `eventId` comes
// from the confirmed request.
//
// The row is stored as method "qr" + qrKind "id", with the credential version
// and the geofence distance/status. The token itself is never stored or audited.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  await assertScanBudget(event, user, prisma)

  const {
    token,
    eventId,
    lat,
    lng,
    accuracy,
    photoConfirmed,
    scannedAt: rawScannedAt,
    idempotencyKey: rawKey
  } = await readJsonBody(event) ?? {}

  if (typeof token !== 'string' || token.trim() === '') throw badRequest('token is required')
  if (typeof eventId !== 'string' || eventId.trim() === '') throw badRequest('eventId is required')

  const keyProblem = idempotencyKeyProblem(rawKey)
  if (keyProblem) throw badRequest(keyProblem)
  const idempotencyKey = normalizeIdempotencyKey(rawKey)
  const deviceToken = token.trim()

  // A replayed key returns the first row for the same officer and student. The
  // signature is checked again (a different token with the same key is a
  // conflict), but the credential version is not: a later regeneration must not
  // rewrite history for a check-in that already happened.
  if (idempotencyKey) {
    const existing = await prisma.attendance.findUnique({
      where: { idempotencyKey },
      include: { user: { select: { id: true, name: true, position: true, role: true } } },
      omit: { photoKey: true, photoCapturedAt: true, photoExpiresAt: true }
    })
    if (existing) {
      if (existing.recordedBy !== user.id || existing.method !== 'qr' || existing.type !== 'event' || existing.qrKind !== 'id') {
        throw new HttpError(409, 'That scan key has already been used for a different check-in.')
      }
      const signature = verifyStudentQrToken(deviceToken, studentQrSecret())
      if (!signature.ok || signature.payload.u !== existing.userId) {
        throw new HttpError(409, 'That scan key has already been used for a different check-in.')
      }
      return respond(event, 200, { ...existing, replayed: true })
    }
  }

  const confirmedPhoto = photoConfirmed === true
  if (!confirmedPhoto) throw badRequest(CONFIRM_PHOTO)

  // A queued confirmation carries the moment the officer confirmed; everything
  // below is judged as of that moment, exactly like the rotating-QR path.
  const now = new Date()
  const deviceAt = hasExplicitScanTime(rawScannedAt) ? resolveScanTime(rawScannedAt, now) : null
  const timing = decideDeviceTime(deviceAt, now)
  if (!timing.accepted) throw badRequest('scannedAt cannot be in the future')
  const scanTime = timing.effectiveAt
  const scanSeconds = Math.floor(scanTime.getTime() / 1000)

  const secret = studentQrSecret()
  if (!secret) {
    console.error('[student-qr] STUDENT_QR_SECRET and QR_SECRET are both unset — refusing ID check-in')
    throw new HttpError(503, 'Student QR verification is not configured on this server.')
  }

  const eventRow = await prisma.event.findUnique({ where: { id: eventId.trim() } })
  if (!eventRow) throw notFound('Event not found')

  // Staff, or a helper with an active "scan" grant for this event at the
  // confirmed moment. A revoked grant is refused immediately. This runs before
  // the token is examined so an account without door access learns nothing
  // about whether a scanned code is real.
  const { viaDelegation } = await requireEventScope(prisma, user, eventRow.id, 'scan', scanTime)

  const signature = verifyStudentQrToken(deviceToken, secret)
  if (!signature.ok) {
    const status = signature.code === 'malformed' ? 400 : signature.code === 'missing_secret' ? 503 : 403
    throw new HttpError(status, signature.message)
  }
  if (scanSeconds < signature.payload.i - TOKEN_CLOCK_SKEW_SECONDS) {
    throw badRequest('scannedAt predates that student QR — it did not exist when the scan supposedly happened')
  }
  if (signature.payload.u === user.id) {
    throw forbidden('Staff cannot check in with their own QR code')
  }

  const [student, credential] = await Promise.all([
    prisma.user.findUnique({
      where: { id: signature.payload.u },
      select: {
        id: true,
        name: true,
        role: true,
        active: true,
        studentProfile: { select: { status: true } }
      }
    }),
    prisma.studentQrCredential.findUnique({
      where: { userId: signature.payload.u },
      select: { version: true, revokedAt: true }
    })
  ])

  const credentialProblem = studentQrCredentialProblem(signature.payload, credential, signature.payload.u)
  const qr = credentialProblem ?? { ok: true as const, payload: signature.payload }
  const decision = idQrCheckInProblem({
    photoConfirmed: confirmedPhoto,
    qr,
    student: student
      ? { role: student.role, active: student.active, status: student.studentProfile?.status ?? null }
      : null
  })
  if (!decision.ok) {
    const status = decision.code === 'malformed' || decision.code === 'photo_not_confirmed' ? 400 : 403
    throw new HttpError(status, decision.message)
  }

  assertCheckInOpen(eventRow, scanTime)
  const scannedAt = authorizeScanLocation(eventRow, lat, lng, accuracy)

  const distance = haversine(scannedAt.lat, scannedAt.lng, eventRow.lat, eventRow.lng)
  const geofence = classifyGeofence({
    distanceMeters: distance,
    radiusMeters: eventRow.radiusMeters,
    accuracyMeters: numberOrNull(accuracy)
  })

  const open = await prisma.attendance.findFirst({
    where: { eventId: eventRow.id, userId: signature.payload.u, checkOutAt: null },
    select: { id: true }
  })
  if (open) throw forbidden(ALREADY_CHECKED_IN)

  try {
    const record = await prisma.attendance.create({
      data: {
        type: 'event',
        eventId: eventRow.id,
        userId: signature.payload.u,
        method: 'qr',
        qrKind: 'id',
        idQrVersion: decision.payload.v,
        lat: scannedAt.lat,
        lng: scannedAt.lng,
        distanceMeters: geofence.distanceMeters,
        geofenceStatus: geofence.status,
        recordedBy: user.id,
        scannedAt: timing.scannedAt,
        idempotencyKey,
        ...(timing.usedDeviceTime && { createdAt: scanTime })
      },
      include: {
        user: { select: { id: true, name: true, position: true, role: true } }
      },
      omit: { photoKey: true, photoCapturedAt: true, photoExpiresAt: true }
    })

    await auditWrite(prisma, {
      actor: user,
      action: 'attendance_id_qr_recorded',
      targetType: 'attendance',
      targetId: record.id,
      userId: signature.payload.u,
      details: {
        eventId: eventRow.id,
        qrVersion: decision.payload.v,
        photoConfirmed: confirmedPhoto,
        distanceMeters: geofence.distanceMeters,
        geofenceStatus: geofence.status,
        viaDelegation,
        ...(timing.usedDeviceTime && { scannedAt: scanTime.toISOString(), syncedAt: now.toISOString() })
      },
      ...auditContext(event)
    })

    if (viaDelegation) {
      await auditDelegationUse(prisma, user, eventRow.id, 'scan', {
        attendanceId: record.id,
        targetUserId: signature.payload.u,
        qrKind: 'id',
        ...(timing.usedDeviceTime && { scannedAt: scanTime.toISOString(), syncedAt: now.toISOString() })
      })
    }

    return respond(event, 201, record)
  } catch (dbErr: unknown) {
    if (isUniqueViolation(dbErr) && idempotencyKey) {
      const raced = await prisma.attendance.findUnique({
        where: { idempotencyKey },
        include: { user: { select: { id: true, name: true, position: true, role: true } } },
        omit: { photoKey: true, photoCapturedAt: true, photoExpiresAt: true }
      })
      if (raced) {
        if (raced.recordedBy !== user.id || raced.method !== 'qr' || raced.type !== 'event' || raced.qrKind !== 'id') {
          throw new HttpError(409, 'That scan key has already been used for a different check-in.')
        }
        return respond(event, 200, { ...raced, replayed: true })
      }
    }
    if (isUniqueViolation(dbErr)) throw forbidden(ALREADY_CHECKED_IN)
    throw dbErr
  }
})
