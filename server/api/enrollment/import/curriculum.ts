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
  validateCurriculumImport,
  type CurriculumInput
} from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

/**
 * POST /api/enrollment/import/curriculum?mode=preview|commit
 *
 * Same upload contract as the course import. Curriculum rows are unique per
 * program/course/year/term; an existing row is updated only for `required`.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const upload = await readImportUpload(event)
  const mode = parseImportMode(getQuery(event).mode ?? upload.mode)
  const table = await importTableFromUpload(upload)

  const [programs, courses, existing] = await Promise.all([
    prisma.program.findMany({
      select: { id: true, code: true, collegeId: true, yearLevels: true, archived: true }
    }),
    prisma.course.findMany({
      select: { id: true, code: true, title: true, units: true, collegeId: true, archived: true }
    }),
    prisma.programCurriculum.findMany({
      select: { id: true, programId: true, courseId: true, yearLevel: true, term: true, required: true }
    })
  ])

  const preview = validateCurriculumImport(table, { programs, courses, existing })

  let written = 0
  let created = 0
  let updated = 0
  const failedRows: Array<{ row: number, message: string }> = []

  if (mode === 'commit') {
    const valid = preview.rows.filter(row => row.action !== 'invalid' && row.data)
    for (const batch of chunkRows(valid)) {
      try {
        await prisma.$transaction(batch.map((row) => {
          const data = row.data as CurriculumInput
          return prisma.programCurriculum.upsert({
            where: {
              programId_courseId_yearLevel_term: {
                programId: data.programId,
                courseId: data.courseId,
                yearLevel: data.yearLevel,
                term: data.term
              }
            },
            create: data,
            update: { required: data.required }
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
      action: 'curriculum_import_committed',
      targetType: 'import',
      details: {
        kind: 'curriculum',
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
    kind: 'curriculum',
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
