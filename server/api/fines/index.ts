import { getMethod, getQuery } from 'h3'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../utils/prisma'
import { authenticate, requireStaff } from '../../utils/auth'
import { badRequest, defineApiHandler, respond } from '../../utils/http'
import { requireEventScope } from '../../utils/delegation'
import { formatPeso, parseFineStatus, totalCentavos } from '../../utils/fines'
import { buildStudentWhere } from '../../utils/students'

/**
 * GET /api/fines?eventId=&status=&userId=&studentStatus=&collegeId=&programId=
 *              &yearLevel=&sectionId=&q=
 *
 * The council's view of what is owed (plan §8.5): staff see everything, a
 * `view_roster` delegate sees one event's. Student filters read the canonical
 * record (`buildStudentWhere`) so there is no second student list, and a
 * graduate/transferee's historical fines stay readable.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  const query = getQuery(event)
  const eventId = typeof query.eventId === 'string' ? query.eventId : ''
  const status = parseFineStatus(query.status)
  const userId = typeof query.userId === 'string' ? query.userId : ''
  const q = typeof query.q === 'string' ? query.q.trim() : ''

  if (eventId) {
    await requireEventScope(prisma, user, eventId, 'view_roster')
  } else {
    requireStaff(user)
  }

  const studentStatus = typeof query.studentStatus === 'string' ? query.studentStatus.trim() : ''
  const collegeId = typeof query.collegeId === 'string' ? query.collegeId.trim() : ''
  const programId = typeof query.programId === 'string' ? query.programId.trim() : ''
  const sectionId = typeof query.sectionId === 'string' ? query.sectionId.trim() : ''
  const rawYearLevel = query.yearLevel
  let yearLevel: number | null = null
  if (rawYearLevel !== undefined && rawYearLevel !== null && rawYearLevel !== '') {
    yearLevel = Number(rawYearLevel)
    if (!Number.isInteger(yearLevel) || yearLevel < 1 || yearLevel > 6) {
      throw badRequest('yearLevel must be a whole number between 1 and 6')
    }
  }

  const hasStudentFilter = Boolean(studentStatus || collegeId || programId || yearLevel !== null || sectionId || q)
  const studentWhere = hasStudentFilter
    ? buildStudentWhere({ status: studentStatus, collegeId, programId, yearLevel, sectionId, q }) as unknown as Prisma.UserWhereInput
    : null

  const fines = await prisma.fine.findMany({
    where: {
      ...(eventId ? { eventId } : {}),
      ...(status ? { status } : {}),
      ...(userId ? { userId } : {}),
      ...(studentWhere ? { user: studentWhere } : {})
    },
    orderBy: [{ issuedAt: 'desc' }],
    take: 500,
    include: {
      user: {
        select: {
          id: true,
          name: true,
          studentProfile: {
            select: {
              studentNo: true,
              status: true,
              studentType: true,
              yearLevel: true,
              college: { select: { id: true, code: true, name: true } },
              programRef: { select: { id: true, code: true, name: true } },
              section: { select: { id: true, name: true } }
            }
          }
        }
      },
      event: { select: { id: true, title: true, date: true } }
    }
  })

  return {
    fines,
    filters: {
      status,
      studentStatus: studentStatus || null,
      collegeId: collegeId || null,
      programId: programId || null,
      yearLevel,
      sectionId: sectionId || null,
      q: q || null
    },
    summary: {
      count: fines.length,
      unpaid: fines.filter(f => f.status === 'unpaid').length,
      unpaidCentavos: totalCentavos(fines),
      unpaidPesos: formatPeso(totalCentavos(fines)),
      paidCentavos: totalCentavos(fines, false) - totalCentavos(fines),
      waived: fines.filter(f => f.status === 'waived').length
    }
  }
})
