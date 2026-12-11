import { describe, expect, it } from 'vitest'
import { HttpError } from '../../server/utils/http'
import {
  checkStudentQrToken,
  idQrCheckInProblem,
  isStudentQrText,
  issueStudentQrToken,
  MAX_STUDENT_QR_TOKEN_LENGTH,
  studentQrCredentialProblem,
  studentQrSecret,
  STUDENT_QR_PREFIX,
  verifyStudentQrToken
} from '../../server/utils/student-qr'

const SECRET = 'student-qr-test-secret-at-least-32-chars'
const OTHER_SECRET = 'another-secret-that-is-not-the-right-one'

const issuedAt = new Date('2026-12-11T08:00:00.000Z')

function token(overrides: { userId?: string, version?: number } = {}): string {
  return issueStudentQrToken({
    userId: overrides.userId ?? 'student-1',
    version: overrides.version ?? 3,
    issuedAt
  }, SECRET)
}

function expectRefusal(
  check: ReturnType<typeof verifyStudentQrToken>,
  code: string
) {
  expect(check.ok).toBe(false)
  if (check.ok) return
  expect(check.code).toBe(code)
  expect(check.message.length).toBeGreaterThan(0)
}

describe('student QR token', () => {
  it('round-trips a valid token', () => {
    const value = token()
    const check = verifyStudentQrToken(value, SECRET)
    expect(check.ok).toBe(true)
    if (!check.ok) return
    expect(check.payload).toEqual({
      u: 'student-1',
      v: 3,
      i: Math.floor(issuedAt.getTime() / 1000)
    })
  })

  it('carries no PII beyond the opaque user id, version and issue time', () => {
    const value = token()
    const body = value.slice(STUDENT_QR_PREFIX.length).split('.')[0]!
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>
    expect(Object.keys(decoded).sort()).toEqual(['i', 'u', 'v'])
  })

  it('recognises the printed prefix', () => {
    expect(isStudentQrText(token())).toBe(true)
    expect(isStudentQrText('  USCSTU1:abc.def')).toBe(true)
    expect(isStudentQrText('eyJhbGciOi.eyJzdWIi.sig')).toBe(false)
    expect(isStudentQrText('2024-00123')).toBe(false)
  })

  it('refuses a tampered payload even with the original signature', () => {
    const value = token()
    const [body, signature] = value.slice(STUDENT_QR_PREFIX.length).split('.') as [string, string]
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>
    decoded.u = 'student-victim'
    const forgedBody = Buffer.from(JSON.stringify(decoded), 'utf8').toString('base64url')
    expectRefusal(
      verifyStudentQrToken(`${STUDENT_QR_PREFIX}${forgedBody}.${signature}`, SECRET),
      'invalid_signature'
    )
  })

  it('refuses a tampered signature', () => {
    const value = token()
    const [body, signature] = value.slice(STUDENT_QR_PREFIX.length).split('.') as [string, string]
    const forged = `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`
    expectRefusal(
      verifyStudentQrToken(`${STUDENT_QR_PREFIX}${body}.${forged}`, SECRET),
      'invalid_signature'
    )
  })

  it('refuses a token signed with another secret', () => {
    const value = token()
    expectRefusal(verifyStudentQrToken(value, OTHER_SECRET), 'invalid_signature')
  })

  it('fails closed when no secret is configured', () => {
    expect(studentQrSecret({})).toBeNull()
    expectRefusal(verifyStudentQrToken(token(), null), 'missing_secret')
    expect(() => issueStudentQrToken({ userId: 'student-1', version: 1 }, null))
      .toThrowError(HttpError)
  })

  it('prefers STUDENT_QR_SECRET and falls back to QR_SECRET', () => {
    expect(studentQrSecret({ STUDENT_QR_SECRET: ' dedicated ', QR_SECRET: 'shared' })).toBe('dedicated')
    expect(studentQrSecret({ QR_SECRET: ' shared ' })).toBe('shared')
  })

  it('refuses an unknown format version', () => {
    const value = token()
    const body = value.slice(STUDENT_QR_PREFIX.length)
    expectRefusal(verifyStudentQrToken(`${'USCSTU2:'}${body}`, SECRET), 'unsupported_version')
  })

  it('refuses garbage, empty and oversized input', () => {
    expectRefusal(verifyStudentQrToken('not-a-token', SECRET), 'malformed')
    expectRefusal(verifyStudentQrToken('', SECRET), 'malformed')
    expectRefusal(verifyStudentQrToken(123, SECRET), 'malformed')
    expectRefusal(
      verifyStudentQrToken(`${STUDENT_QR_PREFIX}${'a'.repeat(MAX_STUDENT_QR_TOKEN_LENGTH)}.x`, SECRET),
      'malformed'
    )
  })

  it('issues only for a positive integer version', () => {
    expect(() => issueStudentQrToken({ userId: 'student-1', version: 0 }, SECRET)).toThrow()
    expect(() => issueStudentQrToken({ userId: '', version: 1 }, SECRET)).toThrow()
  })
})

describe('student QR credential rules', () => {
  const payload = { u: 'student-1', v: 3, i: Math.floor(issuedAt.getTime() / 1000) }

  it('accepts the current, unrevoked version', () => {
    expect(studentQrCredentialProblem(payload, { version: 3, revokedAt: null })).toBeNull()
  })

  it('refuses a credential that does not exist', () => {
    expect(studentQrCredentialProblem(payload, null)?.code).toBe('unknown_credential')
  })

  it('refuses a revoked credential', () => {
    expect(studentQrCredentialProblem(payload, { version: 3, revokedAt: new Date() })?.code).toBe('revoked')
  })

  it('refuses a replaced (wrong) version', () => {
    expect(studentQrCredentialProblem(payload, { version: 4, revokedAt: null })?.code).toBe('wrong_version')
  })

  it('invalidates every printed copy when the credential version is incremented', () => {
    const printed = token({ version: 2 })
    const oldCheck = checkStudentQrToken(printed, SECRET, { version: 3, revokedAt: null })
    expect(oldCheck.ok).toBe(false)
    if (!oldCheck.ok) expect(oldCheck.code).toBe('wrong_version')

    // The new version is the only one accepted.
    const fresh = token({ version: 3 })
    expect(checkStudentQrToken(fresh, SECRET, { version: 3, revokedAt: null }).ok).toBe(true)
  })

  it('refuses a credential that belongs to someone else', () => {
    expect(
      studentQrCredentialProblem(payload, { version: 3, revokedAt: null }, 'student-2')?.code
    ).toBe('unknown_credential')
  })

  it('composes signature and credential checks', () => {
    const value = token()
    expect(checkStudentQrToken(value, SECRET, { version: 3, revokedAt: null }, 'student-1').ok).toBe(true)
    expect(checkStudentQrToken(value, SECRET, { version: 3, revokedAt: new Date() }).ok).toBe(false)
    expect(checkStudentQrToken(value, SECRET, null).ok).toBe(false)
  })
})

describe('ID QR check-in decisions', () => {
  const activeStudent = { role: 'student', active: true, status: 'active' }
  const qr = { ok: true as const, payload: { u: 'student-1', v: 3, i: 1 } }

  it('accepts a confirmed, active student', () => {
    expect(idQrCheckInProblem({ photoConfirmed: true, qr, student: activeStudent }).ok).toBe(true)
  })

  it('refuses without the officer photo confirmation', () => {
    const decision = idQrCheckInProblem({ photoConfirmed: false, qr, student: activeStudent })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('photo_not_confirmed')
  })

  it('propagates a token/credential refusal', () => {
    const revoked = { ok: false as const, code: 'revoked' as const, message: 'revoked' }
    const decision = idQrCheckInProblem({ photoConfirmed: true, qr: revoked, student: activeStudent })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('revoked')
  })

  it('refuses a missing or non-student record', () => {
    expect(idQrCheckInProblem({ photoConfirmed: true, qr, student: null }).ok).toBe(false)
    const officer = { role: 'staff', active: true, status: 'active' }
    const decision = idQrCheckInProblem({ photoConfirmed: true, qr, student: officer })
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('unknown_student')
  })

  it('refuses a deactivated account and a non-active student status', () => {
    const deactivated = idQrCheckInProblem({
      photoConfirmed: true,
      qr,
      student: { ...activeStudent, active: false }
    })
    expect(deactivated.ok).toBe(false)
    if (!deactivated.ok) expect(deactivated.code).toBe('student_inactive')

    const graduated = idQrCheckInProblem({
      photoConfirmed: true,
      qr,
      student: { ...activeStudent, status: 'graduated' }
    })
    expect(graduated.ok).toBe(false)
    if (!graduated.ok) {
      expect(graduated.code).toBe('student_not_active')
      expect(graduated.message).toContain('graduated')
    }
  })
})
