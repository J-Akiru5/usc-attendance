import { randomUUID } from 'node:crypto'
import { getMethod, getQuery } from 'h3'
import { prisma } from '../../../utils/prisma'
import { authenticate } from '../../../utils/auth'
import { defineApiHandler, isUniqueViolation, respond } from '../../../utils/http'
import { requireSettingsManager } from '../../../utils/retention'
import {
  validateEnrollmentImport,
  type EnrollmentImportData
} from '../../../utils/enrollment-import'
import {
  chunkRows,
  importTableFromUpload,
  parseImportMode,
  readImportUpload
} from '../../../utils/course-catalog'
import { sumUnits, enrollmentWindowState } from '../../../utils/enrollment-domain'
import { validateLine } from '../../../utils/enrollment'
import { auditContext, auditRead, auditWrite } from '../../../utils/audit'

/**
 * POST /api/enrollment/import/enrollments?mode=preview|commit
 *
 * Columns: studentNo,semesterName,courseCode,sectionName,status. The row is
 * matched to the student, the semester and the exact class offering; a term
 * enrollment is created when the student does not have one yet, and the course
 * line is added to it. Rows that cannot be matched are reported and not written.
 *
 * The term enrollment is created as `source = "import"`. Existing draft terms
 * become `enrolled` when the first imported line is written. Unit totals are
 * recomputed after the batches so a batch failure cannot leave them stale.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'POST') return respond(event, 405, { error: 'Method not allowed' })
  const user = await authenticate(event)
  requireSettingsManager(user)

  const upload = await readImportUpload(event)
  const mode = parseImportMode(getQuery(event).mode ?? upload.mode)
  const table = await importTableFromUpload(upload)

  const [students, semesters, courses, sections, offerings, enrollments, lines] = await Promise.all([
    prisma.user.findMany({
      where: { role: 'student' },
      select: {
        id: true,
        studentProfile: {
          select: {
            studentNo: true,
            studentType: true,
            collegeId: true,
            programId: true,
            yearLevel: true,
            sectionId: true
          }
        }
      }
    }),
    prisma.semester.findMany({
      select: {
        id: true,
        name: true,
        status: true,
        enrollmentOpensAt: true,
        enrollmentClosesAt: true,
        addDropDeadline: true
      }
    }),
    prisma.course.findMany({ select: { id: true, code: true, units: true, archived: true } }),
    prisma.section.findMany({ select: { id: true, name: true, programId: true, yearLevel: true, archived: true } }),
    prisma.courseOffering.findMany({
      where: { archived: false },
      select: { id: true, semesterId: true, courseId: true, sectionId: true, status: true }
    }),
    prisma.enrollment.findMany({ select: { id: true, userId: true, semesterId: true, status: true } }),
    prisma.enrollmentCourse.findMany({
      select: {
        enrollmentId: true,
        offeringId: true,
        status: true,
        offering: { select: { courseId: true } }
      }
    })
  ])

  const semesterById = new Map(semesters.map(semester => [semester.id, semester]))

  const preview = validateEnrollmentImport(table, {
    semesters,
    courses,
    sections,
    offerings,
    enrollments,
    students: students.flatMap((student) => {
      const profile = student.studentProfile
      if (!profile) return []
      return [{
        id: student.id,
        studentNo: profile.studentNo,
        collegeId: profile.collegeId,
        programId: profile.programId,
        yearLevel: profile.yearLevel,
        sectionId: profile.sectionId,
        studentType: profile.studentType
      }]
    }),
    lines: lines.map(line => ({
      enrollmentId: line.enrollmentId,
      offeringId: line.offeringId,
      courseId: line.offering.courseId,
      status: line.status
    }))
  })

  let written = 0
  let created = 0
  let updated = 0
  const failedRows: Array<{ row: number, message: string }> = []
  const affectedEnrollments = new Set<string>()
  const now = new Date()

  if (mode === 'commit') {
    const valid = preview.rows.filter(row => row.action !== 'invalid' && row.data)
    for (const batch of chunkRows(valid)) {
      const batchEnrollments = new Set<string>()
      const writtenActions: string[] = []
      try {
        await prisma.$transaction(async (tx) => {
          const groups = new Map<string, {
            enrollmentId: string | null
            enrollmentStatus: string | null
            data: EnrollmentImportData
            rows: typeof batch
          }>()

          for (const row of batch) {
            const data = row.data as EnrollmentImportData
            const key = `${data.userId}|${data.semesterId}`
            const group = groups.get(key)
            if (group) {
              group.rows.push(row)
            } else {
              groups.set(key, {
                enrollmentId: data.enrollmentId,
                enrollmentStatus: data.enrollmentStatus,
                data,
                rows: [row]
              })
            }
          }

          for (const group of groups.values()) {
            const { data } = group
            let enrollmentId = group.enrollmentId
            const wasCreated = !enrollmentId
            if (!enrollmentId) {
              enrollmentId = randomUUID()
              await tx.enrollment.create({
                data: {
                  id: enrollmentId,
                  userId: data.userId,
                  semesterId: data.semesterId,
                  collegeId: data.collegeId,
                  programId: data.programId,
                  yearLevel: data.yearLevel,
                  sectionId: data.sectionId,
                  status: 'enrolled',
                  totalUnits: 0,
                  isIrregular: data.isIrregular,
                  source: 'import',
                  enrolledAt: now,
                  createdBy: user.id
                }
              })
            } else if (group.enrollmentStatus === 'draft') {
              await tx.enrollment.update({
                where: { id: enrollmentId },
                data: {
                  status: 'enrolled',
                  enrolledAt: now,
                  updatedBy: user.id
                }
              })
            }

            let groupWritten = 0
            for (const row of group.rows) {
              const line = row.data as EnrollmentImportData
              const isDropped = line.lineStatus === 'dropped'
              const isHistorical = isDropped || line.lineStatus === 'completed'

              // Historical drops/completions are records, not new seats. Active
              // lines go through the same engine the UI uses, so the import
              // cannot bypass student status, window, capacity, max units,
              // schedule, prerequisite or year-level rules.
              if (!isHistorical) {
                const semester = semesterById.get(line.semesterId)
                const window = semester
                  ? enrollmentWindowState(semester)
                  : { open: false, reason: 'Unknown semester' }
                if (!window.open) {
                  failedRows.push({ row: row.row, message: window.reason ?? 'Enrollment is closed' })
                  continue
                }

                const existingLine = await tx.enrollmentCourse.findUnique({
                  where: {
                    enrollmentId_offeringId: { enrollmentId, offeringId: line.offeringId }
                  },
                  select: { id: true }
                })
                const check = await validateLine(tx, {
                  enrollment: {
                    id: enrollmentId,
                    userId: line.userId,
                    semesterId: line.semesterId,
                    totalUnits: 0,
                    status: 'enrolled'
                  },
                  offeringId: line.offeringId,
                  override: false,
                  excludeLineId: existingLine?.id
                })
                if (check.result.blocking.length > 0) {
                  failedRows.push({
                    row: row.row,
                    message: check.result.blocking.map(issue => issue.message).join(' ')
                  })
                  continue
                }
                if (check.result.waitlist && line.lineStatus === 'enrolled') {
                  failedRows.push({
                    row: row.row,
                    message: 'That offering is full; import the row as waitlisted or raise its capacity'
                  })
                  continue
                }
              }

              await tx.enrollmentCourse.upsert({
                where: {
                  enrollmentId_offeringId: {
                    enrollmentId,
                    offeringId: line.offeringId
                  }
                },
                create: {
                  enrollmentId,
                  offeringId: line.offeringId,
                  status: line.lineStatus,
                  units: line.units,
                  droppedAt: isDropped ? now : null,
                  dropReason: isDropped ? 'Imported as dropped' : null
                },
                update: {
                  status: line.lineStatus,
                  units: line.units,
                  droppedAt: isDropped ? now : null,
                  dropReason: isDropped ? 'Imported as dropped' : null
                }
              })
              groupWritten += 1
              writtenActions.push(row.action)

              const currentLines = await tx.enrollmentCourse.findMany({
                where: { enrollmentId },
                select: { status: true, units: true }
              })
              await tx.enrollment.update({
                where: { id: enrollmentId },
                data: { totalUnits: sumUnits(currentLines), updatedBy: user.id }
              })
            }

            if (groupWritten === 0 && wasCreated) {
              await tx.enrollment.delete({ where: { id: enrollmentId } })
              continue
            }
            if (groupWritten > 0) batchEnrollments.add(enrollmentId)
          }
        })

        for (const enrollmentId of batchEnrollments) affectedEnrollments.add(enrollmentId)
        written += writtenActions.length
        created += writtenActions.filter(action => action === 'create').length
        updated += writtenActions.filter(action => action === 'update').length
      } catch (err) {
        const message = isUniqueViolation(err)
          ? 'Another change reached this row first; re-run the preview'
          : 'The database refused this batch; re-run the preview'
        for (const row of batch) failedRows.push({ row: row.row, message })
      }
    }

    // Recompute every affected term total from the lines that now exist.
    for (const ids of chunkRows([...affectedEnrollments])) {
      const affectedLines = await prisma.enrollmentCourse.findMany({
        where: { enrollmentId: { in: ids } },
        select: { enrollmentId: true, status: true, units: true }
      })
      const totals = new Map<string, Array<{ status: string, units: number }>>()
      for (const line of affectedLines) {
        const list = totals.get(line.enrollmentId) ?? []
        list.push({ status: line.status, units: line.units })
        totals.set(line.enrollmentId, list)
      }
      await prisma.$transaction([...totals].map(([id, rows]) =>
        prisma.enrollment.update({
          where: { id },
          data: { totalUnits: sumUnits(rows), updatedBy: user.id }
        })
      ))
    }

    await auditWrite(prisma, {
      actor: user,
      action: 'enrollment_import_committed',
      targetType: 'import',
      details: {
        kind: 'enrollments',
        total: preview.total,
        valid: preview.valid,
        invalid: preview.invalid,
        written,
        created,
        updated,
        failed: failedRows.length,
        enrollmentsTouched: affectedEnrollments.size
      },
      ...auditContext(event)
    })
  }

  if (mode === 'preview') {
    await auditRead(prisma, {
      actor: user,
      action: 'enrollment_import_previewed',
      targetType: 'import',
      targetId: upload.fileName || 'upload',
      details: { kind: 'enrollments', total: preview.total, valid: preview.valid, invalid: preview.invalid },
      ...auditContext(event)
    })
  }

  return respond(event, 200, {
    kind: 'enrollments',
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
