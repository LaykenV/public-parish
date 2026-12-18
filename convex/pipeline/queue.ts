import { Workpool } from '@convex-dev/workpool'
import { literals } from 'convex-helpers/validators'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'
import { components, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import { env, internalMutation, internalQuery } from '../_generated/server'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import schema from '../schema'
import {
  candidateSources,
  configuration,
  listingInfo,
  MAX_LISTINGS,
  PILOT,
} from './catalog'
import { KNOWN_GAP_SLUGS } from './launchScope'
import { chicagoDay, dueFollowups, recordFollowupCheck } from './followups'
import { checkedRecord, watchChannels } from './checks'
import {
  normalizeBackfillWindowDays,
  paidEligibilityHold,
  validDay,
} from './policy'
import { claim, deploymentState, runMode } from './tables'
import {
  bump,
  clampInt,
  getGeneration,
  getListing,
  MAX_ATTEMPTS,
  newScan,
  owns,
  PARALLELISM,
  settle,
  takeJob,
} from './work'
import type { Generation, Job } from './work'

const pool = new Workpool(components.pipelinePool, {
  maxParallelism: PARALLELISM,
  retryActionsByDefault: false,
})
const generation = v.string()

export const start = internalMutation({
  args: {
    generation,
    mode: runMode,
    sourceSlugs: v.optional(v.array(v.string())),
    allSources: v.optional(v.boolean()),
    includeKnownGaps: v.optional(v.boolean()),
    automatic: v.optional(v.boolean()),
    asOfDay: v.optional(v.string()),
    backfillWindowDays: v.optional(v.number()),
    includeUndatedPaid: v.optional(v.boolean()),
    includeContextPaid: v.optional(v.boolean()),
    paidUpcomingOnly: v.optional(v.boolean()),
    paidSinceDay: v.optional(v.string()),
    reuseFromGeneration: v.optional(v.string()),
  },
  returns: v.object({ generation, sources: v.number(), listings: v.number() }),
  handler: async (ctx, args) => {
    if (!/^[a-z0-9][a-z0-9-]{2,70}$/.test(args.generation))
      throw new Error('Use a short unique lowercase generation name.')
    if (args.allSources && args.sourceSlugs)
      throw new Error('Choose all sources or an explicit list.')
    if (
      args.automatic &&
      (env.PIPELINE_SHADOW_ENABLED !== 'true' || args.mode === 'replay')
    )
      throw new Error('Scheduled shadow work is disabled.')
    const now = Date.now()
    const asOfDay = args.asOfDay ?? chicagoDay(now)
    if (!validDay(asOfDay) || asOfDay > chicagoDay(now))
      throw new Error('Invalid backfill cutoff.')
    const backfillWindowDays =
      args.backfillWindowDays !== undefined
        ? normalizeBackfillWindowDays(args.backfillWindowDays)
        : undefined
    if (args.paidSinceDay !== undefined && !validDay(args.paidSinceDay))
      throw new Error('Invalid paidSinceDay cutoff.')
    if (await getGeneration(ctx, args.generation))
      throw new Error(
        'This generation already exists. Resume it or use a new name.',
      )
    const sourceSlugs = [
      ...new Set(
        args.allSources
          ? candidateSources
              .filter(
                (s) => args.includeKnownGaps || !KNOWN_GAP_SLUGS.has(s.slug),
              )
              .map((s) => s.slug)
          : (args.sourceSlugs ?? PILOT),
      ),
    ]
    sourceSlugs.sort()
    const listings = sourceSlugs.flatMap((slug) =>
      listingInfo(configuration(slug)),
    )
    if (
      !sourceSlugs.length ||
      !listings.length ||
      listings.length > MAX_LISTINGS
    )
      throw new Error('Choose between 1 and ' + MAX_LISTINGS + ' listings.')
    await ctx.db.insert('pipelineGenerations', {
      generation: args.generation,
      mode: args.mode,
      state: 'running',
      sourceSlugs,
      asOfDay,
      startedAt: now,
      updatedAt: now,
      allowPaid: false,
      automatic: args.automatic ?? false,
      ...(backfillWindowDays !== undefined && { backfillWindowDays }),
      ...(args.includeUndatedPaid && { includeUndatedPaid: true }),
      ...(args.includeContextPaid && { includeContextPaid: true }),
      ...(args.paidUpcomingOnly && { paidUpcomingOnly: true }),
      ...(args.paidSinceDay !== undefined && { paidSinceDay: args.paidSinceDay }),
      ...(args.reuseFromGeneration !== undefined && {
        reuseFromGeneration: args.reuseFromGeneration,
      }),
      cursor: 0,
    })
    await Promise.all(
      listings.map((listing) =>
        ctx.db.insert('pipelineListings', { generation: args.generation, ...listing, nextAt: now }),
      ),
    )
    return { generation: args.generation, sources: sourceSlugs.length, listings: listings.length }
  },
})

export const setState = internalMutation({
  args: {
    generation,
    state: deploymentState,
    allowPaid: v.optional(v.boolean()),
    automatic: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state === 'sealed')
      throw new Error('Generation is missing or sealed.')
    const now = Date.now()
    const allowPaid = args.state === 'running' && (args.allowPaid ?? false)
    const automatic = args.state === 'running' && (args.automatic ?? false)
    if (run.mode === 'replay' && (allowPaid || automatic))
      throw new Error('Offline replay cannot spend or run automatically.')
    if (automatic && env.PIPELINE_SHADOW_ENABLED !== 'true')
      throw new Error('Scheduled shadow work is disabled.')
    if (allowPaid) {
      const budget = await ctx.db
        .query('pipelineModelBudgets')
        .withIndex('by_generation', (q) => q.eq('generation', args.generation))
        .unique()
      if (
        !budget?.enabled ||
        budget.expiresAt <= now ||
        budget.chargedMicros >= budget.totalMicros
      )
        throw new Error('Set a private model budget first.')
    }
    if (args.state === 'sealed') {
      const [openJobs, openCalls, scans, listings, mark] = await Promise.all([
        Promise.all(
          (['queued', 'running'] as const).map((state) =>
            ctx.db
              .query('pipelineJobs')
              .withIndex('by_generation_and_state_and_expiresAt', (q) =>
                q.eq('generation', run.generation).eq('state', state),
              )
              .first(),
          ),
        ),
        Promise.all(
          (['in_flight', 'uncertain'] as const).map((state) =>
            ctx.db
              .query('pipelineModelAttempts')
              .withIndex('by_generation_and_state', (q) =>
                q.eq('generation', run.generation).eq('state', state),
              )
              .first(),
          ),
        ),
        ctx.db
          .query('pipelineScans')
          .withIndex('by_generation_and_startedAt', (q) =>
            q.eq('generation', run.generation),
          )
          .first(),
        ctx.db
          .query('pipelineListings')
          .withIndex('by_generation_and_listingKey', (q) =>
            q.eq('generation', run.generation),
          )
          .take(MAX_LISTINGS + 1),
        ctx.db
          .query('pipelineWatermarks')
          .withIndex('by_generation', (q) =>
            q.eq('generation', run.generation),
          )
          .unique(),
      ])
      if (openJobs.some(Boolean))
        throw new Error('Resolve all work before sealing.')
      if (openCalls.some(Boolean))
        throw new Error(
          'Reconcile outstanding provider calls before sealing.',
        )
      if (!scans) throw new Error('Resolve the empty inventory before sealing.')
      if (run.mode === 'backfill') {
        const unattempted = listings.filter((l) => l.lastAttemptAt === undefined)
        for (const listing of unattempted) {
          const seen = await ctx.db
            .query('pipelineScans')
            .withIndex('by_generation_and_listingKey_and_startedAt', (q) =>
              q
                .eq('generation', run.generation)
                .eq('listingKey', listing.listingKey),
            )
            .first()
          if (!seen)
            throw new Error('Attempt every listing before sealing.')
        }
      }
      if (mark && !mark.completedAt)
        throw new Error('Finish the started archive inventory before sealing.')
    }
    if (args.state === 'paused' || (!allowPaid && run.allowPaid)) {
      const active = await ctx.db
        .query('pipelineJobs')
        .withIndex('by_generation_and_state_and_expiresAt', (q) =>
          q.eq('generation', args.generation).eq('state', 'running'),
        )
        .take(PARALLELISM + 1)
      for (const job of active)
        await settle(ctx, job, 'paused', now, 'operator_pause')
    }
    await ctx.db.patch('pipelineGenerations', run._id, {
      state: args.state,
      allowPaid,
      automatic,
      updatedAt: now,
    })
    return null
  },
})

export const updatePolicy = internalMutation({
  args: {
    generation,
    paidUpcomingOnly: v.optional(v.boolean()),
    paidSinceDay: v.optional(v.union(v.string(), v.null())),
    reuseFromGeneration: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state === 'sealed')
      throw new Error('Generation is missing or sealed.')
    if (
      args.paidSinceDay !== undefined &&
      args.paidSinceDay !== null &&
      !validDay(args.paidSinceDay)
    )
      throw new Error('Invalid paidSinceDay cutoff.')
    await ctx.db.patch('pipelineGenerations', run._id, {
      ...(args.paidUpcomingOnly !== undefined && {
        paidUpcomingOnly: args.paidUpcomingOnly,
      }),
      ...(args.paidSinceDay !== undefined && {
        paidSinceDay: args.paidSinceDay ?? undefined,
      }),
      ...(args.reuseFromGeneration !== undefined && {
        reuseFromGeneration: args.reuseFromGeneration ?? undefined,
      }),
      updatedAt: Date.now(),
    })
    return null
  },
})

// Archive queued model jobs that are ineligible under paidUpcomingOnly or
// paidSinceDay at zero spend, keeping every item searchable in the archive.
export const archiveQueuedNonUpcoming = internalMutation({
  args: {
    generation,
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    inspected: v.number(),
    archived: v.number(),
    continueCursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (
      !run ||
      run.state === 'sealed' ||
      (!run.paidUpcomingOnly && !run.paidSinceDay)
    )
      throw new Error(
        'Enable paidUpcomingOnly or paidSinceDay on an unsealed generation first.',
      )
    const numItems = clampInt(args.limit, 1, 100, 50)
    const now = Date.now()
    const page = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_generation_and_state_and_expiresAt', (q) =>
        q.eq('generation', args.generation).eq('state', 'queued'),
      )
      .paginate({ numItems, cursor: args.cursor ?? null })
    const today = chicagoDay(now)
    const asOfDay =
      run.mode === 'shadow' || today > run.asOfDay ? today : run.asOfDay
    let archived = 0
    for (const job of page.page) {
      if (job.stage !== 'model' || !job.versionId || !job.itemId) continue
      const [version, target, item] = await Promise.all([
        ctx.db.get('pipelineVersions', job.versionId),
        job.targetId ? ctx.db.get('pipelineTargets', job.targetId) : null,
        ctx.db.get('pipelineItems', job.itemId),
      ])
      if (!version) continue
      const hold = paidEligibilityHold(
        version,
        {
          includeUndated: run.includeUndatedPaid,
          includeContext: run.includeContextPaid,
          paidUpcomingOnly: run.paidUpcomingOnly,
          paidSinceDay: run.paidSinceDay,
        },
        {
          unresolved: target?.unresolved,
          isFollowup: job.lane === 'followup',
          asOfDay,
        },
      )
      if (!hold) continue
      await ctx.db.patch('pipelineJobs', job._id, {
        state: 'done',
        updatedAt: now,
        reason: hold,
      })
      if (item?.disposition === 'pending') {
        await ctx.db.patch('pipelineItems', item._id, {
          disposition: 'archived',
          reason: hold,
        })
      }
      await bump(ctx, job.scanId, { pending: -1, archived: 1 }, now)
      archived++
    }
    return {
      inspected: page.page.length,
      archived,
      continueCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    }
  },
})

export const LARGE_HISTORY_PDF_BYTES = 10 * 1024 * 1024
export const LARGE_HISTORY_PDF_TIMEOUT_REASON = 'large_history_pdf_timeout'
export const EXHAUSTED_ARCHIVE_READ_REASON = 'previous_read_exhausted'
const PDF_MIME_RE = /application\/pdf/i
const PDF_EXT_RE = /\.pdf(?:$|[?#])/i

async function hasSealedLargePdfTimeoutHold(
  ctx: QueryCtx,
  run: Generation,
  version: Doc<'pipelineVersions'>,
): Promise<boolean> {
  if (!run.reuseFromGeneration || run.reuseFromGeneration === run.generation)
    return false
  const sourceRun = await getGeneration(ctx, run.reuseFromGeneration)
  if (!sourceRun || sourceRun.state !== 'sealed' || sourceRun.mode === 'replay')
    return false
  const matches = await ctx.db
    .query('pipelineVersions')
    .withIndex('by_generation_and_digest', (q) =>
      q.eq('generation', sourceRun.generation).eq('digest', version.digest),
    )
    .take(8)
  for (const matched of matches) {
    if (
      matched.sourceSlug !== version.sourceSlug ||
      matched.bytes !== version.bytes
    )
      continue
    const heldJobs = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_targetId_and_state', (q) =>
        q.eq('targetId', matched.targetId).eq('state', 'held'),
      )
      .take(8)
    if (
      heldJobs.some(
        (h) =>
          h.generation === sourceRun.generation &&
          h.stage === 'read' &&
          h.lane === 'history' &&
          h.ocrStorageId === undefined &&
          h.versionId === matched._id &&
          h.reason === LARGE_HISTORY_PDF_TIMEOUT_REASON,
      )
    )
      return true
  }
  return false
}

async function isArchiveOnlyUnreadVersion(
  ctx: QueryCtx,
  run: Generation,
  versionId: Id<'pipelineVersions'>,
  target: Doc<'pipelineTargets'> | null,
  now: number,
): Promise<Doc<'pipelineVersions'> | null> {
  const [version, reading] = await Promise.all([
    ctx.db.get('pipelineVersions', versionId),
    ctx.db
      .query('pipelineReadings')
      .withIndex('by_versionId_and_readerVersion_and_ocrDigest', (q) =>
        q.eq('versionId', versionId),
      )
      .first(),
  ])
  if (!version || version.generation !== run.generation || reading) return null
  if (
    version.selection === 'upcoming' ||
    version.selection === 'current' ||
    version.selection === 'unresolved' ||
    target?.unresolved
  )
    return null
  const today = chicagoDay(now)
  const asOfDay =
    run.mode === 'shadow' || today > run.asOfDay ? today : run.asOfDay
  if (
    paidEligibilityHold(
      version,
      {
        includeUndated: run.includeUndatedPaid,
        includeContext: run.includeContextPaid,
        paidUpcomingOnly: run.paidUpcomingOnly,
        paidSinceDay: run.paidSinceDay,
      },
      { unresolved: target?.unresolved, isFollowup: false, asOfDay },
    ) === null
  )
    return null
  return version
}

async function isEligibleLargeHistoryPdfVersion(
  ctx: QueryCtx,
  run: Generation,
  versionId: Id<'pipelineVersions'>,
  target: Doc<'pipelineTargets'> | null,
  now: number,
): Promise<Doc<'pipelineVersions'> | null> {
  const version = await isArchiveOnlyUnreadVersion(
    ctx,
    run,
    versionId,
    target,
    now,
  )
  if (!version) return null
  const isPdf =
    PDF_MIME_RE.test(version.contentType) ||
    ((!version.contentType || /octet-stream/i.test(version.contentType)) &&
      (PDF_EXT_RE.test(version.finalUrl) || PDF_EXT_RE.test(version.url)))
  if (!isPdf || version.bytes < LARGE_HISTORY_PDF_BYTES) return null
  return version
}

async function shouldHoldTimedOutLargeHistoryPdfRead(
  ctx: QueryCtx,
  run: Generation,
  job: Job,
  now: number,
): Promise<boolean> {
  if (
    (run.mode !== 'backfill' && run.mode !== 'shadow') ||
    job.stage !== 'read' ||
    job.lane !== 'history' ||
    !job.versionId ||
    job.ocrStorageId !== undefined
  )
    return false
  const target = job.targetId
    ? await ctx.db.get('pipelineTargets', job.targetId)
    : null
  const version = await isEligibleLargeHistoryPdfVersion(
    ctx,
    run,
    job.versionId,
    target,
    now,
  )
  if (!version) return false
  if (run.mode === 'shadow') {
    return await hasSealedLargePdfTimeoutHold(ctx, run, version)
  }
  return true
}

export async function shouldPreserveLargeHistoryPdfTimeoutHold(
  ctx: QueryCtx,
  run: Generation,
  target: Doc<'pipelineTargets'>,
  versionId: Id<'pipelineVersions'>,
  lane: Job['lane'],
  now: number,
): Promise<boolean> {
  if (
    (run.mode !== 'backfill' && run.mode !== 'shadow') ||
    lane !== 'history' ||
    target.generation !== run.generation ||
    target.unresolved
  )
    return false
  const version = await isEligibleLargeHistoryPdfVersion(
    ctx,
    run,
    versionId,
    target,
    now,
  )
  if (!version) return false
  if (run.mode === 'shadow') {
    if (!(await hasSealedLargePdfTimeoutHold(ctx, run, version))) return false
  }
  const heldRead = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_targetId_and_state', (q) =>
      q.eq('targetId', target._id).eq('state', 'held'),
    )
    .filter((q) =>
      q.and(
        q.eq(q.field('generation'), run.generation),
        q.eq(q.field('stage'), 'read'),
        q.eq(q.field('lane'), 'history'),
        q.eq(q.field('ocrStorageId'), undefined),
        q.eq(q.field('versionId'), version._id),
        q.eq(q.field('reason'), LARGE_HISTORY_PDF_TIMEOUT_REASON),
      ),
    )
    .first()
  return Boolean(heldRead)
}

// Suppress automatic repeat reads on unchanged archive-only versions that have
// already exhausted MAX_ATTEMPTS non-OCR read attempts with zero saved
// readings. Preserves partial readings, manual retries, OCR, changed versions,
// and all current/upcoming/paid/unresolved work.
export async function shouldPreserveExhaustedArchiveRead(
  ctx: QueryCtx,
  run: Generation,
  target: Doc<'pipelineTargets'>,
  versionId: Id<'pipelineVersions'>,
  lane: Job['lane'],
  now: number,
): Promise<boolean> {
  if (
    (run.mode !== 'backfill' && run.mode !== 'shadow') ||
    lane !== 'history' ||
    target.generation !== run.generation ||
    target.unresolved
  )
    return false
  const version = await isArchiveOnlyUnreadVersion(
    ctx,
    run,
    versionId,
    target,
    now,
  )
  if (!version) return false
  const [queuedRead, runningRead, deadReads] = await Promise.all([
    ctx.db
      .query('pipelineJobs')
      .withIndex('by_targetId_and_state', (q) =>
        q.eq('targetId', target._id).eq('state', 'queued'),
      )
      .filter((q) =>
        q.and(
          q.eq(q.field('generation'), run.generation),
          q.eq(q.field('stage'), 'read'),
          q.eq(q.field('versionId'), version._id),
        ),
      )
      .first(),
    ctx.db
      .query('pipelineJobs')
      .withIndex('by_targetId_and_state', (q) =>
        q.eq('targetId', target._id).eq('state', 'running'),
      )
      .filter((q) =>
        q.and(
          q.eq(q.field('generation'), run.generation),
          q.eq(q.field('stage'), 'read'),
          q.eq(q.field('versionId'), version._id),
        ),
      )
      .first(),
    ctx.db
      .query('pipelineJobs')
      .withIndex('by_targetId_and_state', (q) =>
        q.eq('targetId', target._id).eq('state', 'dead'),
      )
      .filter((q) =>
        q.and(
          q.eq(q.field('generation'), run.generation),
          q.eq(q.field('stage'), 'read'),
          q.eq(q.field('lane'), 'history'),
          q.eq(q.field('ocrStorageId'), undefined),
          q.eq(q.field('versionId'), version._id),
          q.gte(q.field('attempts'), MAX_ATTEMPTS),
        ),
      )
      .take(10),
  ])
  if (queuedRead || runningRead) return false
  for (const deadRead of deadReads) {
    const attempts = await ctx.db
      .query('pipelineAttempts')
      .withIndex('by_jobId_and_claimToken', (q) => q.eq('jobId', deadRead._id))
      .take(50)
    const latest = [...attempts]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_ATTEMPTS)
    if (
      latest.length === MAX_ATTEMPTS &&
      latest.every(
        (a) =>
          a.outcome === 'expired' ||
          a.outcome === 'retry' ||
          a.outcome === 'dead',
      )
    )
      return true
  }
  return false
}

async function holdPreviouslyExpiredLargeHistoryPdfs(
  ctx: MutationCtx,
  run: Generation,
  now: number,
) {
  if (run.mode !== 'backfill' && run.mode !== 'shadow') return 0
  if (run.mode === 'shadow' && !run.reuseFromGeneration) return 0
  const queuedExpired = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_generation_and_state_and_reason', (q) =>
      q
        .eq('generation', run.generation)
        .eq('state', 'queued')
        .eq('reason', 'lease_expired'),
    )
    .take(32)
  let held = 0
  for (const job of queuedExpired) {
    if (job.attempts < 1) continue
    if (!(await shouldHoldTimedOutLargeHistoryPdfRead(ctx, run, job, now))) continue
    const attempts = await ctx.db
      .query('pipelineAttempts')
      .withIndex('by_jobId_and_claimToken', (q) => q.eq('jobId', job._id))
      .take(MAX_ATTEMPTS + 1)
    if (!attempts.some((a) => a.outcome === 'expired')) continue
    await ctx.db.patch('pipelineJobs', job._id, {
      state: 'held',
      updatedAt: now,
      reason: LARGE_HISTORY_PDF_TIMEOUT_REASON,
    })
    await bump(ctx, job.scanId, { pending: -1, held: 1 }, now)
    held++
  }
  return held
}

async function sweepExpired(ctx: MutationCtx, run: Generation, now: number) {
  const expired = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_generation_and_state_and_expiresAt', (q) =>
      q
        .eq('generation', run.generation)
        .eq('state', 'running')
        .lte('expiresAt', now),
    )
    .take(PARALLELISM)
  for (const job of expired) {
    if (await shouldHoldTimedOutLargeHistoryPdfRead(ctx, run, job, now)) {
      await settle(ctx, job, 'held', now, LARGE_HISTORY_PDF_TIMEOUT_REASON)
      continue
    }
    await settle(ctx, job, 'expired', now, 'lease_expired')
  }
  await holdPreviouslyExpiredLargeHistoryPdfs(ctx, run, now)
  return expired.length
}

// At most one new discovery per interval per listing. A result search only
// counts once its source was actually checked and all returned work settled.
async function scheduleFollowups(
  ctx: MutationCtx,
  run: Generation,
  now: number,
) {
  const due = await dueFollowups(ctx, {
    generation: run.generation,
    now,
    limit: 20,
  })
  const visited = new Set<string>()
  for (const watch of due) {
    const match = await watchChannels(ctx, run, watch)
    const listings = match?.channels ?? []
    const scanIds: Id<'pipelineScans'>[] = []
    let finished = true
    let partial = false
    let failed = !listings.length
    let eligible = false
    for (const row of listings) {
      const listing = await getListing(ctx, run.generation, row.listingKey)
      if (!listing) {
        partial = true
        continue
      }
      const scan =
        listing.latestScanId &&
        (await ctx.db.get('pipelineScans', listing.latestScanId))
      if (!scan || scan.startedAt < watch.dueAt) {
        finished = false
        if (
          !visited.has(row.listingKey) &&
          !(scan?.pending && !scan.checkedAt)
        ) {
          await newScan(ctx, listing, now, 'followup')
          visited.add(row.listingKey)
        }
        continue
      }
      scanIds.push(scan._id)
      if (scan.pending) finished = false
      if (scan.failed || !scan.checkedAt) failed = true
      if (scan.problem || scan.held) partial = true
      if (
        !scan.pending &&
        !partial &&
        !failed &&
        match &&
        (await checkedRecord(ctx, watch, match.event, scan))
      )
        eligible = true
    }
    if (finished)
      await recordFollowupCheck(ctx, {
        generation: run.generation,
        sourceSlug: watch.sourceSlug,
        listingKey: watch.listingKey,
        token: watch.token,
        scanIds,
        followupId: watch.followupId,
        checkedAt: now,
        outcome: failed
          ? 'failed'
          : partial
            ? 'partial'
            : eligible
              ? 'checked'
              : 'unavailable',
      })
  }
}

async function plan(ctx: MutationCtx, run: Generation, now: number) {
  const expired = await sweepExpired(ctx, run, now)
  if (run.mode === 'replay') return { expired, scheduled: 0 }
  if (run.mode !== 'backfill' && !run.paidUpcomingOnly) {
    await scheduleFollowups(ctx, run, now)
  }
  const due = await ctx.db
    .query('pipelineListings')
    .withIndex('by_generation_and_nextAt', (q) =>
      q.eq('generation', run.generation).lte('nextAt', now),
    )
    .take(16)
  let scheduled = 0
  for (const listing of due) {
    // A backfill rereads a completed source only on an explicit refresh
    // or when a new catch-up pass has requested every listing again.
    if (
      run.mode === 'backfill' &&
      listing.latestScanId &&
      !listing.refreshPending
    ) {
      await ctx.db.patch('pipelineListings', listing._id, {
        nextAt: Number.MAX_SAFE_INTEGER,
      })
      continue
    }
    if (listing.latestScanId) {
      const latest = await ctx.db.get('pipelineScans', listing.latestScanId)
      if (latest?.pending && !latest.checkedAt) {
        await ctx.db.patch('pipelineListings', listing._id, {
          nextAt: now + 5 * 60_000,
        })
        continue
      }
    }
    await newScan(ctx, listing, now, 'notice')
    scheduled++
  }
  return { expired, scheduled }
}

export const planDue = internalMutation({
  args: { generation },
  returns: v.object({ scheduled: v.number(), expired: v.number() }),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state !== 'running') return { scheduled: 0, expired: 0 }
    return await plan(ctx, run, Date.now())
  },
})

export const refresh = internalMutation({
  args: { generation, sourceSlug: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (
      !run ||
      run.state !== 'running' ||
      run.mode === 'replay' ||
      !run.sourceSlugs.includes(args.sourceSlug)
    )
      throw new Error('Source is not active in this run.')
    const listings = listingInfo(configuration(args.sourceSlug))
    const now = Date.now()
    for (const row of listings) {
      const listing = await getListing(ctx, args.generation, row.listingKey)
      if (!listing) throw new Error('Missing listing.')
      if (listing.latestScanId) {
        const latest = await ctx.db.get('pipelineScans', listing.latestScanId)
        if (latest && !latest.checkedAt && latest.pending > 0)
          throw new Error('There is already an active check.')
      }
      await newScan(ctx, listing, now, 'notice')
    }
    return listings.length
  },
})

export const claimNext = internalMutation({
  args: { generation },
  returns: v.union(claim, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof claim> | null> => {
    const run = await getGeneration(ctx, args.generation)
    return run ? await takeJob(ctx, run, Date.now()) : null
  },
})

export const inspect = internalQuery({
  args: { ...claim.fields, now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      job: schema.doc('pipelineJobs'),
      run: schema.doc('pipelineGenerations'),
      scan: schema.doc('pipelineScans'),
      observation: v.union(schema.doc('pipelineObservations'), v.null()),
      target: v.union(schema.doc('pipelineTargets'), v.null()),
      version: v.union(schema.doc('pipelineVersions'), v.null()),
      item: v.union(schema.doc('pipelineItems'), v.null()),
      reading: v.union(schema.doc('pipelineReadings'), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const active = await owns(ctx, args, null, args.now)
    if (!active) return null
    const { job } = active
    const [scan, item, target, observation] = await Promise.all([
      ctx.db.get('pipelineScans', job.scanId),
      job.itemId ? ctx.db.get('pipelineItems', job.itemId) : null,
      job.targetId ? ctx.db.get('pipelineTargets', job.targetId) : null,
      job.observationId
        ? ctx.db.get('pipelineObservations', job.observationId)
        : null,
    ])
    if (!scan) return null
    const versionId =
      job.stage === 'fetch' ? target?.currentVersionId : job.versionId
    const [version, reading] = await Promise.all([
      versionId ? ctx.db.get('pipelineVersions', versionId) : null,
      item ? ctx.db.get('pipelineReadings', item.readingId) : null,
    ])
    return { ...active, scan, observation, target, version, item, reading }
  },
})

export const fail = internalMutation({
  args: {
    ...claim.fields,
    outcome: literals('retry', 'held', 'dead'),
    reason: v.string(),
    retryAfterMs: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const now = Date.now()
    const active = await owns(ctx, args, null, now)
    if (!active) return false
    const holdLargeHistoryTimeout =
      args.outcome === 'retry' &&
      args.reason === 'read_timeout' &&
      (await shouldHoldTimedOutLargeHistoryPdfRead(ctx, active.run, active.job, now))
    await settle(
      ctx,
      active.job,
      holdLargeHistoryTimeout ? 'held' : args.outcome,
      now,
      holdLargeHistoryTimeout ? LARGE_HISTORY_PDF_TIMEOUT_REASON : args.reason,
      {},
      holdLargeHistoryTimeout ? 0 : args.retryAfterMs,
    )
    return true
  },
})

// A person may resume unchanged inputs after recovering an upstream service.
// An uncertain charge stays locked in modelLedger until reconciled separately.
async function reopen(ctx: MutationCtx, job: Doc<'pipelineJobs'>, now: number) {
  if (job.state !== 'held' && job.state !== 'dead')
    throw new Error('This job is not on hold.')
  if (job.itemId) {
    const item = await ctx.db.get('pipelineItems', job.itemId)
    if (!item || item.disposition !== 'blocked')
      throw new Error('A flagged draft needs review.')
    await ctx.db.patch('pipelineItems', job.itemId, {
      disposition: 'pending',
      reason: undefined,
    })
  }
  await ctx.db.patch('pipelineJobs', job._id, {
    state: 'queued',
    dueAt: now,
    attempts: 0,
    updatedAt: now,
    reason: undefined,
  })
  await bump(
    ctx,
    job.scanId,
    {
      pending: 1,
      held: job.state === 'held' ? -1 : 0,
      failed: job.state === 'dead' ? -1 : 0,
    },
    now,
  )
}

export const retry = internalMutation({
  args: {
    generation,
    jobId: v.id('pipelineJobs'),
    ocrStorageId: v.optional(v.id('_storage')),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const [job, run] = await Promise.all([
      ctx.db.get('pipelineJobs', args.jobId),
      getGeneration(ctx, args.generation),
    ])
    if (!job || job.generation !== args.generation || !run || run.state !== 'running')
      throw new Error('Missing active job.')
    if (args.ocrStorageId) {
      if (job.stage !== 'read' || !job.versionId || !job.targetId)
        throw new Error('Only a reader accepts OCR.')
      const target = await ctx.db.get('pipelineTargets', job.targetId)
      if (!target || target.generation !== job.generation || target.currentVersionId !== job.versionId)
        throw new Error('Attach OCR to the current version of this file.')
      await ctx.db.patch('pipelineJobs', job._id, { ocrStorageId: args.ocrStorageId })
    }
    await reopen(ctx, job, Date.now())
    return null
  },
})

export const resumeBlocked = internalMutation({
  args: { generation, reason: v.string(), limit: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run?.allowPaid || run.state !== 'running')
      throw new Error('Model processing is still off.')
    const limit = clampInt(args.limit ?? 25, 1, 50)
    const rows = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_generation_and_state_and_reason', (q) =>
        q.eq('generation', args.generation).eq('state', 'held').eq('reason', args.reason),
      )
      .take(limit)
    const modelJobs = rows.filter((j) => j.stage === 'model' && j.itemId)
    const items = await Promise.all(
      modelJobs.map((j) => ctx.db.get('pipelineItems', j.itemId!)),
    )
    const now = Date.now()
    let count = 0
    for (let i = 0; i < modelJobs.length; i++) {
      if (items[i]?.disposition !== 'blocked') continue
      await reopen(ctx, modelJobs[i], now)
      count++
    }
    return count
  },
})

async function dispatch(ctx: MutationCtx, run: Generation, now: number) {
  let launched = 0
  while (launched < PARALLELISM) {
    const ticket = await takeJob(
      ctx,
      { ...run, cursor: run.cursor + launched },
      now,
    )
    if (!ticket) break
    await pool.enqueueAction(ctx, internal.pipeline.worker.process, ticket, {
      retry: false,
    })
    launched++
  }
  await ctx.db.patch('pipelineGenerations', run._id, { lastDispatchAt: now })
  return launched
}

// The environment switch and the generation switch must both be on. Manual
// work is always explicit and never enters this pool.
export const refill = internalMutation({
  args: { generation },
  returns: v.number(),
  handler: async (ctx, args): Promise<number> => {
    if (env.PIPELINE_SHADOW_ENABLED !== 'true') return 0
    const run = await getGeneration(ctx, args.generation)
    if (!run?.automatic || run.state !== 'running') return 0
    const now = Date.now()
    await holdPreviouslyExpiredLargeHistoryPdfs(ctx, run, now)
    return await dispatch(ctx, run, now)
  },
})
export const tick = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    if (env.PIPELINE_SHADOW_ENABLED !== 'true') return 0
    const now = Date.now()
    const active = await ctx.db
      .query('pipelineGenerations')
      .withIndex('by_state_and_automatic_and_lastDispatchAt', (q) =>
        q.eq('state', 'running').eq('automatic', true),
      )
      .take(3)
    let launched = 0
    for (const run of active) {
      await plan(ctx, run, now)
      launched += await dispatch(ctx, run, now)
    }
    return launched
  },
})
