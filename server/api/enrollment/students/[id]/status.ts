import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { parseStudentStatus, parseStudentType } from '../../../../utils/enrollment-domain'
import { auditContext, auditWrite } from '../../../../utils/audit'

// ---------------------------------------------------------------------------
// PATCH /api/enrollment/students/:id/status
//   { status, reason?, graduationYear?, studentType? }
//   Managers only. Graduating sets alumni fields; other statuses clear them.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'PATCH') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  requireSettingsManager(actor)

  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Student id is required')

  const existing = await prisma.user.findFirst({
    where: { id, role: 'student' },
    include: { studentProfile: true }
  })
  if (!existing?.studentProfile) throw notFound('Student not found')

  const body = await readJsonBody(event) ?? {}
  const status = parseStudentStatus(body.status)
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (reason.length > 300) throw badRequest('The reason must be up to 300 characters')

  const now = new Date()
  let graduatedAt: Date | null = null
  if (status === 'graduated') {
    if (body.graduatedAt === undefined || body.graduatedAt === null || body.graduatedAt === '') {
      graduatedAt = now
    } else {
      graduatedAt = new Date(String(body.graduatedAt))
      if (Number.isNaN(graduatedAt.getTime())) throw badRequest('Graduation date must be a valid date')
    }
  }

  const data: {
    status: string
    statusChangedAt: Date
    statusNote: string | null
    graduatedAt: Date | null
    graduationYear: string | null
    studentType?: string
  } = {
    status,
    statusChangedAt: now,
    statusNote: reason || null,
    graduatedAt,
    graduationYear: status === 'graduated'
      ? (typeof body.graduationYear === 'string' && body.graduationYear.trim()
          ? body.graduationYear.trim().slice(0, 12)
          : existing.studentProfile.graduationYear)
      : null
  }
  if (body.studentType !== undefined) data.studentType = parseStudentType(body.studentType)

  const updated = await prisma.studentProfile.update({
    where: { userId: id },
    data
  })

  await auditWrite(prisma, {
    actor,
    action: 'student_status_changed',
    targetType: 'student',
    targetId: id,
    userId: id,
    details: { from: existing.studentProfile.status, to: status, reason: reason || null },
    ...auditContext(event)
  })

  return updated
})
