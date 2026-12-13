import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, isUniqueViolation, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import {
  chunkRows,
  importTableFromUpload,
  parseImportMode,
  readImportUpload,
  validateCourseImport,
  type CourseWrite
} from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

/**
 * POST /api/enrollment/import/courses?mode=preview|commit
 *
 * Accepts a multipart `file` (.csv or .xlsx) or JSON
 * `{ fileName, content | contentBase64, mode }`. Preview parses and validates
 * but writes nothing. Commit re-validates against the current catalog, then
 * upserts valid rows in batches of 500 and audits the result. Invalid rows are
 * reported and never written.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const upload = await readImportUpload(event)
  const mode = parseImportMode(getQuery(event).mode ?? upload.mode)
  const table = await importTableFromUpload(upload)

  const [colleges, existing] = await Promise.all([
    prisma.college.findMany({ select: { id: true, code: true, archived: true } }),
    prisma.course.findMany({
      select: { id: true, code: true, title: true, units: true, collegeId: true, archived: true }
    })
  ])

  const preview = validateCourseImport(table, { colleges, existing })

  let written = 0
  let created = 0
  let updated = 0
  const failedRows: Array<{ row: number, message: string }> = []

  if (mode === 'commit') {
    const valid = preview.rows.filter(row => row.action !== 'invalid' && row.data)
    for (const batch of chunkRows(valid)) {
      try {
        await prisma.$transaction(batch.map((row) => {
          const data = row.data as CourseWrite
          return prisma.course.upsert({
            where: { code: data.code },
            create: data,
            update: {
              title: data.title,
              description: data.description,
              units: data.units,
              collegeId: data.collegeId
            }
          })
        }))
        written += batch.length
        created += batch.filter(row => row.action === 'create').length
        updated += batch.filter(row => row.action === 'update').length
      } catch (err) {
        const message = isUniqueViolation(err)
          ? 'Another change reached this row first; re-run the preview'
          : 'The database refused this batch; re-run the preview'
        for (const row of batch) failedRows.push({ row: row.row, message })
      }
    }

    await auditWrite(prisma, {
      actor: user,
      action: 'course_import_committed',
      targetType: 'import',
      details: {
        kind: 'courses',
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
    kind: 'courses',
    mode,
    fileName: upload.fileName,
    total: preview.total,
    valid: preview.valid,
    invalid: preview.invalid,
    written,
    created,
    updated,
    failed: failedRows.length,
    rows: preview.rows,
    errors: preview.errors,
    failedRows
  })
})
