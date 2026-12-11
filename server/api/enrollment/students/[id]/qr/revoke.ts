import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { defineApiHandler, notFound, respond } from '../../../../../utils/http'
import { auditContext, auditWrite } from '../../../../../utils/audit'
import { requireCapability } from '../../../../../utils/rbac'

/**
 * POST /api/enrollment/students/:id/qr/revoke
 *
 * Makes every printed copy of this student's QR unusable without issuing a new
 * version. Regenerate clears the revocation; revoke is the stop control for a
 * lost or shared card. Manager-only and audited.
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
      qrCredential: { select: { id: true, version: true, revokedAt: true } }
    }
  })
  if (!student || student.role !== 'student') throw notFound('Student not found')
  if (!student.qrCredential) throw notFound('This student has no QR credential yet')

  if (student.qrCredential.revokedAt) {
    return {
      student: { id: student.id, name: student.name },
      version: student.qrCredential.version,
      revokedAt: student.qrCredential.revokedAt.toISOString(),
      status: 'revoked' as const,
      alreadyRevoked: true
    }
  }

  const now = new Date()
  const credential = await prisma.$transaction(async (tx) => {
    const updated = await tx.studentQrCredential.update({
      where: { userId: id },
      data: { revokedAt: now },
      select: { version: true, revokedAt: true }
    })
    await auditWrite(tx, {
      actor,
      action: 'student_qr_revoked',
      targetType: 'student',
      targetId: id,
      details: { version: updated.version },
      ...auditContext(event)
    })
    return updated
  })

  return {
    student: { id: student.id, name: student.name },
    version: credential.version,
    revokedAt: credential.revokedAt?.toISOString() ?? now.toISOString(),
    status: 'revoked' as const,
    alreadyRevoked: false
  }
})
