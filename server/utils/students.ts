import { badRequest } from './http'

export const STUDENT_EMAIL_DOMAIN = 'isufst.edu.ph'
export const STUDENT_ROLE = 'student'

/**
 * Canonical student SSOT (T-0015). Every module reads this shape instead of
 * inventing its own student list. `program` (free text) is deliberately absent:
 * the canonical placement is `programRef`.
 */
export const STUDENT_LIST_SELECT = {
  id: true,
  name: true,
  email: true,
  active: true,
  createdAt: true,
  studentProfile: {
    select: {
      studentNo: true,
      status: true,
      statusChangedAt: true,
      statusNote: true,
      graduatedAt: true,
      graduationYear: true,
      studentType: true,
      contactNumber: true,
      yearLevel: true,
      photoId: true,
      college: { select: { id: true, code: true, name: true } },
      programRef: { select: { id: true, code: true, name: true } },
      section: { select: { id: true, name: true, yearLevel: true } }
    }
  }
} as const

/** The 360 view: canonical identity plus enrollment and transferee context. */
export const STUDENT_360_SELECT = {
  ...STUDENT_LIST_SELECT,
  transfereeRecord: {
    select: {
      id: true,
      previousSchool: true,
      previousProgram: true,
      transferDate: true,
      notes: true,
      credits: {
        orderBy: { createdAt: 'desc' as const },
        select: {
          id: true,
          courseId: true,
          courseCode: true,
          courseTitle: true,
          units: true,
          grade: true,
          creditedTerm: true,
          status: true,
          createdAt: true
        }
      }
    }
  }
} as const

export interface StudentWhereInput {
  status?: string | null
  studentType?: string | null
  collegeId?: string | null
  programId?: string | null
  yearLevel?: number | null
  sectionId?: string | null
  graduationYear?: string | null
  active?: boolean | null
  q?: string | null
}

/**
 * The one student filter builder. It always starts from `role = student` and
 * merges profile filters into a single `studentProfile.is` object.
 */
export function buildStudentWhere(input: StudentWhereInput): Record<string, unknown> {
  const profile: Record<string, unknown> = {}
  if (input.status) profile.status = input.status
  if (input.studentType) profile.studentType = input.studentType
  if (input.collegeId) profile.collegeId = input.collegeId
  if (input.programId) profile.programId = input.programId
  if (input.yearLevel !== null && input.yearLevel !== undefined) profile.yearLevel = input.yearLevel
  if (input.sectionId) profile.sectionId = input.sectionId
  if (input.graduationYear) profile.graduationYear = input.graduationYear

  const q = input.q?.trim()
  return {
    role: STUDENT_ROLE,
    ...(input.active === true ? { active: true } : input.active === false ? { active: false } : {}),
    ...(Object.keys(profile).length > 0 && { studentProfile: { is: profile } }),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { studentProfile: { is: { studentNo: { contains: q, mode: 'insensitive' } } } }
          ]
        }
      : {})
  }
}

export function isAlumniStatus(status: string | null | undefined): boolean {
  return status === 'graduated'
}

/** Statuses that may appear in a live event audience. */
export function isLiveStudentStatus(status: string | null | undefined): boolean {
  return status === 'active'
}

/** A provisioned row is claimable while it has no Supabase auth link. */
export function isClaimable(authId: string | null | undefined, provisioned: boolean): boolean {
  return provisioned && !authId
}

export interface RegistrationInput {
  email: string
  name: string
  studentNo: string
  program: string | null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** Lower-cased email, only if it is exactly user@isufst.edu.ph (no subdomains, no plus tricks on the domain). */
export function normalizeStudentEmail(raw: unknown): string {
  const email = str(raw).trim().toLowerCase()
  if (email.length > 254 || !/^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9.-]+$/.test(email)) {
    throw badRequest('Enter a valid email address')
  }
  if (!email.endsWith('@' + STUDENT_EMAIL_DOMAIN)) {
    throw badRequest(`Use your @${STUDENT_EMAIL_DOMAIN} school email`)
  }
  return email
}

export function normalizeStudentNo(raw: unknown): string {
  const no = str(raw).trim().toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9-]{3,19}$/.test(no)) {
    throw badRequest('Student ID must be 4-20 letters, numbers or dashes')
  }
  return no
}

export function normalizeName(raw: unknown): string {
  const name = str(raw).replace(/\s+/g, ' ').trim()
  if (name.length < 2 || name.length > 100 || !/^[\p{L}][\p{L}\s.,'’-]*$/u.test(name)) {
    throw badRequest('Enter your full name (letters, spaces, . , \' - only)')
  }
  return name
}

export function validatePassword(raw: unknown, email: string): string {
  const pw = str(raw)
  if (pw.length < 8 || pw.length > 72) {
    throw badRequest('Password must be 8 to 72 characters')
  }
  const local = email.split('@')[0] ?? ''
  if (pw.toLowerCase().includes(local) && local.length >= 4) {
    throw badRequest('Password must not contain your email name')
  }
  return pw
}

/**
 * Parse and validate a registration request body. Throws 400 with a user-facing message.
 * No password is taken here: the student sets it after proving they own the inbox, so
 * nobody can pre-register someone else's email with a password they know.
 */
export function parseRegistration(body: unknown): RegistrationInput {
  const b = (body ?? {}) as Record<string, unknown>
  if (b.consent !== true) {
    throw badRequest('You must accept the Data Privacy notice to register')
  }
  const email = normalizeStudentEmail(b.email)
  const programRaw = str(b.program).trim()
  if (programRaw.length > 60) throw badRequest('Program is too long')
  return {
    email,
    name: normalizeName(b.name),
    studentNo: normalizeStudentNo(b.studentNo),
    program: programRaw || null
  }
}

/** Best-effort client IP behind Vercel's proxy. */
export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const xf = headers['x-forwarded-for']
  const first = (Array.isArray(xf) ? xf[0] : xf)?.split(',')[0]?.trim()
  return first || 'unknown'
}

export interface RateLimitDb {
  auditLog: {
    count(args: { where: { action: string, createdAt: { gt: Date }, details: { contains: string } } }): Promise<number>
  }
}

/**
 * Sliding-window limit backed by the audit log. Returns true if the caller is
 * over the limit. `key` is embedded in the log row's details so it can be counted.
 */
export async function overLimit(
  db: RateLimitDb,
  action: string,
  key: string,
  max: number,
  windowMs: number,
  now: Date = new Date()
): Promise<boolean> {
  const n = await db.auditLog.count({
    where: { action, createdAt: { gt: new Date(now.getTime() - windowMs) }, details: { contains: key } }
  })
  return n >= max
}
