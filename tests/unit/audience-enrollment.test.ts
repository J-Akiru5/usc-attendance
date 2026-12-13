import { describe, expect, it } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import {
  ALL_STUDENTS,
  activeStudentPlacements,
  audienceColumns,
  describeAudience,
  matchesAudience,
  mergeStudentPlacement,
  parseAudience,
  resolveAudience,
  specFromEvent,
  type AudienceSpec,
  type PlacementEnrollment
} from '../../server/utils/audience'
import { expectedAudience, expectedRows, planSnapshot, type ExistingExpectedRow } from '../../server/utils/expected'
import { groupAttendanceRates } from '../../server/utils/analytics-data'
import { parseDocumentAudienceFilters } from '../../server/utils/documents'

const NOW = new Date('2026-12-11T08:00:00Z')

const courseSpec = (extra: Partial<AudienceSpec> = {}): AudienceSpec => ({
  type: 'course',
  collegeId: null,
  yearLevel: null,
  sectionId: null,
  semesterId: 'sem-1',
  courseId: 'course-1',
  offeringId: null,
  ...extra
})

const offeringSpec = (extra: Partial<AudienceSpec> = {}): AudienceSpec => ({
  type: 'offering',
  collegeId: null,
  yearLevel: null,
  sectionId: null,
  semesterId: 'sem-1',
  courseId: 'course-1',
  offeringId: 'offering-1',
  ...extra
})

interface FakeStudent {
  id: string
  studentProfile: {
    collegeId: string | null
    programId: string | null
    yearLevel: number | null
    sectionId: string | null
  }
  enrollments: Array<{
    collegeId: string | null
    programId: string | null
    yearLevel: number | null
    sectionId: string | null
    isIrregular?: boolean
    lines: Array<{ offeringId: string, offering: { courseId: string } }>
  }>
}

function fakeDb(input: {
  students?: FakeStudent[]
  semesters?: Array<{ id: string, isCurrent: boolean, startsOn: Date, endsOn: Date }>
  courses?: Array<{ id: string, archived: boolean }>
  offerings?: Array<{ id: string, courseId: string, semesterId: string, archived: boolean }>
} = {}) {
  const calls: { userFindMany?: unknown } = {}
  const semesters = input.semesters ?? []

  const db = {
    semester: {
      findFirst: async (args: { where: { isCurrent?: boolean } }) => {
        if (args.where.isCurrent) return semesters.find(row => row.isCurrent) ?? null
        return semesters.find(row => row.startsOn.getTime() <= Date.now() && row.endsOn.getTime() > Date.now()) ?? null
      },
      findUnique: async (args: { where: { id: string } }) =>
        semesters.find(row => row.id === args.where.id) ?? null
    },
    user: {
      findMany: async (args: unknown) => {
        calls.userFindMany = args
        return input.students ?? []
      }
    },
    course: {
      findUnique: async (args: { where: { id: string } }) =>
        (input.courses ?? []).find(row => row.id === args.where.id) ?? null
    },
    courseOffering: {
      findUnique: async (args: { where: { id: string } }) =>
        (input.offerings ?? []).find(row => row.id === args.where.id) ?? null,
      count: async (args: { where: { semesterId?: string, courseId?: string, archived?: boolean } }) =>
        (input.offerings ?? []).filter(row =>
          (!args.where.semesterId || row.semesterId === args.where.semesterId)
          && (!args.where.courseId || row.courseId === args.where.courseId)
          && (args.where.archived !== false || !row.archived)
        ).length
    },
    college: { findUnique: async (args: { where: { id: string } }) => ({ id: args.where.id }) },
    section: { findUnique: async (args: { where: { id: string } }) => ({ id: args.where.id }) }
  } as unknown as PrismaClient

  return { db, calls }
}

describe('specFromEvent — course and offering audiences', () => {
  it('reads the audience semester, course and offering', () => {
    expect(specFromEvent({
      audienceType: 'course',
      audienceSemesterId: 'sem-1',
      audienceCourseId: 'course-1',
      audienceOfferingId: 'ignored'
    })).toEqual({
      type: 'course',
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: null
    })

    expect(specFromEvent({
      audienceType: 'offering',
      audienceSemesterId: 'sem-1',
      audienceCourseId: 'course-1',
      audienceOfferingId: 'offering-1'
    })).toEqual({
      type: 'offering',
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: 'offering-1'
    })
  })

  it('keeps the old audience shapes unchanged', () => {
    expect(specFromEvent({ audienceType: 'college', audienceCollegeId: 'c1' }))
      .toEqual({ type: 'college', collegeId: 'c1', yearLevel: null, sectionId: null })
    expect(specFromEvent({ audienceType: 'course', audienceCourseId: 'course-1' }))
      .toEqual({
        type: 'course',
        collegeId: null,
        yearLevel: null,
        sectionId: null,
        semesterId: null,
        courseId: 'course-1',
        offeringId: null
      })
  })
})

describe('matchesAudience — canonical course/offering membership', () => {
  const member = {
    userId: 'u1',
    collegeId: 'college-1',
    programId: 'program-1',
    yearLevel: 2,
    sectionId: 'section-1',
    semesterId: 'sem-1',
    courseIds: ['course-1', 'course-2'],
    offeringIds: ['offering-1']
  }

  it('matches any student enrolled in the course, including another offering', () => {
    expect(matchesAudience(member, courseSpec())).toBe(true)
    expect(matchesAudience({ ...member, courseIds: ['course-2'] }, courseSpec())).toBe(false)
    expect(matchesAudience({ ...member, courseIds: [] }, courseSpec())).toBe(false)
  })

  it('matches only the selected offering', () => {
    expect(matchesAudience(member, offeringSpec())).toBe(true)
    expect(matchesAudience({ ...member, offeringIds: ['offering-2'] }, offeringSpec())).toBe(false)
    expect(matchesAudience({ ...member, offeringIds: [] }, offeringSpec())).toBe(false)
  })

  it('refuses a member from a different audience semester and a missing target', () => {
    expect(matchesAudience({ ...member, semesterId: 'sem-2' }, courseSpec())).toBe(false)
    expect(matchesAudience(member, courseSpec({ courseId: null }))).toBe(false)
    expect(matchesAudience(member, offeringSpec({ offeringId: null }))).toBe(false)
  })

  it('keeps the college/year/section rules unchanged', () => {
    expect(matchesAudience(member, { type: 'college', collegeId: 'college-1', yearLevel: null, sectionId: null })).toBe(true)
    expect(matchesAudience(member, { type: 'yearLevel', collegeId: null, yearLevel: 2, sectionId: null })).toBe(true)
    expect(matchesAudience(member, { type: 'section', collegeId: null, yearLevel: null, sectionId: 'section-1' })).toBe(true)
    expect(matchesAudience(member, ALL_STUDENTS)).toBe(true)
  })
})

describe('describeAudience — course and offering sentences', () => {
  it('names the course/offering and the term', () => {
    expect(describeAudience(courseSpec(), { course: 'BSIT 101 · Intro', semester: '2026 — Second' }))
      .toBe('Everyone enrolled in BSIT 101 · Intro in 2026 — Second')
    expect(describeAudience(offeringSpec(), { offering: 'BSIT 101 · BSIT 1-A', semester: '2026 — Second' }))
      .toBe('Everyone enrolled in BSIT 101 · BSIT 1-A in 2026 — Second')
  })
})

describe('parseAudience — catalog and semester validation', () => {
  const db = (input: Parameters<typeof fakeDb>[0]) => fakeDb(input).db

  it('normalises a course audience and checks the course has an offering', async () => {
    const parsed = await parseAudience(
      db({
        semesters: [{ id: 'sem-1', isCurrent: true, startsOn: NOW, endsOn: NOW }],
        courses: [{ id: 'course-1', archived: false }],
        offerings: [{ id: 'offering-1', courseId: 'course-1', semesterId: 'sem-1', archived: false }]
      }),
      { audienceType: 'course', audienceSemesterId: 'sem-1', audienceCourseId: 'course-1' }
    )

    expect(parsed).toEqual({
      type: 'course',
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: null
    })
  })

  it('refuses a course with no offering in the selected semester', async () => {
    await expect(parseAudience(
      db({
        semesters: [{ id: 'sem-2', isCurrent: false, startsOn: NOW, endsOn: NOW }],
        courses: [{ id: 'course-1', archived: false }],
        offerings: [{ id: 'offering-1', courseId: 'course-1', semesterId: 'sem-1', archived: false }]
      }),
      { audienceType: 'course', audienceSemesterId: 'sem-2', audienceCourseId: 'course-1' }
    )).rejects.toThrow('no offering in the selected semester')
  })

  it('pins the current term when a course audience omits the semester', async () => {
    const parsed = await parseAudience(
      db({
        semesters: [{ id: 'sem-current', isCurrent: true, startsOn: NOW, endsOn: NOW }],
        courses: [{ id: 'course-1', archived: false }],
        offerings: [{ id: 'offering-1', courseId: 'course-1', semesterId: 'sem-current', archived: false }]
      }),
      { audienceType: 'course', audienceCourseId: 'course-1' }
    )

    expect(parsed.semesterId).toBe('sem-current')
  })

  it('infers the semester from the offering and refuses a mismatch', async () => {
    const fake = fakeDb({
      semesters: [{ id: 'sem-2', isCurrent: true, startsOn: NOW, endsOn: NOW }],
      courses: [{ id: 'course-1', archived: false }],
      offerings: [{ id: 'offering-1', courseId: 'course-1', semesterId: 'sem-1', archived: false }]
    })

    const parsed = await parseAudience(fake.db, { audienceType: 'offering', audienceOfferingId: 'offering-1' })
    expect(parsed).toEqual({
      type: 'offering',
      collegeId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: 'offering-1'
    })

    await expect(parseAudience(fake.db, {
      audienceType: 'offering',
      audienceSemesterId: 'sem-2',
      audienceOfferingId: 'offering-1'
    })).rejects.toThrow('not in the selected semester')
  })

  it('clears course/offering columns when the audience narrows elsewhere', () => {
    const columns = audienceColumns(courseSpec(), { includeEnrollment: true })
    expect(columns).toMatchObject({
      audienceType: 'course',
      audienceSemesterId: 'sem-1',
      audienceCourseId: 'course-1',
      audienceOfferingId: null
    })

    expect(audienceColumns({ type: 'college', collegeId: 'c1', yearLevel: null, sectionId: null }, { includeEnrollment: true }))
      .toEqual({
        audienceType: 'college',
        audienceCollegeId: 'c1',
        audienceYearLevel: null,
        audienceSectionId: null,
        audienceSemesterId: null,
        audienceCourseId: null,
        audienceOfferingId: null
      })
  })

  it('keeps announcements on the legacy four columns', () => {
    expect(audienceColumns(courseSpec())).toEqual({
      audienceType: 'course',
      audienceCollegeId: null,
      audienceYearLevel: null,
      audienceSectionId: null
    })
  })
})

describe('mergeStudentPlacement and activeStudentPlacements', () => {
  const profile = { collegeId: 'profile-college', programId: 'profile-program', yearLevel: 1, sectionId: 'profile-section' }

  it('lets the current enrolled term win and carries its course/offering ids', () => {
    const enrollment: PlacementEnrollment = {
      collegeId: 'term-college',
      programId: 'term-program',
      yearLevel: 2,
      sectionId: 'term-section',
      lines: [
        { offeringId: 'offering-1', offering: { courseId: 'course-1' } },
        { offeringId: 'offering-2', offering: { courseId: 'course-2' } },
        { offeringId: 'offering-1', offering: { courseId: 'course-1' } }
      ]
    }

    expect(mergeStudentPlacement('u1', profile, enrollment, 'sem-1')).toEqual({
      userId: 'u1',
      collegeId: 'term-college',
      programId: 'term-program',
      yearLevel: 2,
      sectionId: 'term-section',
      semesterId: 'sem-1',
      courseIds: ['course-1', 'course-2'],
      offeringIds: ['offering-1', 'offering-2']
    })
  })

  it('falls back to the profile when there is no enrolled term', () => {
    expect(mergeStudentPlacement('u1', profile, null, 'sem-1')).toEqual({
      userId: 'u1',
      collegeId: 'profile-college',
      programId: 'profile-program',
      yearLevel: 1,
      sectionId: 'profile-section',
      semesterId: 'sem-1',
      courseIds: [],
      offeringIds: []
    })
  })

  it('does not resurrect a profile section for an irregular term', () => {
    const placement = mergeStudentPlacement('u1', profile, {
      collegeId: null,
      programId: null,
      yearLevel: null,
      sectionId: null,
      isIrregular: true,
      lines: []
    }, 'sem-1')

    expect(placement.sectionId).toBeNull()
    expect(placement.yearLevel).toBe(1)
  })

  it('queries only active profiles and the selected term’s enrolled lines', async () => {
    const { db, calls } = fakeDb({
      semesters: [
        { id: 'sem-1', isCurrent: true, startsOn: NOW, endsOn: NOW },
        { id: 'sem-2', isCurrent: false, startsOn: NOW, endsOn: NOW }
      ],
      students: [{
        id: 'u1',
        studentProfile: { collegeId: 'c-profile', programId: 'p-profile', yearLevel: 1, sectionId: 's-profile' },
        enrollments: [{
          collegeId: 'c-term',
          programId: 'p-term',
          yearLevel: 2,
          sectionId: 's-term',
          isIrregular: false,
          lines: [{ offeringId: 'offering-1', offering: { courseId: 'course-1' } }]
        }]
      }]
    })

    const placements = await activeStudentPlacements(db)

    expect(placements).toHaveLength(1)
    expect(placements[0]).toMatchObject({
      userId: 'u1',
      collegeId: 'c-term',
      programId: 'p-term',
      yearLevel: 2,
      sectionId: 's-term',
      semesterId: 'sem-1',
      courseIds: ['course-1'],
      offeringIds: ['offering-1']
    })

    const query = calls.userFindMany as {
      where: { active: boolean, studentProfile: { is: { status: string } } }
      select: { enrollments: { where: { semesterId: string, status: string }, select: { lines: { where: { status: string } } } } }
    }
    expect(query.where).toMatchObject({ active: true, studentProfile: { is: { status: 'active' } } })
    expect(query.select.enrollments.where).toEqual({ semesterId: 'sem-1', status: 'enrolled' })
    expect(query.select.enrollments.select.lines.where).toEqual({ status: 'enrolled' })
  })

  it('uses the requested semester for a course audience and resolves its members only', async () => {
    const { db } = fakeDb({
      semesters: [{ id: 'sem-2', isCurrent: true, startsOn: NOW, endsOn: NOW }],
      students: [{
        id: 'u1',
        studentProfile: { collegeId: null, programId: null, yearLevel: null, sectionId: null },
        enrollments: [{
          collegeId: null,
          programId: null,
          yearLevel: null,
          sectionId: null,
          lines: [{ offeringId: 'offering-9', offering: { courseId: 'course-9' } }]
        }]
      }]
    })

    const ids = await resolveAudience(db, courseSpec({ semesterId: 'sem-2', courseId: 'course-9' }))
    expect(ids).toEqual(['u1'])
  })
})

describe('expected roster — frozen course/offering context', () => {
  const member = {
    userId: 'u1',
    collegeId: 'college-1',
    programId: 'program-1',
    yearLevel: 2,
    sectionId: 'section-1',
    semesterId: 'sem-1',
    courseIds: ['course-1'],
    offeringIds: ['offering-1']
  }

  it('copies program, semester, course and offering into the row', () => {
    const rows = expectedRows({ eventId: 'e1', spec: courseSpec(), members: [member], snapshotAt: NOW })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      eventId: 'e1',
      userId: 'u1',
      source: 'course',
      collegeId: 'college-1',
      programId: 'program-1',
      yearLevel: 2,
      sectionId: 'section-1',
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: null
    })
  })

  it('copies the offering context for an offering audience', () => {
    const rows = expectedRows({ eventId: 'e1', spec: offeringSpec(), members: [member], snapshotAt: NOW })
    expect(rows[0]).toMatchObject({ source: 'offering', courseId: 'course-1', offeringId: 'offering-1' })
  })

  it('lets the frozen roster win over a live resolve', () => {
    const frozen: ExistingExpectedRow[] = [{
      userId: 'frozen',
      source: 'course',
      collegeId: null,
      programId: 'program-1',
      yearLevel: 2,
      sectionId: null,
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: null,
      snapshotAt: NOW
    }]

    expect(expectedAudience(frozen, ['live'])).toEqual(['frozen'])
  })

  it('detects a context change when the read-back row carries the new columns', () => {
    const plan = planSnapshot({
      eventId: 'e1',
      spec: courseSpec(),
      members: [member],
      existing: [{
        userId: 'u1',
        source: 'course',
        collegeId: 'college-1',
        programId: 'program-old',
        yearLevel: 2,
        sectionId: 'section-1',
        semesterId: 'sem-1',
        courseId: 'course-1',
        offeringId: null,
        snapshotAt: NOW
      }],
      now: new Date('2026-12-12T08:00:00Z')
    })

    expect(plan.changed).toEqual(['u1'])
  })

  it('stays idempotent when an older read-back row omits the new columns', () => {
    const plan = planSnapshot({
      eventId: 'e1',
      spec: courseSpec(),
      members: [member],
      existing: [{
        userId: 'u1',
        source: 'course',
        collegeId: 'college-1',
        yearLevel: 2,
        sectionId: 'section-1',
        snapshotAt: NOW
      }],
      now: new Date('2026-12-12T08:00:00Z')
    })

    expect(plan.unchanged).toBe(true)
  })
})

describe('analytics grouping — program and course', () => {
  const members = [
    {
      userId: 'u1',
      collegeId: 'college-1',
      programId: 'program-1',
      yearLevel: 2,
      sectionId: 'section-1',
      semesterId: 'sem-1',
      courseIds: ['course-1', 'course-2'],
      offeringIds: ['offering-1', 'offering-2']
    },
    {
      userId: 'u2',
      collegeId: 'college-1',
      programId: 'program-1',
      yearLevel: 2,
      sectionId: 'section-1',
      semesterId: 'sem-1',
      courseIds: ['course-1'],
      offeringIds: ['offering-3']
    },
    {
      userId: 'u3',
      collegeId: null,
      programId: null,
      yearLevel: null,
      sectionId: null,
      semesterId: 'sem-1',
      courseIds: [],
      offeringIds: []
    }
  ]

  it('groups by program using the canonical placement', () => {
    const groups = groupAttendanceRates(members, new Set(['u1']), 'programId')
    expect(groups).toEqual([
      { key: 'program-1', expected: 2, attended: 1, rate: 0.5 },
      { key: 'unplaced', expected: 1, attended: 0, rate: 0 }
    ])
  })

  it('counts a student once per enrolled course', () => {
    const groups = groupAttendanceRates(members, new Set(['u1', 'u3']), 'courseId')
    expect(groups.find(group => group.key === 'course-1')).toEqual({
      key: 'course-1',
      expected: 2,
      attended: 1,
      rate: 0.5
    })
    expect(groups.find(group => group.key === 'course-2')).toEqual({
      key: 'course-2',
      expected: 1,
      attended: 1,
      rate: 1
    })
    expect(groups.find(group => group.key === 'unplaced')).toEqual({
      key: 'unplaced',
      expected: 1,
      attended: 1,
      rate: 1
    })
  })

  it('keeps the existing college/year/section keys working', () => {
    expect(groupAttendanceRates(members, new Set(['u1']), 'collegeId')[0]).toMatchObject({ key: 'college-1', expected: 2 })
    expect(groupAttendanceRates(members, new Set(['u1']), 'yearLevel')[0]).toMatchObject({ key: '2', expected: 2 })
    expect(groupAttendanceRates(members, new Set(['u1']), 'sectionId')[0]).toMatchObject({ key: 'section-1', expected: 2 })
  })
})

describe('audience status rule — only active profiles', () => {
  it('never resolves a graduated/transferred/dropped/inactive student', async () => {
    const { db, calls } = fakeDb({
      semesters: [{ id: 'sem-1', isCurrent: true, startsOn: NOW, endsOn: NOW }],
      students: []
    })

    await activeStudentPlacements(db)

    const query = calls.userFindMany as { where: { active: boolean, studentProfile: { is: { status: string } } } }
    expect(query.where.active).toBe(true)
    expect(query.where.studentProfile.is.status).toBe('active')
  })
})

describe('legacy shape guard', () => {
  it('does not turn an unknown audience into a narrowed one', () => {
    expect(specFromEvent({ audienceType: 'faculty', audienceCollegeId: 'c1' })).toEqual(ALL_STUDENTS)
  })
})

describe('document audience filters — canonical service', () => {
  it('parses the student status and class filters', () => {
    expect(parseDocumentAudienceFilters({
      studentStatus: 'graduated',
      collegeId: 'college-1',
      programId: 'program-1',
      yearLevel: '3',
      sectionId: 'section-1',
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: 'offering-1',
      q: '  dela  '
    })).toEqual({
      studentStatus: 'graduated',
      collegeId: 'college-1',
      programId: 'program-1',
      yearLevel: 3,
      sectionId: 'section-1',
      semesterId: 'sem-1',
      courseId: 'course-1',
      offeringId: 'offering-1',
      q: 'dela'
    })
  })

  it('refuses a year level outside 1–6', () => {
    expect(() => parseDocumentAudienceFilters({ yearLevel: '7' })).toThrow('between 1 and 6')
    expect(() => parseDocumentAudienceFilters({ yearLevel: '1.5' })).toThrow('between 1 and 6')
  })
})
