import { describe, expect, it } from 'vitest'
import { HttpError } from '../../server/utils/http'
import { classifyGeofence } from '../../server/utils/enrollment-domain'
import { authorizeScanLocation, haversine } from '../../server/utils/attendance-rules'
import {
  checkStudentQrToken,
  idQrCheckInProblem,
  issueStudentQrToken
} from '../../server/utils/student-qr'
import { classifyScan, ID_QR_PREFIX, isIdQrPayload } from '../../app/utils/scan'

describe('scanner classification', () => {
  it('classifies the persistent printed student-ID token as id-qr', () => {
    const token = `${ID_QR_PREFIX}eyJ1IjoidTEiLCJ2IjoxLCJpIjoxNzAwMDAwMDAwfQ.c2lnbmF0dXJl`
    expect(classifyScan(token)).toBe('id-qr')
    expect(classifyScan(`  ${token}  `)).toBe('id-qr')
    // A damaged token is still the printed format: the server refuses it, the
    // scanner must not fall through to the rotating-QR path.
    expect(classifyScan('USCSTU1:broken')).toBe('id-qr')
  })

  it('keeps the rotating attendance QR as the one-step qr kind', () => {
    expect(classifyScan('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-DEF_123')).toBe('qr')
  })

  it('keeps student-number barcodes unchanged', () => {
    expect(classifyScan('2024-00123')).toBe('student-number')
    expect(classifyScan('ISUFST0001')).toBe('student-number')
  })

  it('refuses to guess anything else', () => {
    expect(classifyScan('')).toBe('unknown')
    expect(classifyScan('https://example.invalid/x')).toBe('unknown')
    expect(classifyScan('ab')).toBe('unknown')
  })

  it('exposes the prefix without accepting another format', () => {
    expect(isIdQrPayload(`${ID_QR_PREFIX}anything`)).toBe(true)
    expect(isIdQrPayload('USCSTU2:anything')).toBe(false)
    expect(isIdQrPayload('')).toBe(false)
  })
})

describe('geofence tagging', () => {
  it('tags a scan inside the radius as inside', () => {
    expect(classifyGeofence({ distanceMeters: 10.44, radiusMeters: 50 })).toEqual({
      distanceMeters: 10.4,
      status: 'inside'
    })
  })

  it('tags a scan outside the radius as outside', () => {
    expect(classifyGeofence({ distanceMeters: 60, radiusMeters: 50 }).status).toBe('outside')
  })

  it('widens the inside radius by a capped GPS accuracy', () => {
    expect(classifyGeofence({ distanceMeters: 80, radiusMeters: 50, accuracyMeters: 40 }).status).toBe('inside')
    // The allowance is capped at 100 m, so 500 m of claimed accuracy cannot
    // turn a 200 m scan into an inside one.
    expect(classifyGeofence({ distanceMeters: 200, radiusMeters: 50, accuracyMeters: 500 }).status).toBe('outside')
    // A negative accuracy cannot shrink the radius.
    expect(classifyGeofence({ distanceMeters: 55, radiusMeters: 50, accuracyMeters: -20 }).status).toBe('outside')
  })

  it('reports unknown only when there is no distance', () => {
    expect(classifyGeofence({ distanceMeters: null, radiusMeters: 50 })).toEqual({
      distanceMeters: 0,
      status: 'unknown'
    })
  })
})

describe('scan location authorization', () => {
  const venue = { lat: 10.999, lng: 122.704, radiusMeters: 50 }

  it('accepts a position at the venue', () => {
    expect(authorizeScanLocation(venue, venue.lat, venue.lng)).toEqual({ lat: venue.lat, lng: venue.lng })
  })

  it('accepts a position just outside the radius when accuracy explains it', () => {
    const offsetLat = venue.lat + 0.0008 // ~89 m
    expect(() => authorizeScanLocation(venue, offsetLat, venue.lng, 40)).not.toThrow()
  })

  it('refuses a position clearly outside the geofence', () => {
    try {
      authorizeScanLocation(venue, venue.lat + 0.01, venue.lng)
      expect.unreachable('expected the geofence to refuse')
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(403)
    }
  })

  it('refuses a missing or invalid location', () => {
    expect(() => authorizeScanLocation(venue, null, null)).toThrow(HttpError)
    expect(() => authorizeScanLocation(venue, 200, 0)).toThrow(HttpError)
  })

  it('measures distance with a sane haversine', () => {
    expect(haversine(10.999, 122.704, 10.999, 122.704)).toBe(0)
    const oneDegreeLatitude = haversine(0, 0, 0, 1)
    expect(oneDegreeLatitude).toBeGreaterThan(111_000)
    expect(oneDegreeLatitude).toBeLessThan(111_500)
  })
})

describe('ID QR check-in composition', () => {
  const SECRET = 'student-qr-checkin-test-secret-32-chars'

  it('accepts the printed token only for the current credential and an active student', () => {
    const token = issueStudentQrToken(
      { userId: 'student-1', version: 2, issuedAt: new Date('2026-12-11T00:00:00Z') },
      SECRET
    )
    const qr = checkStudentQrToken(token, SECRET, { version: 2, revokedAt: null }, 'student-1')

    expect(idQrCheckInProblem({
      photoConfirmed: true,
      qr,
      student: { role: 'student', active: true, status: 'active' }
    }).ok).toBe(true)

    const stale = checkStudentQrToken(token, SECRET, { version: 3, revokedAt: null }, 'student-1')
    const refused = idQrCheckInProblem({
      photoConfirmed: true,
      qr: stale,
      student: { role: 'student', active: true, status: 'active' }
    })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.code).toBe('wrong_version')
  })

  it('never checks in without the photo confirmation, even with a valid token', () => {
    const token = issueStudentQrToken(
      { userId: 'student-1', version: 1, issuedAt: new Date('2026-12-11T00:00:00Z') },
      SECRET
    )
    const qr = checkStudentQrToken(token, SECRET, { version: 1, revokedAt: null }, 'student-1')
    const decision = idQrCheckInProblem({
      photoConfirmed: false,
      qr,
      student: { role: 'student', active: true, status: 'active' }
    })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('photo_not_confirmed')
  })
})
