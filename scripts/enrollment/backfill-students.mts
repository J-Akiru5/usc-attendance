/**
 * Backfill the current semester's term enrollments from existing student
 * placements (D-ENR-12).
 *
 * Dry run by default. It never invents a semester or a placement.
 *
 *   $env:DATABASE_URL='postgresql://usc@127.0.0.1:5434/usc_attendance?schema=public'
 *   npx tsx scripts/enrollment/backfill-students.mts
 *   npx tsx scripts/enrollment/backfill-students.mts --apply
 *   npx tsx scripts/enrollment/backfill-students.mts --semester <id> --apply
 *
 * Only `active` students are backfilled. Graduated, transferred, dropped and
 * inactive students are reported but skipped: their history is not rewritten.
 */
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import { resolveCurrentSemester } from '../../server/utils/semesters'

const prisma = new PrismaClient()
const args = process.argv.slice(2)
const apply = args.includes('--apply')
const semesterFlag = args.indexOf('--semester')
const requestedSemester = semesterFlag >= 0 ? args[semesterFlag + 1] : undefined

function line(label: string, value: string | number) {
  console.log(`  ${label.padEnd(34)} ${value}`)
}

async function main() {
  const semester = await resolveCurrentSemester(prisma, requestedSemester)
  if (!semester) {
    console.error('No current semester is configured. Pass --semester <id> or activate a term first.')
    process.exitCode = 1
    return
  }

  const students = await prisma.user.findMany({
    where: { role: 'student', studentProfile: { isNot: null } },
    select: {
      id: true,
      name: true,
      studentProfile: {
        select: {
          studentNo: true,
          status: true,
          studentType: true,
          collegeId: true,
          programId: true,
          yearLevel: true,
          sectionId: true
        }
      }
    },
    orderBy: { name: 'asc' }
  })

  const existing = await prisma.enrollment.findMany({
    where: { semesterId: semester.id },
    select: { userId: true }
  })
  const already = new Set(existing.map(row => row.userId))

  const eligible = []
  const skipped = []
  for (const student of students) {
    const profile = student.studentProfile!
    if (already.has(student.id)) {
      skipped.push({ student, reason: 'already has a term enrollment' })
      continue
    }
    if (profile.status !== 'active') {
      skipped.push({ student, reason: `status ${profile.status}` })
      continue
    }
    if (!profile.collegeId || !profile.programId || !profile.yearLevel) {
      skipped.push({ student, reason: 'missing college/program/year placement' })
      continue
    }
    eligible.push(student)
  }

  console.log(`\nSemester: ${semester.name} (${semester.academicYear ?? 'no academic year'} / ${semester.term ?? 'no term'})`)
  console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'}\n`)
  line('Students with a profile', students.length)
  line('Already enrolled', already.size)
  line('Eligible for backfill', eligible.length)
  line('Skipped', skipped.length)

  if (skipped.length > 0) {
    console.log('\nSkipped students:')
    for (const row of skipped.slice(0, 100)) {
      console.log(`  ${row.student.studentProfile?.studentNo ?? row.student.id}  ${row.student.name}  — ${row.reason}`)
    }
    if (skipped.length > 100) console.log(`  … and ${skipped.length - 100} more`)
  }

  if (!apply) {
    console.log('\nDry run only. Re-run with --apply to create the term enrollments.')
    return
  }

  let created = 0
  for (const student of eligible) {
    const profile = student.studentProfile!
    await prisma.enrollment.upsert({
      where: { userId_semesterId: { userId: student.id, semesterId: semester.id } },
      create: {
        userId: student.id,
        semesterId: semester.id,
        collegeId: profile.collegeId,
        programId: profile.programId,
        yearLevel: profile.yearLevel,
        sectionId: profile.sectionId,
        status: 'enrolled',
        totalUnits: 0,
        isIrregular: profile.studentType !== 'regular',
        source: 'backfill',
        enrolledAt: new Date()
      },
      update: {}
    })
    created += 1
  }
  console.log(`\nBackfilled ${created} term enrollment${created === 1 ? '' : 's'}.`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
