import { getMethod, getRouterParam } from 'h3'
import { prisma } from '../../../../../utils/prisma'
import { authenticate } from '../../../../../utils/auth'
import { badRequest, defineApiHandler, notFound, readJsonBody, respond } from '../../../../../utils/http'
import { auditContext, auditWrite } from '../../../../../utils/audit'
import { requireCapability } from '../../../../../utils/rbac'

/**
 * POST /api/enrollment/students/:id/photo/approve
 *   { action: "approve" | "reject", photoId?: string }
 *
 * Approving points `StudentProfile.photoId` at the new row; rejecting never
 * deletes the image (the owner and managers keep the review history) and clears
 * the current pointer only if it somehow pointed at the rejected row. Both are
 * manager-only and audited.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })

  const actor = await authenticate(event)
  requireCapability(actor, 'settings.manage')

  const id = getRouterParam(event, 'id') ?? ''
  const body = await readJsonBody(event) ?? {}
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : ''
  if (action !== 'approve' && action !== 'reject') {
    throw badRequest('action must be "approve" or "reject"')
  }
  const requestedPhotoId = typeof body.photoId === 'string' ? body.photoId.trim() : ''

  const student = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, role: true }
  })
  if (!student || student.role !== 'student') throw notFound('Student not found')

  const photo = requestedPhotoId
    ? await prisma.studentPhoto.findFirst({
        where: { id: requestedPhotoId, userId: id },
        select: { id: true, status: true, mime: true, size: true, createdAt: true }
      })
    : await prisma.studentPhoto.findFirst({
        where: { userId: id, status: 'pending' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, mime: true, size: true, createdAt: true }
      })
  if (!photo) throw notFound('No photo is waiting for review for this student')

  const nextStatus = action === 'approve' ? 'approved' : 'rejected'
  if (photo.status === nextStatus) {
    return {
      photo: {
        id: photo.id,
        status: photo.status,
        mime: photo.mime,
        size: photo.size,
        createdAt: photo.createdAt.toISOString()
      },
      student: { id: student.id, name: student.name },
      unchanged: true
    }
  }

  const now = new Date()
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.studentPhoto.update({
      where: { id: photo.id },
      data: { status: nextStatus, reviewedBy: actor.id, reviewedAt: now },
      select: { id: true, status: true, mime: true, size: true, reviewedAt: true }
    })

    let photoId: string | null
    if (action === 'approve') {
      const profile = await tx.studentProfile.update({
        where: { userId: id },
        data: { photoId: photo.id },
        select: { photoId: true }
      })
      photoId = profile.photoId
    } else {
      const profile = await tx.studentProfile.findUnique({
        where: { userId: id },
        select: { photoId: true }
      })
      if (profile?.photoId === photo.id) {
        await tx.studentProfile.update({ where: { userId: id }, data: { photoId: null } })
      }
      photoId = null
    }

    await auditWrite(tx, {
      actor,
      action: action === 'approve' ? 'student_photo_approved' : 'student_photo_rejected',
      targetType: 'student',
      targetId: id,
      details: { photoId: photo.id, previousStatus: photo.status, status: updated.status },
      ...auditContext(event)
    })

    return { updated, photoId }
  })

  return {
    photo: {
      id: result.updated.id,
      status: result.updated.status,
      mime: result.updated.mime,
      size: result.updated.size,
      reviewedAt: result.updated.reviewedAt?.toISOString() ?? null
    },
    student: { id: student.id, name: student.name, photoId: result.photoId },
    unchanged: false
  }
})
