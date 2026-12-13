import { getMethod, getRouterParam, setResponseHeader } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate, type AuthUser } from '../../../../utils/auth'
import { defineApiHandler, HttpError, notFound, respond } from '../../../../utils/http'
import { auditContext, auditRead, auditWrite } from '../../../../utils/audit'
import { requireCapability } from '../../../../utils/rbac'
import { issueStudentQrToken, studentQrSecret } from '../../../../utils/student-qr'

/**
 * GET  /api/enrollment/students/:id/qr — current printed token + version
 * POST /api/enrollment/students/:id/qr — issue the credential if it is missing
 *
 * Managers use this from Student 360; the student may read their own QR (the
 * token is their own identity credential, and the printed sheet carries it
 * anyway). A revoked credential never returns a usable token: regenerate it.
 */

function requireQrReader(user: AuthUser, studentId: string): void {
  if (user.id === studentId) return
  requireCapability(user, 'settings.manage')
}

function requireQrManager(user: AuthUser): void {
  requireCapability(user, 'settings.manage')
}

async function loadStudent(studentId: string) {
  const student = await prisma.user.findUnique({
    where: { id: studentId },
    select: {
      id: true,
      name: true,
      role: true,
      qrCredential: { select: { id: true, version: true, issuedAt: true, issuedBy: true, revokedAt: true } }
    }
  })
  if (!student || student.role !== 'student') throw notFound('Student not found')
  return student
}

function tokenFor(studentId: string, credential: { version: number, issuedAt: Date, revokedAt: Date | null }): string | null {
  if (credential.revokedAt) return null
  return issueStudentQrToken(
    { userId: studentId, version: credential.version, issuedAt: credential.issuedAt },
    studentQrSecret()
  )
}

function serialize(
  student: { id: string, name: string },
  credential: { version: number, issuedAt: Date, issuedBy: string | null, revokedAt: Date | null }
) {
  return {
    student: { id: student.id, name: student.name },
    token: tokenFor(student.id, credential),
    version: credential.version,
    issuedAt: credential.issuedAt.toISOString(),
    issuedBy: credential.issuedBy,
    revokedAt: credential.revokedAt?.toISOString() ?? null,
    status: credential.revokedAt ? 'revoked' as const : 'active' as const
  }
}

type CredentialRow = { id: string, version: number, issuedAt: Date, issuedBy: string | null, revokedAt: Date | null }

/** Create version 1, or read the row a concurrent request won the race with. */
async function createCredential(studentId: string, actorId: string): Promise<{ credential: CredentialRow, created: boolean }> {
  const select = { id: true, version: true, issuedAt: true, issuedBy: true, revokedAt: true }
  try {
    const credential = await prisma.studentQrCredential.create({
      data: { userId: studentId, version: 1, issuedAt: new Date(), issuedBy: actorId },
      select
    })
    return { credential, created: true }
  } catch {
    // Another request created it first — read the winner instead of failing.
    const raced = await prisma.studentQrCredential.findUnique({ where: { userId: studentId }, select })
    if (!raced) throw new Error('Could not create the student QR credential')
    return { credential: raced, created: false }
  }
}

export default defineApiHandler(async (event) => {
  const method = getMethod(event)
  const actor = await authenticate(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const id = getRouterParam(event, 'id') ?? ''

  if (method !== 'GET' && method !== 'POST') {
    return respond(event, 405, { error: 'Method not allowed' })
  }
  if (!studentQrSecret()) {
    throw new HttpError(503, 'Student QR signing is not configured on this server.')
  }

  if (method === 'GET') {
    requireQrReader(actor, id)
    const student = await loadStudent(id)
    if (!student.qrCredential) {
      return respond(event, 404, { error: 'This student has no QR credential yet', code: 'no_credential' })
    }

    await auditRead(prisma, {
      actor,
      action: 'student_qr_viewed',
      targetType: 'student',
      targetId: id,
      details: { surface: 'student_qr', self: actor.id === id },
      ...auditContext(event)
    })

    return serialize(student, student.qrCredential)
  }

  if (method === 'POST') {
    requireQrManager(actor)
    const student = await loadStudent(id)

    // Issuing is idempotent: the first call creates version 1, the next returns
    // the same credential. Changing a printed QR is regenerate, not issue.
    const issue = student.qrCredential
      ? { credential: student.qrCredential, created: false }
      : await createCredential(id, actor.id)

    if (issue.created) {
      await auditWrite(prisma, {
        actor,
        action: 'student_qr_issued',
        targetType: 'student',
        targetId: id,
        details: { version: issue.credential.version },
        ...auditContext(event)
      })
      return respond(event, 201, serialize(student, issue.credential))
    }

    await auditWrite(prisma, {
      actor,
      action: 'student_qr_existing_returned',
      targetType: 'student',
      targetId: id,
      details: { version: issue.credential.version, surface: 'issue_idempotent' },
      ...auditContext(event)
    })
    return serialize(student, issue.credential)
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
