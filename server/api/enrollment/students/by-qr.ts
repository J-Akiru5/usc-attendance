import { getMethod, getQuery, setResponseHeader } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { badRequest, defineApiHandler, forbidden, HttpError, respond } from '../../../utils/http'
import { auditContext, auditRead, auditWrite } from '../../../utils/audit'
import { assertScanBudget } from '../../../utils/rate-limit'
import { hasCapability } from '../../../utils/rbac'
import { requireEventScope } from '../../../utils/delegation'
import { studentQrCredentialProblem, studentQrRefusal, studentQrSecret, verifyStudentQrToken } from '../../../utils/student-qr'
import { resolveCurrentSemester } from '../../../utils/semesters'
import { describeTerm } from '../../../utils/enrollment-domain'

/**
 * GET /api/enrollment/students/by-qr?token=…&eventId=…
 *
 * Step one of the ID-QR scanner. It verifies the signed token and the credential
 * version/revocation, then returns the minimum a door officer needs to compare
 * the person in front of them with the record: photo URL (an authenticated
 * route, never a public object URL), identity, placement, current enrollment
 * and a fines/clearance summary. Contact details are deliberately not returned
 * to the door.
 *
 * Staff hold `staff.access`. A temporary helper is allowed only with an active
 * `scan` grant for the `eventId` they are working, the same rule the check-in
 * endpoint enforces.
 *
 * A refused token never reaches the check-in endpoint: the scanner shows this
 * message instead.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const actor = await authenticate(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await assertScanBudget(event, actor, prisma)
  const query = getQuery(event)
  const token = typeof query.token === 'string' ? query.token.trim() : ''
  const eventId = typeof query.eventId === 'string' ? query.eventId.trim() : ''

  if (!token) throw badRequest('token is required')
  if (token.length > 1024) throw badRequest('That QR code is not a student ID')

  // Authorize the caller before revealing anything about a token: a valid and
  // an invalid code must look the same to an account without door access.
  let viaDelegation = false
  if (!hasCapability(actor.capabilities, 'staff.access')) {
    if (!eventId) {
      throw forbidden('Access denied. QR profile lookup needs staff access or an active event delegation.')
    }
    const scope = await requireEventScope(prisma, actor, eventId, 'scan')
    viaDelegation = scope.viaDelegation
  }

  const auditRefusal = async (code: string, studentId: string | null = null): Promise<void> => {
    await auditWrite(prisma, {
      actor,
      action: 'student_qr_profile_refused',
      targetType: 'student',
      targetId: studentId,
      details: { code, surface: 'id_qr_scan', viaDelegation, eventId: eventId || null },
      ...auditContext(event)
    })
  }

  const secret = studentQrSecret()
  if (!secret) {
    console.error('[student-qr] STUDENT_QR_SECRET and QR_SECRET are both unset — refusing profile lookup')
    throw new HttpError(503, 'Student QR verification is not configured on this server.')
  }

  // Signature first: nothing is looked up for a token we did not issue.
  const verified = verifyStudentQrToken(token, secret)
  if (!verified.ok) {
    await auditRefusal(verified.code)
    return respond(event, verified.code === 'malformed' ? 400 : 403, {
      error: verified.message,
      code: verified.code,
      refusal: true
    })
  }

  const student = await prisma.user.findUnique({
    where: { id: verified.payload.u },
    select: {
      id: true,
      name: true,
      role: true,
      active: true,
      studentProfile: {
        select: {
          studentNo: true,
          status: true,
          studentType: true,
          yearLevel: true,
          photoId: true,
          college: { select: { code: true, name: true } },
          programRef: { select: { code: true, name: true } },
          section: { select: { name: true } }
        }
      },
      qrCredential: { select: { version: true, issuedAt: true, revokedAt: true } }
    }
  })

  if (!student || student.role !== 'student' || !student.studentProfile) {
    await auditRefusal('unknown_credential')
    return respond(event, 403, {
      error: studentQrRefusal('unknown_credential').message,
      code: 'unknown_credential',
      refusal: true
    })
  }

  const credentialProblem = studentQrCredentialProblem(verified.payload, student.qrCredential, student.id)
  if (credentialProblem) {
    await auditRefusal(credentialProblem.code, student.id)
    return respond(event, 403, { error: credentialProblem.message, code: credentialProblem.code, refusal: true })
  }

  const semester = await resolveCurrentSemester(prisma)
  const [enrollment, unpaid, clearance] = await Promise.all([
    semester
      ? prisma.enrollment.findUnique({
          where: { userId_semesterId: { userId: student.id, semesterId: semester.id } },
          select: {
            id: true,
            status: true,
            totalUnits: true,
            isIrregular: true,
            lines: {
              where: { status: { in: ['enrolled', 'waitlisted'] } },
              orderBy: { createdAt: 'asc' },
              select: {
                status: true,
                units: true,
                offering: {
                  select: {
                    course: { select: { code: true, title: true } },
                    section: { select: { name: true } }
                  }
                }
              }
            }
          }
        })
      : Promise.resolve(null),
    prisma.fine.findMany({
      where: { userId: student.id, status: 'unpaid' },
      orderBy: { issuedAt: 'asc' },
      take: 200,
      select: { amountCentavos: true, kind: true, sanctionType: true }
    }),
    prisma.clearance.findFirst({
      where: { userId: student.id, revokedAt: null },
      orderBy: { issuedAt: 'desc' },
      select: { code: true, issuedAt: true, coveredCentavos: true }
    })
  ])

  const outstandingCentavos = unpaid.reduce((total, fine) => total + fine.amountCentavos, 0)
  const warnings: string[] = []
  if (!student.active) warnings.push('This student account is deactivated.')
  if (student.studentProfile.status !== 'active') {
    warnings.push(`This student is marked ${student.studentProfile.status}.`)
  }
  if (!student.studentProfile.photoId) {
    warnings.push('No approved photo on file — verify the printed student number and ID before confirming.')
  }
  if (!semester) warnings.push('No current semester is configured.')
  else if (!enrollment) warnings.push('No enrollment record for the current semester.')

  const payload = {
    student: {
      id: student.id,
      name: student.name,
      studentNo: student.studentProfile.studentNo,
      status: student.studentProfile.status,
      studentType: student.studentProfile.studentType,
      yearLevel: student.studentProfile.yearLevel,
      college: student.studentProfile.college,
      program: student.studentProfile.programRef,
      section: student.studentProfile.section?.name ?? null,
      photoUrl: student.studentProfile.photoId
        ? `/api/enrollment/students/${student.id}/photo`
        : null,
      hasPhoto: !!student.studentProfile.photoId
    },
    qr: {
      version: verified.payload.v,
      issuedAt: student.qrCredential?.issuedAt.toISOString() ?? new Date(verified.payload.i * 1000).toISOString(),
      status: 'active' as const
    },
    enrollment: enrollment
      ? {
          id: enrollment.id,
          semesterId: semester?.id ?? null,
          semesterName: semester ? describeTerm(semester) : null,
          status: enrollment.status,
          totalUnits: enrollment.totalUnits,
          isIrregular: enrollment.isIrregular,
          lines: enrollment.lines.map(line => ({
            status: line.status,
            units: line.units,
            course: line.offering.course,
            section: line.offering.section?.name ?? null
          }))
        }
      : null,
    fines: {
      outstandingCentavos,
      outstandingPesos: (outstandingCentavos / 100).toFixed(2),
      count: unpaid.length,
      cleared: unpaid.length === 0,
      clearance: clearance
        ? {
            code: clearance.code,
            issuedAt: clearance.issuedAt.toISOString(),
            coveredCentavos: clearance.coveredCentavos
          }
        : null
    },
    eligible: student.active && student.studentProfile.status === 'active',
    warnings
  }

  await auditRead(prisma, {
    actor,
    action: 'student_qr_profile_viewed',
    targetType: 'student',
    targetId: student.id,
    details: {
      surface: 'id_qr_scan',
      viaDelegation,
      eligible: payload.eligible,
      hasPhoto: payload.student.hasPhoto,
      hasEnrollment: !!payload.enrollment
    },
    ...auditContext(event)
  })

  return payload
})
