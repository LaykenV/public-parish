import { chicagoDay } from '../../src/lib/chicago-day'
import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { checkFields, followupTarget } from './historySchema'
import { clampInt, getGeneration } from './work'
import { checkedRecord, watchChannels } from './checks'

const HOUR = 3_600_000
const DAY = 24 * HOUR

// Store local calendar days separately from instants. Midnight is always
// unambiguous in Chicago. Compute it without a server-local timezone.
export { chicagoDay }

function dayStart(day: string, offset = 0): number {
  const utc = Date.parse(day + 'T00:00:00Z') + offset * DAY
  // Chicago is five hours behind UTC in summer, six in winter. Look up
  // the offset for each target date, including both DST transitions.
  const summer = utc + 5 * HOUR
  return chicagoDay(summer) === new Date(utc).toISOString().slice(0, 10)
    ? summer
    : utc + 6 * HOUR
}

function daysSince(day: string, asOf: number): number {
  return (Date.parse(chicagoDay(asOf)) - Date.parse(day)) / DAY
}

type Expectation = Infer<typeof followupTarget>['expected']
type Event = Doc<'historyEvents'>

function watchFor(event: Event): Expectation | null {
  switch (event.action) {
    case 'approved':
      return event.needsOrder ? 'order' : null
    case 'deferred':
    case 'proposed':
    case 'scheduled':
      return event.scheduledDate ? 'result' : 'notice'
    case 'contract':
    case 'award':
    case 'appeal':
    case 'ongoing':
      return 'next_action'
    default:
      return null
  }
}

// One live watch per question. Each check points back to the event that
// prompted it, even if the same question gets a new date or is reopened.
export async function reconcileFollowup(
  ctx: MutationCtx,
  generation: string,
  matterKey: string,
  event: Event | null,
  now: number,
): Promise<void> {
  const existing = await ctx.db
    .query('historyFollowups')
    .withIndex('by_generation_and_matterKey', (q) =>
      q.eq('generation', generation).eq('matterKey', matterKey),
    )
    .unique()
  const expected = event && watchFor(event)
  if (!event || !expected) {
    if (existing?.state === 'open') {
      await ctx.db.patch('historyFollowups', existing._id, { state: 'closed' })
    }
    return
  }
  if (existing?.state === 'open' && existing.eventKey === event.eventKey) return

  const scheduledDate = expected === 'result' ? event.scheduledDate : undefined
  const anchorDay = scheduledDate ?? event.occurredDate ?? chicagoDay(now)
  const dueAt = scheduledDate
    ? Math.max(now, Math.min(now + 6 * HOUR, dayStart(scheduledDate, 1)))
    : now
  const fields = {
    generation,
    matterKey,
    sourceSlug: event.sourceSlug,
    listingKey: event.listingKey,
    eventKey: event.eventKey,
    scheduledDate,
    expected,
    state: 'open' as const,
    token: await sha256HexOfText(
      JSON.stringify([
        generation,
        matterKey,
        event.eventKey,
        existing?.token,
        now,
      ]),
    ),
    anchorDay,
    dueAt,
    attempts: 0,
    failures: 0,
  }
  if (existing) await ctx.db.replace('historyFollowups', existing._id, fields)
  else await ctx.db.insert('historyFollowups', fields)
}

type Watch = Doc<'historyFollowups'>
function expectedAt(watch: Watch, now: number): Expectation {
  if (watch.scheduledDate && now < dayStart(watch.scheduledDate, 1))
    return 'notice'
  return watch.expected
}

const target = followupTarget.extend({ followupId: v.id('historyFollowups') })
const dueArgs = v.object({
  generation: v.string(),
  now: v.number(),
  limit: v.optional(v.number()),
})

export async function dueFollowups(
  ctx: QueryCtx,
  args: Infer<typeof dueArgs>,
): Promise<Array<Infer<typeof target>>> {
  const jobs = await ctx.db
    .query('historyFollowups')
    .withIndex('by_generation_and_state_and_dueAt', (q) =>
      q
        .eq('generation', args.generation)
        .eq('state', 'open')
        .lte('dueAt', args.now),
    )
    .take(clampInt(args.limit, 1, 100, 40))
  return jobs.map((job) => ({
    followupId: job._id,
    generation: job.generation,
    matterKey: job.matterKey,
    sourceSlug: job.sourceSlug,
    listingKey: job.listingKey,
    dueAt: job.dueAt,
    expected: expectedAt(job, args.now),
    token: job.token,
  }))
}

export const due = internalQuery({
  args: dueArgs.fields,
  returns: v.array(target),
  handler: dueFollowups,
})

function nextCheck(watch: Watch, at: number, failures: number): number {
  const starts = watch.scheduledDate
    ? dayStart(watch.scheduledDate, 1)
    : undefined
  // Recheck agendas before an announced date, including same-day changes.
  if (starts !== undefined && at < starts)
    return Math.min(
      starts,
      at + (failures ? Math.min(6, 2 ** Math.min(3, failures - 1)) : 6) * HOUR,
    )
  if (failures) return at + Math.min(24, 2 ** Math.min(5, failures - 1)) * HOUR

  // End of meeting day, next day, days 3 and 7, then weekly. For an
  // already late import, skip the missed slots. Never fake those checks.
  const since = daysSince(watch.anchorDay, at)
  if (since >= 62) return dayStart(chicagoDay(at), 14)
  if (since <= 1 && at < dayStart(watch.anchorDay, 1) + 12 * HOUR) {
    return dayStart(watch.anchorDay, 1) + 12 * HOUR
  }
  const offset = since < 3 ? 3 : 7 * (Math.floor(since / 7) + 1)
  return dayStart(watch.anchorDay, offset)
}

// Call only after a real check of this source. A failed or partial listing
// attempt must never advance the last complete check. A result closes the
// watch through recordVerifiedHistory, never by a worker's status string.
export async function recordFollowupCheck(
  ctx: MutationCtx,
  args: Infer<typeof checkFields>,
): Promise<boolean> {
  const [run, watch] = await Promise.all([
    getGeneration(ctx, args.generation),
    ctx.db.get('historyFollowups', args.followupId),
  ])
  if (
    run?.state !== 'running' ||
    !watch ||
    watch.state !== 'open' ||
    watch.generation !== args.generation ||
    watch.token !== args.token ||
    watch.dueAt > args.checkedAt ||
    !Number.isFinite(args.checkedAt) ||
    watch.sourceSlug !== args.sourceSlug ||
    watch.listingKey !== args.listingKey
  )
    return false
  const expected = expectedAt(watch, args.checkedAt)
  const scanIds = [...new Set(args.scanIds)]
  if (scanIds.length > 100)
    throw new Error('Too many listings in one follow-up.')
  const earliest =
    expected === 'result' && watch.scheduledDate
      ? Math.max(watch.dueAt, dayStart(watch.scheduledDate, 1))
      : watch.dueAt
  const scans = await Promise.all(
    scanIds.map((id) => ctx.db.get('pipelineScans', id)),
  )
  let stale = false
  let failed = false
  let incomplete = false
  for (const scan of scans) {
    if (
      !scan ||
      scan.generation !== args.generation ||
      !run.sourceSlugs.includes(scan.sourceSlug) ||
      scan.startedAt > args.checkedAt ||
      (scan.checkedAt ?? 0) > args.checkedAt
    )
      return false
    if (scan.startedAt < earliest) stale = true
    if (scan.failed || (!scan.checkedAt && !scan.pending)) failed = true
    if (scan.pending || scan.problem || scan.held || !scan.finishedAt)
      incomplete = true
  }
  let outcome = args.outcome
  let reason: Doc<'historyChecks'>['reason']
  if (stale) {
    // A discovery started for a notice before midnight. Its completion
    // cannot count as a search for the result. Rotate and check again.
    outcome = 'partial'
    reason = 'stale_scan'
  } else if (!scanIds.length && run.mode !== 'replay') {
    if (outcome === 'checked') outcome = 'unavailable'
    reason = 'no_scan'
  } else if (failed || outcome === 'failed') {
    outcome = 'failed'
    reason = 'failed_scan'
  } else if (incomplete || outcome === 'partial') {
    outcome = 'partial'
    reason = 'incomplete_scan'
  } else if (outcome === 'unavailable') reason = 'no_matching_record'
  await ctx.db.insert('historyChecks', {
    ...args,
    scanIds,
    outcome,
    reason,
    eventKey: watch.eventKey,
    expected,
  })
  const success = outcome === 'checked'
  const failures = stale ? watch.failures : success ? 0 : watch.failures + 1
  const escalate =
    failures >= 3 || daysSince(watch.anchorDay, args.checkedAt) >= 62
  await ctx.db.patch('historyFollowups', watch._id, {
    lastAttemptAt: args.checkedAt,
    lastOutcome: outcome,
    ...(success && { lastCheckedAt: args.checkedAt, lastCheckedFor: expected }),
    attempts: watch.attempts + 1,
    failures,
    ...(escalate && !watch.escalatedAt && { escalatedAt: args.checkedAt }),
    dueAt: stale
      ? args.checkedAt + 60_000
      : nextCheck(watch, args.checkedAt, failures),
    token: await sha256HexOfText(watch.token),
  })
  return true
}

export const recordCheck = internalMutation({
  args: checkFields.fields,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    // The planner has already checked the requested channels and dates.
    // An operator-supplied success needs the same evidence on live runs.
    const run = await getGeneration(ctx, args.generation)
    if (
      args.outcome !== 'checked' ||
      run?.mode === 'replay' ||
      !args.scanIds?.length
    )
      return recordFollowupCheck(ctx, args)
    const watch = await ctx.db.get('historyFollowups', args.followupId)
    if (
      !run ||
      !watch ||
      watch.generation !== run.generation ||
      watch.token !== args.token
    )
      return false
    const request = {
      ...watch,
      followupId: watch._id,
      expected: expectedAt(watch, args.checkedAt),
    }
    const uniqueIds = [...new Set(args.scanIds)]
    const [match, scans] = await Promise.all([
      watchChannels(ctx, run, request),
      Promise.all(uniqueIds.map((id) => ctx.db.get('pipelineScans', id))),
    ])
    const remaining = new Set(match?.channels.map((c) => c.listingKey))
    let eligible = false
    for (const scan of scans) {
      if (
        !scan ||
        scan.generation !== run.generation ||
        !match ||
        !remaining.delete(scan.listingKey)
      )
        return false
      if (await checkedRecord(ctx, request, match.event, scan)) eligible = true
    }
    return recordFollowupCheck(ctx, {
      ...args,
      outcome: remaining.size
        ? 'partial'
        : eligible
          ? 'checked'
          : 'unavailable',
    })
  },
})
