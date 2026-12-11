/**
 * Scanner helpers (plan §8.2, D-ENR-05). The officer's camera can land on three
 * very different things:
 *
 *   - a persistent student-ID QR printed on a QR sheet (`USCSTU1:…`), which
 *     opens a profile and needs a photo confirmation before check-in;
 *   - the 30-second rotating attendance QR from a student's phone, which is a
 *     one-step check-in;
 *   - the 1D barcode off a student ID (the ISUFST ID carries the student
 *     number).
 *
 * These helpers only decide what was scanned and who it points at — the
 * recording itself always goes through the server's own guards.
 */
export type ScannedKind = 'qr' | 'id-qr' | 'student-number' | 'unknown'

/** The prefix of the persistent, printed student-ID token. */
export const ID_QR_PREFIX = 'USCSTU1:'

/** A signed rotating token: three base64url segments, exactly what our QR carries. */
const JWT_LIKE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
/** A student number as printed on an ID: letters, digits and dashes. */
const NUMBER_LIKE = /^[A-Za-z0-9][A-Za-z0-9-]{2,23}$/

/** True for the persistent student-ID format, even when the token is malformed. */
export function isIdQrPayload(text: unknown): boolean {
  return typeof text === 'string' && text.trim().startsWith(ID_QR_PREFIX)
}

export function classifyScan(text: string): ScannedKind {
  const value = String(text ?? '').trim()
  if (!value) return 'unknown'
  // The prefix is the format marker: a damaged `USCSTU1:` payload must still
  // reach the profile route and be refused there, never fall through to the
  // rotating-token path.
  if (value.startsWith(ID_QR_PREFIX)) return 'id-qr'
  if (JWT_LIKE.test(value)) return 'qr'
  if (NUMBER_LIKE.test(value)) return 'student-number'
  return 'unknown'
}

/** Student numbers compare case- and spacing-insensitively. */
export function normaliseStudentNo(text: string): string {
  return String(text ?? '').replace(/\s+/g, '').toUpperCase()
}

/** The one student whose number matches exactly, if there is exactly one. */
export function findExactStudent<T extends { studentNo: string | null }>(students: T[], query: string): T | null {
  const wanted = normaliseStudentNo(query)
  if (!wanted) return null
  const matches = students.filter(s => normaliseStudentNo(s.studentNo ?? '') === wanted)
  return matches.length === 1 ? matches[0]! : null
}
