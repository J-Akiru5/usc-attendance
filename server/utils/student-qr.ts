import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError } from './http'

/**
 * The persistent student-ID QR (D-ENR-05, T-0024).
 *
 * A printed QR cannot rotate, so this token is deliberately different from the
 * 30-second attendance QR in `server/utils/qr.ts`:
 *
 *   - it is a signed, opaque reference to one student's credential version;
 *   - it carries no name, student number, course, fine or contact detail — a
 *     phone camera that opens it sees `USCSTU1:<base64url>.<signature>` and
 *     nothing else;
 *   - it stays valid until the credential is regenerated (version + 1) or
 *     revoked, which invalidates every printed copy at once;
 *   - regenerating is a manager action and is audited.
 *
 * The token is *not* an authorization by itself. Profile lookup and check-in
 * still need an authenticated officer session, and check-in additionally needs
 * a confirmed photo match, an open event and the event geofence.
 *
 * Everything here is pure except `issueStudentQrToken` (which throws when the
 * deployment has no secret), so the token rules are unit-tested without a
 * database or a clock.
 */

/** The only accepted token prefix. The numeric suffix is the format version. */
export const STUDENT_QR_PREFIX = 'USCSTU1:'

/** Defensive bound: a real token is well under 300 characters. */
export const MAX_STUDENT_QR_TOKEN_LENGTH = 1024

/** A credential version is a small positive integer, not a timestamp. */
const MAX_CREDENTIAL_VERSION = 1_000_000

export interface StudentQrPayload {
  /** `User.id` the token was issued for. */
  u: string
  /** `StudentQrCredential.version` at issue time. */
  v: number
  /** Issue moment, Unix seconds. */
  i: number
}

export interface StudentQrCredentialLike {
  version: number
  revokedAt: Date | null
}

export type StudentQrRefusalCode
  = | 'missing_secret'
    | 'malformed'
    | 'unsupported_version'
    | 'invalid_signature'
    | 'unknown_credential'
    | 'wrong_version'
    | 'revoked'

export interface StudentQrRefusal {
  ok: false
  code: StudentQrRefusalCode
  message: string
}

export type StudentQrTokenCheck
  = | { ok: true, payload: StudentQrPayload }
    | StudentQrRefusal

export type StudentQrCheck = StudentQrTokenCheck

const REFUSALS: Record<StudentQrRefusalCode, string> = {
  missing_secret: 'Student QR verification is not configured on this server.',
  malformed: 'That is not a USC student ID QR code.',
  unsupported_version: 'That QR code uses an unsupported student ID format. Print a new QR sheet.',
  invalid_signature: 'This student ID QR failed its security check. Print a new QR sheet or use the student number.',
  unknown_credential: 'This student QR is not registered. Regenerate the student QR or use the student number.',
  wrong_version: 'This printed student QR has been replaced. Use the latest QR or regenerate it.',
  revoked: 'This student QR has been revoked. Regenerate the student QR or use the student number.'
}

export function studentQrRefusal(code: StudentQrRefusalCode): StudentQrRefusal {
  return { ok: false, code, message: REFUSALS[code] }
}

/**
 * The signing secret: a dedicated `STUDENT_QR_SECRET` when set, otherwise the
 * deployment's existing `QR_SECRET`. Never returned to a client and never put
 * in an audit row or a log line.
 */
export function studentQrSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const dedicated = env.STUDENT_QR_SECRET?.trim()
  if (dedicated) return dedicated
  const shared = env.QR_SECRET?.trim()
  return shared || null
}

export function isStudentQrText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().startsWith(STUDENT_QR_PREFIX)
}

function signBody(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function issuedAtSeconds(value: Date | number | undefined): number {
  if (value === undefined) return nowSeconds()
  const ms = value instanceof Date ? value.getTime() : value * 1000
  if (!Number.isFinite(ms) || ms < 0) throw new Error('Student QR issuedAt must be a valid moment')
  return Math.floor(ms / 1000)
}

/**
 * Signs a token for one credential version. The caller has already resolved
 * the secret and loaded/created the credential row.
 */
export function issueStudentQrToken(
  input: { userId: string, version: number, issuedAt?: Date | number },
  secret: string | null
): string {
  if (!secret) throw new HttpError(500, 'Student QR signing is not configured')
  const userId = typeof input.userId === 'string' ? input.userId.trim() : ''
  if (!userId || userId.length > 128) throw new Error('A student QR needs a valid userId')
  if (!Number.isInteger(input.version) || input.version < 1 || input.version > MAX_CREDENTIAL_VERSION) {
    throw new Error('A student QR needs a positive credential version')
  }

  const payload: StudentQrPayload = {
    u: userId,
    v: input.version,
    i: issuedAtSeconds(input.issuedAt)
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${STUDENT_QR_PREFIX}${body}.${signBody(body, secret)}`
}

/**
 * Verifies the prefix, shape, signature and payload types. It deliberately does
 * not look at the credential row: the caller does that next with
 * `studentQrCredentialProblem`, so a valid signature for a revoked or replaced
 * credential is still refused.
 */
export function verifyStudentQrToken(token: unknown, secret: string | null): StudentQrTokenCheck {
  if (!secret) return studentQrRefusal('missing_secret')
  if (typeof token !== 'string') return studentQrRefusal('malformed')

  const text = token.trim()
  if (text.length === 0 || text.length > MAX_STUDENT_QR_TOKEN_LENGTH) return studentQrRefusal('malformed')
  if (!text.startsWith(STUDENT_QR_PREFIX)) {
    // A future format is a clear "print a new sheet", not a random bad scan.
    return /^USCSTU\d+:/i.test(text) ? studentQrRefusal('unsupported_version') : studentQrRefusal('malformed')
  }

  const rest = text.slice(STUDENT_QR_PREFIX.length)
  const parts = rest.split('.')
  if (parts.length !== 2) return studentQrRefusal('malformed')
  const [body, signature] = parts as [string, string]
  if (!body || !signature) return studentQrRefusal('malformed')

  const expected = Buffer.from(signBody(body, secret))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return studentQrRefusal('invalid_signature')
  }

  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return studentQrRefusal('malformed')
  }
  if (!decoded || typeof decoded !== 'object') return studentQrRefusal('malformed')

  const candidate = decoded as Record<string, unknown>
  if (
    typeof candidate.u !== 'string'
    || candidate.u.length === 0
    || candidate.u.length > 128
    || !Number.isInteger(candidate.v)
    || (candidate.v as number) < 1
    || (candidate.v as number) > MAX_CREDENTIAL_VERSION
    || !Number.isInteger(candidate.i)
    || (candidate.i as number) < 1
  ) {
    return studentQrRefusal('malformed')
  }

  return {
    ok: true,
    payload: { u: candidate.u, v: candidate.v as number, i: candidate.i as number }
  }
}

/**
 * The credential rules, separate from the signature so each has one job:
 * a token must point at a credential that exists, is not revoked, and is the
 * version that was printed. `expectedUserId` lets a caller that already loaded
 * the row prove the signature is for that student.
 */
export function studentQrCredentialProblem(
  payload: StudentQrPayload,
  credential: StudentQrCredentialLike | null | undefined,
  expectedUserId?: string
): StudentQrRefusal | null {
  if (expectedUserId !== undefined && payload.u !== expectedUserId) return studentQrRefusal('unknown_credential')
  if (!credential) return studentQrRefusal('unknown_credential')
  if (credential.revokedAt !== null && credential.revokedAt !== undefined) return studentQrRefusal('revoked')
  if (credential.version !== payload.v) return studentQrRefusal('wrong_version')
  return null
}

/** Signature + credential in the order a scan should be judged. */
export function checkStudentQrToken(
  token: unknown,
  secret: string | null,
  credential: StudentQrCredentialLike | null | undefined,
  expectedUserId?: string
): StudentQrCheck {
  const verified = verifyStudentQrToken(token, secret)
  if (!verified.ok) return verified
  const problem = studentQrCredentialProblem(verified.payload, credential, expectedUserId)
  return problem ?? verified
}

/* ------------------------------------------------------------------ check-in */

export type IdQrRefusalCode = StudentQrRefusalCode | 'photo_not_confirmed' | 'unknown_student' | 'student_inactive' | 'student_not_active'

export interface IdQrCheckInRefusal {
  ok: false
  code: IdQrRefusalCode
  message: string
}

export type IdQrCheckInDecision = { ok: true, payload: StudentQrPayload } | IdQrCheckInRefusal

export interface IdQrStudentLike {
  role: string
  active: boolean
  status: string | null
}

/**
 * The check-in rules that do not need the event or the network. The route adds
 * the event state (open/not cancelled), the geofence, the duplicate open record
 * and the idempotency replay on top; this function is what the unit tests pin.
 */
export function idQrCheckInProblem(input: {
  photoConfirmed: boolean
  qr: StudentQrCheck
  student: IdQrStudentLike | null
}): IdQrCheckInDecision {
  if (!input.qr.ok) return input.qr
  if (!input.photoConfirmed) {
    return {
      ok: false,
      code: 'photo_not_confirmed',
      message: 'Confirm the student\'s identity against the photo before checking in.'
    }
  }
  if (!input.student || input.student.role !== 'student') {
    return { ok: false, code: 'unknown_student', message: 'That QR does not belong to a student record.' }
  }
  if (!input.student.active) {
    return { ok: false, code: 'student_inactive', message: 'That student account is deactivated.' }
  }
  if (input.student.status !== 'active') {
    return {
      ok: false,
      code: 'student_not_active',
      message: `That student is marked ${input.student.status ?? 'inactive'} — only an active student can check in.`
    }
  }
  return { ok: true, payload: input.qr.payload }
}
