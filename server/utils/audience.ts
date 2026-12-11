import type { PrismaClient } from '@prisma/client'
import { badRequest, notFound } from './http'
import type { AudienceLike } from './analytics'

/**
 * The required audience (plan §8.2): who MUST attend an event. It is the
 * "expected" denominator in analytics and the set that absence fines are
 * generated for — so it is defined once, here, and every surface reads it.
 *
 * Enrollment integration (D-ENR-10) adds `course` and `offering`: a class or a
 * single offering in an audience semester. Those resolve from the same canonical
 * student placement as college/year/section, never from a copied student list.
 */
export const AUDIENCE_TYPES = ['all', 'college', 'yearLevel', 'section', 'course', 'offering'] as const
export type AudienceType = typeof AUDIENCE_TYPES[number]

/** Audiences that need a semester's enrolled lines rather than the profile. */
export const ENROLLMENT_AUDIENCE_TYPES: readonly AudienceType[] = ['course', 'offering']

/** The placement facts an audience can test. Course/offering ids come from enrollments. */
export interface AudienceMember extends AudienceLike {
  programId?: string | null
  semesterId?: string | null
  courseIds?: string[]
  offeringIds?: string[]
}

export interface AudienceSpec {
  type: AudienceType
  collegeId: string | null
  yearLevel: number | null
  sectionId: string | null
  /** Course/offering audiences: the term whose enrolled lines are read. */
  semesterId?: string | null
  courseId?: string | null
  offeringId?: string | null
}

export const ALL_STUDENTS: AudienceSpec = { type: 'all', collegeId: null, yearLevel: null, sectionId: null }

export function isEnrollmentAudience(type: AudienceType): boolean {
  return type === 'course' || type === 'offering'
}

function enrollmentSpec(
  type: 'course' | 'offering',
  semesterId: string | null,
  courseId: string,
  offeringId: string | null
): AudienceSpec {
  return {
    type,
    collegeId: null,
    yearLevel: null,
    sectionId: null,
    semesterId,
    courseId,
    offeringId
  }
}

/**
 * Reads an event row into a spec, tolerating anything unexpected as "all".
 * The old narrow types keep exactly their old shape, so callers that only know
 * college/year/section keep matching purely on placement.
 */
export function specFromEvent(event: {
  audienceType?: string | null
  audienceCollegeId?: string | null
  audienceYearLevel?: number | null
  audienceSectionId?: string | null
  audienceSemesterId?: string | null
  audienceCourseId?: string | null
  audienceOfferingId?: string | null
}): AudienceSpec {
  const type = (AUDIENCE_TYPES as readonly string[]).includes(event.audienceType ?? '')
    ? (event.audienceType as AudienceType)
    : 'all'

  if (type === 'course') {
    return {
      type,
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: event.audienceSemesterId ?? null,
      courseId: event.audienceCourseId ?? null,
      offeringId: null
    }
  }
  if (type === 'offering') {
    return {
      type,
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: event.audienceSemesterId ?? null,
      courseId: event.audienceCourseId ?? null,
      offeringId: event.audienceOfferingId ?? null
    }
  }
  if (type === 'college') return { type, collegeId: event.audienceCollegeId ?? null, yearLevel: null, sectionId: null }
  if (type === 'yearLevel') return { type, collegeId: null, yearLevel: event.audienceYearLevel ?? null, sectionId: null }
  if (type === 'section') return { type, collegeId: null, yearLevel: null, sectionId: event.audienceSectionId ?? null }
  return { ...ALL_STUDENTS }
}

/** Does this person belong to the required audience? (the rule, in one place) */
export function matchesAudience(member: AudienceMember, spec: AudienceSpec): boolean {
  if (spec.type === 'course') {
    if (!spec.courseId) return false
    if (spec.semesterId && member.semesterId && spec.semesterId !== member.semesterId) return false
    return (member.courseIds ?? []).includes(spec.courseId)
  }
  if (spec.type === 'offering') {
    if (!spec.offeringId) return false
    if (spec.semesterId && member.semesterId && spec.semesterId !== member.semesterId) return false
    return (member.offeringIds ?? []).includes(spec.offeringId)
  }
  if (spec.type === 'college') return spec.collegeId !== null && member.collegeId === spec.collegeId
  if (spec.type === 'yearLevel') return spec.yearLevel !== null && member.yearLevel === spec.yearLevel
  if (spec.type === 'section') return spec.sectionId !== null && member.sectionId === spec.sectionId
  return true
}

export interface AudienceLabels {
  college?: string | null
  section?: string | null
  semester?: string | null
  course?: string | null
  offering?: string | null
}

/** A sentence for the event page and the reports. */
export function describeAudience(spec: AudienceSpec, labels: AudienceLabels = {}): string {
  if (spec.type === 'course') {
    const term = labels.semester ? ` in ${labels.semester}` : ''
    return `Everyone enrolled in ${labels.course ?? 'the selected course'}${term}`
  }
  if (spec.type === 'offering') {
    const term = labels.semester ? ` in ${labels.semester}` : ''
    return `Everyone enrolled in ${labels.offering ?? labels.course ?? 'the selected offering'}${term}`
  }
  if (spec.type === 'college') return `Everyone in ${labels.college ?? 'the selected college'}`
  if (spec.type === 'yearLevel') return `Everyone in year ${spec.yearLevel ?? '?'}`
  if (spec.type === 'section') return `Everyone in ${labels.section ?? 'the selected section'}`
  return 'All students'
}

/** Reads an optional id, falling back to the current spec when the field is absent. */
function optionalId(raw: unknown, fallback?: string | null): string | null {
  if (raw === undefined) return fallback ?? null
  if (raw === null || raw === '') return null
  return String(raw)
}

/**
 * Validates and normalises the audience fields of an event payload. Narrowing
 * always requires its target, and switching type clears the others so a stale
 * section or course can never linger on a different audience.
 *
 * Course/offering audiences are validated against the catalog and the audience
 * semester, so an event cannot promise a class that was never offered.
 */
export async function parseAudience(
  db: PrismaClient,
  body: Record<string, unknown>,
  current: AudienceSpec = ALL_STUDENTS
): Promise<AudienceSpec> {
  const rawType = body.audienceType === undefined ? current.type : String(body.audienceType)
  if (!(AUDIENCE_TYPES as readonly string[]).includes(rawType)) {
    throw badRequest(`audienceType must be one of ${AUDIENCE_TYPES.join(', ')}`)
  }
  const type = rawType as AudienceType

  if (type === 'all') return { ...ALL_STUDENTS }

  if (type === 'course' || type === 'offering') {
    const requestedSemesterId = optionalId(body.audienceSemesterId, current.semesterId)

    if (type === 'offering') {
      const offeringId = optionalId(body.audienceOfferingId, current.offeringId)
      if (!offeringId) throw badRequest('An offering audience needs audienceOfferingId')
      const offering = await db.courseOffering.findUnique({
        where: { id: offeringId },
        select: { id: true, courseId: true, semesterId: true, archived: true }
      })
      if (!offering) throw notFound('Course offering not found')
      if (offering.archived) throw badRequest('That course offering is archived')
      if (requestedSemesterId && requestedSemesterId !== offering.semesterId) {
        throw badRequest('That course offering is not in the selected semester')
      }
      return enrollmentSpec('offering', offering.semesterId, offering.courseId, offering.id)
    }

    const courseId = optionalId(body.audienceCourseId, current.courseId)
    if (!courseId) throw badRequest('A course audience needs audienceCourseId')
    const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true, archived: true } })
    if (!course) throw notFound('Course not found')
    if (course.archived) throw badRequest('That course is archived')

    // No explicit term means "the current one"; pin it now so the event keeps
    // pointing at the term it was created for even after the current flag moves.
    const semesterId = requestedSemesterId ?? await currentSemesterId(db)
    if (semesterId) {
      const semester = await db.semester.findUnique({ where: { id: semesterId }, select: { id: true } })
      if (!semester) throw notFound('Semester not found')
      const offerings = await db.courseOffering.count({
        where: { semesterId, courseId, archived: false }
      })
      if (offerings === 0) throw badRequest('That course has no offering in the selected semester')
    }

    return enrollmentSpec('course', semesterId, courseId, null)
  }

  if (type === 'college') {
    const collegeId = optionalId(body.audienceCollegeId, current.collegeId)
    if (!collegeId) throw badRequest('A college audience needs audienceCollegeId')
    const college = await db.college.findUnique({ where: { id: collegeId }, select: { id: true } })
    if (!college) throw notFound('College not found')
    return { type, collegeId, yearLevel: null, sectionId: null }
  }

  if (type === 'yearLevel') {
    const raw = body.audienceYearLevel === undefined ? current.yearLevel : body.audienceYearLevel
    const yearLevel = raw === null || raw === '' || raw === undefined ? null : Number(raw)
    if (yearLevel === null || !Number.isInteger(yearLevel) || yearLevel < 1 || yearLevel > 6) {
      throw badRequest('A year-level audience needs audienceYearLevel between 1 and 6')
    }
    return { type, collegeId: null, yearLevel, sectionId: null }
  }

  const sectionId = optionalId(body.audienceSectionId, current.sectionId)
  if (!sectionId) throw badRequest('A section audience needs audienceSectionId')
  const section = await db.section.findUnique({ where: { id: sectionId }, select: { id: true } })
  if (!section) throw notFound('Section not found')
  return { type, collegeId: null, yearLevel: null, sectionId }
}

export interface AudienceColumns {
  audienceType: AudienceType
  audienceCollegeId: string | null
  audienceYearLevel: number | null
  audienceSectionId: string | null
  audienceSemesterId?: string | null
  audienceCourseId?: string | null
  audienceOfferingId?: string | null
}

export interface AudienceColumnOptions {
  /**
   * Announcements share the college/year/section audience but predate the
   * enrollment columns; only event writes opt into the extra keys.
   */
  includeEnrollment?: boolean
}

/** The prisma columns for a spec (one shape everywhere). */
export function audienceColumns(spec: AudienceSpec, options: AudienceColumnOptions = {}): AudienceColumns {
  const base: AudienceColumns = {
    audienceType: spec.type,
    audienceCollegeId: spec.collegeId,
    audienceYearLevel: spec.yearLevel,
    audienceSectionId: spec.sectionId
  }
  if (!options.includeEnrollment) return base

  const enrollment = isEnrollmentAudience(spec.type)
  return {
    ...base,
    audienceSemesterId: enrollment ? (spec.semesterId ?? null) : null,
    audienceCourseId: enrollment ? (spec.courseId ?? null) : null,
    audienceOfferingId: spec.type === 'offering' ? (spec.offeringId ?? null) : null
  }
}

/** A student and the placement that decides whether they match an audience. */
export interface StudentPlacement extends AudienceMember {
  userId: string
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  semesterId: string | null
  /** Course ids from the selected semester's `enrolled` lines. */
  courseIds: string[]
  /** Offering ids from the selected semester's `enrolled` lines. */
  offeringIds: string[]
}

export interface PlacementProfile {
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
}

export interface PlacementEnrollment {
  collegeId: string | null
  programId: string | null
  yearLevel: number | null
  sectionId: string | null
  isIrregular?: boolean
  lines: Array<{ offeringId: string, offering: { courseId: string } }>
}

/**
 * The canonical placement (ARCHITECTURE §5.1): the current term's `enrolled`
 * enrollment wins, `StudentProfile` is the fallback, and the course/offering
 * ids come only from the selected term's enrolled lines. Pure so the merge is
 * tested without a database.
 */
export function mergeStudentPlacement(
  userId: string,
  profile: PlacementProfile,
  enrollment: PlacementEnrollment | null,
  semesterId: string | null
): StudentPlacement {
  if (!enrollment) {
    return {
      userId,
      collegeId: profile.collegeId,
      programId: profile.programId,
      yearLevel: profile.yearLevel,
      sectionId: profile.sectionId,
      semesterId,
      courseIds: [],
      offeringIds: []
    }
  }

  const courseIds: string[] = []
  const offeringIds: string[] = []
  for (const line of enrollment.lines) {
    const courseId = line.offering.courseId
    if (!courseIds.includes(courseId)) courseIds.push(courseId)
    if (!offeringIds.includes(line.offeringId)) offeringIds.push(line.offeringId)
  }

  return {
    userId,
    collegeId: enrollment.collegeId ?? profile.collegeId,
    programId: enrollment.programId ?? profile.programId,
    yearLevel: enrollment.yearLevel ?? profile.yearLevel,
    // An irregular/transferee term may deliberately have no block section; do
    // not resurrect a stale profile section for it.
    sectionId: enrollment.isIrregular ? enrollment.sectionId : (enrollment.sectionId ?? profile.sectionId),
    semesterId,
    courseIds,
    offeringIds
  }
}

/** A semester id that cannot exist, used when a term cannot be resolved. */
const NO_SEMESTER = '00000000-0000-0000-0000-000000000000'

/**
 * The current term: the `isCurrent` flag wins, then the date-covering term
 * (ARCHITECTURE §1.4). Null when neither exists, in which case placement falls
 * back to the profile and course/offering audiences resolve nobody.
 */
export async function currentSemesterId(db: PrismaClient): Promise<string | null> {
  const flagged = await db.semester.findFirst({
    where: { isCurrent: true },
    orderBy: { startsOn: 'desc' },
    select: { id: true }
  })
  if (flagged) return flagged.id

  const now = new Date()
  const covering = await db.semester.findFirst({
    where: { startsOn: { lte: now }, endsOn: { gt: now } },
    orderBy: { startsOn: 'desc' },
    select: { id: true }
  })
  return covering?.id ?? null
}

/**
 * Every active student with their canonical placement, in one query. The
 * audience resolvers, the expected-roster snapshot and analytics all read this,
 * so there is exactly one definition of "the student body".
 *
 * `semesterId` selects the term whose enrolled lines define course/offering
 * membership; omit it for the current term. Only `StudentProfile.status =
 * "active"` is a live student (D-ENR-20): graduates, transferees, dropped and
 * inactive students keep their history but never enter a new audience.
 */
export async function activeStudentPlacements(
  db: PrismaClient,
  semesterId?: string | null
): Promise<StudentPlacement[]> {
  const selectedSemester = semesterId === undefined ? await currentSemesterId(db) : semesterId

  const students = await db.user.findMany({
    where: { active: true, studentProfile: { is: { status: 'active' } } },
    select: {
      id: true,
      studentProfile: {
        select: { collegeId: true, programId: true, yearLevel: true, sectionId: true }
      },
      enrollments: {
        where: { semesterId: selectedSemester ?? NO_SEMESTER, status: 'enrolled' },
        select: {
          collegeId: true,
          programId: true,
          yearLevel: true,
          sectionId: true,
          isIrregular: true,
          lines: {
            where: { status: 'enrolled' },
            select: {
              offeringId: true,
              offering: { select: { courseId: true } }
            }
          }
        }
      }
    }
  })

  return students.map((row) => {
    const profile = row.studentProfile
    return mergeStudentPlacement(
      row.id,
      profile ?? { collegeId: null, programId: null, yearLevel: null, sectionId: null },
      row.enrollments[0] ?? null,
      selectedSemester
    )
  })
}

/** The members required to attend, with the placement that matched them. */
export async function resolveAudiencePlacements(
  db: PrismaClient,
  spec: AudienceSpec
): Promise<StudentPlacement[]> {
  const semesterId = isEnrollmentAudience(spec.type) ? (spec.semesterId ?? undefined) : undefined
  const members = await activeStudentPlacements(db, semesterId)
  return members.filter(member => matchesAudience(member, spec))
}

/** The students required to attend an event, resolved from live data. */
export async function resolveAudience(db: PrismaClient, spec: AudienceSpec): Promise<string[]> {
  const members = await resolveAudiencePlacements(db, spec)
  return members.map(member => member.userId)
}

function specSignature(spec: AudienceSpec): string {
  return [
    spec.type,
    spec.collegeId ?? '',
    spec.yearLevel ?? '',
    spec.sectionId ?? '',
    spec.semesterId ?? '',
    spec.courseId ?? '',
    spec.offeringId ?? ''
  ].join(':')
}

/**
 * Resolves several events' audiences at once, asking the database once per
 * distinct spec (a semester of events usually shares a handful).
 */
export async function resolveAudiences(
  db: PrismaClient,
  specs: Array<{ key: string, spec: AudienceSpec }>
): Promise<Map<string, string[]>> {
  const bySignature = new Map<string, { spec: AudienceSpec, keys: string[] }>()
  for (const { key, spec } of specs) {
    const signature = specSignature(spec)
    const entry = bySignature.get(signature) ?? { spec, keys: [] }
    entry.keys.push(key)
    bySignature.set(signature, entry)
  }

  const resolved = new Map<string, string[]>()
  for (const { spec, keys } of bySignature.values()) {
    const ids = await resolveAudience(db, spec)
    for (const key of keys) resolved.set(key, ids)
  }
  return resolved
}
