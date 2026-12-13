import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, HttpError, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import {
  newPhotoId,
  readPhotoImportUpload,
  studentPhotoStorageKey,
  studentPhotoStorageProblem,
  studentPhotoStore,
  validatePhotoEntries
} from '../../../utils/enrollment-import'
import { parseImportMode } from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

/**
 * POST /api/enrollment/import/photos?mode=preview|commit
 *
 * Multipart `file` (.zip) whose entries are `<studentNo>.<jpg|png|webp>`, with
 * an optional `mapping.csv` (`studentNo,fileName`), or JSON
 * `{ files: [{ studentNo, fileName?, contentBase64 }] }` / `{ mapping }`.
 *
 * Every file is checked against its magic bytes and the same 5 MB cap as the
 * single-photo route. Photos are stored in the private student-photo store and
 * recorded as `pending`; a manager approves them in the ID & QR queue. Preview
 * validates only and writes nothing.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const upload = await readPhotoImportUpload(event)
  const mode = parseImportMode(getQuery(event).mode ?? upload.mode)

  const studentNos = upload.entries
    .map((entry) => {
      if (entry.studentNo) return entry.studentNo.trim().toUpperCase()
      const base = entry.fileName.split(/[\\/]/).pop() ?? ''
      return base.replace(/\.[A-Za-z0-9]+$/, '').trim().toUpperCase()
    })
    .filter(Boolean)

  const students = await prisma.user.findMany({
    where: {
      role: 'student',
      studentProfile: { is: { studentNo: { in: studentNos } } }
    },
    select: {
      id: true,
      studentProfile: { select: { studentNo: true } }
    }
  })

  const preview = validatePhotoEntries(
    upload.entries,
    students.flatMap((student) => {
      const profile = student.studentProfile
      if (!profile) return []
      return [{ id: student.id, studentNo: profile.studentNo, name: '' }]
    })
  )

  let written = 0
  const failedRows: Array<{ row: number, message: string }> = []

  if (mode === 'commit') {
    const store = studentPhotoStore()
    if (!store) {
      console.error(`[student-photo-import] commit refused — private photo storage is unavailable: ${studentPhotoStorageProblem() ?? 'no store'}`)
      throw new HttpError(503, 'Student photo storage is not configured on this server.')
    }

    for (const row of preview.rows) {
      if (row.action === 'invalid' || !row.data) continue
      const entry = upload.entries[row.row - 1]
      if (!entry) {
        failedRows.push({ row: row.row, message: 'The uploaded file could not be read' })
        continue
      }

      const photoId = newPhotoId()
      const key = studentPhotoStorageKey(row.data.userId, photoId, row.data.mime)
      try {
        await store.put(key, entry.bytes, row.data.mime)
        await prisma.studentPhoto.create({
          data: {
            id: photoId,
            userId: row.data.userId,
            storageKey: key,
            mime: row.data.mime,
            size: entry.bytes.length,
            status: 'pending',
            uploadedBy: user.id
          }
        })
        written += 1

        // A newer upload supersedes older pending photos for the same student.
        const superseded = await prisma.studentPhoto.findMany({
          where: { userId: row.data.userId, status: 'pending', id: { not: photoId } },
          select: { id: true, storageKey: true }
        })
        if (superseded.length > 0) {
          await prisma.studentPhoto.deleteMany({ where: { id: { in: superseded.map(photo => photo.id) } } })
          await store.delete(superseded.map(photo => photo.storageKey)).catch(() => {})
        }
      } catch (err) {
        await store.delete([key]).catch(() => {})
        console.error('[student-photo-import] photo failed:', err instanceof Error ? err.message : 'unknown error')
        failedRows.push({ row: row.row, message: 'The server could not store this photo; try again' })
      }
    }

    await auditWrite(prisma, {
      actor: user,
      action: 'student_photo_import_committed',
      targetType: 'import',
      details: {
        kind: 'photos',
        total: preview.total,
        valid: preview.valid,
        invalid: preview.invalid,
        written,
        failed: failedRows.length
      },
      ...auditContext(event)
    })
  }

  return respond(event, 200, {
    kind: 'photos',
    mode,
    fileName: upload.fileName,
    total: preview.total,
    valid: preview.valid,
    invalid: preview.invalid,
    written,
    failed: failedRows.length,
    rows: preview.rows,
    errors: preview.errors,
    failedRows,
    message: mode === 'commit'
      ? 'Photos are stored privately as pending. Approve them in Enrollment → ID & QR.'
      : 'Preview only — nothing has been stored.'
  })
})
