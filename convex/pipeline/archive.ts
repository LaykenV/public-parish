import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import { internalMutation } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import { sha256HexOfText } from '../lib/hashing'
import { hostAllowed, MAX_PDF_BYTES } from '../sources/http'
import { configuration } from './catalog'
import { chicagoDay } from './followups'
import {
  ARCHIVE_ONLY_SKIP_REASONS,
  authority,
  isHighPriorityTopic,
  isPaidExtractionSelection,
  officialKey,
  paidEligibilityHold,
  selectForBackfill,
  sameListingContext,
  toDiscovery,
} from './policy'
import type { Discovery } from './policy'
import { READER_VERSION } from './segments'
import {
  EXHAUSTED_ARCHIVE_READ_REASON,
  LARGE_HISTORY_PDF_TIMEOUT_REASON,
  shouldPreserveExhaustedArchiveRead,
  shouldPreserveLargeHistoryPdfTimeoutHold,
} from './queue'
import { claim, discovered } from './tables'
import {
  bump,
  EMPTY_SCAN_COUNTS,
  findUnfinishedItemDisposition,
  getGeneration,
  getListing,
  insertJob,
  matchesStorageSha256,
  owns,
  settle,
} from './work'
import type { Generation, Job, Scan } from './work'

export function metadata(row: Discovery): Discovery {
  return {
    url: row.url,
    title: row.title,
    publishedDate: row.publishedDate,
    meetingDay: row.meetingDay,
    postedDay: row.postedDay,
    revisedDay: row.revisedDay,
    officialId: row.officialId,
    recordKind: row.recordKind,
  }
}

export function lane(
  doc: Discovery,
  selection: Doc<'pipelineObservations'>['selection'],
  followup: boolean,
) {
  if (followup && (doc.recordKind === 'minutes' || doc.recordKind === 'order'))
    return 'followup'
  if (
    selection === 'upcoming' ||
    (doc.recordKind === 'agenda' && selection === 'current') ||
    (selection === 'current' && isHighPriorityTopic(doc.title))
  )
    return 'notice'
  if (selection === 'context' || selection === 'undated') return 'history'
  return 'current'
}
export async function observe(
  ctx: MutationCtx,
  run: Generation,
  scan: Scan,
  doc: Discovery,
  now: number,
  carry: boolean,
  options?: { inferDates?: boolean; allowOutside?: boolean },
) {
  const { sourceSlug, generation, listingKey } = scan
  const source = configuration(sourceSlug)
  const clean = toDiscovery(source, doc, {
    inferDates: options?.inferDates ?? false,
  })
  if (!clean) throw new Error('Invalid listing record.')
  const bodyKey = authority(sourceSlug, listingKey, clean)
  const lookupTarget = (key: string) =>
    ctx.db
      .query('pipelineTargets')
      .withIndex('by_generation_and_sourceSlug_and_recordKey', (q) =>
        q
          .eq('generation', generation)
          .eq('sourceSlug', sourceSlug)
          .eq('recordKey', key),
      )
      .unique()
  const lookupSeen = (id: Id<'pipelineTargets'>) =>
    ctx.db
      .query('pipelineObservations')
      .withIndex('by_scanId_and_targetId', (q) =>
        q.eq('scanId', scan._id).eq('targetId', id),
      )
      .unique()
  let recordKey = await sha256HexOfText(officialKey(clean, bodyKey))
  let existing = await lookupTarget(recordKey)
  // Some listings reuse a meeting ID for multiple attachments. Treat a
  // second URL in the same check as another origin, never as a lost update.
  if (existing) {
    const seen = await lookupSeen(existing._id)
    if (seen?.url === clean.url) return null
    if (seen) {
      recordKey = await sha256HexOfText(JSON.stringify([recordKey, clean.url]))
      existing = await lookupTarget(recordKey)
      if (existing && (await lookupSeen(existing._id))) return null
    }
  }
  const targetId = existing
    ? existing._id
    : await ctx.db.insert('pipelineTargets', {
        generation,
        sourceSlug,
        recordKey,
        bodyKey,
        url: clean.url,
        lastSeenAt: now,
        firstSeenAt: now,
        ...(carry && { unresolved: true }),
      })
  if (existing) {
    await ctx.db.patch('pipelineTargets', targetId, {
      lastSeenAt: now,
      ...(carry && { unresolved: true }),
    })
  }
  const today = chicagoDay(now)
  const asOf = run.mode === 'shadow' ? today : run.asOfDay
  let selection = selectForBackfill(
    clean,
    asOf,
    carry || existing?.unresolved,
    { windowDays: run.backfillWindowDays, today },
  )
  if (selection === 'outside' && options?.allowOutside) selection = 'context'
  const observationId = await ctx.db.insert('pipelineObservations', {
    ...clean,
    generation,
    sourceSlug,
    scanId: scan._id,
    targetId,
    observedAt: now,
    urlHash: await sha256HexOfText(clean.url),
    selection,
    status: selection === 'outside' ? 'outside' : 'queued',
  })
  return { observationId, targetId, selection }
}

// Persist batches from *every* listing before limiting the worker pool.
// An interrupted listing can start from the first page again. Observations
// already secured by a previous claim for this scan are idempotent.
export const discoverBatch = internalMutation({
  args: {
    ...claim.fields,
    documents: v.array(discovered),
    last: v.boolean(),
    incomplete: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.documents.length > 40)
      throw new Error('Split the listing into smaller batches.')
    const now = Date.now()
    const active = await owns(ctx, args, 'discover', now)
    if (!active) return false
    const { job, run } = active
    const scan = await ctx.db.get('pipelineScans', job.scanId)
    if (!scan || run.mode === 'replay')
      throw new Error('No remote listing in this run.')
    let found = 0,
      excluded = 0
    for (const doc of args.documents) {
      const result = await observe(ctx, run, scan, doc, now, false)
      if (!result) continue
      found++
      if (result.selection === 'outside') {
        excluded++
        continue
      }
      await insertJob(
        ctx,
        {
          generation: run.generation,
          sourceSlug: job.sourceSlug,
          scanId: job.scanId,
          stage: 'fetch',
          lane: lane(doc, result.selection, job.lane === 'followup'),
          targetId: result.targetId,
          observationId: result.observationId,
        },
        now,
      )
    }
    const delta = { found, excluded, pending: found - excluded }
    if (!args.last) {
      await bump(ctx, job.scanId, delta, now)
      return true
    }
    const count = scan.found + found
    const problem =
      count === 0
        ? 'empty_listing'
        : args.incomplete
          ? 'partial_listing'
          : undefined
    await ctx.db.patch('pipelineScans', scan._id, { checkedAt: now, problem })
    const listing = await getListing(ctx, run.generation, scan.listingKey)
    if (listing?.latestScanId === scan._id) {
      await ctx.db.patch('pipelineListings', listing._id, {
        ...(!problem && { lastSuccessAt: now }),
        lastProblem: problem,
      })
    }
    await settle(ctx, job, problem ? 'held' : 'done', now, problem, delta)
    return true
  },
})

const rawFile = v.object({
  digest: v.string(),
  storageId: v.id('_storage'),
  contentType: v.string(),
  bytes: v.number(),
  finalUrl: v.string(),
})
type FileInput = Infer<typeof rawFile>
// Promote an archive-only version and reopen any items that were skipped
// solely due to undated/context selection once a target becomes unresolved.
export async function promoteUnresolvedTarget(
  ctx: MutationCtx,
  run: Generation,
  target: Doc<'pipelineTargets'>,
  scanId: Id<'pipelineScans'>,
  now: number,
): Promise<number> {
  if (!target.currentVersionId) return 0
  const version = await ctx.db.get('pipelineVersions', target.currentVersionId)
  const today = chicagoDay(now)
  const asOfDay =
    run.mode === 'shadow' || today > run.asOfDay ? today : run.asOfDay
  if (
    version &&
    paidEligibilityHold(
      version,
      {
        includeUndated: run.includeUndatedPaid,
        includeContext: run.includeContextPaid,
        paidUpcomingOnly: run.paidUpcomingOnly,
        paidSinceDay: run.paidSinceDay,
      },
      { unresolved: true, isFollowup: true, asOfDay },
    ) !== null
  ) {
    return 0
  }
  if (
    version &&
    !isPaidExtractionSelection(version.selection, {
      includeUndated: run.includeUndatedPaid,
      includeContext: run.includeContextPaid,
    })
  ) {
    await ctx.db.patch('pipelineVersions', version._id, {
      selection: 'unresolved',
    })
  }
  if (!target.currentReadingId) return 0
  const reading = await ctx.db.get('pipelineReadings', target.currentReadingId)
  if (!reading?.sealedAt || reading.versionId !== target.currentVersionId)
    return 0
  const items = await ctx.db
    .query('pipelineItems')
    .withIndex('by_readingId_and_ordinal', (q) => q.eq('readingId', reading._id))
    .collect()
  const toReopen = items.filter(
    (item) =>
      item.status === 'ready' &&
      item.disposition === 'archived' &&
      item.reason !== undefined &&
      ARCHIVE_ONLY_SKIP_REASONS.has(item.reason),
  )
  if (!toReopen.length) return 0
  const existing = await Promise.all(
    toReopen.map((item) =>
      ctx.db
        .query('pipelineJobs')
        .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
        .first(),
    ),
  )
  let reopened = 0
  for (let i = 0; i < toReopen.length; i++) {
    const item = toReopen[i]
    if (existing[i]) continue
    await ctx.db.patch('pipelineItems', item._id, {
      disposition: 'pending',
      reason: undefined,
    })
    await insertJob(
      ctx,
      {
        generation: run.generation,
        sourceSlug: target.sourceSlug,
        stage: 'model',
        lane: 'followup',
        scanId,
        targetId: target._id,
        versionId: target.currentVersionId,
        itemId: item._id,
      },
      now,
    )
    reopened++
  }
  if (reopened) {
    const doneJobs = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_targetId_and_state', (q) =>
        q.eq('targetId', target._id).eq('state', 'done'),
      )
      .collect()
    const readJob = doneJobs
      .filter(
        (j) =>
          j.stage === 'read' &&
          j.versionId === target.currentVersionId &&
          j.ocrStorageId === reading.ocrStorageId,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .at(0)
    const accountingScanId = readJob?.scanId ?? scanId
    const accountingScan = await ctx.db.get('pipelineScans', accountingScanId)
    const dec = accountingScan ? Math.min(reopened, accountingScan.archived) : 0
    if (accountingScanId === scanId) {
      await bump(ctx, scanId, { pending: reopened, archived: -dec }, now)
    } else {
      await bump(ctx, scanId, { pending: reopened }, now)
      if (dec > 0) await bump(ctx, accountingScanId, { archived: -dec }, now)
    }
  }
  return reopened
}

// A successful conditional download says nothing about the previous
// review. Keep the latest source check open to the same blocker until
// that reading and every item have an outcome.
async function unchanged(
  ctx: MutationCtx,
  run: Generation,
  target: Doc<'pipelineTargets'>,
  observation: Doc<'pipelineObservations'>,
  versionId: Id<'pipelineVersions'>,
  priority: Job['lane'],
  now: number,
) {
  if (target.unresolved) {
    await promoteUnresolvedTarget(ctx, run, target, observation.scanId, now)
  }
  const reading = target.currentReadingId
    ? await ctx.db.get('pipelineReadings', target.currentReadingId)
    : null
  if (!reading) {
    if (
      await shouldPreserveLargeHistoryPdfTimeoutHold(
        ctx,
        run,
        target,
        versionId,
        priority,
        now,
      )
    ) {
      return {
        stored: false,
        delta: { unchanged: 1 },
        problem: LARGE_HISTORY_PDF_TIMEOUT_REASON,
      }
    }
    if (
      await shouldPreserveExhaustedArchiveRead(
        ctx,
        run,
        target,
        versionId,
        priority,
        now,
      )
    ) {
      return {
        stored: false,
        delta: { unchanged: 1 },
        problem: EXHAUSTED_ARCHIVE_READ_REASON,
      }
    }
  }
  if (!reading || reading.readerVersion !== READER_VERSION) {
    await insertJob(
      ctx,
      {
        generation: target.generation,
        sourceSlug: target.sourceSlug,
        targetId: target._id,
        scanId: observation.scanId,
        stage: 'read',
        lane: priority,
        versionId,
        ocrStorageId: reading?.ocrStorageId,
      },
      now,
    )
    return {
      stored: false,
      delta: { unchanged: 1, pending: 1 },
      problem: undefined,
    }
  }
  let problem: string | undefined
  if (
    !reading.complete ||
    !reading.sealedAt ||
    reading.queuedThrough !== reading.totalItems
  ) {
    problem = 'previous_read_incomplete'
  } else {
    const unfinished = await findUnfinishedItemDisposition(ctx, reading._id)
    if (unfinished) problem = 'previous_review_' + unfinished
  }
  return { stored: false, delta: { unchanged: 1 }, problem }
}

async function createVersion(
  ctx: MutationCtx,
  run: Generation,
  observation: Doc<'pipelineObservations'>,
  raw: FileInput,
  now: number,
  priority: Job['lane'],
  ocrStorageId?: Id<'_storage'>,
) {
  const { generation, sourceSlug, targetId, scanId } = observation
  const [target, file] = await Promise.all([
    ctx.db.get('pipelineTargets', targetId),
    ctx.db.system.get('_storage', raw.storageId),
  ])
  if (
    !target ||
    run.generation !== generation ||
    target.generation !== generation ||
    !hostAllowed(raw.finalUrl, configuration(sourceSlug).allowedHosts) ||
    !matchesStorageSha256(file, raw.digest, raw.bytes) ||
    raw.bytes < 1 ||
    raw.bytes > MAX_PDF_BYTES
  )
    throw new Error('Invalid archived file.')
  const previous = target.currentVersionId
    ? await ctx.db.get('pipelineVersions', target.currentVersionId)
    : null
  if (
    previous &&
    previous.digest === raw.digest &&
    previous.contentType === raw.contentType &&
    sameListingContext(previous, observation)
  ) {
    await Promise.all([
      ctx.db.patch('pipelineObservations', observation._id, {
        status: 'unchanged',
        versionId: previous._id,
      }),
      ctx.db.patch('pipelineTargets', targetId, { lastFetchAt: now, lastFullAt: now }),
    ])
    return unchanged(ctx, run, target, observation, previous._id, priority, now)
  }
  // Keep every transition, even a reversion back to a previously seen file.
  // Identical bytes on a mirror share storage while retaining both origins.
  const [mirror, versionKey] = await Promise.all([
    ctx.db
      .query('pipelineVersions')
      .withIndex('by_generation_and_digest', (q) =>
        q.eq('generation', generation).eq('digest', raw.digest),
      )
      .first(),
    sha256HexOfText(
      JSON.stringify([sourceSlug, target.recordKey, observation.url, raw.digest, previous?.versionKey]),
    ),
  ])
  const today = chicagoDay(now)
  const asOfDay = run.mode === 'shadow' ? today : run.asOfDay
  const selection =
    observation.recordKind === 'minutes' &&
    observation.selection === 'upcoming'
      ? selectForBackfill(
          metadata(observation),
          asOfDay,
          Boolean(target.unresolved),
          { windowDays: run.backfillWindowDays, today },
        )
      : observation.selection
  const versionId = await ctx.db.insert('pipelineVersions', {
    ...metadata(observation),
    ...raw,
    storageId: mirror?.storageId ?? raw.storageId,
    generation,
    sourceSlug,
    targetId,
    versionKey,
    previousVersionId: target.currentVersionId,
    fetchedAt: now,
    selection,
  })
  await Promise.all([
    ctx.db.patch('pipelineTargets', targetId, {
      url: observation.url,
      currentVersionId: versionId,
      currentReadingId: undefined,
      lastFetchAt: now,
      lastFullAt: now,
    }),
    ctx.db.patch('pipelineObservations', observation._id, { status: 'fetched', versionId }),
    insertJob(
      ctx,
      { generation, sourceSlug, scanId, lane: priority, ocrStorageId, stage: 'read', targetId, versionId },
      now,
    ),
  ])
  return { stored: !mirror, delta: { versions: 1, pending: 1 } }
}

export const acceptFetch = internalMutation({
  args: {
    ...claim.fields,
    raw: v.optional(rawFile),
    expectedVersion: v.optional(v.union(v.id('pipelineVersions'), v.null())),
    etag: v.optional(v.string()),
    lastModified: v.optional(v.string()),
  },
  returns: v.object({ accepted: v.boolean(), stored: v.boolean() }),
  handler: async (ctx, args) => {
    const now = Date.now()
    const active = await owns(ctx, args, 'fetch', now)
    if (!active) return { accepted: false, stored: false }
    const { job, run } = active
    if (!job.observationId || !job.targetId) throw new Error('Missing fetch record.')
    const [observation, target] = await Promise.all([
      ctx.db.get('pipelineObservations', job.observationId),
      ctx.db.get('pipelineTargets', job.targetId),
    ])
    if (!observation || !target || observation.targetId !== target._id)
      throw new Error('Missing target.')
    if (
      args.expectedVersion !== undefined &&
      (target.currentVersionId ?? null) !== args.expectedVersion
    ) {
      await settle(ctx, job, 'retry', now, 'version_changed_during_fetch')
      return { accepted: false, stored: false }
    }
    let result: { stored: boolean; delta: Parameters<typeof settle>[5]; problem?: string }
    if (!args.raw) {
      const current = target.currentVersionId
        ? await ctx.db.get('pipelineVersions', target.currentVersionId)
        : null
      if (
        !current ||
        !sameListingContext(current, observation) ||
        !target.currentVersionId ||
        target.url !== observation.url ||
        (!target.etag && !target.lastModified)
      )
        throw new Error('Unsolicited conditional response.')
      await Promise.all([
        ctx.db.patch('pipelineTargets', target._id, { lastFetchAt: now }),
        ctx.db.patch('pipelineObservations', observation._id, {
          status: 'unchanged',
          versionId: target.currentVersionId,
        }),
      ])
      result = await unchanged(
        ctx,
        run,
        target,
        observation,
        target.currentVersionId,
        job.lane,
        now,
      )
    } else {
      result = await createVersion(ctx, run, observation, args.raw, now, job.lane)
      await ctx.db.patch('pipelineTargets', target._id, {
        etag: args.etag?.slice(0, 500),
        lastModified: args.lastModified?.slice(0, 100),
      })
    }
    await settle(ctx, job, result.problem ? 'held' : 'done', now, result.problem, result.delta)
    return { accepted: true, stored: result.stored }
  },
})

// Only a deployment operator can supply a local replay file or checked OCR.
// Uploads are bound to a specific host, packet digest and reading at use.
export const uploadUrl = internalMutation({
  args: { generation: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state !== 'running')
      throw new Error('Missing active generation.')
    return await ctx.storage.generateUploadUrl()
  },
})

export async function manualScan(
  ctx: MutationCtx,
  run: Generation,
  listingKey: string,
  now: number,
): Promise<Scan> {
  const listing = await getListing(ctx, run.generation, listingKey)
  if (!listing) throw new Error('Unknown listing.')
  const id = await ctx.db.insert('pipelineScans', {
    generation: run.generation,
    sourceSlug: listing.sourceSlug,
    listingKey,
    startedAt: now,
    ...EMPTY_SCAN_COUNTS,
    found: 1,
  })
  const scan = await ctx.db.get('pipelineScans', id)
  if (!scan) throw new Error('Could not stage manual observation.')
  if (run.mode === 'replay') {
    // Allow inspection of the latest staged packet. A replay has no live
    // listing timestamp and cannot satisfy a follow-up or refresh a shadow.
    await ctx.db.patch('pipelineListings', listing._id, { latestScanId: id })
  }
  return scan
}

export const stage = internalMutation({
  args: {
    generation: v.string(),
    listingKey: v.string(),
    document: discovered,
    raw: v.optional(rawFile),
    unresolved: v.optional(v.boolean()),
    ocrStorageId: v.optional(v.id('_storage')),
  },
  returns: v.id('pipelineScans'),
  handler: async (ctx, args): Promise<Id<'pipelineScans'>> => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state !== 'running')
      throw new Error('Missing active generation.')
    if (args.ocrStorageId && !args.raw)
      throw new Error('A replay transcript requires a pinned original.')
    if ((run.mode === 'replay') !== Boolean(args.raw))
      throw new Error(
        'Only replay uses a staged file. Other modes must fetch official originals.',
      )
    const now = Date.now()
    const scan = await manualScan(ctx, run, args.listingKey, now)
    const result = await observe(
      ctx,
      run,
      scan,
      args.document,
      now,
      Boolean(args.unresolved),
      { inferDates: true, allowOutside: Boolean(args.raw) },
    )
    if (!result) throw new Error('Missing manual observation.')
    if (result.selection === 'outside') {
      await bump(ctx, scan._id, { excluded: 1 }, now)
    } else if (args.raw) {
      const observation = await ctx.db.get(
        'pipelineObservations',
        result.observationId,
      )
      if (!observation) throw new Error('Missing observation.')
      const archived = await createVersion(
        ctx,
        run,
        observation,
        args.raw,
        now,
        'history',
        args.ocrStorageId,
      )
      const problem = 'problem' in archived ? archived.problem : undefined
      await bump(
        ctx,
        scan._id,
        { ...archived.delta, ...(problem && { held: 1 }) },
        now,
      )
      if (problem) await ctx.db.patch('pipelineScans', scan._id, { problem })
    } else {
      await insertJob(
        ctx,
        {
          generation: run.generation,
          sourceSlug: scan.sourceSlug,
          scanId: scan._id,
          stage: 'fetch',
          lane: lane(args.document, result.selection, false),
          targetId: result.targetId,
          observationId: result.observationId,
        },
        now,
      )
      await bump(ctx, scan._id, { pending: 1 }, now)
    }
    return scan._id
  },
})
