import { getMethod } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate } from '../../utils/auth'
import { forbidden, defineApiHandler, respond } from '../../utils/http'
import { ENROLLMENT_SELECT } from '../../utils/enrollment'
import { resolveCurrentSemester } from '../../utils/semesters'

// ---------------------------------------------------------------------------
// GET /api/enrollment/mine — a student's own current and past enrollment.
// ---------------------------------------------------------------------------
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })
  const actor = await authenticate(event)
  if (actor.role !== 'student') throw forbidden('This view is for students.')

  const [semester, enrollments] = await Promise.all([
    resolveCurrentSemester(prisma),
    prisma.enrollment.findMany({
      where: { userId: actor.id },
      select: ENROLLMENT_SELECT,
      orderBy: { semester: { startsOn: 'desc' } }
    })
  ])

  const current = semester ? enrollments.find(row => row.semesterId === semester.id) ?? null : null
  return {
    currentSemester: semester
      ? { id: semester.id, name: semester.name, academicYear: semester.academicYear, term: semester.term }
      : null,
    current,
    history: enrollments
  }
})
