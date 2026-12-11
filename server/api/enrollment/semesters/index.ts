import { getMethod } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { defineApiHandler, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import { assertNoOverlap, parseSemesterConfig } from '../../../utils/semesters'
import { auditContext, auditWrite } from '../../../utils/audit'

// ---------------------------------------------------------------------------
// GET  /api/enrollment/semesters  — list terms with reference counts
// POST /api/enrollment/semesters  — create a term (settings managers)
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const actor = await authenticate(event)
  const method = getMethod(event)

  if (method === 'GET') {
    requireEnrollmentRead(actor)
    const semesters = await prisma.semester.findMany({
      orderBy: [{ isCurrent: 'desc' }, { startsOn: 'desc' }],
      include: {
        _count: { select: { offerings: true, enrollments: true, budgets: true } }
      }
    })
    return { semesters }
  }

  if (method === 'POST') {
    requireSettingsManager(actor)
    const body = await readJsonBody(event) ?? {}
    const config = parseSemesterConfig(body)
    await assertNoOverlap(prisma, config)

    const created = await prisma.semester.create({ data: config })
    await auditWrite(prisma, {
      actor,
      action: 'enrollment_semester_created',
      targetType: 'semester',
      targetId: created.id,
      details: { name: created.name, term: created.term, academicYear: created.academicYear },
      ...auditContext(event)
    })
    return respond(event, 201, created)
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
