import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import {
  assertNoOverlap,
  parseSemesterConfig,
  semesterReferenceCounts,
  semesterSummary,
  type SemesterConfig
} from '../../../utils/semesters'
import { auditContext, auditWrite } from '../../../utils/audit'

function configOf(row: {
  name: string
  startsOn: Date
  endsOn: Date
  academicYear: string | null
  term: string | null
  enrollmentOpensAt: Date | null
  enrollmentClosesAt: Date | null
  addDropDeadline: Date | null
  maxUnits: number
  status: string
}): SemesterConfig {
  return {
    name: row.name,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    academicYear: row.academicYear,
    term: row.term as SemesterConfig['term'],
    enrollmentOpensAt: row.enrollmentOpensAt,
    enrollmentClosesAt: row.enrollmentClosesAt,
    addDropDeadline: row.addDropDeadline,
    maxUnits: row.maxUnits,
    status: row.status as SemesterConfig['status']
  }
}

// ---------------------------------------------------------------------------
// GET/PATCH/DELETE /api/enrollment/semesters/:id
//   GET    — detail + summary (staff)
//   PATCH  — edit configuration (settings managers)
//   DELETE — hard delete only when unreferenced; otherwise archive
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Semester id is required')

  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const row = await prisma.semester.findUnique({
      where: { id },
      include: { _count: { select: { offerings: true, enrollments: true, budgets: true } } }
    })
    if (!row) throw notFound('Semester not found')
    return { semester: row, summary: await semesterSummary(prisma, id) }
  }

  if (method === 'PATCH') {
    requireSettingsManager(actor)
    const existing = await prisma.semester.findUnique({ where: { id } })
    if (!existing) throw notFound('Semester not found')

    const body = await readJsonBody(event) ?? {}
    const config = parseSemesterConfig(body, configOf(existing))
    await assertNoOverlap(prisma, config, id)

    const updated = await prisma.semester.update({ where: { id }, data: config })
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_semester_updated',
      targetType: 'semester',
      targetId: id,
      details: { name: updated.name, fields: Object.keys(body) },
      ...auditContext(event)
    })
    return updated
  }

  if (method === 'DELETE') {
    requireSettingsManager(actor)
    const existing = await prisma.semester.findUnique({ where: { id } })
    if (!existing) throw notFound('Semester not found')

    const counts = await semesterReferenceCounts(prisma, id)
    if (counts.offerings > 0 || counts.enrollments > 0 || counts.budgets > 0) {
      const archived = await prisma.semester.update({
        where: { id },
        data: { status: 'archived', isCurrent: false }
      })
      await auditWrite(prisma, {
        actor,
        action: 'enrollment_semester_archived',
        targetType: 'semester',
        targetId: id,
        details: { name: existing.name, counts },
        ...auditContext(event)
      })
      return { archived: true, semester: archived }
    }

    await prisma.semester.delete({ where: { id } })
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_semester_deleted',
      targetType: 'semester',
      targetId: id,
      details: { name: existing.name },
      ...auditContext(event)
    })
    return { deleted: true }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
