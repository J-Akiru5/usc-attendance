import { randomUUID } from 'node:crypto'
import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, isUniqueViolation, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import {
  parseImportFlag,
  validateStudentImport,
  type StudentImportData
} from '../../../utils/enrollment-import'
import {
  chunkRows,
  importTableFromUpload,
  parseImportMode,
  readImportUpload
} from '../../../utils/course-catalog'
import { auditContext, auditWrite } from '../../../utils/audit'

/**
 * POST /api/enrollment/import/students?mode=preview|commit&allowNew=true
 *
 * Multipart `file` (.csv/.xlsx) or JSON
 * `{ fileName, content | contentBase64, mode }`. Preview validates against the
 * canonical student list and writes nothing. Commit re-validates, then updates
 * existing students by student number and — only with `allowNew=true` and an
 * email — provisions a `User` row with `authId = null` and `provisioned = true`.
 *
 * A blank cell on an update keeps the existing value; it never clears a field
 * by accident. Invalid rows are reported and never written.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const upload = await readImportUpload(event)
  const mode = parseImportMode(getQuery(event).mode ?? upload.mode)
  const allowNew = parseImportFlag(getQuery(event).allowNew)
  const table = await importTableFromUpload(upload)

  const [colleges, programs, sections, students, emails] = await Promise.all([
    prisma.college.findMany({ select: { id: true, code: true, archived: true } }),
    prisma.program.findMany({ select: { id: true, code: true, collegeId: true, yearLevels: true, archived: true } }),
    prisma.section.findMany({ select: { id: true, name: true, programId: true, yearLevel: true, archived: true } }),
    prisma.user.findMany({
      where: { role: 'student' },
      select: {
        id: true,
        email: true,
        name: true,
        studentProfile: {
          select: {
            studentNo: true,
            status: true,
            studentType: true,
            contactNumber: true,
            collegeId: true,
            programId: true,
            yearLevel: true,
            sectionId: true
          }
        }
      }
    }),
    prisma.user.findMany({ select: { id: true, email: true } })
  ])

  const preview = validateStudentImport(table, {
    colleges,
    programs,
    sections,
    emails,
    allowNew,
    students: students.flatMap((student) => {
      const profile = student.studentProfile
      if (!profile) return []
      return [{
        id: student.id,
        studentNo: profile.studentNo,
        email: student.email,
        name: student.name,
        collegeId: profile.collegeId,
        programId: profile.programId,
        yearLevel: profile.yearLevel,
        sectionId: profile.sectionId,
        status: profile.status,
        studentType: profile.studentType,
        contactNumber: profile.contactNumber
      }]
    })
  })

  let written = 0
  let created = 0
  let updated = 0
  const failedRows: Array<{ row: number, message: string }> = []
  const now = new Date()

  if (mode === 'commit') {
    const valid = preview.rows.filter(row => row.action !== 'invalid' && row.data)
    for (const batch of chunkRows(valid)) {
      try {
        await prisma.$transaction(batch.flatMap((row) => {
          const data = row.data as StudentImportData
          const profile = {
            status: data.status,
            studentType: data.studentType,
            collegeId: data.collegeId,
            programId: data.programId,
            yearLevel: data.yearLevel,
            sectionId: data.sectionId,
            contactNumber: data.contactNumber
          }

          if (row.action === 'update' && data.userId) {
            const userData: { name?: string, email?: string } = {}
            if (data.name !== null) userData.name = data.name
            if (data.email !== null) userData.email = data.email
            const operations = []
            if (Object.keys(userData).length > 0) {
              operations.push(prisma.user.update({ where: { id: data.userId }, data: userData }))
            }
            operations.push(prisma.studentProfile.update({
              where: { userId: data.userId },
              data: {
                ...profile,
                ...(data.statusChanged
                  ? {
                      statusChangedAt: now,
                      statusNote: 'Updated by import',
                      graduatedAt: data.status === 'graduated' ? now : null
                    }
                  : {})
              }
            }))
            return operations
          }

          return [prisma.user.create({
            data: {
              id: randomUUID(),
              email: data.email!,
              name: data.name!,
              position: 'Student',
              role: 'student',
              authId: null,
              provisioned: true,
              active: true,
              studentProfile: {
                create: {
                  studentNo: data.studentNo,
                  ...profile,
                  statusChangedAt: now,
                  statusNote: 'Provisioned by import',
                  graduatedAt: data.status === 'graduated' ? now : null
                }
              }
            }
          })]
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
      action: 'student_import_committed',
      targetType: 'import',
      details: {
        kind: 'students',
        allowNew,
        total: preview.total,
        valid: preview.valid,
        invalid: preview.invalid,
        written,
        created,
        updated,
        failed: failedRows.length
      },
      ...auditContext(event)
    })
  }

  return respond(event, 200, {
    kind: 'students',
    mode,
    allowNew,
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
