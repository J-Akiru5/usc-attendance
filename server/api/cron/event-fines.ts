import { getHeader, getMethod } from 'h3'
import { timingSafeEqual } from 'crypto'
import { prisma } from '../../utils/prisma'
import { defineApiHandler, HttpError, respond } from '../../utils/http'
import { formatPeso, planFines, resolveRule, type FineRule } from '../../utils/fines'
import { activeStudentPlacements, specFromEvent } from '../../utils/audience'
import { existingSnapshots, writeSnapshot } from '../../utils/expected-data'
import { frozenAudience, planSnapshot, snapshotDue } from '../../utils/expected'
import { notifier, notifyMany } from '../../utils/notify'
import { auditWrite } from '../../utils/audit'

/**
 * GET /api/cron/event-fines — called daily with CRON_SECRET (plan §8.5): for
 * every past event whose check-in window has closed and whose fines have not
 * been generated yet, work out who was required, who turned up, and who owes
 * what. Idempotent by `events.finesIssuedAt` *and* by the unique (user, event)
 * index, so a retry can never double-charge anyone.
 *
 * Benchmark BC-4: the required roster is frozen at this moment — the first time
 * the event is due — and every later run of this cron (or a report) reads the
 * frozen rows. A student who transfers college after the event therefore does
 * not stop owing for it, and one who transfers in does not start.
 */
export default defineApiHandler(async (event) => {
  if (getMethod(event) !== 'GET') return respond(event, 405, { error: 'Method not allowed' })

  const secret = process.env.CRON_SECRET
  if (!secret) throw new HttpError(503, 'CRON_SECRET is not configured')
  const given = Buffer.from(getHeader(event, 'authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new HttpError(401, 'Unauthorized')
  }

  const now = new Date()
  const candidates = await prisma.event.findMany({
    // Cancelled events never generate fines — the whole point of BC-7: a
    // rained-out assembly must not bill everyone who stayed home.
    where: { finesIssuedAt: null, date: { lte: now }, status: 'scheduled' },
    orderBy: { date: 'asc' },
    take: 50,
    select: {
      id: true,
      title: true,
      date: true,
      status: true,
      checkInClosesAt: true,
      checkInOpensAt: true,
      categoryId: true,
      audienceType: true,
      audienceCollegeId: true,
      audienceYearLevel: true,
      audienceSectionId: true,
      audienceSemesterId: true,
      audienceCourseId: true,
      audienceOfferingId: true
    }
  })

  const globalRow = await prisma.fineRule.findFirst({ where: { scope: 'global' } })
  const asRule = (row: { absentCentavos: number, lateCentavos: number, lateAfterMinutes: number, sanctionType?: string, authorityRef?: string | null, effectiveFrom?: Date | null } | null): FineRule | null =>
    row
      ? {
          absentCentavos: row.absentCentavos,
          lateCentavos: row.lateCentavos,
          lateAfterMinutes: row.lateAfterMinutes,
          sanctionType: (row.sanctionType ?? 'warning') as FineRule['sanctionType'],
          authorityRef: row.authorityRef ?? null,
          effectiveFrom: row.effectiveFrom ?? null
        }
      : null

  const results: Array<{ eventId: string, title: string, audience: number, absent: number, late: number, totalCentavos: number, skipped: boolean, roster: 'snapshot' | 'live' | 'empty' }> = []
  const snapshots = await existingSnapshots(prisma, candidates.map(row => row.id))
  // One read of the student body, reused for every event that is not frozen yet.
  const members = await activeStudentPlacements(prisma)

  for (const row of candidates) {
    // Not due until the window closes (or six hours after the start).
    if (!snapshotDue(row, now)) {
      results.push({ eventId: row.id, title: row.title, audience: 0, absent: 0, late: 0, totalCentavos: 0, skipped: true, roster: 'empty' })
      continue
    }

    const [categoryRow, eventRow] = await Promise.all([
      row.categoryId ? prisma.fineRule.findUnique({ where: { categoryId: row.categoryId } }) : null,
      prisma.fineRule.findUnique({ where: { eventId: row.id } })
    ])
    const rule = resolveRule(asRule(globalRow), asRule(categoryRow), asRule(eventRow))

    // BC-4: a snapshot that already exists is the audience — never recompute it.
    // Otherwise freeze the live audience now, before any fine is decided.
    const frozen = snapshots.get(row.id) ?? []
    let audience: string[]
    let roster: 'snapshot' | 'live' | 'empty'

    if (frozen.length > 0) {
      audience = frozenAudience(frozen) ?? []
      roster = 'snapshot'
    } else {
      const plan = planSnapshot({ eventId: row.id, spec: specFromEvent(row), members, existing: frozen, now })
      const written = await writeSnapshot(prisma, plan)
      audience = plan.audienceIds
      roster = audience.length > 0 ? 'live' : 'empty'

      if (written) {
        await prisma.auditLog.create({
          data: {
            action: 'event_expected_frozen',
            details: JSON.stringify({
              eventId: row.id,
              trigger: 'window_close',
              source: plan.source,
              count: plan.audienceIds.length,
              created: plan.created.length,
              removed: plan.removed.length,
              changed: plan.changed.length,
              snapshotAt: plan.snapshotAt.toISOString()
            })
          }
        })
      }
    }

    const attendance = await prisma.attendance.findMany({
      where: { eventId: row.id },
      select: { userId: true, createdAt: true },
      orderBy: { createdAt: 'asc' }
    })

    // First time each person was seen, which is what lateness is measured from,
    // and their role, which is what D-01 sanctions depend on.
    const firstSeen = new Map<string, Date>()
    for (const record of attendance) {
      if (!firstSeen.has(record.userId)) firstSeen.set(record.userId, record.createdAt)
    }
    const people = audience.length > 0
      ? await prisma.user.findMany({ where: { id: { in: audience } }, select: { id: true, role: true } })
      : []
    const roles = new Map(people.map(person => [person.id, person.role]))

    const items = planFines({
      audience,
      roles,
      firstSeen,
      opensAt: row.checkInOpensAt ?? row.date,
      rule
    })

    const created = items.length > 0
      ? await prisma.fine.createMany({
          data: items.map(item => ({
            userId: item.userId,
            eventId: row.id,
            kind: item.kind,
            sanctionType: item.sanctionType,
            amountCentavos: item.amountCentavos,
            ruleSnapshot: { ...rule, scope: eventRow ? 'event' : categoryRow ? 'category' : 'global' }
          })),
          skipDuplicates: true
        })
      : { count: 0 }

    // Tell the people who owe (plan §8.4). The wording follows the sanction:
    // money, service hours, or a warning that costs nothing (D-01).
    if (items.length > 0) {
      await notifyMany(notifier(prisma), items.map(item => ({
        userId: item.userId,
        kind: 'fine_issued',
        title: `${item.kind === 'absent' ? 'Absence' : 'Late'} recorded for ${row.title}`,
        body: item.sanctionType === 'monetary'
          ? `A ${formatPeso(item.amountCentavos)} fine was recorded for ${row.title}. Settle it with the Treasurer, or file an excuse if there is a reason.`
          : item.sanctionType === 'service'
            ? `You were marked ${item.kind} for ${row.title}. A service sanction applies — the council will tell you what to render and mark it served when it is done.`
            : `You were marked ${item.kind} for ${row.title}. This is a warning; nothing is owed.`,
        link: '/fines'
      })))
    }

    await prisma.event.update({ where: { id: row.id }, data: { finesIssuedAt: now } })
    await auditWrite(prisma, {
      // A system job has no signed-in actor, but the event it acted on is the
      // evidence that matters. Request context would be the cron's, not a person's.
      actor: null,
      action: 'fines_generated',
      targetType: 'event',
      targetId: row.id,
      details: { fineCount: created.count, absent: items.filter(i => i.kind === 'absent').length, late: items.filter(i => i.kind === 'late').length, rule }
    })

    results.push({
      eventId: row.id,
      title: row.title,
      audience: audience.length,
      absent: items.filter(i => i.kind === 'absent').length,
      late: items.filter(i => i.kind === 'late').length,
      totalCentavos: items.reduce((sum, item) => sum + item.amountCentavos, 0),
      skipped: false,
      roster
    })
  }

  return {
    ranAt: now.toISOString(),
    processed: results.filter(r => !r.skipped).length,
    fines: results.reduce((sum, r) => sum + r.absent + r.late, 0),
    results
  }
})
