import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { defineApiHandler, HttpError, notFound, respond } from '../../../../../utils/http'
import { auditContext, auditWrite } from '../../../../../utils/audit'
import { requireCapability } from '../../../../../utils/rbac'
import { issueStudentQrToken, studentQrSecret } from '../../../../../utils/student-qr'

/**
 * POST /api/enrollment/students/:id/qr/regenerate
 *
 * Increments the credential version, which invalidates every printed copy at
 * once, and clears a previous revocation. Manager-only and audited: this is the
 * "I lost my ID / someone photographed my QR" control.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })

  const actor = await authenticate(event)
  requireCapability(actor, 'settings.manage')

  const id = getRouterParam(event, 'id') ?? ''
  const student = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      role: true,
      qrCredential: { select: { id: true, version: true, issuedAt: true, issuedBy: true, revokedAt: true } }
    }
  })
  if (!student || student.role !== 'student') throw notFound('Student not found')
  if (!student.qrCredential) throw notFound('This student has no QR credential yet — issue one first')

  const secret = studentQrSecret()
  if (!secret) throw new HttpError(503, 'Student QR signing is not configured on this server.')

  const previousVersion = student.qrCredential.version
  const now = new Date()
  const credential = await prisma.$transaction(async (tx) => {
    const updated = await tx.studentQrCredential.update({
      where: { userId: id },
      data: {
        version: { increment: 1 },
        issuedAt: now,
        issuedBy: actor.id,
        revokedAt: null
      },
      select: { id: true, version: true, issuedAt: true, issuedBy: true, revokedAt: true }
    })
    await auditWrite(tx, {
      actor,
      action: 'student_qr_regenerated',
      targetType: 'student',
      targetId: id,
      details: { previousVersion, version: updated.version, wasRevoked: student.qrCredential?.revokedAt != null },
      ...auditContext(event)
    })
    return updated
  })

  return {
    student: { id: student.id, name: student.name },
    token: issueStudentQrToken(
      { userId: id, version: credential.version, issuedAt: credential.issuedAt },
      secret
    ),
    version: credential.version,
    issuedAt: credential.issuedAt.toISOString(),
    revokedAt: null,
    status: 'active' as const,
    previousVersion
  }
})
