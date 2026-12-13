import { getMethod, getQuery } from 'h3'
import { prisma } from '../../utils/prisma'
import { authenticate, requireStaff } from '../../utils/auth'
import { badRequest, defineApiHandler, respond } from '../../utils/http'
import { attendedIds } from '../../utils/analytics'
import {
  activeAudience,
  ANALYTICS_GROUP_KEYS,
  attendanceRows,
  eventsInWindow,
  groupAttendanceRates,
  resolveSemester,
  type AnalyticsGroupKey
} from '../../utils/analytics-data'

/**
 * GET /api/analytics/breakdown?semesterId=&by=college|year|section|program|course
 * — attendance rate per group (plan §8.3), resolved from the canonical student
 * placement so the dashboard and the event audiences agree.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const user = await authenticate(event)
  requireStaff(user)

  const query = getQuery(event)
  const by = String(query.by ?? 'collegeId') as AnalyticsGroupKey
  if (!(ANALYTICS_GROUP_KEYS as readonly string[]).includes(by)) {
    throw badRequest(`by must be one of ${ANALYTICS_GROUP_KEYS.join(', ')}`)
  }

  const window = await resolveSemester(prisma, typeof query.semesterId === 'string' ? query.semesterId : undefined)
  const events = await eventsInWindow(prisma, window)
  const [attendance, audience] = await Promise.all([
    attendanceRows(prisma, events.map(row => row.id)),
    activeAudience(prisma, window.id)
  ])

  const groups = groupAttendanceRates(audience, attendedIds(attendance), by)

  // Resolve the identifiers the dashboard shows next to each bar.
  const ids = groups.map(group => group.key).filter(key => key !== 'unplaced')
  const labels = new Map<string, string>()
  if (ids.length > 0 && by === 'collegeId') {
    for (const row of await prisma.college.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } })) {
      labels.set(row.id, row.code ? `${row.code} · ${row.name}` : row.name)
    }
  } else if (ids.length > 0 && by === 'sectionId') {
    for (const row of await prisma.section.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })) {
      labels.set(row.id, row.name)
    }
  } else if (ids.length > 0 && by === 'programId') {
    for (const row of await prisma.program.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } })) {
      labels.set(row.id, row.code ? `${row.code} · ${row.name}` : row.name)
    }
  } else if (ids.length > 0 && by === 'courseId') {
    for (const row of await prisma.course.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, title: true } })) {
      labels.set(row.id, row.code ? `${row.code} · ${row.title}` : row.title)
    }
  }

  const unplacedLabel = by === 'yearLevel'
    ? 'No year level'
    : by === 'programId'
      ? 'No program'
      : by === 'courseId'
        ? 'No enrolled course'
        : 'Not placed'

  return {
    by,
    semester: window.id ? { id: window.id, name: window.name } : null,
    groups: groups.map(group => ({
      ...group,
      label: group.key === 'unplaced' ? unplacedLabel : (labels.get(group.key) ?? group.key)
    }))
  }
})
