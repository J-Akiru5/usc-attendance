import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { getHeader, getMethod, getQuery, getRouterParam, readMultipartFormData, setResponseHeader } from 'h3'
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { prisma } from '../../../../utils/prisma'
import { authenticate, type AuthUser } from '../../../../utils/auth'
import { badRequest, defineApiHandler, forbidden, HttpError, notFound, respond } from '../../../../utils/http'
import { auditContext, auditRead, auditWrite } from '../../../../utils/audit'
import { hasCapability, requireCapability } from '../../../../utils/rbac'
import { r2Client, r2Credentials } from '../../../../utils/r2'
import {
  attendancePhotoContentType,
  detectAttendancePhotoMime,
  normalizeAttendancePhotoMime,
  type AttendancePhotoMime
} from '../../../../utils/attendance-photo'

/**
 * Private student profile photos (D-ENR-22, T-0024).
 *
 * Bytes live in private storage; the database row keeps only an opaque key,
 * MIME and size. There is no public URL and no signed URL: the one read path is
 * this authenticated route, which streams the bytes and audits the read.
 *
 * Storage configuration (the same pattern as attendance-photo.ts, with its own
 * names):
 *
 *   STUDENT_PHOTO_STORAGE      r2 | filesystem (wins when set)
 *   STUDENT_PHOTO_BUCKET       dedicated private R2 bucket
 *   STUDENT_PHOTO_STORAGE_DIR  filesystem root, default .local/student-photos
 *
 * Fallback order when STUDENT_PHOTO_STORAGE is unset: a student bucket selects
 * R2; otherwise development uses the filesystem; production is deliberately
 * "not configured" rather than writing identity photos to an ephemeral disk.
 * A production deployment without a dedicated student bucket may reuse the
 * private attendance bucket, never the public event-photo bucket.
 */

const MAX_STUDENT_PHOTO_BYTES = 5 * 1024 * 1024
const STUDENT_PHOTO_PREFIX = 'student-photos/'
const PHOTO_REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const
type PhotoReviewStatus = (typeof PHOTO_REVIEW_STATUSES)[number]

const EXTENSIONS: Record<AttendancePhotoMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
}

interface StudentPhotoStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  get(key: string): Promise<Uint8Array>
  delete(keys: string[]): Promise<void>
}

type StudentPhotoBackend = 'r2' | 'filesystem'

function storageBackend(env: NodeJS.ProcessEnv = process.env): StudentPhotoBackend | null {
  const explicit = env.STUDENT_PHOTO_STORAGE?.trim()
  if (explicit === 'r2' || explicit === 'filesystem') return explicit
  if (explicit) return null
  if (env.STUDENT_PHOTO_BUCKET?.trim()) return 'r2'
  if (env.NODE_ENV === 'production' && env.ATTENDANCE_PHOTO_BUCKET?.trim()) return 'r2'
  return env.NODE_ENV === 'production' ? null : 'filesystem'
}

function bucketName(env: NodeJS.ProcessEnv = process.env): string | null {
  const dedicated = env.STUDENT_PHOTO_BUCKET?.trim()
  if (dedicated) return dedicated
  const fallback = env.ATTENDANCE_PHOTO_BUCKET?.trim()
  if (!fallback) return null
  // An identity photo must never be reachable through the public event bucket.
  return fallback === env.R2_BUCKET_NAME?.trim() ? null : fallback
}

function storageProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const backend = storageBackend(env)
  if (backend === null) {
    return env.STUDENT_PHOTO_STORAGE?.trim()
      ? `Unknown STUDENT_PHOTO_STORAGE value: ${env.STUDENT_PHOTO_STORAGE.trim()}`
      : 'Student photo storage is not configured'
  }
  if (backend === 'filesystem') return null
  if (!bucketName(env)) {
    return env.STUDENT_PHOTO_BUCKET?.trim()
      ? 'STUDENT_PHOTO_BUCKET must not be the public event-photo bucket'
      : 'STUDENT_PHOTO_BUCKET (or a private ATTENDANCE_PHOTO_BUCKET fallback) is not configured'
  }
  if (!r2Credentials()) return 'R2 credentials are not configured'
  return null
}

function filesystemStore(env: NodeJS.ProcessEnv): StudentPhotoStore {
  const root = resolve(env.STUDENT_PHOTO_STORAGE_DIR?.trim() || '.local/student-photos')
  const pathOf = (key: string) => {
    const target = resolve(root, key)
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error('Refusing to access a photo outside the student-photo store')
    }
    return target
  }
  return {
    async put(key, bytes) {
      const target = pathOf(key)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, bytes)
    },
    async get(key) {
      return new Uint8Array(await readFile(pathOf(key)))
    },
    async delete(keys) {
      for (const key of keys) await rm(pathOf(key), { force: true })
    }
  }
}

function r2Store(bucket: string): StudentPhotoStore | null {
  const config = r2Credentials()
  if (!config) return null
  const client = r2Client(config)
  return {
    async put(key, bytes, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }))
    },
    async get(key) {
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      if (!response.Body) throw new Error(`Student photo ${key} has no body`)
      return new Uint8Array(await response.Body.transformToByteArray())
    },
    async delete(keys) {
      if (keys.length === 0) return
      await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: keys.map(Key => ({ Key })) }
      }))
    }
  }
}

function photoStore(env: NodeJS.ProcessEnv = process.env): StudentPhotoStore | null {
  const backend = storageBackend(env)
  if (backend === 'filesystem') return filesystemStore(env)
  if (backend === 'r2' && !storageProblem(env)) return r2Store(bucketName(env)!)
  return null
}

function isManager(user: AuthUser): boolean {
  return hasCapability(user.capabilities, 'settings.manage')
}

function requireFoundOrManager(user: AuthUser, ownerId: string, what: string): void {
  if (user.id === ownerId) return
  if (isManager(user)) return
  throw forbidden(`Access denied. ${what}`)
}

function reviewStatus(raw: unknown, fallback: PhotoReviewStatus = 'approved'): PhotoReviewStatus {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (PHOTO_REVIEW_STATUSES as readonly string[]).includes(value) ? value as PhotoReviewStatus : fallback
}

function objectKey(userId: string, photoId: string, mime: AttendancePhotoMime): string {
  return `${STUDENT_PHOTO_PREFIX}${userId}/${photoId}.${EXTENSIONS[mime]}`
}

// ---------------------------------------------------------------------------
// GET /api/enrollment/students/:id/photo          — authenticated stream
// GET /api/enrollment/students/queue/photo        — manager review queue
//
// `queue` is a pseudo-id used only by the approval screen; it can never collide
// with a student UUID, and uploads to it are refused.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  const method = getMethod(event)
  const actor = await authenticate(event)
  const id = getRouterParam(event, 'id') ?? ''
  const query = getQuery(event)

  if (method === 'GET' && id === 'queue') {
    requireCapability(actor, 'settings.manage')
    const status = reviewStatus(query.status, 'pending')

    const [rows, pending] = await Promise.all([
      prisma.studentPhoto.findMany({
        where: { status },
        orderBy: { createdAt: 'asc' },
        take: 60,
        select: {
          id: true,
          userId: true,
          status: true,
          mime: true,
          size: true,
          createdAt: true,
          user: {
            select: {
              name: true,
              studentProfile: {
                select: {
                  studentNo: true,
                  status: true,
                  yearLevel: true,
                  photoId: true,
                  college: { select: { code: true } },
                  programRef: { select: { code: true } },
                  section: { select: { name: true } }
                }
              }
            }
          }
        }
      }),
      prisma.studentPhoto.count({ where: { status: 'pending' } })
    ])

    await auditRead(prisma, {
      actor,
      action: 'read_student_photo_queue',
      targetType: 'student_photo_queue',
      targetId: status,
      details: { status, count: rows.length, pending },
      ...auditContext(event)
    })

    return {
      status,
      pending,
      photos: rows.map(row => ({
        id: row.id,
        userId: row.userId,
        name: row.user.name,
        studentNo: row.user.studentProfile?.studentNo ?? null,
        studentStatus: row.user.studentProfile?.status ?? null,
        yearLevel: row.user.studentProfile?.yearLevel ?? null,
        college: row.user.studentProfile?.college?.code ?? null,
        program: row.user.studentProfile?.programRef?.code ?? null,
        section: row.user.studentProfile?.section?.name ?? null,
        isCurrentApproved: row.user.studentProfile?.photoId === row.id,
        status: row.status,
        mime: row.mime,
        size: row.size,
        createdAt: row.createdAt.toISOString(),
        photoUrl: `/api/enrollment/students/${row.userId}/photo?status=${row.status}`
      }))
    }
  }

  if (method === 'GET') {
    const student = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        studentProfile: { select: { photoId: true } }
      }
    })
    if (!student || student.role !== 'student') throw notFound('Student not found')

    const status = reviewStatus(query.status, 'approved')
    if (status !== 'approved') {
      // Pending/rejected images are for the owner and managers only.
      requireFoundOrManager(actor, id, 'Only the student or a manager can view an unapproved photo.')
    } else if (actor.id !== id && !isManager(actor) && !hasCapability(actor.capabilities, 'staff.access')) {
      // The approved photo is part of the roster/door record: staff may read it.
      // Another student may not.
      throw forbidden('Access denied. Required capability: staff.access')
    }

    let photo: { id: string, storageKey: string, mime: string } | null
    if (status === 'approved') {
      const photoId = student.studentProfile?.photoId
      if (!photoId) throw notFound('This student has no approved photo yet')
      photo = await prisma.studentPhoto.findFirst({
        where: { id: photoId, userId: id, status: 'approved' },
        select: { id: true, storageKey: true, mime: true }
      })
    } else {
      photo = await prisma.studentPhoto.findFirst({
        where: { userId: id, status },
        orderBy: { createdAt: 'desc' },
        select: { id: true, storageKey: true, mime: true }
      })
    }
    if (!photo) throw notFound(`This student has no ${status} photo`)

    const store = photoStore()
    if (!store) {
      console.error(`[student-photo] read refused — private photo storage is unavailable: ${storageProblem() ?? 'no store'}`)
      throw new HttpError(503, 'Student photo storage is not configured on this server.')
    }

    let bytes: Uint8Array
    try {
      bytes = await store.get(photo.storageKey)
    } catch {
      // Never echo a storage error: it can contain a key or an account id.
      throw notFound('This photo is no longer available')
    }

    await auditRead(prisma, {
      actor,
      action: 'read_student_photo',
      targetType: 'student',
      targetId: id,
      details: { surface: 'student_photo', status, self: actor.id === id, delivery: 'stream' },
      ...auditContext(event)
    })

    setResponseHeader(event, 'Cache-Control', 'private, no-store, max-age=0')
    setResponseHeader(event, 'Pragma', 'no-cache')
    setResponseHeader(event, 'Vary', 'Authorization')
    setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
    setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
    setResponseHeader(event, 'Cross-Origin-Resource-Policy', 'same-origin')
    setResponseHeader(event, 'Content-Type', photo.mime || attendancePhotoContentType(photo.storageKey))
    setResponseHeader(event, 'Content-Length', bytes.length)
    setResponseHeader(event, 'Content-Disposition', 'inline; filename="student-photo"')
    return bytes
  }

  if (method === 'POST') {
    if (id === 'queue') throw badRequest('Upload a photo on a student record, not on the review queue.')

    const student = await prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, name: true }
    })
    if (!student || student.role !== 'student') throw notFound('Student not found')

    // A manager may upload for anyone; a student may replace their own photo.
    // Either way the new image starts `pending` and a manager approves it.
    requireFoundOrManager(actor, id, 'Only the student or a manager can upload this photo.')

    const declaredLength = Number(getHeader(event, 'content-length') ?? '0')
    if (Number.isFinite(declaredLength) && declaredLength > MAX_STUDENT_PHOTO_BYTES + 256 * 1024) {
      throw new HttpError(413, 'That photo is larger than 5 MB — choose a smaller image.')
    }

    let parts
    try {
      parts = await readMultipartFormData(event)
    } catch {
      throw badRequest('Send the photo as multipart form data.')
    }
    if (!parts) throw badRequest('Send the photo as multipart form data.')
    const photoPart = parts.find(part => part.name === 'photo' && !!part.filename)
    if (!photoPart?.data?.length) throw badRequest('Attach a JPEG, PNG or WebP photo.')

    const bytes = new Uint8Array(photoPart.data)
    if (bytes.length > MAX_STUDENT_PHOTO_BYTES) {
      throw new HttpError(413, 'That photo is larger than 5 MB — choose a smaller image.')
    }

    const detected = detectAttendancePhotoMime(bytes)
    if (!detected) throw badRequest('Attach a JPEG, PNG or WebP photo.')
    const declaredMime = normalizeAttendancePhotoMime(photoPart.type)
    if (declaredMime && declaredMime !== detected) {
      throw badRequest('That file is not the image type it claims to be.')
    }

    const store = photoStore()
    if (!store) {
      console.error(`[student-photo] upload refused — private photo storage is unavailable: ${storageProblem() ?? 'no store'}`)
      throw new HttpError(503, 'Student photo storage is not configured on this server.')
    }

    const photoId = randomUUID()
    const key = objectKey(id, photoId, detected)
    await store.put(key, bytes, detected)

    let created
    try {
      created = await prisma.studentPhoto.create({
        data: {
          id: photoId,
          userId: id,
          storageKey: key,
          mime: detected,
          size: bytes.length,
          status: 'pending',
          uploadedBy: actor.id
        },
        select: { id: true, status: true, mime: true, size: true, createdAt: true }
      })
    } catch (error) {
      // Do not leave an unreferenced identity photo in storage.
      await store.delete([key]).catch(() => {})
      throw error
    }

    // A newer upload supersedes an older pending one; the approved photo stays
    // in place until a manager approves this one.
    const superseded = await prisma.studentPhoto.findMany({
      where: { userId: id, status: 'pending', id: { not: created.id } },
      select: { id: true, storageKey: true }
    })
    if (superseded.length > 0) {
      await prisma.studentPhoto.deleteMany({ where: { id: { in: superseded.map(row => row.id) } } }).catch(() => {})
      await store.delete(superseded.map(row => row.storageKey)).catch(() => {})
    }

    await auditWrite(prisma, {
      actor,
      action: 'student_photo_uploaded',
      targetType: 'student',
      targetId: id,
      details: { photoId: created.id, mime: created.mime, bytes: created.size, self: actor.id === id },
      ...auditContext(event)
    })

    return respond(event, 201, {
      photo: {
        id: created.id,
        status: created.status,
        mime: created.mime,
        size: created.size,
        createdAt: created.createdAt.toISOString()
      },
      message: 'Photo uploaded. A manager must approve it before it appears on the student record.'
    })
  }

  return respond(event, 405, { error: 'Method not allowed' })
})
