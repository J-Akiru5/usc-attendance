import { getMethod, getQuery } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { defineApiHandler, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { orderBy as orderByFor, pageOf, parseTableQuery, skipTake } from '../../../utils/pagination'
import { parseEnrollmentYearLevel, parseOfferingStatus } from '../../../utils/enrollment-domain'
import {
  parseOfferingInput,
  resolveOfferingPlacement,
  type OfferingReferences
} from '../../../utils/offerings'
import { auditContext, auditWrite } from '../../../utils/audit'

const meetingSelect = {
  id: true,
  dayOfWeek: true,
  startMinute: true,
  endMinute: true,
  room: true
} as const

export const OFFERING_INCLUDE = {
  semester: { select: { id: true, name: true, academicYear: true, term: true, status: true, isCurrent: true } },
  course: { select: { id: true, code: true, title: true, units: true, collegeId: true, archived: true } },
  section: { select: { id: true, name: true, yearLevel: true, programId: true } },
  program: { select: { id: true, code: true, name: true } },
  college: { select: { id: true, code: true, name: true } },
  meetings: {
    orderBy: [{ dayOfWeek: 'asc' as const }, { startMinute: 'asc' as const }],
    select: meetingSelect
  }
}

function strParam(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Loads the rows an offering points at, including the section's program. */
export async function loadOfferingReferences(input: {
  semesterId: string
  courseId: string
  sectionId: string | null
  programId: string | null
  collegeId: string | null
}): Promise<OfferingReferences> {
  const section = input.sectionId
    ? await prisma.section.findUnique({
        where: { id: input.sectionId },
        select: { id: true, programId: true, yearLevel: true, archived: true }
      })
    : null
  const programId = input.programId ?? section?.programId ?? null
  const [semester, course, program] = await Promise.all([
    prisma.semester.findUnique({ where: { id: input.semesterId }, select: { id: true, status: true } }),
    prisma.course.findUnique({
      where: { id: input.courseId },
      select: { id: true, archived: true, collegeId: true }
    }),
    programId
      ? prisma.program.findUnique({
          where: { id: programId },
          select: { id: true, collegeId: true, yearLevels: true, archived: true }
        })
      : Promise.resolve(null)
  ])
  const collegeId = input.collegeId ?? program?.collegeId ?? null
  const college = collegeId
    ? await prisma.college.findUnique({ where: { id: collegeId }, select: { id: true, archived: true } })
    : null

  return {
    semesterId: input.semesterId,
    courseId: input.courseId,
    sectionId: input.sectionId,
    programId,
    collegeId,
    semester,
    course,
    section,
    program,
    college
  }
}

// ---------------------------------------------------------------------------
// /api/enrollment/offerings — the classes actually offered in a semester.
//   GET  ?semesterId=&courseId=&sectionId=&programId=&yearLevel=&status=&archived=&q=
//   POST { semesterId, courseId, sectionId?, programId?, collegeId?, yearLevel?,
//          instructorName?, capacity?, status?, notes? }
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const query = getQuery(event)
    const table = parseTableQuery(
      { pageSize: '50', ...query },
      { allowedSort: ['createdAt', 'yearLevel', 'status'], defaultSort: 'createdAt', defaultDir: 'desc' }
    )

    const where: Prisma.CourseOfferingWhereInput = {}
    const semesterId = strParam(query.semesterId)
    const courseId = strParam(query.courseId)
    const sectionId = strParam(query.sectionId)
    const programId = strParam(query.programId)
    if (semesterId) where.semesterId = semesterId
    if (courseId) where.courseId = courseId
    if (sectionId) where.sectionId = sectionId
    if (programId) where.programId = programId

    const yearLevel = strParam(query.yearLevel)
    if (yearLevel) where.yearLevel = parseEnrollmentYearLevel(yearLevel)

    const status = strParam(query.status)
    if (status) where.status = parseOfferingStatus(status)

    const archived = strParam(query.archived).toLowerCase()
    if (archived === 'true') where.archived = true
    else if (archived !== 'all') where.archived = false

    if (table.q) {
      where.course = {
        OR: [
          { code: { contains: table.q, mode: 'insensitive' } },
          { title: { contains: table.q, mode: 'insensitive' } }
        ]
      }
    }

    const { skip, take } = skipTake(table)
    const [total, rows] = await Promise.all([
      prisma.courseOffering.count({ where }),
      prisma.courseOffering.findMany({
        where,
        orderBy: orderByFor(table, { createdAt: 'desc' }),
        skip,
        take,
        include: OFFERING_INCLUDE
      })
    ])

    const counts = rows.length > 0
      ? await prisma.enrollmentCourse.groupBy({
          by: ['offeringId'],
          where: { offeringId: { in: rows.map(row => row.id) }, status: 'enrolled' },
          _count: { _all: true }
        })
      : []
    const enrolledByOffering = new Map(counts.map(row => [row.offeringId, row._count._all]))

    const withCounts = rows.map((row) => {
      const enrolled = enrolledByOffering.get(row.id) ?? 0
      return {
        ...row,
        enrolledCount: enrolled,
        seatsAvailable: row.capacity === null ? null : Math.max(0, row.capacity - enrolled),
        full: row.capacity !== null && enrolled >= row.capacity
      }
    })
    return pageOf(withCounts, total, table)
  }

  if (method !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  requireSettingsManager(user)

  const body = await readJsonBody(event) ?? {}
  const input = parseOfferingInput(body)
  const refs = await loadOfferingReferences(input)
  const placement = resolveOfferingPlacement(input, refs)

  const created = await prisma.courseOffering.create({
    data: {
      semesterId: input.semesterId,
      courseId: input.courseId,
      sectionId: placement.sectionId,
      programId: placement.programId,
      collegeId: placement.collegeId,
      yearLevel: placement.yearLevel,
      instructorName: input.instructorName,
      capacity: input.capacity,
      status: input.status,
      notes: input.notes,
      archived: input.archived
    },
    include: OFFERING_INCLUDE
  })

  await auditWrite(prisma, {
    actor: user,
    action: 'offering_created',
    targetType: 'offering',
    targetId: created.id,
    details: {
      semesterId: created.semesterId,
      courseId: created.courseId,
      sectionId: created.sectionId,
      programId: created.programId,
      yearLevel: created.yearLevel,
      capacity: created.capacity,
      status: created.status
    },
    ...auditContext(event)
  })
  return respond(event, 201, created)
})
