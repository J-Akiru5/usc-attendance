// Live end-to-end test for the enrollment epic (T-0029): permissions, semester
// configuration, catalog/curriculum/offerings, the enrollment engine, the
// student SSOT, QR/photos/ID check-in, integration and import. Every call goes
// through the real Nitro routes over HTTP. Fixtures are throwaway rows in the
// connected database (deleted at the end, dependency order) and throwaway
// Supabase users under @example.invalid; the one claim-flow address uses
// @isufst.edu.ph because /api/auth/register enforces the school domain, and its
// mail is captured by the runner's local inbox - no real email is ever sent.
//
// Run: npx tsx scripts/e2e/run.mts          (all suites)
//      $env:E2E_ONLY='enrollment'; npx tsx scripts/e2e/run.mts
import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { PrismaClient } from '@prisma/client'
import { createClient } from '@supabase/supabase-js'
import { api, BASE_URL } from './client.mts'

const prisma = new PrismaClient()
const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false }
})
const anon = () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false }
})

const tag = `e2eflow${Date.now()}`
const stamp = Date.now().toString(36).toUpperCase().slice(-5)
const courseCode = (suffix: string) => `E2E${stamp}${suffix}`.slice(0, 16)
const studentNumber = (suffix: string) => `E2E${stamp}${suffix}`.slice(0, 20)

let pass = 0
let fail = 0
let skipped = 0
let currentSection = ''
let sectionPass = 0
let sectionFail = 0
let sectionSkip = 0

function check(label: string, ok: boolean, detail = ''): void {
  if (ok) pass += 1
  else fail += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !detail ? '' : `  — ${detail}`}`)
}

function skip(label: string, reason: string): void {
  skipped += 1
  console.log(`  SKIP  ${label}  — ${reason}`)
}

function need(label: string, ok: boolean, detail = ''): void {
  check(label, ok, detail)
  if (!ok) throw new Error(`fixture check failed: ${label}`)
}

function section(name: string): void {
  if (currentSection) {
    console.log(`  -> ${currentSection}: ${pass - sectionPass} passed, ${fail - sectionFail} failed, ${skipped - sectionSkip} skipped`)
  }
  currentSection = name
  sectionPass = pass
  sectionFail = fail
  sectionSkip = skipped
  console.log(`\n--- ${name} ---`)
}

function closeSection(): void {
  if (!currentSection) return
  console.log(`  -> ${currentSection}: ${pass - sectionPass} passed, ${fail - sectionFail} failed, ${skipped - sectionSkip} skipped`)
  currentSection = ''
}

/** JSON for a log line with tokens/passwords/secrets redacted and length bounded. */
function brief(value: unknown, max = 220): string {
  let text = ''
  try {
    text = JSON.stringify(value, (key, val) => /token|authorization|password|secret/i.test(key) ? '[redacted]' : val) ?? ''
  } catch {
    text = String(value)
  }
  return text.length > max ? `${text.slice(0, max)}…` : text
}

async function signIn(email: string, password: string, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const { data, error } = await anon().auth.signInWithPassword({ email, password })
    if (data.session) return data.session
    if (attempt === attempts) {
      throw new Error(`Sign-in for ${email} returned no session after ${attempts} attempts${error ? `: ${error.message}` : ''}`)
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('unreachable')
}

const made = {
  userIds: new Set<string>(),
  supabaseIds: new Set<string>(),
  collegeId: '',
  programId: '',
  sectionAId: '',
  sectionBId: '',
  semesterIds: new Set<string>(),
  courseIds: new Set<string>(),
  curriculumIds: new Set<string>(),
  offeringIds: new Set<string>(),
  enrollmentIds: new Set<string>(),
  eventIds: new Set<string>(),
  fineIds: new Set<string>(),
  photoKeys: new Set<string>()
}

type TestUser = { id: string, email: string, token: string }

async function mkUser(key: string, role: string, extra: Record<string, unknown> = {}): Promise<TestUser> {
  const email = `${tag}-${key}@example.invalid`
  const password = `Pw-${randomUUID()}aA1!`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw new Error(`Supabase user creation failed for ${key}: ${error?.message ?? 'no user'}`)
  await prisma.user.create({
    data: {
      id: data.user.id,
      email,
      name: `E2E ${key}`,
      position: role === 'student' ? 'Student' : 'Staff',
      role,
      mustChangePassword: false,
      active: true,
      ...extra
    }
  })
  made.userIds.add(data.user.id)
  made.supabaseIds.add(data.user.id)
  const session = await signIn(email, password)
  return { id: data.user.id, email, token: session.access_token }
}

async function mkStudent(key: string, suffix: string, profileExtra: Record<string, unknown> = {}): Promise<TestUser> {
  const user = await mkUser(key, 'student')
  await prisma.studentProfile.create({
    data: {
      userId: user.id,
      studentNo: studentNumber(suffix),
      collegeId: made.collegeId,
      programId: made.programId,
      yearLevel: 1,
      sectionId: made.sectionAId,
      status: 'active',
      studentType: 'regular',
      ...profileExtra
    }
  })
  return user
}

const manager = {} as TestUser
const settingsManager = {} as TestUser
const staff = {} as TestUser
const studentA = {} as TestUser
const studentB = {} as TestUser
const studentC = {} as TestUser
const transferee = {} as TestUser

const courses: Record<string, any> = {}
const offerings: Record<string, any> = {}
const lineIds: Record<string, string> = {}
const semester = { S1: '', S2: '' }
const enrollments = { A: '', B: '', C: '', T: '' }
let qrEventId = ''
let audienceOfferingEventId = ''
let audienceCourseEventId = ''
let fineId = ''
let claimUserId = ''
let claimAuthId = ''
let previousCurrentSemesterId = ''
let sectionAName = ''

async function createSemester(body: Record<string, unknown>) {
  return api('/api/enrollment/semesters', { method: 'POST', token: manager.token, body })
}

/**
 * PATCH with the term's dates supplied. The partial-PATCH path is broken at the
 * time of writing (dates passed as Date objects are rejected), so setup edits
 * that must actually change a field supply the dates explicitly; the dedicated
 * "semester edited" check records the partial-PATCH bug.
 */
async function patchSemester(body: Record<string, unknown>, token = manager.token) {
  return api(`/api/enrollment/semesters/${semester.S1}`, {
    method: 'PATCH',
    token,
    body: { startsOn: '2027-06-01', endsOn: '2027-12-31', ...body }
  })
}

async function createCourse(key: string, suffix: string, units = 3, extra: Record<string, unknown> = {}) {
  const r = await api('/api/enrollment/courses', {
    method: 'POST',
    token: manager.token,
    body: { code: courseCode(suffix), title: `E2E Subject ${suffix}`, units, collegeId: made.collegeId, ...extra }
  })
  need(`course ${key} created (201)`, r._s === 201, `${r._s} ${brief(r._b)}`)
  courses[key] = r._b
  made.courseIds.add(r._b.id)
  return r._b
}

async function createOffering(key: string, courseId: string, extra: Record<string, unknown> = {}) {
  const r = await api('/api/enrollment/offerings', {
    method: 'POST',
    token: manager.token,
    body: { semesterId: semester.S1, courseId, ...extra }
  })
  need(`offering ${key} created (201)`, r._s === 201, `${r._s} ${brief(r._b)}`)
  offerings[key] = r._b
  made.offeringIds.add(r._b.id)
  return r._b
}

async function addMeeting(offeringId: string, body: Record<string, unknown>) {
  return api(`/api/enrollment/offerings/${offeringId}/meetings`, { method: 'POST', token: manager.token, body })
}

async function createEnrollment(userId: string, extra: Record<string, unknown> = {}) {
  return api('/api/enrollment/enrollments', {
    method: 'POST',
    token: manager.token,
    body: { userId, semesterId: semester.S1, ...extra }
  })
}

async function addLine(enrollmentId: string, offeringId: string, overrideReason?: string) {
  return api(`/api/enrollment/enrollments/${enrollmentId}/lines`, {
    method: 'POST',
    token: manager.token,
    body: { offeringId, ...(overrideReason ? { overrideReason } : {}) }
  })
}

async function setStudentStatus(studentId: string, body: Record<string, unknown>) {
  return api(`/api/enrollment/students/${studentId}/status`, { method: 'PATCH', token: manager.token, body })
}

/**
 * The suite makes its own term current so /mine and the QR profile resolve it.
 * On a shared local database that displaces whatever term was current before;
 * restore it rather than leaving another surface pointing at a test term.
 */
async function restorePreviousCurrentSemester(): Promise<void> {
  if (!previousCurrentSemesterId) return
  const exists = await prisma.semester.findUnique({ where: { id: previousCurrentSemesterId }, select: { id: true } })
  if (!exists) return
  await prisma.$transaction([
    prisma.semester.updateMany({ where: { isCurrent: true }, data: { isCurrent: false } }),
    prisma.semester.update({ where: { id: previousCurrentSemesterId }, data: { isCurrent: true } })
  ]).catch(error => console.error('restore current semester:', error.message))
}

/** PNG magic bytes; the upload route sniffs content, not the filename. */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function uploadStudentPhoto(studentId: string, token: string, bytes: Buffer = TINY_PNG, filename = 'e2e.png') {
  const form = new FormData()
  form.append('photo', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), filename)
  const response = await fetch(`${BASE_URL}/api/enrollment/students/${studentId}/photo`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form
  })
  const contentType = response.headers.get('content-type') ?? ''
  const body = contentType.includes('json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '')
  return { status: response.status, body, contentType }
}

async function main(): Promise<void> {
  section('fixtures')
  Object.assign(manager, await mkUser('manager', 'super_admin'))
  Object.assign(settingsManager, await mkUser('settings', 'staff', { canConfigure: true }))
  Object.assign(staff, await mkUser('staff', 'staff'))

  const college = await prisma.college.create({
    data: { code: `E2EC${stamp}`, name: `E2E College ${stamp}` }
  })
  made.collegeId = college.id
  const program = await prisma.program.create({
    data: { collegeId: college.id, code: `E2EP${stamp}`, name: `E2E Program ${stamp}`, yearLevels: 4 }
  })
  made.programId = program.id
  const sectionA = await prisma.section.create({ data: { programId: program.id, yearLevel: 1, name: `E2E-${stamp}-1A` } })
  const sectionB = await prisma.section.create({ data: { programId: program.id, yearLevel: 1, name: `E2E-${stamp}-1B` } })
  made.sectionAId = sectionA.id
  made.sectionBId = sectionB.id
  sectionAName = sectionA.name

  Object.assign(studentA, await mkStudent('studentA', 'A'))
  Object.assign(studentB, await mkStudent('studentB', 'B'))
  Object.assign(studentC, await mkStudent('studentC', 'C'))
  Object.assign(transferee, await mkStudent('transferee', 'T'))

  // A provisioned student (no Supabase link yet) for the claim flow. The email
  // must be a school address: /api/auth/register rejects anything else before
  // it can claim a row.
  const claimEmail = `${tag}-claim@isufst.edu.ph`
  claimUserId = randomUUID()
  await prisma.user.create({
    data: {
      id: claimUserId,
      email: claimEmail,
      authId: null,
      provisioned: true,
      name: 'E2E Provisioned Student',
      position: 'Student',
      role: 'student',
      mustChangePassword: false,
      active: true,
      studentProfile: {
        create: {
          studentNo: studentNumber('L'),
          collegeId: college.id,
          programId: program.id,
          yearLevel: 1,
          sectionId: sectionA.id,
          status: 'active',
          studentType: 'regular'
        }
      }
    }
  })
  made.userIds.add(claimUserId)

  check('a private-reference college/program/sections fixture exists', !!made.collegeId && !!made.programId && !!made.sectionAId && !!made.sectionBId)

  const priorCurrent = await prisma.semester.findFirst({ where: { isCurrent: true }, select: { id: true } })
  previousCurrentSemesterId = priorCurrent?.id ?? ''

  section('semesters')
  let r = await createSemester({
    name: `e2e ${tag} First`,
    startsOn: '2027-06-01',
    endsOn: '2027-12-31',
    academicYear: '2027-2028',
    term: 'first',
    maxUnits: 24,
    status: 'planned'
  })
  check('semester created (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  semester.S1 = r._b?.id ?? ''
  need('semester S1 id returned', !!semester.S1, brief(r._b))
  made.semesterIds.add(semester.S1)

  r = await createSemester({
    name: `e2e ${tag} Second`,
    startsOn: '2028-06-01',
    endsOn: '2028-12-31',
    academicYear: '2028-2029',
    term: 'first',
    maxUnits: 24
  })
  check('non-overlapping second semester created (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  semester.S2 = r._b?.id ?? ''
  need('semester S2 id returned', !!semester.S2, brief(r._b))
  made.semesterIds.add(semester.S2)

  r = await createSemester({ name: `e2e ${tag} Overlap`, startsOn: '2027-07-01', endsOn: '2028-01-31', term: 'second' })
  check('overlapping dates refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await createSemester({ name: `e2e ${tag} Bad Dates`, startsOn: '2029-12-31', endsOn: '2029-01-01' })
  check('end before start refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await createSemester({ name: `e2e ${tag} Bad Term`, startsOn: '2029-01-01', endsOn: '2029-05-01', term: 'third' })
  check('invalid term refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await createSemester({ name: `e2e ${tag} Bad Units`, startsOn: '2029-01-01', endsOn: '2029-05-01', maxUnits: 0 })
  check('max units below 1 refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  // Partial PATCH: the route merges the stored row, but passes Date objects back
  // through a string-only parser — this currently fails with 400. Keep it as a
  // recorded defect; the setup edits below supply the dates explicitly.
  r = await api(`/api/enrollment/semesters/${semester.S1}`, {
    method: 'PATCH',
    token: manager.token,
    body: { academicYear: '2027-2028', maxUnits: 24, addDropDeadline: '2027-06-20' }
  })
  check('semester partial edit without dates (200)', r._s === 200 && r._b?.addDropDeadline != null, `${r._s} ${brief(r._b)}`)

  r = await patchSemester({ academicYear: '2027-2028', maxUnits: 24, addDropDeadline: '2027-06-20' })
  check('semester edited with explicit dates (200)', r._s === 200 && r._b?.addDropDeadline != null, `${r._s} ${brief(r._b)}`)

  r = await patchSemester({ enrollmentOpensAt: '2027-12-01T00:00:00+08:00', enrollmentClosesAt: '2027-11-01T00:00:00+08:00' })
  check('enrollment window that closes before it opens refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await patchSemester({ addDropDeadline: '2028-01-01' })
  check('add/drop deadline after the semester ends refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await patchSemester({ academicYear: '27-28' })
  check('malformed academic year refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/semesters/${semester.S1}/activate`, { method: 'POST', token: manager.token })
  check('S1 activated as current (200)', r._s === 200 && r._b?.isCurrent === true, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/semesters', { token: manager.token })
  const currentRows = (r._b?.semesters ?? []).filter((row: any) => row.isCurrent === true)
  check('exactly one current semester after activation', r._s === 200 && currentRows.length === 1 && currentRows[0]?.id === semester.S1, brief(r._b?.semesters?.map((x: any) => ({ id: x.id, isCurrent: x.isCurrent }))))

  r = await api(`/api/enrollment/semesters/${semester.S2}/activate`, { method: 'POST', token: manager.token })
  check('S2 can be activated (200)', r._s === 200 && r._b?.isCurrent === true, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/semesters', { token: manager.token })
  const afterSecond = (r._b?.semesters ?? []).filter((row: any) => row.isCurrent === true)
  check('activating S2 leaves exactly one current term', afterSecond.length === 1 && afterSecond[0]?.id === semester.S2, brief(afterSecond))

  r = await api(`/api/enrollment/semesters/${semester.S1}/activate`, { method: 'POST', token: manager.token })
  check('S1 activated again (200)', r._s === 200 && r._b?.isCurrent === true, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/semesters/${semester.S2}`, { method: 'DELETE', token: manager.token })
  check('unreferenced semester hard-deleted (200)', r._s === 200 && r._b?.deleted === true, `${r._s} ${brief(r._b)}`)
  made.semesterIds.delete(semester.S2)

  r = await api(`/api/enrollment/semesters/${semester.S1}`, { token: manager.token })
  check('semester detail + summary read (200)', r._s === 200 && r._b?.semester?.id === semester.S1 && typeof r._b?.summary?.offerings === 'number', `${r._s} ${brief(r._b)}`)

  section('catalog and curriculum')
  await createCourse('C1', '01')
  await createCourse('C2', '02')
  await createCourse('C3', '03')
  await createCourse('C4', '04')
  await createCourse('C5', '05')
  await createCourse('C6', '06')
  await createCourse('C7', '07')
  await createCourse('C8', '08')
  await createCourse('C9', '09')

  r = await api('/api/enrollment/courses', {
    method: 'POST',
    token: manager.token,
    body: { code: courses.C1.code, title: 'Duplicate Course', units: 3 }
  })
  check('duplicate course code refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C1.id}`, {
    method: 'PATCH',
    token: manager.token,
    body: { title: 'E2E Subject 01 edited', units: 3 }
  })
  check('course edited (200)', r._s === 200 && r._b?.title === 'E2E Subject 01 edited', `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/courses', { query: { q: courses.C1.code }, token: staff.token })
  check('course list/search readable by staff (200)', r._s === 200 && (r._b?.rows ?? []).some((row: any) => row.id === courses.C1.id), `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C7.id}/prerequisites`, {
    method: 'POST',
    token: manager.token,
    body: { prerequisiteCourseId: courses.C5.id }
  })
  check('prerequisite edge created (201)', r._s === 201, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C7.id}/prerequisites`, {
    method: 'POST',
    token: manager.token,
    body: { prerequisiteCourseId: courses.C5.id }
  })
  check('duplicate prerequisite refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C5.id}/prerequisites`, {
    method: 'POST',
    token: manager.token,
    body: { prerequisiteCourseId: courses.C5.id }
  })
  check('self-prerequisite refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C7.id}/prerequisites`, { token: staff.token })
  check('prerequisites readable by staff (200, one row)', r._s === 200 && r._b?.rows?.length === 1, `${r._s} ${brief(r._b)}`)

  const curriculumBody = (courseId: string, required: boolean) => ({
    programId: made.programId,
    courseId,
    yearLevel: 1,
    term: 'first',
    required
  })
  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: curriculumBody(courses.C1.id, true) })
  check('curriculum row C1 added (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  made.curriculumIds.add(r._b?.id)
  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: curriculumBody(courses.C2.id, true) })
  check('curriculum row C2 added (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  made.curriculumIds.add(r._b?.id)
  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: curriculumBody(courses.C3.id, false) })
  check('curriculum elective C3 added (201, required=false)', r._s === 201 && r._b?.required === false, `${r._s} ${brief(r._b)}`)
  const electiveCurriculumId = r._b?.id
  made.curriculumIds.add(electiveCurriculumId)

  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: curriculumBody(courses.C1.id, true) })
  check('duplicate curriculum row refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: { ...curriculumBody(courses.C4.id, false), yearLevel: 9 } })
  check('year level above the program length refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/curriculum', { token: staff.token, query: { programId: made.programId, yearLevel: 1, term: 'first' } })
  check('curriculum matrix readable by staff (200, three rows)', r._s === 200 && r._b?.rows?.length === 3, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/curriculum/${electiveCurriculumId}`, { method: 'PATCH', token: manager.token, body: { required: true } })
  check('curriculum row edited (200, required=true)', r._s === 200 && r._b?.required === true, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/curriculum/${electiveCurriculumId}`, { method: 'PATCH', token: manager.token, body: { required: false } })
  check('curriculum row restored to elective (200)', r._s === 200 && r._b?.required === false, `${r._s} ${brief(r._b)}`)

  // A throwaway curriculum row proves DELETE, then gets out of the way.
  r = await api('/api/enrollment/curriculum', { method: 'POST', token: manager.token, body: curriculumBody(courses.C9.id, false) })
  const tempCurriculumId = r._b?.id
  r = await api(`/api/enrollment/curriculum/${tempCurriculumId}`, { method: 'DELETE', token: manager.token })
  check('unused curriculum row deleted (200)', r._s === 200 && r._b?.deleted === true, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/courses/${courses.C1.id}`, { token: manager.token })
  check('course detail shows its curriculum and prerequisite edges', r._s === 200 && (r._b?.course?.curriculum?.length ?? 0) >= 1, `${r._s} ${brief(r._b?.course)}`)

  r = await api(`/api/enrollment/courses/${courses.C9.id}`, { method: 'PATCH', token: manager.token, body: { archived: true } })
  check('course archived (200)', r._s === 200 && r._b?.archived === true, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/courses', { token: manager.token, query: { q: courses.C9.code } })
  check('archived course hidden from the default list', (r._b?.rows ?? []).every((row: any) => row.id !== courses.C9.id), brief(r._b?.rows))
  r = await api('/api/enrollment/courses', { token: manager.token, query: { q: courses.C9.code, archived: 'all' } })
  check('archived course visible with archived=all', (r._b?.rows ?? []).some((row: any) => row.id === courses.C9.id), brief(r._b?.rows))
  r = await api(`/api/enrollment/courses/${courses.C9.id}`, { method: 'DELETE', token: manager.token })
  check('unreferenced archived course hard-deleted (200)', r._s === 200 && r._b?.deleted === true, `${r._s} ${brief(r._b)}`)
  if (r._s === 200) made.courseIds.delete(courses.C9.id)

  r = await api(`/api/enrollment/courses/${courses.C1.id}`, { method: 'DELETE', token: manager.token })
  check('referenced course delete refused with a reason (409)', r._s === 409 && /curriculum|offered|prerequisite/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)

  section('offerings and meetings')
  await createOffering('O1', courses.C1.id, { sectionId: made.sectionAId })
  await createOffering('O2', courses.C2.id, { sectionId: made.sectionAId })
  await createOffering('O3', courses.C3.id, { sectionId: made.sectionBId, capacity: 1 })
  await createOffering('O4', courses.C4.id, { sectionId: made.sectionAId })
  await createOffering('O5', courses.C3.id, { sectionId: made.sectionAId })
  await createOffering('O6', courses.C6.id, { sectionId: made.sectionAId })
  await createOffering('O7', courses.C7.id, { sectionId: made.sectionAId })
  await createOffering('O8', courses.C8.id, { programId: made.programId, yearLevel: 2 })
  await createOffering('O10', courses.C8.id, { sectionId: made.sectionBId })
  await createOffering('O11', courses.C5.id, { sectionId: made.sectionAId })

  check(
    'offering placement derived from its block section',
    offerings.O1.programId === made.programId
    && offerings.O1.collegeId === made.collegeId
    && offerings.O1.yearLevel === 1
    && offerings.O1.sectionId === made.sectionAId,
    brief({ programId: offerings.O1.programId, collegeId: offerings.O1.collegeId, yearLevel: offerings.O1.yearLevel })
  )
  check(
    'a non-block offering keeps its explicit year level',
    offerings.O8.sectionId === null && offerings.O8.yearLevel === 2 && offerings.O8.programId === made.programId,
    brief(offerings.O8)
  )

  r = await addMeeting(offerings.O1.id, { dayOfWeek: 1, startMinute: 480, endMinute: 570, room: 'E2E-101' })
  check('offering meeting added (201, Mon 08:00-09:30)', r._s === 201 && r._b?.dayOfWeek === 1, `${r._s} ${brief(r._b)}`)
  const firstMeetingId = r._b?.id

  r = await addMeeting(offerings.O1.id, { dayOfWeek: 1, startMinute: 510, endMinute: 540 })
  check('overlapping meeting refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await addMeeting(offerings.O1.id, { dayOfWeek: 1, startMinute: 600, endMinute: 660 })
  check('adjacent meeting accepted (201, 10:00-11:00)', r._s === 201, `${r._s} ${brief(r._b)}`)
  const adjacentMeetingId = r._b?.id

  r = await addMeeting(offerings.O1.id, { dayOfWeek: 8, startMinute: 480, endMinute: 570 })
  check('invalid day of week refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)
  r = await addMeeting(offerings.O1.id, { dayOfWeek: 2, startMinute: 600, endMinute: 500 })
  check('meeting ending before it starts refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/offerings/${offerings.O1.id}/meetings/${adjacentMeetingId}`, { method: 'DELETE', token: manager.token })
  check('meeting removed (200)', r._s === 200 && r._b?.deleted === true, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/offerings/${offerings.O1.id}/meetings/${firstMeetingId}`, { method: 'PATCH', token: manager.token, body: { room: 'E2E-102' } })
  check('meeting edited (200, room changed)', r._s === 200 && r._b?.room === 'E2E-102', `${r._s} ${brief(r._b)}`)

  await addMeeting(offerings.O2.id, { dayOfWeek: 2, startMinute: 480, endMinute: 570 })
  await addMeeting(offerings.O3.id, { dayOfWeek: 3, startMinute: 480, endMinute: 570 })
  await addMeeting(offerings.O4.id, { dayOfWeek: 4, startMinute: 480, endMinute: 570 })
  await addMeeting(offerings.O5.id, { dayOfWeek: 5, startMinute: 480, endMinute: 570 })
  await addMeeting(offerings.O6.id, { dayOfWeek: 1, startMinute: 495, endMinute: 540 })
  await addMeeting(offerings.O7.id, { dayOfWeek: 6, startMinute: 480, endMinute: 570 })
  await addMeeting(offerings.O8.id, { dayOfWeek: 7, startMinute: 480, endMinute: 570 })

  r = await api('/api/enrollment/offerings', { token: staff.token, query: { semesterId: semester.S1 } })
  check('offering list readable by staff (200, all fixtures present)', r._s === 200 && (r._b?.rows ?? []).some((row: any) => row.id === offerings.O1.id), `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/offerings/${offerings.O1.id}`, { token: staff.token })
  check('offering detail readable by staff (200)', r._s === 200 && r._b?.offering?.id === offerings.O1.id, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/offerings/${offerings.O1.id}`, { method: 'PATCH', token: manager.token, body: { capacity: 30, instructorName: 'E2E Instructor' } })
  check('offering edited (200, capacity 30)', r._s === 200 && r._b?.capacity === 30, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/offerings/${offerings.O1.id}/roster`, { token: staff.token })
  check('roster readable before enrollment (200, zero enrolled)', r._s === 200 && r._b?.counts?.enrolled === 0, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/offerings/${offerings.O10.id}`, { method: 'DELETE', token: manager.token })
  check('offering archived, not hard-deleted (200)', r._s === 200 && r._b?.archived === true, `${r._s} ${brief(r._b)}`)

  section('enrollment engine')
  r = await createEnrollment(studentA.id, { autoFill: true })
  check('student A enrollment auto-filled (201, enrolled, 2 lines, 6 units)', r._s === 201 && r._b?.status === 'enrolled' && r._b?.lines?.length === 2 && r._b?.totalUnits === 6, `${r._s} ${brief(r._b)}`)
  enrollments.A = r._b?.id ?? ''
  need('student A enrollment id returned', !!enrollments.A, brief(r._b))
  made.enrollmentIds.add(enrollments.A)
  check('auto-fill used the required curriculum only (C1 + C2, not elective C3)', (r._b?.lines ?? []).every((line: any) => line.offering?.course?.id !== courses.C3.id), brief(r._b?.lines?.map((line: any) => line.offering?.course?.code)))

  r = await createEnrollment(studentA.id, { autoFill: true })
  check('duplicate term enrollment refused (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await createEnrollment(studentB.id)
  check('student B draft enrollment created (201)', r._s === 201 && r._b?.status === 'draft', `${r._s} ${brief(r._b)}`)
  enrollments.B = r._b?.id ?? ''
  made.enrollmentIds.add(enrollments.B)

  r = await addLine(enrollments.B, offerings.O3.id)
  check('student B takes the only O3 seat (201, enrolled)', r._s === 201 && r._b?.waitlisted === false && r._b?.line?.status === 'enrolled', `${r._s} ${brief(r._b)}`)

  r = await addLine(enrollments.A, offerings.O3.id)
  check('full offering puts student A on the waitlist (201, waitlisted)', r._s === 201 && r._b?.waitlisted === true && r._b?.line?.status === 'waitlisted', `${r._s} ${brief(r._b)}`)
  lineIds.waitlistedA = r._b?.line?.id ?? ''
  need('waitlist line id returned', !!lineIds.waitlistedA, brief(r._b))

  r = await api(`/api/enrollment/offerings/${offerings.O3.id}/roster`, { token: staff.token })
  check('roster shows B enrolled and A waitlisted', r._s === 200 && (r._b?.enrolled ?? []).some((row: any) => row.studentId === studentB.id) && (r._b?.waitlisted ?? []).some((row: any) => row.studentId === studentA.id), `${r._s} ${brief({ counts: r._b?.counts, enrolled: r._b?.enrolled, waitlisted: r._b?.waitlisted })}`)

  r = await addLine(enrollments.A, offerings.O5.id)
  check('a second offering of the same course is a duplicate (409 duplicate_course)', r._s === 409 && (r._b?.issues ?? []).some((issue: any) => issue.code === 'duplicate_course'), `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/enrollments/${enrollments.A}/validate`, {
    method: 'POST',
    token: manager.token,
    body: { offeringIds: [offerings.O3.id] }
  })
  check('dry-run validation reports the duplicate without writing', r._s === 200 && (r._b?.results?.[0]?.blocking ?? []).some((issue: any) => issue.code === 'duplicate_course'), `${r._s} ${brief(r._b)}`)

  r = await patchSemester({ maxUnits: 6 })
  check('semester max units lowered to 6 (200)', r._s === 200 && r._b?.maxUnits === 6, `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.A, offerings.O4.id)
  check('line above the max-unit limit refused (409 max_units)', r._s === 409 && (r._b?.issues ?? []).some((issue: any) => issue.code === 'max_units'), `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.A, offerings.O4.id, 'e2e max units override')
  check('manager override admits the over-limit line (201)', r._s === 201 && r._b?.line?.status === 'enrolled', `${r._s} ${brief(r._b)}`)
  const overLimitLineId = r._b?.line?.id
  r = await patchSemester({ maxUnits: 24 })
  check('semester max units restored to 24 (200)', r._s === 200 && r._b?.maxUnits === 24, `${r._s} ${brief(r._b)}`)

  r = await addLine(enrollments.A, offerings.O6.id)
  check('overlapping schedule refused (409 schedule_conflict)', r._s === 409 && (r._b?.issues ?? []).some((issue: any) => issue.code === 'schedule_conflict'), `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.A, offerings.O6.id, 'e2e schedule override')
  check('manager override admits the schedule conflict (201)', r._s === 201, `${r._s} ${brief(r._b)}`)

  r = await addLine(enrollments.A, offerings.O7.id)
  check('missing prerequisite refused (409 prerequisite_missing)', r._s === 409 && (r._b?.issues ?? []).some((issue: any) => issue.code === 'prerequisite_missing'), `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.A, offerings.O7.id, 'e2e prerequisite override')
  check('manager override admits a missing prerequisite (201)', r._s === 201, `${r._s} ${brief(r._b)}`)

  r = await addLine(enrollments.A, offerings.O8.id)
  check('year-level mismatch refused (409 year_level_mismatch)', r._s === 409 && (r._b?.issues ?? []).some((issue: any) => issue.code === 'year_level_mismatch'), `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.A, offerings.O8.id, 'e2e year level override')
  check('manager override admits a year-level mismatch (201)', r._s === 201, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/enrollments/${enrollments.B}/lines`, { method: 'GET', token: staff.token })
  const bLine = (r._b?.lines ?? []).find((line: any) => line.offeringId === offerings.O3.id)
  need('student B line id found', !!bLine?.id, brief(r._b))
  r = await api(`/api/enrollment/enrollments/${enrollments.B}/lines/${bLine.id}`, {
    method: 'PATCH',
    token: manager.token,
    body: { status: 'dropped', reason: 'e2e drop to promote the waitlist' }
  })
  check('dropping the seat holder promotes the waitlisted student (200)', r._s === 200 && r._b?.promoted?.id === lineIds.waitlistedA && r._b?.line?.status === 'dropped', `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/enrollments/${enrollments.A}`, { token: manager.token })
  check('A enrollment totals reflect the promoted line (21 units)', r._s === 200 && r._b?.totalUnits === 21 && (r._b?.lines ?? []).some((line: any) => line.id === lineIds.waitlistedA && line.status === 'enrolled'), `${r._s} ${brief({ totalUnits: r._b?.totalUnits, lines: r._b?.lines?.map((x: any) => ({ id: x.id, status: x.status })) })}`)

  r = await api(`/api/enrollment/offerings/${offerings.O3.id}/roster`, { token: staff.token })
  check('roster after promotion shows A enrolled and no waitlist', r._s === 200 && (r._b?.enrolled ?? []).some((row: any) => row.studentId === studentA.id) && (r._b?.waitlisted ?? []).length === 0, `${r._s} ${brief({ counts: r._b?.counts, enrolled: r._b?.enrolled, waitlisted: r._b?.waitlisted })}`)

  r = await api(`/api/enrollment/enrollments/${enrollments.A}/lines/${overLimitLineId}`, { method: 'DELETE', token: manager.token, body: { reason: 'e2e drop an overridden line' } })
  check('enrolled line dropped with a reason (200)', r._s === 200 && r._b?.line?.status === 'dropped', `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/enrollments', { token: staff.token, query: { semesterId: semester.S1, q: studentNumber('A') } })
  check('enrollment list searchable by student number (200)', r._s === 200 && (r._b?.enrollments ?? []).some((row: any) => row.id === enrollments.A), `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/semesters/${semester.S1}/summary`, { token: staff.token })
  check('semester summary counts offerings/enrollments/units', r._s === 200 && r._b?.offerings >= 8 && r._b?.enrollments >= 2 && r._b?.totalUnits >= 18, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/mine', { token: studentA.token })
  check('student reads only their own enrollment via /mine (200)', r._s === 200 && r._b?.current?.id === enrollments.A, `${r._s} ${brief(r._b)}`)

  r = await createEnrollment(studentC.id, { autoFill: true })
  check('student C enrollment created (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  enrollments.C = r._b?.id ?? ''
  made.enrollmentIds.add(enrollments.C)
  r = await api(`/api/enrollment/enrollments/${enrollments.C}/drop`, { method: 'POST', token: manager.token, body: { reason: 'e2e term drop' } })
  check('term dropped with a reason (200, totalUnits 0)', r._s === 200 && r._b?.status === 'dropped' && r._b?.totalUnits === 0, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/enrollments/${enrollments.C}/drop`, { method: 'POST', token: manager.token, body: { reason: 'again' } })
  check('dropping a dropped term refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)
  r = await addLine(enrollments.C, offerings.O1.id)
  check('adding a line to a dropped term refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  section('student SSOT')
  r = await api('/api/enrollment/students', { token: staff.token, query: { q: studentNumber('A') } })
  check('student list searches the canonical record (200)', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id), `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}`, { token: staff.token })
  check('Student 360 returns identity, history and finances (200)', r._s === 200 && r._b?.student?.id === studentA.id && Array.isArray(r._b?.history) && !!r._b?.finances, `${r._s} ${brief(r._b?.student)}`)

  r = await setStudentStatus(studentA.id, { status: 'inactive', reason: 'e2e inactive check' })
  check('status changed to inactive (200, reason recorded)', r._s === 200 && r._b?.status === 'inactive' && r._b?.statusNote === 'e2e inactive check', `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/students', { token: staff.token, query: { status: 'inactive', q: studentNumber('A') } })
  check('inactive filter returns the student', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id), `${r._s} ${brief(r._b)}`)
  r = await setStudentStatus(studentA.id, { status: 'bogus' })
  check('invalid student status refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  r = await setStudentStatus(studentA.id, { status: 'graduated', graduationYear: '2026', reason: 'e2e alumni check' })
  check('status changed to graduated (200, alumni fields set)', r._s === 200 && r._b?.status === 'graduated' && !!r._b?.graduatedAt && r._b?.graduationYear === '2026', `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/alumni', { token: staff.token, query: { graduationYear: '2026', q: studentNumber('A') } })
  check('Alumni filter returns the graduate (200)', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id), `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/students', { token: staff.token, query: { status: 'active', q: studentNumber('A') } })
  check('a graduate is no longer in the active list', (r._b?.students ?? []).every((row: any) => row.id !== studentA.id), brief(r._b?.students))
  r = await setStudentStatus(studentA.id, { status: 'active', reason: 'e2e restore active' })
  check('student restored to active (200, alumni fields cleared)', r._s === 200 && r._b?.status === 'active' && r._b?.graduatedAt === null, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/placement`, {
    method: 'PATCH',
    token: manager.token,
    body: { collegeId: made.collegeId, programId: made.programId, yearLevel: 1, sectionId: made.sectionBId }
  })
  check('placement corrected to section B (200)', r._s === 200 && r._b?.sectionId === made.sectionBId, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${studentA.id}/placement`, {
    method: 'PATCH',
    token: manager.token,
    body: { collegeId: made.collegeId, programId: made.programId, yearLevel: 2, sectionId: made.sectionAId }
  })
  check('section for a different year level refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${studentA.id}/placement`, {
    method: 'PATCH',
    token: manager.token,
    body: { collegeId: made.collegeId, programId: made.programId, yearLevel: 1, sectionId: made.sectionAId }
  })
  check('placement restored to section A (200)', r._s === 200 && r._b?.sectionId === made.sectionAId, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${transferee.id}/transferee`, {
    method: 'POST',
    token: manager.token,
    body: { previousSchool: 'E2E Previous College', previousProgram: 'E2E Previous Program', transferDate: '2026-06-01', notes: 'e2e transfer' }
  })
  check('transferee record created (201) and studentType flips', r._s === 201 && r._b?.previousSchool === 'E2E Previous College', `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${transferee.id}`, { token: staff.token })
  check('Student 360 shows the transferee record', r._s === 200 && r._b?.student?.studentProfile?.studentType === 'transferee' && r._b?.student?.transfereeRecord?.previousSchool === 'E2E Previous College', `${r._s} ${brief(r._b?.student)}`)

  r = await api(`/api/enrollment/students/${transferee.id}/transferee/credits`, {
    method: 'POST',
    token: manager.token,
    body: { courseId: courses.C5.id, courseCode: courses.C5.code, courseTitle: courses.C5.title, units: 3, grade: '1.50', creditedTerm: '2025 first', status: 'credited' }
  })
  check('transferee credit added (201, credited)', r._s === 201 && r._b?.status === 'credited' && r._b?.courseId === courses.C5.id, `${r._s} ${brief(r._b)}`)
  const creditId = r._b?.id
  r = await api(`/api/enrollment/students/${transferee.id}/transferee/credits`, { token: staff.token })
  check('transferee credits readable by staff (200)', r._s === 200 && (r._b?.credits ?? []).some((credit: any) => credit.id === creditId), `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${transferee.id}/transferee/credits/${creditId}`, { method: 'PATCH', token: manager.token, body: { status: 'pending' } })
  check('transferee credit status edited (200)', r._s === 200 && r._b?.status === 'pending', `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${transferee.id}/transferee/credits/${creditId}`, { method: 'PATCH', token: manager.token, body: { status: 'credited' } })
  check('transferee credit restored to credited (200)', r._s === 200 && r._b?.status === 'credited', `${r._s} ${brief(r._b)}`)

  // The credited C5 satisfies C7's prerequisite with no override.
  r = await createEnrollment(transferee.id)
  check('transferee enrollment created (201, isIrregular)', r._s === 201 && r._b?.isIrregular === true, `${r._s} ${brief(r._b)}`)
  enrollments.T = r._b?.id ?? ''
  made.enrollmentIds.add(enrollments.T)
  r = await addLine(enrollments.T, offerings.O7.id)
  check('a credited transferee course satisfies the prerequisite (201, no override)', r._s === 201 && r._b?.line?.status === 'enrolled', `${r._s} ${brief(r._b)}`)

  // Provisioned student claims an existing row through the public registration
  // flow; the internal id must stay stable so history keeps pointing at it.
  // The route sends a verification email, so this is opt-out when the suite is
  // pointed at a manually-started server without the runner's capture inbox.
  const claimEnabled = process.env.E2E_CLAIM !== 'off'
  if (!claimEnabled) {
    skip('provisioned row claimed in place (same id, authId set, provisioned=false)', 'E2E_CLAIM=off: the shared dev server is not guaranteed to use the runner email capture')
    skip('registration answers generically (200)', 'E2E_CLAIM=off')
    skip('claimed student can sign in and read /mine (200)', 'E2E_CLAIM=off')
  } else {
    const claimPassword = `Pw-${randomUUID()}aA1!`
    r = await api('/api/auth/register', {
      method: 'POST',
      headers: { 'x-forwarded-for': '9.9.7.21' },
      body: {
        email: claimEmail,
        name: 'Claimed Student',
        studentNo: studentNumber('L'),
        consent: true,
        collegeId: made.collegeId,
        programId: made.programId,
        yearLevel: 1,
        sectionId: made.sectionAId
      }
    })
    check('registration answers generically (200)', r._s === 200 && /eligible/i.test(r._b?.message ?? ''), `${r._s} ${brief(r._b)}`)

    const claimed = await prisma.user.findUnique({ where: { email: claimEmail } })
    check('provisioned row claimed in place (same id, authId set, provisioned=false)', !!claimed && claimed.id === claimUserId && !!claimed.authId && claimed.provisioned === false && !!claimed.claimedAt, brief({ id: claimed?.id, authId: !!claimed?.authId, provisioned: claimed?.provisioned, claimedAt: claimed?.claimedAt }))
    if (claimed?.authId) {
      claimAuthId = claimed.authId
      made.supabaseIds.add(claimed.authId)
      made.userIds.add(claimUserId)
      await admin.auth.admin.updateUserById(claimed.authId, { password: claimPassword, email_confirm: true })
      const claimSession = await signIn(claimEmail, claimPassword)
      r = await api('/api/enrollment/mine', { token: claimSession.access_token })
      check('claimed student can sign in and read /mine (200)', r._s === 200, `${r._s} ${brief(r._b)}`)
    } else {
      check('claimed student can sign in and read /mine (200)', false, 'register did not link an authId')
    }
  }

  section('permissions matrix')
  // Anonymous: every enrollment read/write must answer 401 before leaking data.
  for (const [label, path, method] of [
    ['semesters list', '/api/enrollment/semesters', 'GET'],
    ['course catalog', '/api/enrollment/courses', 'GET'],
    ['student list', '/api/enrollment/students', 'GET'],
    ['enrollment list', '/api/enrollment/enrollments', 'GET'],
    ['own enrollment', '/api/enrollment/mine', 'GET'],
    ['QR profile lookup', '/api/enrollment/students/by-qr?token=x', 'GET'],
    ['QR sheet', '/api/enrollment/qr-sheet?format=png&studentId=' + studentA.id, 'GET'],
    ['student photo', `/api/enrollment/students/${studentA.id}/photo`, 'GET'],
    ['import preview', '/api/enrollment/import/courses?mode=preview', 'POST'],
    ['ID QR check-in', '/api/attendance/id-qr', 'POST'],
    ['analytics', '/api/analytics/breakdown?by=programId', 'GET']
  ] as const) {
    r = await api(path, { method: method as any })
    check(`anonymous ${label} refused (401)`, r._s === 401, `${r._s} ${brief(r._b)}`)
  }

  // Staff read, never write.
  for (const [label, path] of [
    ['semesters', '/api/enrollment/semesters'],
    ['semester detail', `/api/enrollment/semesters/${semester.S1}`],
    ['courses', '/api/enrollment/courses'],
    ['course detail', `/api/enrollment/courses/${courses.C1.id}`],
    ['curriculum', `/api/enrollment/curriculum?programId=${made.programId}`],
    ['offerings', `/api/enrollment/offerings?semesterId=${semester.S1}`],
    ['offering detail', `/api/enrollment/offerings/${offerings.O1.id}`],
    ['offering roster', `/api/enrollment/offerings/${offerings.O1.id}/roster`],
    ['enrollments', '/api/enrollment/enrollments'],
    ['enrollment detail', `/api/enrollment/enrollments/${enrollments.A}`],
    ['students', '/api/enrollment/students'],
    ['student 360', `/api/enrollment/students/${studentA.id}`],
    ['alumni', '/api/enrollment/alumni'],
    ['transferee record', `/api/enrollment/students/${transferee.id}/transferee`],
    ['fines', '/api/fines?userId=' + studentA.id],
    ['document audience', `/api/documents/audience?programId=${made.programId}`]
  ] as const) {
    r = await api(path, { token: staff.token })
    check(`staff can read ${label} (200)`, r._s === 200, `${r._s} ${brief(r._b)}`)
  }

  for (const [label, path, method, body] of [
    ['create a semester', '/api/enrollment/semesters', 'POST', { name: 'e2e nope', startsOn: '2030-01-01', endsOn: '2030-02-01' }],
    ['create a course', '/api/enrollment/courses', 'POST', { code: courseCode('ZZ'), title: 'E2E nope' }],
    ['edit a semester', `/api/enrollment/semesters/${semester.S1}`, 'PATCH', { maxUnits: 24 }],
    ['create an enrollment', '/api/enrollment/enrollments', 'POST', { userId: studentC.id, semesterId: semester.S1 }],
    ['change a student status', `/api/enrollment/students/${studentA.id}/status`, 'PATCH', { status: 'active' }],
    ['change a placement', `/api/enrollment/students/${studentA.id}/placement`, 'PATCH', { yearLevel: 1 }],
    ['issue a QR credential', `/api/enrollment/students/${studentA.id}/qr`, 'POST', {}],
    ['regenerate a QR credential', `/api/enrollment/students/${studentA.id}/qr/regenerate`, 'POST', {}],
    ['revoke a QR credential', `/api/enrollment/students/${studentA.id}/qr/revoke`, 'POST', {}],
    ['approve a photo', `/api/enrollment/students/${studentA.id}/photo/approve`, 'POST', { action: 'approve' }],
    ['import courses', '/api/enrollment/import/courses?mode=preview', 'POST', { fileName: 'x.csv', content: 'code,title,units,collegeCode\nE2EZZ,E2E nope,3,CICI' }],
    ['generate a QR sheet', '/api/enrollment/qr-sheet?format=png&studentId=' + studentA.id, 'GET', undefined],
    ['calibrate a geofence', `/api/events/${qrEventId || 'none'}/geofence`, 'PATCH', { lat: 10.72, lng: 122.56, radiusMeters: 50 }]
  ] as const) {
    r = method === 'GET'
      ? await api(path, { token: staff.token })
      : await api(path, { method: method as any, token: staff.token, body })
    check(`staff cannot ${label} (403)`, r._s === 403, `${r._s} ${brief(r._b)}`)
  }

  // Settings manager (not super_admin) can write.
  r = await api('/api/enrollment/courses', {
    method: 'POST',
    token: settingsManager.token,
    body: { code: courseCode('SM'), title: 'E2E Settings Manager Course', units: 3 }
  })
  check('settings manager can create a course (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  const settingsCourseId = r._b?.id
  if (settingsCourseId) made.courseIds.add(settingsCourseId)
  r = await patchSemester({ maxUnits: 24 }, settingsManager.token)
  check('settings manager can edit a semester (200)', r._s === 200, `${r._s} ${brief(r._b)}`)
  if (settingsCourseId) {
    r = await api(`/api/enrollment/courses/${settingsCourseId}`, { method: 'DELETE', token: manager.token })
    if (r._s === 200) made.courseIds.delete(settingsCourseId)
  }

  // Students: own-only.
  for (const [label, path] of [
    ['semesters', '/api/enrollment/semesters'],
    ['courses', '/api/enrollment/courses'],
    ['students', '/api/enrollment/students'],
    ['enrollments', '/api/enrollment/enrollments'],
    ['another student\'s enrollment', `/api/enrollment/enrollments/${enrollments.B}`],
    ['another student\'s record', `/api/enrollment/students/${studentB.id}`],
    ['another student\'s QR', `/api/enrollment/students/${studentB.id}/qr`],
    ['another student\'s photo', `/api/enrollment/students/${studentB.id}/photo`],
    ['analytics', '/api/analytics/breakdown?by=programId']
  ] as const) {
    r = await api(path, { token: studentA.token })
    check(`student cannot read ${label} (403)`, r._s === 403, `${r._s} ${brief(r._b)}`)
  }
  r = await api(`/api/enrollment/students/${studentA.id}/status`, { method: 'PATCH', token: studentA.token, body: { status: 'active' } })
  check('student cannot change their own status (403)', r._s === 403, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/enrollments', { method: 'POST', token: studentA.token, body: { userId: studentA.id, semesterId: semester.S1 } })
  check('student cannot create an enrollment (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  section('QR, photos and ID check-in')
  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { token: manager.token })
  check('no QR credential yet (404 no_credential)', r._s === 404 && r._b?.code === 'no_credential', `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { method: 'POST', token: manager.token })
  check('QR credential issued (201, version 1)', r._s === 201 && r._b?.version === 1 && /^USCSTU1:/.test(r._b?.token ?? ''), `${r._s} ${brief({ version: r._b?.version, token: r._b?.token })}`)
  const tokenA = r._b?.token as string
  need('first QR token returned', !!tokenA, brief({ version: r._b?.version }))
  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { method: 'POST', token: manager.token })
  check('issuing again is idempotent (200, same version)', r._s === 200 && r._b?.version === 1, `${r._s} ${brief({ version: r._b?.version })}`)

  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { token: studentA.token })
  check('student can read their own QR (200)', r._s === 200 && r._b?.token === tokenA, `${r._s} ${brief({ status: r._s })}`)
  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { token: staff.token })
  check('plain staff cannot read a student QR (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA } })
  check('QR profile lookup returns identity, enrollment and warnings (200)', r._s === 200 && r._b?.student?.id === studentA.id && r._b?.eligible === true && r._b?.enrollment?.id === enrollments.A && r._b?.warnings?.some((w: string) => /No approved photo/i.test(w)), `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA.slice(0, -2) + 'xx' } })
  check('tampered QR signature refused (403 invalid_signature)', r._s === 403 && r._b?.code === 'invalid_signature', `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: 'not-a-student-qr' } })
  check('malformed QR refused (400 malformed)', r._s === 400 && r._b?.code === 'malformed', `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/students/by-qr', { token: studentA.token, query: { token: tokenA, eventId: qrEventId || undefined } })
  check('a student cannot use the QR profile lookup (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  // A second student QR proves same-key/different-student replay refusal later.
  r = await api(`/api/enrollment/students/${studentB.id}/qr`, { method: 'POST', token: manager.token })
  const tokenB = r._b?.token as string
  check('second student QR issued (201)', r._s === 201 && !!tokenB, `${r._s} ${brief({ version: r._b?.version })}`)
  need('second QR token returned', !!tokenB, brief({ version: r._b?.version }))

  r = await api(`/api/enrollment/qr-sheet`, { token: manager.token, query: { format: 'png', studentId: studentA.id } })
  check('single-student QR sheet PNG (200 image/png)', r._s === 200 && r._h['content-type']?.includes('image/png') && Buffer.isBuffer(r._b) && r._b.subarray(0, 4).toString('hex') === '89504e47', `${r._s} ${r._h['content-type']}`)
  r = await api(`/api/enrollment/qr-sheet`, { token: manager.token, query: { format: 'pdf', semesterId: semester.S1 } })
  check('batch QR sheet PDF (200, at least one label)', r._s === 200 && r._h['content-type']?.includes('application/pdf') && Buffer.isBuffer(r._b) && r._b.subarray(0, 5).toString() === '%PDF-' && Number(r._h['x-qr-sheet-count'] ?? 0) >= 1, `${r._s} ${r._h['content-type']} count=${r._h['x-qr-sheet-count']}`)

  const upload = await uploadStudentPhoto(studentA.id, manager.token)
  check('manager uploads a student photo (201 pending)', upload.status === 201 && (upload.body as any)?.photo?.status === 'pending', `${upload.status} ${brief(upload.body)}`)
  const photoId = (upload.body as any)?.photo?.id as string
  need('uploaded photo id returned', !!photoId, brief(upload.body))

  r = await api('/api/enrollment/students/queue/photo', { token: manager.token })
  check('photo review queue lists the pending upload (200)', r._s === 200 && (r._b?.photos ?? []).some((photo: any) => photo.id === photoId && photo.userId === studentA.id), `${r._s} ${brief(r._b?.photos)}`)
  r = await api('/api/enrollment/students/queue/photo', { token: staff.token })
  check('plain staff cannot read the review queue (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/photo?status=pending`, { token: studentA.token })
  check('owner can stream their own pending photo (200)', r._s === 200 && r._h['content-type']?.includes('image/png'), `${r._s} ${r._h['content-type']}`)
  r = await api(`/api/enrollment/students/${studentB.id}/photo?status=pending`, { token: studentA.token })
  check('another student cannot stream a pending photo (403)', r._s === 403, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${studentA.id}/photo`, { token: staff.token })
  check('no approved photo before approval (404)', r._s === 404, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/photo/approve`, { method: 'POST', token: manager.token, body: { action: 'approve', photoId } })
  check('manager approves the photo (200, profile points at it)', r._s === 200 && r._b?.photo?.status === 'approved' && r._b?.student?.photoId === photoId, `${r._s} ${brief(r._b)}`)

  const photoRow = await prisma.studentPhoto.findUnique({ where: { id: photoId }, select: { storageKey: true } })
  if (photoRow) made.photoKeys.add(photoRow.storageKey)

  r = await api(`/api/enrollment/students/${studentA.id}/photo`, { token: staff.token })
  check('staff can stream the approved photo (200 image/png)', r._s === 200 && r._h['content-type']?.includes('image/png') && Buffer.isBuffer(r._b), `${r._s} ${r._h['content-type']}`)
  r = await api(`/api/enrollment/students/${studentA.id}/photo`, { token: studentB.token })
  check('another student cannot stream the approved photo (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA } })
  check('QR profile now reports an approved photo', r._s === 200 && r._b?.student?.hasPhoto === true && !!r._b?.student?.photoUrl && !(r._b?.warnings ?? []).some((w: string) => /No approved photo/i.test(w)), `${r._s} ${brief(r._b?.student)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/qr/regenerate`, { method: 'POST', token: manager.token })
  check('QR regenerated (200, version 2, previousVersion 1)', r._s === 200 && r._b?.version === 2 && r._b?.previousVersion === 1, `${r._s} ${brief({ version: r._b?.version, previousVersion: r._b?.previousVersion })}`)
  const tokenA2 = r._b?.token as string
  need('regenerated QR token returned (version 2)', !!tokenA2, brief({ version: r._b?.version }))
  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA } })
  check('the old printed QR is refused (403 wrong_version)', r._s === 403 && r._b?.code === 'wrong_version', `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA2 } })
  check('the regenerated QR works (200)', r._s === 200 && r._b?.qr?.version === 2, `${r._s} ${brief(r._b?.qr)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/qr/revoke`, { method: 'POST', token: manager.token })
  check('QR revoked (200, status revoked)', r._s === 200 && r._b?.status === 'revoked' && r._b?.alreadyRevoked === false, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/students/${studentA.id}/qr`, { token: manager.token })
  check('a revoked credential returns no usable token', r._s === 200 && r._b?.token === null && r._b?.status === 'revoked', `${r._s} ${brief({ status: r._b?.status, token: r._b?.token })}`)
  r = await api('/api/enrollment/students/by-qr', { token: staff.token, query: { token: tokenA2 } })
  check('a revoked QR is refused (403 revoked)', r._s === 403 && r._b?.code === 'revoked', `${r._s} ${brief(r._b)}`)
  r = await api(`/api/enrollment/qr-sheet`, { token: manager.token, query: { format: 'png', studentId: studentA.id } })
  check('a QR sheet refuses a revoked credential (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await api(`/api/enrollment/students/${studentA.id}/qr/regenerate`, { method: 'POST', token: manager.token })
  check('regenerating clears the revocation (200, version 3)', r._s === 200 && r._b?.version === 3 && r._b?.revokedAt === null, `${r._s} ${brief({ version: r._b?.version })}`)
  const tokenA3 = r._b?.token as string
  need('regenerated QR token returned (version 3)', !!tokenA3, brief({ version: r._b?.version }))

  // Event + geofence calibration.
  r = await api('/api/events', {
    method: 'POST',
    token: staff.token,
    body: { title: `e2e ${tag} QR assembly`, date: '2027-07-15T09:00:00+08:00', lat: 10.72, lng: 122.56, radiusMeters: 50 }
  })
  check('event created for ID check-in (201)', r._s === 201 && !!r._b?.id, `${r._s} ${brief({ id: r._b?.id })}`)
  qrEventId = r._b?.id ?? ''
  need('QR event id returned', !!qrEventId, brief(r._b))
  made.eventIds.add(qrEventId)

  r = await api(`/api/events/${qrEventId}/geofence`, { method: 'PATCH', token: manager.token, body: { lat: 10.72, lng: 122.56, radiusMeters: 75 } })
  check('geofence calibrated (200, radius 75)', r._s === 200 && r._b?.radiusMeters === 75, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/events/${qrEventId}/geofence`, { method: 'PATCH', token: manager.token, body: { lat: 10.72, lng: 122.56, radiusMeters: 50 } })
  check('geofence restored to 50 m (200)', r._s === 200 && r._b?.radiusMeters === 50, `${r._s} ${brief(r._b)}`)

  const scanBase = { token: tokenA3, eventId: qrEventId, lat: 10.72, lng: 122.56, accuracy: 8 }
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase } })
  check('check-in without photo confirmation refused (400)', r._s === 400 && /photo/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, token: 'not-a-student-qr', photoConfirmed: true, idempotencyKey: randomUUID() } })
  check('malformed QR cannot check in (400)', r._s === 400, `${r._s} ${brief(r._b)}`)
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, token: tokenA2, photoConfirmed: true, idempotencyKey: randomUUID() } })
  check('the replaced QR version is refused at the door (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  const firstKey = randomUUID()
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, photoConfirmed: true, idempotencyKey: firstKey } })
  check('confirmed ID QR check-in recorded (201, inside geofence)', r._s === 201 && r._b?.method === 'qr' && r._b?.qrKind === 'id' && r._b?.geofenceStatus === 'inside' && r._b?.userId === studentA.id && r._b?.idQrVersion === 3, `${r._s} ${brief(r._b)}`)
  const attendanceId = r._b?.id as string
  need('ID check-in attendance id returned', !!attendanceId, brief({ method: r._b?.method, qrKind: r._b?.qrKind }))

  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, photoConfirmed: true, idempotencyKey: firstKey } })
  check('the same scan key replays instead of writing twice (200 replayed)', r._s === 200 && r._b?.replayed === true && r._b?.id === attendanceId, `${r._s} ${brief(r._b)}`)
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, token: tokenB, photoConfirmed: true, idempotencyKey: firstKey } })
  check('the same scan key for another student is a conflict (409)', r._s === 409, `${r._s} ${brief(r._b)}`)

  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, photoConfirmed: true } })
  check('a duplicate open check-in is refused (403)', r._s === 403 && /already checked in/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)

  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, token: tokenB, photoConfirmed: true, lat: 10.80, lng: 122.70, idempotencyKey: randomUUID() } })
  check('a scan outside the geofence is refused (403)', r._s === 403 && /from the venue/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)

  r = await api('/api/attendance/id-qr', { method: 'POST', token: studentA.token, body: { ...scanBase, photoConfirmed: true, idempotencyKey: randomUUID() } })
  check('a student cannot record an ID check-in (403)', r._s === 403, `${r._s} ${brief(r._b)}`)

  await setStudentStatus(studentA.id, { status: 'inactive', reason: 'e2e check-in refusal' })
  r = await api('/api/attendance/id-qr', { method: 'POST', token: staff.token, body: { ...scanBase, photoConfirmed: true, idempotencyKey: randomUUID() } })
  check('an inactive student is refused at the door (403)', r._s === 403 && /inactive/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)
  await setStudentStatus(studentA.id, { status: 'active', reason: 'e2e restore for integration' })

  r = await api(`/api/enrollment/students/${studentA.id}/photo/approve`, { method: 'POST', token: manager.token, body: { action: 'bogus' } })
  check('invalid photo review action refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  // Put the pre-existing current term back before the remaining sections, which
  // do not rely on `isCurrent`; a shared local database keeps its own term.
  await restorePreviousCurrentSemester()

  section('integration: audience, analytics, fines, documents')
  // A fine for the SSOT historical-readability check.
  if (qrEventId) {
    const fine = await prisma.fine.create({
      data: { userId: studentA.id, eventId: qrEventId, kind: 'absent', amountCentavos: 5000, status: 'unpaid' }
    })
    fineId = fine.id
    made.fineIds.add(fine.id)
  }
  r = await api('/api/fines', { token: staff.token, query: { userId: studentA.id } })
  check('fines read the canonical student (200)', r._s === 200 && (r._b?.fines ?? []).some((row: any) => row.id === fineId && row.user?.studentProfile?.programRef?.id === made.programId), `${r._s} ${brief(r._b?.fines)}`)
  await setStudentStatus(studentA.id, { status: 'graduated', graduationYear: '2026', reason: 'e2e historical fines' })
  r = await api('/api/fines', { token: staff.token, query: { userId: studentA.id, studentStatus: 'graduated' } })
  check('a graduate\'s historical fines stay readable (200)', r._s === 200 && (r._b?.fines ?? []).some((row: any) => row.id === fineId), `${r._s} ${brief(r._b?.fines)}`)
  await setStudentStatus(studentA.id, { status: 'active', reason: 'e2e restore active' })

  r = await api('/api/events', {
    method: 'POST',
    token: staff.token,
    body: {
      title: `e2e ${tag} offering audience`,
      date: '2027-09-01T09:00:00+08:00',
      lat: 10.72,
      lng: 122.56,
      radiusMeters: 50,
      audienceType: 'offering',
      audienceOfferingId: offerings.O1.id
    }
  })
  check('offering audience event created (201)', r._s === 201 && r._b?.audienceType === 'offering', `${r._s} ${brief(r._b)}`)
  audienceOfferingEventId = r._b?.id ?? ''
  made.eventIds.add(audienceOfferingEventId)

  r = await api(`/api/events/${audienceOfferingEventId}/audience`, { token: staff.token })
  check('offering audience resolves the enrolled student only (200)', r._s === 200 && r._b?.count === 1 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id) && (r._b?.students ?? []).every((row: any) => row.id !== studentB.id), `${r._s} ${brief({ count: r._b?.count, students: r._b?.students })}`)
  check('audience description names the offering', r._s === 200 && /enrolled in/i.test(r._b?.description ?? ''), brief(r._b?.description))

  r = await api('/api/events', {
    method: 'POST',
    token: staff.token,
    body: {
      title: `e2e ${tag} course audience`,
      date: '2027-09-02T09:00:00+08:00',
      lat: 10.72,
      lng: 122.56,
      radiusMeters: 50,
      audienceType: 'course',
      audienceCourseId: courses.C1.id,
      audienceSemesterId: semester.S1
    }
  })
  check('course audience event created (201)', r._s === 201 && r._b?.audienceType === 'course', `${r._s} ${brief(r._b)}`)
  audienceCourseEventId = r._b?.id ?? ''
  made.eventIds.add(audienceCourseEventId)
  r = await api(`/api/events/${audienceCourseEventId}/audience`, { token: staff.token })
  check('course audience resolves the enrolled student (200)', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id) && (r._b?.students ?? []).every((row: any) => row.id !== studentB.id), `${r._s} ${brief({ count: r._b?.count, students: r._b?.students })}`)

  r = await api(`/api/events/${audienceOfferingEventId}/snapshot`, { method: 'POST', token: staff.token, body: {} })
  check('expected roster snapshot frozen (200, one student)', r._s === 200 && r._b?.frozen === true && r._b?.count === 1 && r._b?.written === true, `${r._s} ${brief(r._b)}`)
  r = await api(`/api/events/${audienceOfferingEventId}/snapshot`, { token: staff.token })
  check('snapshot read back (200, frozen count 1)', r._s === 200 && r._b?.frozen === true && r._b?.count === 1, `${r._s} ${brief(r._b)}`)

  r = await api('/api/analytics/breakdown', { token: staff.token, query: { by: 'programId', semesterId: semester.S1 } })
  const programGroup = (r._b?.groups ?? []).find((group: any) => group.key === made.programId)
  check('analytics by program reads the canonical placement (200)', r._s === 200 && !!programGroup && programGroup.expected >= 4, `${r._s} ${brief(r._b?.groups)}`)
  r = await api('/api/analytics/breakdown', { token: staff.token, query: { by: 'courseId', semesterId: semester.S1 } })
  const courseGroup = (r._b?.groups ?? []).find((group: any) => group.key === courses.C1.id)
  check('analytics by course includes enrolled courses and attendance (200)', r._s === 200 && !!courseGroup && courseGroup.expected >= 1 && courseGroup.attended >= 1, `${r._s} ${brief(r._b?.groups)}`)

  r = await api('/api/documents/audience', { token: staff.token, query: { programId: made.programId } })
  check('document audience selector reads the student SSOT (200)', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id), `${r._s} ${brief(r._b)}`)
  r = await api('/api/documents/audience', { token: staff.token, query: { courseId: courses.C1.id, semesterId: semester.S1 } })
  check('document audience narrows by enrolled course (200)', r._s === 200 && (r._b?.students ?? []).some((row: any) => row.id === studentA.id), `${r._s} ${brief(r._b)}`)

  section('import and export')
  const importCsv = [
    'code,title,units,collegeCode',
    `${courseCode('I1')},E2E Imported One,3,${`E2EC${stamp}`}`,
    `${courseCode('I2')},E2E Imported Two,4,${`E2EC${stamp}`}`,
    `${courseCode('I3')},=SUM(1+1),3,${`E2EC${stamp}`}`
  ].join('\n')

  r = await api('/api/enrollment/import/courses?mode=preview', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-courses.csv', content: importCsv }
  })
  check('course import preview parses and validates without writing (200)', r._s === 200 && r._b?.total === 3 && r._b?.valid === 2 && r._b?.invalid === 1 && r._b?.written === 0, `${r._s} ${brief(r._b)}`)
  check('formula-looking cell is rejected, not evaluated', (r._b?.errors ?? []).some((error: any) => /formula/i.test(error.message)), brief(r._b?.errors))

  r = await api('/api/enrollment/import/courses?mode=commit', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-courses.csv', content: importCsv }
  })
  check('course import commit writes only the valid rows (200)', r._s === 200 && r._b?.written === 2 && r._b?.created === 2 && r._b?.failed === 0, `${r._s} ${brief(r._b)}`)
  const importedCourses = await prisma.course.findMany({
    where: { code: { in: [courseCode('I1'), courseCode('I2'), courseCode('I3')] } },
    select: { id: true, code: true, title: true }
  })
  for (const row of importedCourses) made.courseIds.add(row.id)
  check('imported courses exist; the formula row does not', importedCourses.length === 2 && !importedCourses.some(row => row.code === courseCode('I3')), brief(importedCourses))

  const curriculumCsv = [
    'programCode,yearLevel,term,courseCode,required',
    `${`E2EP${stamp}`},1,first,${courseCode('I1')},false`,
    `${`E2EP${stamp}`},1,first,${courseCode('I2')},false`
  ].join('\n')
  r = await api('/api/enrollment/import/curriculum?mode=preview', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-curriculum.csv', content: curriculumCsv }
  })
  check('curriculum import preview validates (200, two valid)', r._s === 200 && r._b?.valid === 2 && r._b?.invalid === 0, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/import/curriculum?mode=commit', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-curriculum.csv', content: curriculumCsv }
  })
  check('curriculum import commit writes (200, two created)', r._s === 200 && r._b?.written === 2 && r._b?.created === 2, `${r._s} ${brief(r._b)}`)

  r = await api('/api/enrollment/import/courses?mode=preview', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-bad.csv', content: 'code,title\nE2EBAD,Only two columns' }
  })
  check('an import missing required columns is refused (400)', r._s === 400, `${r._s} ${brief(r._b)}`)

  // Student import: preview provisions nothing; commit creates an auth-less
  // provisioned row that the account-claim flow can adopt later.
  const importedStudentNo = studentNumber('S1')
  const importedStudentEmail = `${tag}-import@example.invalid`
  const studentImportCsv = [
    'studentNo,name,email,collegeCode,programCode,yearLevel,sectionName,status,studentType,contactNumber',
    `${importedStudentNo},Imported Student,${importedStudentEmail},E2EC${stamp},E2EP${stamp},1,${sectionAName},active,regular,`
  ].join('\n')

  r = await api('/api/enrollment/import/students?mode=preview&allowNew=true', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-students.csv', content: studentImportCsv }
  })
  check('student import preview validates and writes nothing (200)', r._s === 200 && r._b?.valid === 1 && r._b?.written === 0, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/import/students?mode=commit&allowNew=true', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-students.csv', content: studentImportCsv }
  })
  check('student import commit provisions one row (200)', r._s === 200 && r._b?.written === 1 && r._b?.created === 1 && r._b?.failed === 0, `${r._s} ${brief(r._b)}`)
  const importedStudent = await prisma.user.findUnique({
    where: { email: importedStudentEmail },
    include: { studentProfile: true }
  })
  check('imported student is provisioned with no auth link', !!importedStudent && importedStudent.authId === null && importedStudent.provisioned === true && importedStudent.studentProfile?.studentNo === importedStudentNo, brief({ id: importedStudent?.id, authId: importedStudent?.authId, provisioned: importedStudent?.provisioned }))
  if (importedStudent) made.userIds.add(importedStudent.id)

  const enrollmentImportCsv = [
    'studentNo,semesterName,courseCode,sectionName,status',
    `${importedStudentNo},e2e ${tag} First,${courses.C5.code},${sectionAName},enrolled`
  ].join('\n')
  r = await api('/api/enrollment/import/enrollments?mode=preview', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-enrollments.csv', content: enrollmentImportCsv }
  })
  check('enrollment import preview validates (200, one valid)', r._s === 200 && r._b?.valid === 1 && r._b?.invalid === 0 && r._b?.written === 0, `${r._s} ${brief(r._b)}`)
  r = await api('/api/enrollment/import/enrollments?mode=commit', {
    method: 'POST',
    token: manager.token,
    body: { fileName: 'e2e-enrollments.csv', content: enrollmentImportCsv }
  })
  check('enrollment import commit creates the term and line (200)', r._s === 200 && r._b?.written === 1 && r._b?.created === 1, `${r._s} ${brief(r._b)}`)
  const importedEnrollment = importedStudent
    ? await prisma.enrollment.findUnique({
        where: { userId_semesterId: { userId: importedStudent.id, semesterId: semester.S1 } },
        include: { lines: { include: { offering: { select: { courseId: true } } } } }
      })
    : null
  check('imported enrollment has source=import and the C5 line', !!importedEnrollment && importedEnrollment.source === 'import' && importedEnrollment.lines.some(line => line.offering.courseId === courses.C5.id), brief({ source: importedEnrollment?.source, lines: importedEnrollment?.lines?.length }))

  // Exports: real CSV columns, the anonymous boundary, and formula
  // neutralization for a value that looks like a spreadsheet formula.
  r = await api('/api/enrollment/export/courses', { token: manager.token, query: { format: 'csv' } })
  check('course export returns the documented CSV header (200)', r._s === 200 && String(r._h['content-type'] ?? '').includes('text/csv') && String(r._b).replace(/^\uFEFF/, '').startsWith('code,title,units,collegeCode,description,archived'), `${r._s} ${r._h['content-type'] ?? ''} ${brief(String(r._b).slice(0, 160))}`)
  check('course export contains the catalog row', String(r._b).includes(courses.C1.code), brief(String(r._b).slice(0, 200)))

  r = await api('/api/enrollment/export/students', { token: manager.token, query: { format: 'csv' } })
  check('student export returns the documented CSV header (200)', r._s === 200 && String(r._b).replace(/^\uFEFF/, '').startsWith('studentNo,name,email,status,studentType,collegeCode,programCode,yearLevel,sectionName,contactNumber,active,createdAt'), `${r._s} ${brief(String(r._b).slice(0, 160))}`)
  check('student export contains the test student', String(r._b).includes(studentNumber('A')), brief(String(r._b).slice(0, 200)))

  r = await api('/api/enrollment/export/enrollments', { token: manager.token, query: { format: 'csv' } })
  check('enrollment export returns line rows with the documented header (200)', r._s === 200 && String(r._b).replace(/^\uFEFF/, '').startsWith('studentNo,studentName,semesterName,enrollmentStatus,courseCode,courseTitle,sectionName,lineStatus,units,totalUnits'), `${r._s} ${brief(String(r._b).slice(0, 160))}`)
  check('enrollment export contains the imported line', String(r._b).includes(importedStudentNo) && String(r._b).includes(courses.C5.code), brief(String(r._b).slice(0, 240)))

  r = await api('/api/enrollment/export/courses', { token: staff.token, query: { format: 'csv' } })
  check('staff may download an export (200)', r._s === 200, `${r._s} ${brief(String(r._b).slice(0, 80))}`)
  const exportAnonymous = await api('/api/enrollment/export/courses')
  check('course export refuses anonymous callers (401)', exportAnonymous._s === 401, `${exportAnonymous._s} ${brief(exportAnonymous._b)}`)

  r = await api('/api/enrollment/courses', {
    method: 'POST',
    token: manager.token,
    body: { code: courseCode('FX'), title: '=1+1 E2E Formula', description: '+SUM(A1) E2E', units: 3 }
  })
  check('formula-looking course stored for the export check (201)', r._s === 201, `${r._s} ${brief(r._b)}`)
  const formulaCourseId = r._b?.id
  if (formulaCourseId) made.courseIds.add(formulaCourseId)
  r = await api('/api/enrollment/export/courses', { token: manager.token, query: { format: 'csv' } })
  const formulaLine = String(r._b).split(/\r?\n/).find(line => line.includes(courseCode('FX'))) ?? ''
  check('a formula-looking exported cell is neutralized with a leading apostrophe', formulaLine.includes('\'=1+1 E2E Formula') && formulaLine.includes('\'+SUM(A1) E2E'), brief(formulaLine))

  section('completion and window enforcement')
  r = await api(`/api/enrollment/enrollments/${enrollments.A}/complete`, { method: 'POST', token: manager.token })
  check('term completed (200, every open line completed)', r._s === 200 && r._b?.status === 'completed' && (r._b?.lines ?? []).some((line: any) => line.status === 'completed') && (r._b?.lines ?? []).every((line: any) => line.status === 'completed' || line.status === 'dropped'), `${r._s} ${brief({ status: r._b?.status, lines: r._b?.lines?.map((x: any) => x.status) })}`)
  r = await api('/api/enrollment/mine', { token: studentA.token })
  check('completed term appears in the student history', r._s === 200 && (r._b?.history ?? []).some((row: any) => row.id === enrollments.A && row.status === 'completed'), `${r._s} ${brief(r._b?.history?.map((x: any) => ({ id: x.id, status: x.status })))}`)

  r = await patchSemester({ enrollmentClosesAt: '2026-01-01T00:00:00+08:00' })
  check('enrollment window closed for the test (200)', r._s === 200, `${r._s} ${brief(r._b)}`)
  r = await createEnrollment(claimUserId)
  check('a write outside the enrollment window is refused (403)', r._s === 403 && /closed/i.test(r._b?.error ?? ''), `${r._s} ${brief(r._b)}`)
  r = await createEnrollment(claimUserId, { overrideReason: 'e2e closed-window override' })
  check('a manager override reason admits the closed-window write (201)', r._s === 201 && r._b?.status === 'draft', `${r._s} ${brief(r._b)}`)
  if (r._b?.id) made.enrollmentIds.add(r._b.id)
  r = await patchSemester({ enrollmentClosesAt: null })
  check('enrollment window restored (200)', r._s === 200, `${r._s} ${brief(r._b)}`)

  section('audit evidence')
  const auditChecks: Array<[string, string]> = [
    ['enrollment_semester_created', semester.S1],
    ['course_added', courses.C1.id],
    ['offering_created', offerings.O1.id],
    ['enrollment_created', enrollments.A],
    ['student_qr_regenerated', studentA.id],
    ['student_qr_revoked', studentA.id],
    ['student_photo_approved', studentA.id],
    ['attendance_id_qr_recorded', attendanceId],
    ['student_qr_profile_viewed', studentA.id],
    ['course_import_committed', ''],
    ['student_import_committed', ''],
    ['enrollment_import_committed', ''],
    ['enrollment_export_downloaded', 'courses']
  ]
  for (const [action, targetId] of auditChecks) {
    const row = await prisma.auditLog.findFirst({
      where: {
        action,
        ...(targetId ? { targetId } : {})
      },
      orderBy: { createdAt: 'desc' }
    })
    check(`audit row recorded: ${action}`, !!row, row ? '' : 'no audit row found')
  }
}

async function cleanup(): Promise<void> {
  console.log('\nCleaning up throwaway data...')
  try {
    closeSection()
    const userIds = [...made.userIds]
    const emails = await prisma.user.findMany({
      where: {
        OR: [
          { email: { startsWith: `${tag}-` } },
          { email: { equals: `${tag}-claim@isufst.edu.ph` } }
        ]
      },
      select: { id: true, authId: true }
    })
    for (const row of emails) {
      userIds.push(row.id)
      if (row.authId) made.supabaseIds.add(row.authId)
    }
    const uniqueUsers = [...new Set(userIds)]

    const coursesByCode = await prisma.course.findMany({
      where: { code: { startsWith: `E2E${stamp}` } },
      select: { id: true }
    })
    const courseIds = [...new Set([...made.courseIds, ...coursesByCode.map(row => row.id)])]
    const eventsByTitle = await prisma.event.findMany({
      where: { title: { startsWith: `e2e ${tag}` } },
      select: { id: true }
    })
    const eventIds = [...new Set([...made.eventIds, ...eventsByTitle.map(row => row.id)])]
    const semestersByName = await prisma.semester.findMany({
      where: { name: { startsWith: `e2e ${tag}` } },
      select: { id: true }
    })
    const semesterIds = [...new Set([...made.semesterIds, ...semestersByName.map(row => row.id)])]
    const offeringRows = await prisma.courseOffering.findMany({
      where: { OR: [{ id: { in: [...made.offeringIds] } }, { semesterId: { in: semesterIds } }, { courseId: { in: courseIds } }] },
      select: { id: true }
    })
    const offeringIds = offeringRows.map(row => row.id)
    const enrollments = await prisma.enrollment.findMany({
      where: { OR: [{ userId: { in: uniqueUsers } }, { semesterId: { in: semesterIds } }] },
      select: { id: true }
    })
    const enrollmentIds = enrollments.map(row => row.id)

    const photos = await prisma.studentPhoto.findMany({
      where: { userId: { in: uniqueUsers } },
      select: { storageKey: true }
    })
    for (const photo of photos) made.photoKeys.add(photo.storageKey)

    await prisma.attendance.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { userId: { in: uniqueUsers } }, { recordedBy: { in: uniqueUsers } }] } }).catch(error => console.error('cleanup attendance:', error.message))
    await prisma.eventExpected.deleteMany({ where: { eventId: { in: eventIds } } }).catch(error => console.error('cleanup event_expected:', error.message))
    await prisma.fine.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { userId: { in: uniqueUsers } }] } }).catch(error => console.error('cleanup fines:', error.message))
    await prisma.eventDelegate.deleteMany({ where: { eventId: { in: eventIds } } }).catch(error => console.error('cleanup delegates:', error.message))
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } }).catch(error => console.error('cleanup events:', error.message))
    await prisma.enrollmentCourse.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } }).catch(error => console.error('cleanup lines:', error.message))
    await prisma.enrollment.deleteMany({ where: { id: { in: enrollmentIds } } }).catch(error => console.error('cleanup enrollments:', error.message))
    await prisma.transfereeRecord.deleteMany({ where: { userId: { in: uniqueUsers } } }).catch(error => console.error('cleanup transferees:', error.message))
    await prisma.studentPhoto.deleteMany({ where: { userId: { in: uniqueUsers } } }).catch(error => console.error('cleanup photos:', error.message))
    await prisma.studentQrCredential.deleteMany({ where: { userId: { in: uniqueUsers } } }).catch(error => console.error('cleanup qr:', error.message))
    await prisma.courseOffering.deleteMany({ where: { id: { in: offeringIds } } }).catch(error => console.error('cleanup offerings:', error.message))
    await prisma.programCurriculum.deleteMany({ where: { OR: [{ id: { in: [...made.curriculumIds] } }, { programId: made.programId }, { courseId: { in: courseIds } }] } }).catch(error => console.error('cleanup curriculum:', error.message))
    await prisma.coursePrerequisite.deleteMany({ where: { OR: [{ courseId: { in: courseIds } }, { prerequisiteCourseId: { in: courseIds } }] } }).catch(error => console.error('cleanup prerequisites:', error.message))
    await prisma.course.deleteMany({ where: { id: { in: courseIds } } }).catch(error => console.error('cleanup courses:', error.message))
    if (made.sectionAId) await prisma.section.deleteMany({ where: { id: made.sectionAId } }).catch(error => console.error('cleanup section A:', error.message))
    if (made.sectionBId) await prisma.section.deleteMany({ where: { id: made.sectionBId } }).catch(error => console.error('cleanup section B:', error.message))
    if (made.programId) await prisma.program.deleteMany({ where: { id: made.programId } }).catch(error => console.error('cleanup program:', error.message))
    if (made.collegeId) await prisma.college.deleteMany({ where: { id: made.collegeId } }).catch(error => console.error('cleanup college:', error.message))
    await restorePreviousCurrentSemester()
    await prisma.semester.deleteMany({ where: { id: { in: semesterIds } } }).catch(error => console.error('cleanup semesters:', error.message))
    await restorePreviousCurrentSemester()
    await prisma.studentProfile.deleteMany({ where: { userId: { in: uniqueUsers } } }).catch(error => console.error('cleanup profiles:', error.message))
    await prisma.scanRateLimit.deleteMany({ where: { officerId: { in: uniqueUsers } } }).catch(error => console.error('cleanup scan limits:', error.message))
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { performedBy: { in: uniqueUsers } },
          { userId: { in: uniqueUsers } },
          { details: { contains: tag } },
          { targetId: { in: [...courseIds, ...eventIds, ...semesterIds, ...enrollmentIds] } }
        ]
      }
    }).catch(error => console.error('cleanup audit:', error.message))
    for (const id of uniqueUsers) {
      await prisma.user.delete({ where: { id } }).catch(() => {})
    }
    for (const id of made.supabaseIds) {
      await admin.auth.admin.deleteUser(id).catch(() => {})
    }
    if (claimAuthId) await admin.auth.admin.deleteUser(claimAuthId).catch(() => {})

    const root = path.resolve(process.env.STUDENT_PHOTO_STORAGE_DIR?.trim() || '.local/student-photos')
    for (const key of made.photoKeys) {
      const target = path.resolve(root, key)
      if (target.startsWith(root + path.sep)) await rm(target, { force: true }).catch(() => {})
    }
  } catch (error) {
    console.error('cleanup failed:', error instanceof Error ? error.message : error)
  }
}

main()
  .catch((error) => {
    console.error('E2E error:', error instanceof Error ? error.message : error)
    fail = Math.max(fail, 1)
  })
  .finally(async () => {
    await cleanup()
    await prisma.$disconnect()
    console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`)
    process.exit(fail ? 1 : 0)
  })
