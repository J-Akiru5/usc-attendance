import { PrismaClient } from '@prisma/client'
import dotenv from 'dotenv'

dotenv.config()

const prisma = new PrismaClient()

/**
 * Demo-only catalog (D-ENR-11).
 *
 * This script exists so the enrollment screens have something to show before the
 * real catalog arrives. Every course is prefixed `DEMO-` and its description
 * says "[DEMO CATALOG]" — it is never presented as the real ISUFST catalog. It
 * creates no students, no enrollments and no attendance rows.
 *
 * Safe to re-run: rows are matched by their natural keys and an existing row is
 * never overwritten, so an admin's edits survive.
 */

const DEMO_COLLEGE = {
  code: 'CICI',
  name: 'College of Informatics and Computing Innovations'
}

const DEMO_PROGRAM = {
  code: 'BSIT',
  name: 'BS Information Technology (Demo Catalog)',
  yearLevels: 4
}

const DEMO_COURSES = [
  {
    code: 'DEMO-IT101',
    title: 'Introduction to Computing (Demo)',
    units: 3,
    description: '[DEMO CATALOG] Sample first-year introduction course - not an official subject.'
  },
  {
    code: 'DEMO-IT102',
    title: 'Computer Programming 1 (Demo)',
    units: 3,
    description: '[DEMO CATALOG] Sample programming course - not an official subject.'
  },
  {
    code: 'DEMO-CS201',
    title: 'Data Structures (Demo)',
    units: 3,
    description: '[DEMO CATALOG] Sample second-year course - not an official subject.'
  },
  {
    code: 'DEMO-GE101',
    title: 'Understanding the Self (Demo)',
    units: 3,
    description: '[DEMO CATALOG] Sample general-education course, owned by no college - not an official subject.'
  }
]

const DEMO_CURRICULUM = [
  { courseCode: 'DEMO-IT101', yearLevel: 1, term: 'first', required: true },
  { courseCode: 'DEMO-GE101', yearLevel: 1, term: 'first', required: true },
  { courseCode: 'DEMO-IT102', yearLevel: 1, term: 'second', required: true },
  { courseCode: 'DEMO-CS201', yearLevel: 2, term: 'first', required: true }
]

async function main() {
  console.log('[demo catalog] seeding the clearly labeled demo catalog only')

  const college = await prisma.college.findUnique({ where: { code: DEMO_COLLEGE.code } })
    ?? await prisma.college.create({ data: DEMO_COLLEGE })
  console.log(`[demo catalog] college ${college.code}: ${college.name}`)

  let program = await prisma.program.findFirst({
    where: { collegeId: college.id, code: DEMO_PROGRAM.code }
  })
  let demoProgram = false
  if (!program) {
    program = await prisma.program.create({
      data: {
        collegeId: college.id,
        code: DEMO_PROGRAM.code,
        name: DEMO_PROGRAM.name,
        yearLevels: DEMO_PROGRAM.yearLevels
      }
    })
    demoProgram = true
    console.log(`[demo catalog] program ${program.code}: created`)
  } else {
    demoProgram = /demo catalog/i.test(program.name)
    console.log(`[demo catalog] program ${program.code}: already present (${program.name})`)
  }

  const coursesByCode = new Map<string, { id: string, code: string }>()
  for (const demo of DEMO_COURSES) {
    const existing = await prisma.course.findUnique({ where: { code: demo.code } })
    const course = existing ?? await prisma.course.create({
      data: {
        code: demo.code,
        title: demo.title,
        units: demo.units,
        description: demo.description,
        // General-education demo course stays unowned; the rest belong to CICI.
        collegeId: demo.code === 'DEMO-GE101' ? null : college.id
      }
    })
    coursesByCode.set(course.code, course)
    console.log(`[demo catalog] course ${course.code}: ${existing ? 'already present' : 'created'}`)
  }

  if (!demoProgram) {
    console.log('[demo catalog] BSIT already exists and is not the demo program - demo courses seeded, curriculum left untouched')
    console.log('[demo catalog] done - no student or enrollment rows were touched')
    return
  }

  for (const entry of DEMO_CURRICULUM) {
    const course = coursesByCode.get(entry.courseCode)
    if (!course) continue
    const existing = await prisma.programCurriculum.findUnique({
      where: {
        programId_courseId_yearLevel_term: {
          programId: program.id,
          courseId: course.id,
          yearLevel: entry.yearLevel,
          term: entry.term
        }
      }
    })
    if (existing) {
      console.log(`[demo catalog] curriculum ${entry.courseCode} y${entry.yearLevel} ${entry.term}: already present`)
      continue
    }
    await prisma.programCurriculum.create({
      data: {
        programId: program.id,
        courseId: course.id,
        yearLevel: entry.yearLevel,
        term: entry.term,
        required: entry.required
      }
    })
    console.log(`[demo catalog] curriculum ${entry.courseCode} y${entry.yearLevel} ${entry.term}: created`)
  }

  console.log('[demo catalog] done - no student or enrollment rows were touched')
}

main()
  .catch((err) => {
    console.error('[demo catalog] failed:', err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
