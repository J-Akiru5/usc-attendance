import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { defineApiHandler, notFound, respond } from '../../../utils/http'
import { STUDENT_360_SELECT } from '../../../utils/students'
import { resolveCurrentSemester } from '../../../utils/semesters'
import { clearanceState } from '../../../utils/payments'
import { auditContext, auditRead } from '../../../utils/audit'

/**
 * GET /api/enrollment/students/:id — the canonical Student 360.
 *
 * Everyone reads this one shape: identity, placement, status, current and past
 * enrollment, transferee credits, photo/QR state and the finance summary. Staff
 * read-only; the status/placement/transferee routes perform writes.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireEnrollmentRead(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw notFound('Student not found')

  const student = await prisma.user.findFirst({
    where: { id, role: 'student' },
    select: {
      ...STUDENT_360_SELECT,
      qrCredential: { select: { version: true, issuedAt: true, revokedAt: true } }
    }
  })
  if (!student) throw notFound('Student not found')

  const [semester, enrollments, fines, clearance] = await Promise.all([
    resolveCurrentSemester(prisma),
    prisma.enrollment.findMany({
      where: { userId: id },
      orderBy: { semester: { startsOn: 'desc' } },
      include: {
        semester: {
          select: {
            id: true, name: true, academicYear: true, term: true,
            startsOn: true, endsOn: true, isCurrent: true
          }
        },
        college: { select: { id: true, code: true, name: true } },
        program: { select: { id: true, code: true, name: true } },
        section: { select: { id: true, name: true, yearLevel: true } },
        lines: {
          orderBy: { createdAt: 'asc' },
          include: {
            offering: {
              select: {
                id: true,
                course: { select: { id: true, code: true, title: true, units: true } },
                section: { select: { id: true, name: true, yearLevel: true } },
                instructorName: true,
                status: true,
                meetings: { select: { dayOfWeek: true, startMinute: true, endMinute: true, room: true } }
              }
            }
          }
        }
      }
    }),
    prisma.fine.findMany({
      where: { userId: id },
      orderBy: { issuedAt: 'desc' },
      select: {
        id: true,
        kind: true,
        amountCentavos: true,
        status: true,
        sanctionType: true,
        issuedAt: true,
        event: { select: { id: true, title: true } }
      }
    }),
    prisma.clearance.findFirst({
      where: { userId: id },
      orderBy: { issuedAt: 'desc' },
      select: { id: true, code: true, issuedAt: true, coveredCentavos: true, revokedAt: true }
    })
  ])

  const current = semester
    ? enrollments.find(row => row.semesterId === semester.id) ?? null
    : enrollments[0] ?? null

  await auditRead(prisma, {
    actor,
    action: 'student_360_read',
    targetType: 'student',
    targetId: id,
    details: { enrollments: enrollments.length, fines: fines.length },
    ...auditContext(event)
  })

  return {
    student,
    currentSemester: semester
      ? { id: semester.id, name: semester.name, academicYear: semester.academicYear, term: semester.term }
      : null,
    enrollment: current,
    history: enrollments,
    finances: {
      fines,
      ...clearanceState(fines),
      clearance
    }
  }
})
