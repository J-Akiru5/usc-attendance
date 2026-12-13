import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../utils/prisma'
import { authenticate } from '../../../../utils/auth'
import { requireEnrollmentRead } from '../../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../utils/http'
import { requireSettingsManager } from '../../../../utils/retention'
import { auditContext, auditWrite } from '../../../../utils/audit'

function dateOrNull(raw: unknown): Date | null {
  if (raw === undefined || raw === null || raw === '') return null
  const date = new Date(String(raw))
  if (Number.isNaN(date.getTime())) throw badRequest('Transfer date must be a valid date')
  return date
}

// ---------------------------------------------------------------------------
// GET/POST/PATCH /api/enrollment/students/:id/transferee
//   One current transferee record per student. Creating it marks the student as
//   a transferee; the record holds the previous school and transfer date.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Student id is required')

  const method = getMethod(event)
  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const record = await prisma.transfereeRecord.findUnique({
      where: { userId: id },
      include: { credits: { orderBy: { createdAt: 'desc' } } }
    })
    return { record }
  }

  if (method !== 'POST' && method !== 'PATCH') {
    return respond(event, 405, { error: 'Method not allowed' })
  }

  requireSettingsManager(actor)
  const student = await prisma.user.findFirst({ where: { id, role: 'student' }, select: { id: true } })
  if (!student) throw notFound('Student not found')

  const body = await readJsonBody(event) ?? {}
  const previousSchool = typeof body.previousSchool === 'string' ? body.previousSchool.trim() : ''
  if (previousSchool.length < 2 || previousSchool.length > 120) {
    throw badRequest('Previous school must be 2 to 120 characters')
  }
  const previousProgram = typeof body.previousProgram === 'string'
    ? body.previousProgram.trim().slice(0, 80) || null
    : null
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null
  const transferDate = dateOrNull(body.transferDate)

  const record = await prisma.$transaction(async (tx) => {
    const saved = await tx.transfereeRecord.upsert({
      where: { userId: id },
      create: { userId: id, previousSchool, previousProgram, transferDate, notes },
      update: { previousSchool, previousProgram, transferDate, notes }
    })
    await tx.studentProfile.update({ where: { userId: id }, data: { studentType: 'transferee' } })
    return saved
  })

  await auditWrite(prisma, {
    actor,
    action: 'student_transferee_saved',
    targetType: 'student',
    targetId: id,
    userId: id,
    details: { previousSchool, transferDate: transferDate?.toISOString() ?? null },
    ...auditContext(event)
  })

  return respond(event, method === 'POST' ? 201 : 200, record)
})
