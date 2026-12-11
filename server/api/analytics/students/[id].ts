import { getMethod, getQuery, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate, requireStaff } from '../../../utils/auth'
import { defineApiHandler, notFound, respond } from '../../../utils/http'
import { attendedIds, methodMix, rate, signatureRate } from '../../../utils/analytics'
import { attendanceRows, eventsInWindow, resolveSemester } from '../../../utils/analytics-data'
import { auditContext, auditRead } from '../../../utils/audit'
import { clearanceState, formatPeso, totalCentavos } from '../../../utils/fines'
import { currentSemesterId, mergeStudentPlacement } from '../../../utils/audience'

/**
 * GET /api/analytics/students/:id?semesterId= — **Student 360** (plan §8.3):
 * one student's attendance history, canonical placement, current enrollment and
 * standing. Staff may look anyone up; a student may look at themselves.
 *
 * The placement and enrollment context come from the same resolver the event
 * audiences use, so a graduate's historical record stays readable while their
 * live membership is still excluded from new audiences.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  const studentId = getRouterParam(event, 'id') ?? ''

  if (user.id !== studentId) requireStaff(user)

  const currentSemester = await currentSemesterId(prisma)
  const [student, enrollment] = await Promise.all([
    prisma.user.findUnique({
      where: { id: studentId },
      select: {
        id: true,
        name: true,
        email: true,
        active: true,
        role: true,
        studentProfile: {
          select: {
            studentNo: true,
            status: true,
            statusChangedAt: true,
            statusNote: true,
            graduatedAt: true,
            graduationYear: true,
            studentType: true,
            yearLevel: true,
            contactNumber: true,
            college: { select: { id: true, code: true, name: true } },
            programRef: { select: { id: true, code: true, name: true } },
            section: { select: { id: true, name: true } }
          }
        }
      }
    }),
    currentSemester
      ? prisma.enrollment.findFirst({
          where: { userId: studentId, semesterId: currentSemester },
          select: {
            id: true,
            semesterId: true,
            status: true,
            totalUnits: true,
            isIrregular: true,
            collegeId: true,
            programId: true,
            yearLevel: true,
            sectionId: true,
            lines: {
              select: {
                id: true,
                status: true,
                units: true,
                offering: {
                  select: {
                    id: true,
                    course: { select: { id: true, code: true, title: true } }
                  }
                }
              }
            }
          }
        })
      : null
  ])
  if (!student) throw notFound('Student not found')

  const query = getQuery(event)
  const window = await resolveSemester(prisma, typeof query.semesterId === 'string' ? query.semesterId : undefined)
  const events = await eventsInWindow(prisma, window)
  const eventById = new Map(events.map(row => [row.id, row]))

  const allRows = await attendanceRows(prisma, events.map(row => row.id))
  const rows = allRows.filter(row => row.userId === studentId)

  const history = rows
    .map(row => ({
      eventId: row.eventId,
      title: row.eventId ? (eventById.get(row.eventId)?.title ?? 'Event') : 'Duty',
      date: row.eventId ? (eventById.get(row.eventId)?.date ?? null) : null,
      method: row.method,
      at: row.createdAt,
      signed: row.hasSignature === true
    }))
    .sort((a, b) => b.at.getTime() - a.at.getTime())

  // Fines and clearance (plan §8.5): part of Student 360 by design.
  const fines = await prisma.fine.findMany({
    where: { userId: studentId },
    orderBy: { issuedAt: 'desc' },
    include: { event: { select: { id: true, title: true, date: true } } }
  })
  const unpaid = totalCentavos(fines)
  // D-01: cleared means nothing outstanding, service sanctions included.
  const clearanceStanding = clearanceState(fines)

  const [payments, clearance] = await Promise.all([
    prisma.payment.findMany({
      where: { userId: studentId },
      orderBy: { receivedAt: 'desc' },
      take: 20,
      select: { id: true, amountCentavos: true, method: true, reference: true, receivedAt: true, fine: { select: { id: true, kind: true, event: { select: { title: true } } } } }
    }),
    prisma.clearance.findFirst({
      where: { userId: studentId },
      orderBy: { issuedAt: 'desc' },
      select: { id: true, code: true, issuedAt: true, coveredCentavos: true, revokedAt: true }
    })
  ])

  const profile = student.studentProfile
  const profilePlacement = profile
    ? {
        collegeId: profile.college?.id ?? null,
        programId: profile.programRef?.id ?? null,
        yearLevel: profile.yearLevel,
        sectionId: profile.section?.id ?? null
      }
    : { collegeId: null, programId: null, yearLevel: null, sectionId: null }
  const placement = mergeStudentPlacement(
    student.id,
    profilePlacement,
    enrollment
      ? {
          collegeId: enrollment.collegeId,
          programId: enrollment.programId,
          yearLevel: enrollment.yearLevel,
          sectionId: enrollment.sectionId,
          isIrregular: enrollment.isIrregular,
          lines: enrollment.lines
            .filter(line => line.status === 'enrolled')
            .map(line => ({
              offeringId: line.offering.id,
              offering: { courseId: line.offering.course.id }
            }))
        }
      : null,
    currentSemester
  )

  // BC-10: who read this student's full record, and when. Metadata only — the
  // row names the surface and the semester, never the profile it returned.
  await auditRead(prisma, {
    actor: user,
    action: 'student_record_viewed',
    targetType: 'student',
    targetId: studentId,
    details: { surface: 'student360', semesterId: window.id ?? null },
    ...auditContext(event)
  })

  return {
    student: {
      id: student.id,
      name: student.name,
      email: student.email,
      active: student.active,
      role: student.role,
      studentNo: profile?.studentNo ?? null,
      status: profile?.status ?? null,
      statusChangedAt: profile?.statusChangedAt ?? null,
      statusNote: profile?.statusNote ?? null,
      graduatedAt: profile?.graduatedAt ?? null,
      graduationYear: profile?.graduationYear ?? null,
      studentType: profile?.studentType ?? null,
      yearLevel: profile?.yearLevel ?? null,
      contactNumber: profile?.contactNumber ?? null,
      college: profile?.college ?? null,
      program: profile?.programRef ?? null,
      section: profile?.section?.name ?? null
    },
    placement: {
      semesterId: placement.semesterId,
      collegeId: placement.collegeId,
      programId: placement.programId,
      yearLevel: placement.yearLevel,
      sectionId: placement.sectionId,
      courseIds: placement.courseIds,
      offeringIds: placement.offeringIds
    },
    enrollment: enrollment
      ? {
          id: enrollment.id,
          semesterId: enrollment.semesterId,
          status: enrollment.status,
          totalUnits: enrollment.totalUnits,
          isIrregular: enrollment.isIrregular,
          lines: enrollment.lines.map(line => ({
            id: line.id,
            status: line.status,
            units: line.units,
            offeringId: line.offering.id,
            course: line.offering.course
          }))
        }
      : null,
    semester: window.id ? { id: window.id, name: window.name } : null,
    summary: {
      events: events.length,
      attended: attendedIds(rows).size,
      rate: rate(attendedIds(rows).size, events.length),
      signatures: {
        signed: rows.filter(row => row.hasSignature).length,
        rate: signatureRate(rows)
      },
      methods: methodMix(rows),
      firstAt: history.length > 0 ? history[history.length - 1]!.at : null,
      lastAt: history.length > 0 ? history[0]!.at : null
    },
    finances: {
      fines,
      unpaidCentavos: unpaid,
      unpaidPesos: formatPeso(unpaid),
      cleared: clearanceStanding.cleared,
      outstanding: clearanceStanding.outstanding,
      payments,
      clearance
    },
    history
  }
})
