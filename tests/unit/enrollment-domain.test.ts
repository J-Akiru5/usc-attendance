import { describe, expect, it } from 'vitest'
import {
  addDropClosed,
  canTransitionEnrollment,
  classifyGeofence,
  describeTerm,
  enrollmentWindowState,
  hasScheduleConflict,
  meetingsOverlap,
  nextWaitlistedLine,
  normalizeCourseCode,
  normalizeCourseTitle,
  parseEnrollmentYearLevel,
  parseLineStatus,
  parseMaxUnits,
  parseStudentStatus,
  parseStudentType,
  parseTerm,
  parseUnits,
  sumUnits,
  validateEnrollmentLine,
  type LineOffering,
  type LineLike
} from '../../server/utils/enrollment-domain'

const meeting = (dayOfWeek: number, startMinute: number, endMinute: number) => ({ dayOfWeek, startMinute, endMinute })

const offering = (overrides: Partial<LineOffering> = {}): LineOffering => ({
  id: 'off-1',
  courseId: 'course-1',
  units: 3,
  capacity: 30,
  status: 'open',
  archived: false,
  yearLevel: 1,
  meetings: [meeting(1, 480, 540)],
  ...overrides
})

const line = (overrides: Partial<LineLike> = {}): LineLike => ({
  offeringId: 'off-2',
  courseId: 'course-2',
  status: 'enrolled',
  units: 3,
  meetings: [meeting(2, 480, 540)],
  ...overrides
})

const base = (overrides: Record<string, unknown> = {}) => ({
  offering: offering(),
  enrollment: { totalUnits: 0, semesterMaxUnits: 24, status: 'enrolled' },
  existingLines: [] as LineLike[],
  enrolledCount: 0,
  student: { status: 'active', yearLevel: 1, studentType: 'regular' },
  completedCourseIds: [],
  creditedCourseIds: [],
  prerequisiteCourseIds: [],
  override: false,
  ...overrides
})

describe('course catalog parsing', () => {
  it('normalizes course codes and rejects unsafe values', () => {
    expect(normalizeCourseCode('  it 101 ')).toBe('IT 101')
    expect(normalizeCourseCode('GE-1')).toBe('GE-1')
    expect(() => normalizeCourseCode('X')).toThrow()
    expect(() => normalizeCourseCode('IT@101')).toThrow()
  })

  it('normalizes and bounds titles and units', () => {
    expect(normalizeCourseTitle('  Introduction   to Computing ')).toBe('Introduction to Computing')
    expect(parseUnits('3')).toBe(3)
    expect(() => parseUnits(0)).toThrow()
    expect(() => parseUnits(25)).toThrow()
    expect(parseEnrollmentYearLevel('2')).toBe(2)
    expect(() => parseEnrollmentYearLevel(7)).toThrow()
    expect(parseMaxUnits('24')).toBe(24)
    expect(() => parseMaxUnits(0)).toThrow()
  })

  it('accepts the three terms and the five student statuses', () => {
    expect(parseTerm('1st')).toBe('first')
    expect(parseTerm('second')).toBe('second')
    expect(parseTerm('summer')).toBe('summer')
    expect(() => parseTerm('third')).toThrow()
    expect(parseStudentStatus('graduated')).toBe('graduated')
    expect(() => parseStudentStatus('alumni')).toThrow()
    expect(parseStudentType('transferee')).toBe('transferee')
    expect(parseLineStatus('waitlisted')).toBe('waitlisted')
  })
})

describe('semester windows', () => {
  const now = new Date('2026-12-11T00:00:00Z')

  it('is open when no window is configured', () => {
    expect(enrollmentWindowState({ status: 'open' }, now)).toEqual({ open: true, reason: null })
  })

  it('refuses before the opening and after the closing', () => {
    expect(enrollmentWindowState({
      status: 'open',
      enrollmentOpensAt: new Date('2026-12-12T00:00:00Z')
    }, now).open).toBe(false)
    expect(enrollmentWindowState({
      status: 'open',
      enrollmentClosesAt: new Date('2026-12-10T00:00:00Z')
    }, now).open).toBe(false)
  })

  it('treats archived and closed terms as closed', () => {
    expect(enrollmentWindowState({ status: 'archived' }, now).open).toBe(false)
    expect(enrollmentWindowState({ status: 'closed' }, now).open).toBe(false)
  })

  it('flags the add/drop deadline separately', () => {
    expect(addDropClosed({ addDropDeadline: new Date('2026-12-12T00:00:00Z') }, now)).toBe(false)
    expect(addDropClosed({ addDropDeadline: new Date('2026-12-10T00:00:00Z') }, now)).toBe(true)
  })
})

describe('meetings', () => {
  it('detects overlap on the same day only', () => {
    expect(meetingsOverlap(meeting(1, 480, 540), meeting(1, 530, 600))).toBe(true)
    expect(meetingsOverlap(meeting(1, 480, 540), meeting(1, 540, 600))).toBe(false)
    expect(meetingsOverlap(meeting(1, 480, 540), meeting(2, 480, 540))).toBe(false)
  })

  it('detects a conflict across any candidate meeting', () => {
    expect(hasScheduleConflict([meeting(3, 480, 540)], [meeting(3, 500, 560)])).toBe(true)
    expect(hasScheduleConflict([meeting(3, 480, 540)], [meeting(4, 500, 560)])).toBe(false)
  })
})

describe('enrollment line validation', () => {
  it('accepts a clean line', () => {
    const result = validateEnrollmentLine(base())
    expect(result.issues).toEqual([])
    expect(result.blocking).toEqual([])
    expect(result.waitlist).toBe(false)
  })

  it('blocks a non-active student even with an override', () => {
    const result = validateEnrollmentLine(base({ student: { status: 'graduated', yearLevel: 1, studentType: 'regular' }, override: true }))
    expect(result.blocking.map(i => i.code)).toContain('student_not_active')
  })

  it('blocks a duplicate course regardless of override', () => {
    const result = validateEnrollmentLine(base({
      existingLines: [line({ courseId: 'course-1' })],
      override: true
    }))
    expect(result.blocking.map(i => i.code)).toContain('duplicate_course')
  })

  it('allows an override for max units, schedule and prerequisites, but reports them', () => {
    const result = validateEnrollmentLine(base({
      enrollment: { totalUnits: 23, semesterMaxUnits: 24, status: 'enrolled' },
      existingLines: [line({ meetings: [meeting(1, 500, 560)] })],
      prerequisiteCourseIds: ['pre-1'],
      override: true
    }))
    expect(result.issues.map(i => i.code)).toEqual(expect.arrayContaining(['max_units', 'schedule_conflict', 'prerequisite_missing']))
    expect(result.blocking).toEqual([])
  })

  it('marks a full offering as a waitlist rather than a hard refusal', () => {
    const result = validateEnrollmentLine(base({ enrolledCount: 30 }))
    expect(result.waitlist).toBe(true)
    expect(result.issues.map(i => i.code)).toContain('capacity_full')
    expect(result.blocking).toEqual([])
  })

  it('accepts a prerequisite satisfied by a completed or credited course', () => {
    const completed = validateEnrollmentLine(base({ prerequisiteCourseIds: ['pre-1'], completedCourseIds: ['pre-1'] }))
    expect(completed.issues).toEqual([])
    const credited = validateEnrollmentLine(base({ prerequisiteCourseIds: ['pre-1'], creditedCourseIds: ['pre-1'] }))
    expect(credited.issues).toEqual([])
  })

  it('reports year-level mismatch as overrideable', () => {
    const result = validateEnrollmentLine(base({ student: { status: 'active', yearLevel: 2, studentType: 'regular' } }))
    expect(result.issues.map(i => i.code)).toContain('year_level_mismatch')
    expect(result.blocking.map(i => i.code)).toContain('year_level_mismatch')
  })

  it('blocks an archived or cancelled offering', () => {
    expect(validateEnrollmentLine(base({ offering: offering({ archived: true }), override: true })).blocking.map(i => i.code)).toContain('offering_archived')
    expect(validateEnrollmentLine(base({ offering: offering({ status: 'cancelled' }), override: true })).blocking.map(i => i.code)).toContain('offering_cancelled')
  })
})

describe('totals, transitions and waitlist order', () => {
  it('sums only enrolled and completed lines', () => {
    expect(sumUnits([
      { status: 'enrolled', units: 3 },
      { status: 'completed', units: 4 },
      { status: 'dropped', units: 5 },
      { status: 'waitlisted', units: 3 }
    ])).toBe(7)
  })

  it('allows only the declared enrollment transitions', () => {
    expect(canTransitionEnrollment('draft', 'enrolled')).toBe(true)
    expect(canTransitionEnrollment('enrolled', 'completed')).toBe(true)
    expect(canTransitionEnrollment('completed', 'enrolled')).toBe(false)
    expect(canTransitionEnrollment('dropped', 'enrolled')).toBe(false)
    expect(canTransitionEnrollment('nonsense', 'enrolled')).toBe(false)
  })

  it('picks the oldest waitlisted line deterministically', () => {
    const a = { id: 'b', createdAt: new Date('2026-12-11T00:00:00Z') }
    const b = { id: 'a', createdAt: new Date('2026-12-11T00:00:00Z') }
    const c = { id: 'c', createdAt: new Date('2026-12-10T00:00:00Z') }
    expect(nextWaitlistedLine([a, b, c])?.id).toBe('c')
    expect(nextWaitlistedLine([])).toBeNull()
  })
})

describe('geofence tags and labels', () => {
  it('tags inside, outside and unknown', () => {
    expect(classifyGeofence({ distanceMeters: 10, radiusMeters: 50 })).toEqual({ distanceMeters: 10, status: 'inside' })
    expect(classifyGeofence({ distanceMeters: 60, radiusMeters: 50 })).toEqual({ distanceMeters: 60, status: 'outside' })
    expect(classifyGeofence({ distanceMeters: null, radiusMeters: 50 }).status).toBe('unknown')
  })

  it('widens the inside radius by the accuracy allowance, capped at 100m', () => {
    expect(classifyGeofence({ distanceMeters: 80, radiusMeters: 50, accuracyMeters: 40 }).status).toBe('inside')
    expect(classifyGeofence({ distanceMeters: 200, radiusMeters: 50, accuracyMeters: 500 }).status).toBe('outside')
  })

  it('describes a term with its academic year', () => {
    expect(describeTerm({ name: 'First Semester', academicYear: '2026-2027', term: 'first' })).toBe('2026-2027 — First')
    expect(describeTerm({ name: 'First Semester' })).toBe('First Semester')
  })
})
