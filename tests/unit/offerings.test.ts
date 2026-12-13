import { describe, expect, it } from 'vitest'
import {
  assertMeetingAvailable,
  assertOfferingReferences,
  capacityState,
  enrolledSeatCount,
  groupRoster,
  meetingConflict,
  parseCapacity,
  parseOfferingInput,
  parseOfferingPatch,
  resolveOfferingPlacement,
  rosterEntry,
  type OfferingReferences,
  type RosterLineLike
} from '../../server/utils/offerings'
import { parseMeeting } from '../../server/utils/enrollment-domain'
import { HttpError } from '../../server/utils/http'

function expectHttpError(run: () => unknown, status: number, message?: string) {
  try {
    run()
    expect.unreachable('expected the call to throw')
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).status).toBe(status)
    if (message) expect((err as HttpError).message).toContain(message)
  }
}

const references = (overrides: Partial<OfferingReferences> = {}): OfferingReferences => ({
  semesterId: 'sem-1',
  courseId: 'course-1',
  sectionId: null,
  programId: null,
  collegeId: null,
  semester: { id: 'sem-1', status: 'open' },
  course: { id: 'course-1', archived: false, collegeId: null },
  section: null,
  program: null,
  college: null,
  ...overrides
})

const sectionRefs = (overrides: Partial<OfferingReferences> = {}): OfferingReferences => references({
  sectionId: 'sec-1',
  programId: 'program-1',
  section: { id: 'sec-1', programId: 'program-1', yearLevel: 1, archived: false },
  program: { id: 'program-1', collegeId: 'col-1', yearLevels: 4, archived: false },
  college: { id: 'col-1', archived: false },
  ...overrides
})

const meeting = (dayOfWeek: number, startMinute: number, endMinute: number) => ({
  dayOfWeek,
  startMinute,
  endMinute
})

describe('offering input', () => {
  it('requires semester and course and defaults status/capacity', () => {
    const input = parseOfferingInput({ semesterId: 'sem-1', courseId: 'course-1' })
    expect(input).toMatchObject({
      semesterId: 'sem-1',
      courseId: 'course-1',
      sectionId: null,
      programId: null,
      collegeId: null,
      yearLevel: null,
      capacity: null,
      status: 'open',
      archived: false
    })
    expectHttpError(() => parseOfferingInput({ courseId: 'course-1' }), 400, 'semesterId')
    expectHttpError(() => parseOfferingInput({ semesterId: 'sem-1' }), 400, 'courseId')
  })

  it('bounds capacity and normalizes instructor/notes', () => {
    expect(parseCapacity('')).toBeNull()
    expect(parseCapacity('30')).toBe(30)
    expectHttpError(() => parseCapacity(-1), 400)
    expectHttpError(() => parseCapacity(1001), 400)
    const input = parseOfferingInput({
      semesterId: 'sem-1',
      courseId: 'course-1',
      instructorName: '  Ms.   Cruz ',
      notes: ' Bring a notebook. ',
      status: 'closed'
    })
    expect(input.instructorName).toBe('Ms. Cruz')
    expect(input.notes).toBe('Bring a notebook.')
    expect(input.status).toBe('closed')
  })

  it('patches only the supplied fields', () => {
    const existing = parseOfferingInput({ semesterId: 'sem-1', courseId: 'course-1', capacity: 30 })
    const patched = parseOfferingPatch({ capacity: 40, archived: true }, existing)
    expect(patched.capacity).toBe(40)
    expect(patched.archived).toBe(true)
    expect(patched.semesterId).toBe('sem-1')
    expect(patched.status).toBe('open')
    expectHttpError(() => parseOfferingPatch({ archived: 'yes' }, existing), 400)
  })
})

describe('offering references and placement', () => {
  it('AC1: requires an existing non-archived semester and course', () => {
    expectHttpError(() => assertOfferingReferences(references({ semester: null })), 404, 'Semester')
    expectHttpError(() => assertOfferingReferences(references({
      semester: { id: 'sem-1', status: 'archived' }
    })), 400, 'archived')
    expectHttpError(() => assertOfferingReferences(references({ course: null })), 404, 'Course')
    expectHttpError(() => assertOfferingReferences(references({
      course: { id: 'course-1', archived: true, collegeId: null }
    })), 400, 'archived')
    expect(() => assertOfferingReferences(references())).not.toThrow()
  })

  it('AC2: a block offering takes program/college/year from its section', () => {
    const placement = resolveOfferingPlacement(
      { sectionId: 'sec-1', programId: null, collegeId: null, yearLevel: null },
      sectionRefs()
    )
    expect(placement).toEqual({
      sectionId: 'sec-1',
      programId: 'program-1',
      collegeId: 'col-1',
      yearLevel: 1
    })
  })

  it('AC2: explicit section program/college/year must agree with the section', () => {
    expectHttpError(() => resolveOfferingPlacement(
      { sectionId: 'sec-1', programId: 'other-program', collegeId: null, yearLevel: null },
      sectionRefs()
    ), 400, 'different program')
    expectHttpError(() => resolveOfferingPlacement(
      { sectionId: 'sec-1', programId: null, collegeId: 'other-college', yearLevel: null },
      sectionRefs()
    ), 400, 'different college')
    expectHttpError(() => resolveOfferingPlacement(
      { sectionId: 'sec-1', programId: null, collegeId: null, yearLevel: 2 },
      sectionRefs()
    ), 400, 'different year')
    expectHttpError(() => resolveOfferingPlacement(
      { sectionId: 'sec-1', programId: null, collegeId: null, yearLevel: null },
      sectionRefs({ section: { id: 'sec-1', programId: 'program-1', yearLevel: 1, archived: true } })
    ), 400, 'archived')
  })

  it('derives from an explicit program, or accepts explicit college/year without one', () => {
    const withProgram = resolveOfferingPlacement(
      { sectionId: null, programId: 'program-1', collegeId: null, yearLevel: 3 },
      references({
        programId: 'program-1',
        program: { id: 'program-1', collegeId: 'col-1', yearLevels: 4, archived: false },
        collegeId: 'col-1',
        college: { id: 'col-1', archived: false }
      })
    )
    expect(withProgram).toEqual({
      sectionId: null,
      programId: 'program-1',
      collegeId: 'col-1',
      yearLevel: 3
    })
    expectHttpError(() => resolveOfferingPlacement(
      { sectionId: null, programId: 'program-1', collegeId: null, yearLevel: 5 },
      references({
        programId: 'program-1',
        program: { id: 'program-1', collegeId: 'col-1', yearLevels: 4, archived: false },
        collegeId: 'col-1',
        college: { id: 'col-1', archived: false }
      })
    ), 400, 'Year level')

    const irregular = resolveOfferingPlacement(
      { sectionId: null, programId: null, collegeId: null, yearLevel: 2 },
      references()
    )
    expect(irregular).toEqual({
      sectionId: null,
      programId: null,
      collegeId: null,
      yearLevel: 2
    })
  })
})

describe('meeting conflicts', () => {
  it('AC3: overlaps on the same day conflict; adjacent and other days do not', () => {
    expect(meetingConflict(meeting(1, 480, 540), [meeting(1, 530, 600)])).toBe(true)
    expect(meetingConflict(meeting(1, 480, 540), [meeting(1, 540, 600)])).toBe(false)
    expect(meetingConflict(meeting(1, 480, 540), [meeting(2, 480, 540)])).toBe(false)
  })

  it('AC3: refuses an overlap with 409 and accepts an empty schedule', () => {
    expectHttpError(() => assertMeetingAvailable(
      parseMeeting({ dayOfWeek: 1, startMinute: 480, endMinute: 540 }),
      [parseMeeting({ dayOfWeek: 1, startMinute: 500, endMinute: 560 })]
    ), 409, 'overlaps')
    expect(() => assertMeetingAvailable(
      parseMeeting({ dayOfWeek: 3, startMinute: 480, endMinute: 540 }),
      [parseMeeting({ dayOfWeek: 1, startMinute: 480, endMinute: 540 })]
    )).not.toThrow()
  })

  it('rejects an invalid meeting definition', () => {
    expectHttpError(() => parseMeeting({ dayOfWeek: 0, startMinute: 480, endMinute: 540 }), 400)
    expectHttpError(() => parseMeeting({ dayOfWeek: 1, startMinute: 540, endMinute: 540 }), 400)
    expectHttpError(() => parseMeeting({ dayOfWeek: 1, startMinute: 480, endMinute: 1441 }), 400)
  })
})

describe('capacity and roster', () => {
  const lines = [
    { status: 'enrolled' },
    { status: 'enrolled' },
    { status: 'waitlisted' },
    { status: 'dropped' },
    { status: 'completed' }
  ]

  it('AC4: capacity counts only enrolled lines', () => {
    expect(enrolledSeatCount(lines)).toBe(2)
    expect(capacityState(3, lines)).toEqual({
      capacity: 3,
      enrolled: 2,
      waitlisted: 1,
      seatsAvailable: 1,
      full: false
    })
    expect(capacityState(2, lines).full).toBe(true)
    expect(capacityState(2, lines).seatsAvailable).toBe(0)
    expect(capacityState(null, lines)).toEqual({
      capacity: null,
      enrolled: 2,
      waitlisted: 1,
      seatsAvailable: null,
      full: false
    })
  })

  it('AC5: groups enrolled and waitlisted only', () => {
    const grouped = groupRoster(lines)
    expect(grouped.enrolled).toHaveLength(2)
    expect(grouped.waitlisted).toHaveLength(1)
    expect(grouped.enrolled.every(line => line.status === 'enrolled')).toBe(true)
    expect(grouped.waitlisted.every(line => line.status === 'waitlisted')).toBe(true)
  })

  it('AC5: shapes a roster entry with student number/name/year/section', () => {
    const line: RosterLineLike = {
      id: 'line-1',
      status: 'enrolled',
      units: 3,
      createdAt: new Date('2026-08-01T00:00:00Z'),
      enrollment: {
        id: 'enr-1',
        user: {
          id: 'user-1',
          name: 'Test Student',
          studentProfile: {
            studentNo: 'E2E-0001',
            yearLevel: 1,
            section: { name: 'BSIT 1-A' }
          }
        }
      }
    }
    expect(rosterEntry(line)).toEqual({
      lineId: 'line-1',
      enrollmentId: 'enr-1',
      studentId: 'user-1',
      studentNo: 'E2E-0001',
      name: 'Test Student',
      yearLevel: 1,
      section: 'BSIT 1-A',
      status: 'enrolled',
      units: 3,
      addedAt: new Date('2026-08-01T00:00:00Z')
    })

    const noProfile = rosterEntry({
      ...line,
      enrollment: { id: 'enr-2', user: { id: 'user-2', name: 'No Profile', studentProfile: null } }
    })
    expect(noProfile.studentNo).toBeNull()
    expect(noProfile.yearLevel).toBeNull()
    expect(noProfile.section).toBeNull()
  })
})
