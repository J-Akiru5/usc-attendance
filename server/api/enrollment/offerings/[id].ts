import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { requireEnrollmentRead } from '../../../utils/enrollment'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import type { OfferingStatus } from '../../../utils/enrollment-domain'
import {
  parseOfferingPatch,
  resolveOfferingPlacement,
  type OfferingFields
} from '../../../utils/offerings'
import { auditContext, auditWrite } from '../../../utils/audit'
import { OFFERING_INCLUDE, loadOfferingReferences } from './index'

// ---------------------------------------------------------------------------
// /api/enrollment/offerings/:id
//   GET    — detail with meetings and the live seat count (staff).
//   PATCH  — edit fields; section/program/college/year are re-validated (manager).
//   DELETE — archive, never a hard delete (manager).
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const user = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  if (!id) throw badRequest('Offering id is required')
  const method = getMethod(event)

  const existing = await prisma.courseOffering.findUnique({ where: { id }, include: OFFERING_INCLUDE })
  if (!existing) throw notFound('Offering not found')

  if (method === 'GET') {
    requireEnrollmentRead(user)
    const [enrolled, waitlisted] = await Promise.all([
      prisma.enrollmentCourse.count({ where: { offeringId: id, status: 'enrolled' } }),
      prisma.enrollmentCourse.count({ where: { offeringId: id, status: 'waitlisted' } })
    ])
    return {
      offering: {
        ...existing,
        enrolledCount: enrolled,
        waitlistedCount: waitlisted,
        seatsAvailable: existing.capacity === null ? null : Math.max(0, existing.capacity - enrolled),
        full: existing.capacity !== null && enrolled >= existing.capacity
      }
    }
  }

  requireSettingsManager(user)

  if (method === 'PATCH') {
    const body = await readJsonBody(event) ?? {}
    const current: OfferingFields = {
      semesterId: existing.semesterId,
      courseId: existing.courseId,
      sectionId: existing.sectionId,
      programId: existing.programId,
      collegeId: existing.collegeId,
      yearLevel: existing.yearLevel,
      instructorName: existing.instructorName,
      capacity: existing.capacity,
      status: existing.status as OfferingStatus,
      notes: existing.notes,
      archived: existing.archived
    }
    const merged = parseOfferingPatch(body, current)
    const refs = await loadOfferingReferences(merged)
    const placement = resolveOfferingPlacement(merged, refs)

    const updated = await prisma.courseOffering.update({
      where: { id },
      data: {
        semesterId: merged.semesterId,
        courseId: merged.courseId,
        sectionId: placement.sectionId,
        programId: placement.programId,
        collegeId: placement.collegeId,
        yearLevel: placement.yearLevel,
        instructorName: merged.instructorName,
        capacity: merged.capacity,
        status: merged.status,
        notes: merged.notes,
        archived: merged.archived
      },
      include: OFFERING_INCLUDE
    })

    const action = merged.archived && !existing.archived
      ? 'offering_archived'
      : !merged.archived && existing.archived ? 'offering_restored' : 'offering_updated'
    await auditWrite(prisma, {
      actor: user,
      action,
      targetType: 'offering',
      targetId: id,
      details: {
        semesterId: merged.semesterId,
        courseId: merged.courseId,
        sectionId: placement.sectionId,
        programId: placement.programId,
        yearLevel: placement.yearLevel,
        capacity: merged.capacity,
        status: merged.status,
        archived: merged.archived
      },
      ...auditContext(event)
    })
    return updated
  }

  if (method === 'DELETE') {
    if (existing.archived) return { archived: true, offering: existing }
    const archived = await prisma.courseOffering.update({
      where: { id },
      data: { archived: true },
      include: OFFERING_INCLUDE
    })
    await auditWrite(prisma, {
      actor: user,
      action: 'offering_archived',
      targetType: 'offering',
      targetId: id,
      details: { semesterId: existing.semesterId, courseId: existing.courseId },
      ...auditContext(event)
    })
    return { archived: true, offering: archived }
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
