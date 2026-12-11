/**
 * Service-level smoke test for the enrollment engine (T-0019).
 *
 * It talks to the local Docker database through Prisma, exercises the same
 * service functions the HTTP routes call, and cleans up every row it creates.
 * It is not a substitute for the live HTTP e2e suite; it is the fast feedback
 * loop while the engine is being built.
 *
 * Run:
 *   $env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
 *   $env:DIRECT_URL=$env:DATABASE_URL
 *   npx tsx scripts/enrollment/smoke.ts
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import {
  addEnrollmentLine,
  createEnrollment,
  dropEnrollmentLine,
  EnrollmentValidationError,
  transitionEnrollment
} from '../../server/utils/enrollment'

const prisma = new PrismaClient()
const tag = `enr-smoke-${Date.now()}`
let pass = 0
let fail = 0

function check(label: string, ok: boolean, detail = '') {
  if (ok) {
    pass += 1
    console.log(`  PASS  ${label}`)
  } else {
    fail += 1
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

async function main() {
  const college = await prisma.college.findFirst({ where: { code: 'CICI' } })
  if (!college) throw new Error('Run the academic seed first (CICI is missing)')

  const program = await prisma.program.create({
    data: { collegeId: college.id, code: `TS${Date.now().toString().slice(-6)}`, name: 'Smoke Test Program', yearLevels: 4 }
  })
  const section = await prisma.section.create({
    data: { programId: program.id, yearLevel: 1, name: 'A' }
  })
  const courseA = await prisma.course.create({
    data: { code: `SMK${Date.now().toString().slice(-5)}A`, title: 'Smoke Course A', units: 3, collegeId: college.id }
  })
  const courseB = await prisma.course.create({
    data: { code: `SMK${Date.now().toString().slice(-5)}B`, title: 'Smoke Course B', units: 3, collegeId: college.id }
  })
  const courseC = await prisma.course.create({
    data: { code: `SMK${Date.now().toString().slice(-5)}C`, title: 'Smoke Course C', units: 3, collegeId: college.id }
  })

  const semester = await prisma.semester.create({
    data: {
      name: `${tag} First`,
      startsOn: new Date('2026-08-01T00:00:00+08:00'),
      endsOn: new Date('2026-12-20T00:00:00+08:00'),
      academicYear: '2026-2027',
      term: 'first',
      status: 'open',
      maxUnits: 6,
      isCurrent: false
    }
  })

  for (const [i, course] of [courseA, courseB, courseC].entries()) {
    await prisma.programCurriculum.create({
      data: { programId: program.id, courseId: course.id, yearLevel: 1, term: 'first', required: i < 2 }
    })
  }

  const offeringA = await prisma.courseOffering.create({
    data: {
      semesterId: semester.id,
      courseId: courseA.id,
      sectionId: section.id,
      programId: program.id,
      collegeId: college.id,
      yearLevel: 1,
      capacity: 30,
      status: 'open',
      meetings: { create: { dayOfWeek: 1, startMinute: 480, endMinute: 540, room: 'R1' } }
    }
  })
  const offeringB = await prisma.courseOffering.create({
    data: {
      semesterId: semester.id,
      courseId: courseB.id,
      sectionId: section.id,
      programId: program.id,
      collegeId: college.id,
      yearLevel: 1,
      capacity: 30,
      status: 'open',
      meetings: { create: { dayOfWeek: 2, startMinute: 480, endMinute: 540, room: 'R2' } }
    }
  })
  const offeringC = await prisma.courseOffering.create({
    data: {
      semesterId: semester.id,
      courseId: courseC.id,
      sectionId: section.id,
      programId: program.id,
      collegeId: college.id,
      yearLevel: 1,
      capacity: 1,
      status: 'open',
      meetings: { create: { dayOfWeek: 3, startMinute: 480, endMinute: 540, room: 'R3' } }
    }
  })

  const studentA = await prisma.user.create({
    data: {
      id: randomUUID(),
      email: `${tag}-a@example.invalid`,
      name: 'Smoke Student A',
      position: 'Student',
      role: 'student',
      active: true,
      mustChangePassword: false,
      studentProfile: {
        create: {
          studentNo: `${tag}-A`.toUpperCase(),
          collegeId: college.id,
          programId: program.id,
          yearLevel: 1,
          sectionId: section.id,
          status: 'active',
          studentType: 'regular'
        }
      }
    }
  })
  const studentB = await prisma.user.create({
    data: {
      id: randomUUID(),
      email: `${tag}-b@example.invalid`,
      name: 'Smoke Student B',
      position: 'Student',
      role: 'student',
      active: true,
      mustChangePassword: false,
      studentProfile: {
        create: {
          studentNo: `${tag}-B`.toUpperCase(),
          collegeId: college.id,
          programId: program.id,
          yearLevel: 1,
          sectionId: section.id,
          status: 'active',
          studentType: 'regular'
        }
      }
    }
  })

  try {
    const enrollmentA = await createEnrollment(prisma, {
      userId: studentA.id,
      semesterId: semester.id,
      autoFill: true
    })
    check('auto-fill creates an enrolled term', enrollmentA.status === 'enrolled')
    check('auto-fill creates two course lines', enrollmentA.lines.length === 2, `lines=${enrollmentA.lines.length}`)
    check('auto-fill totals six units', enrollmentA.totalUnits === 6, `units=${enrollmentA.totalUnits}`)

    const duplicate = await addEnrollmentLine(prisma, enrollmentA.id, { offeringId: offeringA.id }).catch(err => err)
    check('duplicate course is refused', duplicate instanceof EnrollmentValidationError && duplicate.issues.some(i => i.code === 'duplicate_course'))

    const maxUnits = await addEnrollmentLine(prisma, enrollmentA.id, { offeringId: offeringC.id }).catch(err => err)
    check('max units is refused', maxUnits instanceof EnrollmentValidationError && maxUnits.issues.some(i => i.code === 'max_units'))

    const overridden = await addEnrollmentLine(prisma, enrollmentA.id, {
      offeringId: offeringC.id,
      overrideReason: 'smoke test override'
    })
    check('override adds the over-limit line', overridden.line.status === 'enrolled')

    const enrollmentB = await createEnrollment(prisma, { userId: studentB.id, semesterId: semester.id })
    const waitlisted = await addEnrollmentLine(prisma, enrollmentB.id, { offeringId: offeringC.id })
    check('a full offering waitlists the second student', waitlisted.waitlisted === true)

    const dropped = await dropEnrollmentLine(prisma, enrollmentA.id, overridden.line.id, { reason: 'smoke drop' })
    check('dropping an enrolled line frees a seat', dropped.line.status === 'dropped')
    check('the first waitlisted student is promoted', dropped.promoted?.status === 'enrolled' && dropped.promoted?.enrollmentId === enrollmentB.id)

    const completed = await transitionEnrollment(prisma, enrollmentA.id, { status: 'completed' })
    check('an enrollment can complete', completed.status === 'completed')
    const afterComplete = await addEnrollmentLine(prisma, enrollmentA.id, { offeringId: offeringA.id }).catch(err => err)
    check('a completed enrollment refuses new lines', afterComplete instanceof Error)
  } finally {
    // Cleanup in dependency order; every row is this run's throwaway data.
    await prisma.enrollmentCourse.deleteMany({ where: { enrollment: { semesterId: semester.id } } })
    await prisma.enrollment.deleteMany({ where: { semesterId: semester.id } })
    await prisma.courseMeeting.deleteMany({ where: { offering: { semesterId: semester.id } } })
    await prisma.courseOffering.deleteMany({ where: { semesterId: semester.id } })
    await prisma.programCurriculum.deleteMany({ where: { programId: program.id } })
    await prisma.studentProfile.deleteMany({ where: { userId: { in: [studentA.id, studentB.id] } } })
    await prisma.user.deleteMany({ where: { id: { in: [studentA.id, studentB.id] } } })
    await prisma.course.deleteMany({ where: { id: { in: [courseA.id, courseB.id, courseC.id] } } })
    await prisma.section.deleteMany({ where: { id: section.id } })
    await prisma.program.deleteMany({ where: { id: program.id } })
    await prisma.semester.deleteMany({ where: { id: semester.id } })
    await prisma.$disconnect()
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect().catch(() => {})
  process.exitCode = 1
})
