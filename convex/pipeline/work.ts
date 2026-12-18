import type { Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { PARISH_SLUGS } from '../validators'
import type { claim, jobStage } from './tables'

export type Ticket = Infer<typeof claim>
export type Job = Doc<'pipelineJobs'>
export type Generation = Doc<'pipelineGenerations'>
export type Scan = Doc<'pipelineScans'>
type Stage = Infer<typeof jobStage>
export const LEASE_MS = 12 * 60_000
export const MAX_ATTEMPTS = 4
export const PARALLELISM = 4
const RETRY_BASE = 30_000

export const SHA256_HEX = /^[a-f0-9]{64}$/
export const HTTP_URL = /^https?:\/\//i
export const PARISH_SET = new Set<string>(PARISH_SLUGS)
export type ParishSlug = (typeof PARISH_SLUGS)[number]

export function clampInt(
  value: number | undefined,
  min: number,
  max: number,
  fallback = min,
) {
  return Math.min(
    max,
    Math.max(
      min,
      value !== undefined && Number.isFinite(value)
        ? Math.floor(value)
        : fallback,
    ),
  )
}

export function hexToBase64(hex: string) {
  let binary = ''
  for (let i = 0; i < hex.length; i += 2)
    binary += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
  return btoa(binary)
}

export function matchesStorageSha256<
  T extends { size: number; sha256?: string },
>(file: T | null, digest: string, expectedSize?: number): file is T {
  return (
    !!file &&
    file.size > 0 &&
    (expectedSize === undefined || file.size === expectedSize) &&
    SHA256_HEX.test(digest) &&
    (file.sha256 === digest || file.sha256 === hexToBase64(digest))
  )
}

export function sameCitation(
  a?: { url: string; pageOrSection: string; quote: string },
  b?: { url: string; pageOrSection: string; quote: string },
) {
  return (
    !!a &&
    !!b &&
    a.url === b.url &&
    a.pageOrSection === b.pageOrSection &&
    a.quote === b.quote
  )
}

export function assertReviewer(
  args: { reviewer: string; reason: string },
  message = 'A reviewer and a short explanation are required.',
) {
  if (
    !args.reviewer.trim() ||
    args.reviewer.length > 80 ||
    !args.reason.trim() ||
    args.reason.length > 600
  )
    throw new Error(message)
}

export async function findUnfinishedItemDisposition(
  ctx: QueryCtx,
  readingId: Id<'pipelineReadings'>,
) {
  const dispositions = ['held', 'blocked', 'pending'] as const
  const hits = await Promise.all(
    dispositions.map((disposition) =>
      ctx.db
        .query('pipelineItems')
        .withIndex('by_readingId_and_disposition', (q) =>
          q.eq('readingId', readingId).eq('disposition', disposition),
        )
        .first(),
    ),
  )
  return dispositions.find((_, i) => hits[i] !== null)
}

export function getGeneration(ctx: QueryCtx, name: string) {
  return ctx.db
    .query('pipelineGenerations')
    .withIndex('by_generation', (q) => q.eq('generation', name))
    .unique()
}

export function getListing(
  ctx: QueryCtx,
  generation: string,
  listingKey: string,
) {
  return ctx.db
    .query('pipelineListings')
    .withIndex('by_generation_and_listingKey', (q) =>
      q.eq('generation', generation).eq('listingKey', listingKey),
    )
    .unique()
}

// Every stage checks its ticket again in the same transaction as its writes.
// Claims fence off late results, including ones arriving after a pause/resume.
export async function owns(
  ctx: QueryCtx,
  ticket: Ticket,
  stage: Stage | null,
  now: number,
) {
  const job = await ctx.db.get('pipelineJobs', ticket.jobId)
  if (
    !job ||
    job.state !== 'running' ||
    job.claimToken !== ticket.claimToken ||
    (job.expiresAt ?? 0) <= now ||
    (stage && job.stage !== stage)
  )
    return null
  const run = await getGeneration(ctx, job.generation)
  if (!run || run.state !== 'running') return null
  return { job, run }
}

type Delta = Partial<
  Record<
    | 'found'
    | 'excluded'
    | 'unchanged'
    | 'versions'
    | 'pages'
    | 'items'
    | 'verified'
    | 'archived'
    | 'pending'
    | 'held'
    | 'failed',
    number
  >
>

export async function bump(
  ctx: MutationCtx,
  scanId: Id<'pipelineScans'>,
  delta: Delta,
  now: number,
) {
  const scan = await ctx.db.get('pipelineScans', scanId)
  if (!scan) throw new Error('Missing source check.')
  const patch: Partial<Scan> = {}
  for (const key of Object.keys(delta) as Array<keyof Delta>) {
    const value = scan[key] + (delta[key] ?? 0)
    if (value < 0 || !Number.isSafeInteger(value))
      throw new Error('Invalid source check accounting.')
    patch[key] = value
  }
  const latest = { ...scan, ...patch }
  if (latest.pending === 0) {
    patch.finishedAt = now
    const listing = await getListing(ctx, scan.generation, scan.listingKey)
    if (
      listing?.latestScanId === scanId &&
      (latest.checkedAt || latest.failed || listing.lastAttemptAt)
    ) {
      const problem =
        latest.problem ??
        (latest.failed
          ? 'processing_failed'
          : latest.held
            ? 'incomplete_review'
            : !latest.checkedAt
              ? 'listing_unchecked'
              : undefined)
      await ctx.db.patch('pipelineListings', listing._id, {
        lastProblem: problem,
        ...(!problem && { lastCompleteAt: now }),
      })
    }
  } else if (latest.finishedAt !== undefined) patch.finishedAt = undefined
  await ctx.db.patch('pipelineScans', scanId, patch)
}

type Work = Pick<
  Job,
  | 'stage'
  | 'lane'
  | 'scanId'
  | 'generation'
  | 'sourceSlug'
  | 'targetId'
  | 'versionId'
  | 'itemId'
  | 'observationId'
  | 'ocrStorageId'
>
// Callers increment scan.pending once for each batch in the same mutation.
export function insertJob(ctx: MutationCtx, job: Work, now: number) {
  return ctx.db.insert('pipelineJobs', {
    ...job,
    state: 'queued',
    dueAt: now,
    createdAt: now,
    updatedAt: now,
    attempts: 0,
  })
}

export const EMPTY_SCAN_COUNTS = {
  found: 0,
  excluded: 0,
  unchanged: 0,
  versions: 0,
  pages: 0,
  items: 0,
  verified: 0,
  archived: 0,
  pending: 0,
  held: 0,
  failed: 0,
}

export async function newScan(
  ctx: MutationCtx,
  listing: Doc<'pipelineListings'>,
  now: number,
  lane: Job['lane'],
) {
  const { generation, sourceSlug, listingKey } = listing
  const scanId = await ctx.db.insert('pipelineScans', {
    generation,
    sourceSlug,
    listingKey,
    startedAt: now,
    ...EMPTY_SCAN_COUNTS,
    pending: 1,
  })
  await Promise.all([
    ctx.db.patch('pipelineListings', listing._id, {
      latestScanId: scanId,
      refreshPending: undefined,
      nextAt: now + listing.intervalMs,
    }),
    insertJob(ctx, { generation, sourceSlug, scanId, lane, stage: 'discover' }, now),
  ])
  return scanId
}

// Reserve a turn for ordinary and historical work even if a large hearing
// packet has hundreds of items. Rotate sources within each class.
const lanes: Job['lane'][] = [
  'followup',
  'notice',
  'current',
  'notice',
  'history',
  'current',
]
export async function takeJob(
  ctx: MutationCtx,
  run: Generation,
  now: number,
): Promise<Ticket | null> {
  if (run.state !== 'running') return null
  const active = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_generation_and_state_and_expiresAt', (q) =>
      q.eq('generation', run.generation).eq('state', 'running'),
    )
    .take(PARALLELISM)
  if (active.length >= PARALLELISM) return null
  const remote = new Set(
    active
      .filter((j) => j.stage === 'discover' || j.stage === 'fetch')
      .map((j) => j.sourceSlug),
  )
  const slugCount = run.sourceSlugs.length
  const slugIndex = new Map(run.sourceSlugs.map((s, i) => [s, i]))
  const cursorMod = run.cursor % slugCount
  const ordered = new Set(
    lanes.map((_, i) => lanes[(run.cursor + i) % lanes.length]),
  )
  const distance = (job: Job) =>
    ((slugIndex.get(job.sourceSlug) ?? -1) + slugCount - cursorMod) % slugCount
  const eligible = (job: Job) =>
    !(job.stage === 'discover' || job.stage === 'fetch') ||
    !remote.has(job.sourceSlug)
  for (const lane of ordered) {
    const pending = await ctx.db
      .query('pipelineJobs')
      .withIndex('by_generation_and_state_and_lane_and_dueAt', (q) =>
        q
          .eq('generation', run.generation)
          .eq('state', 'queued')
          .eq('lane', lane)
          .lte('dueAt', now),
      )
      .take(32)
    if (!pending.length) continue
    const candidates = pending
      .filter(eligible)
      .sort((a, b) => distance(a) - distance(b))
    // A single attachment-heavy packet can occupy the entire first page.
    // Look beyond it by source so another board's due job can still run.
    let job = candidates.at(0)
    if (pending.length === 32 && (!job || distance(job) > 0)) {
      // Jump to the next nonempty source range. Scanning every configured
      // board in every lane would walk thousands of empty indexes per tick.
      let after: string | undefined
      const pivot = run.sourceSlugs[run.cursor % slugCount]
      for (let step = 0; step < 12; step++) {
        const from: string | undefined = after
        const row = await ctx.db
          .query('pipelineJobs')
          .withIndex(
            'by_generation_and_state_and_lane_and_sourceSlug_and_dueAt',
            (q) => {
              const base = q
                .eq('generation', run.generation)
                .eq('state', 'queued')
                .eq('lane', lane)
              return from === undefined
                ? base.gte('sourceSlug', pivot)
                : base.gt('sourceSlug', from)
            },
          )
          .first()
        if (!row) {
          if (after === '') break
          after = ''
          continue
        }
        if (row.dueAt <= now && eligible(row)) {
          job = row
          break
        }
        after = row.sourceSlug
      }
    }
    if (!job) continue
    const claimToken = crypto.randomUUID()
    await ctx.db.patch('pipelineJobs', job._id, {
      state: 'running',
      claimToken,
      expiresAt: now + LEASE_MS,
      attempts: job.attempts + 1,
      updatedAt: now,
      reason: undefined,
    })
    await ctx.db.insert('pipelineAttempts', {
      jobId: job._id,
      claimToken,
      startedAt: now,
      outcome: 'running',
    })
    await ctx.db.patch('pipelineGenerations', run._id, {
      cursor: run.cursor + 1,
    })
    if (job.stage === 'discover') {
      const scan = await ctx.db.get('pipelineScans', job.scanId)
      const listing =
        scan && (await getListing(ctx, job.generation, scan.listingKey))
      if (listing?.latestScanId === job.scanId) {
        await ctx.db.patch('pipelineListings', listing._id, {
          lastAttemptAt: now,
        })
      }
    }
    return { jobId: job._id, claimToken }
  }
  return null
}

export async function settle(
  ctx: MutationCtx,
  job: Job,
  outcome: 'done' | 'held' | 'retry' | 'dead' | 'expired' | 'paused',
  now: number,
  reason?: string,
  delta: Delta = {},
  retryAfterMs = 0,
) {
  if (!job.claimToken || job.state !== 'running')
    throw new Error('Expected a claimed job.')
  const token = job.claimToken
  const attempt = await ctx.db
    .query('pipelineAttempts')
    .withIndex('by_jobId_and_claimToken', (q) =>
      q.eq('jobId', job._id).eq('claimToken', token),
    )
    .unique()
  if (!attempt || attempt.outcome !== 'running')
    throw new Error('Missing active attempt.')
  const retry =
    outcome === 'expired' || outcome === 'retry' || outcome === 'paused'
  const state = retry
    ? outcome === 'paused' || job.attempts < MAX_ATTEMPTS
      ? 'queued'
      : 'dead'
    : outcome
  const detail = reason?.slice(0, 200)
  await ctx.db.patch('pipelineAttempts', attempt._id, {
    finishedAt: now,
    outcome,
    reason: detail,
  })
  const delay =
    outcome === 'paused'
      ? 0
      : Math.min(
          24 * 3_600_000,
          Math.max(
            retryAfterMs,
            Math.ceil(
              RETRY_BASE *
                2 ** Math.min(job.attempts - 1, 8) *
                (1 + Math.random() * 0.25),
            ),
          ),
        )
  await ctx.db.patch('pipelineJobs', job._id, {
    state,
    updatedAt: now,
    claimToken: undefined,
    expiresAt: undefined,
    reason: detail,
    ...(state === 'queued' && { dueAt: now + delay }),
    ...(outcome === 'paused' && { attempts: job.attempts - 1 }),
  })
  if (state === 'queued') return
  if (state === 'held' || state === 'dead') {
    if (job.observationId && job.stage === 'fetch') {
      await ctx.db.patch('pipelineObservations', job.observationId, {
        status: state === 'dead' ? 'failed' : 'held',
      })
    }
    if (job.itemId) {
      const item = await ctx.db.get('pipelineItems', job.itemId)
      if (item?.disposition === 'pending') {
        await ctx.db.patch('pipelineItems', item._id, {
          disposition: 'blocked',
          reason: detail,
        })
      }
    }
  }
  await bump(
    ctx,
    job.scanId,
    {
      ...delta,
      pending: (delta.pending ?? 0) - 1,
      held: (delta.held ?? 0) + Number(state === 'held'),
      failed: (delta.failed ?? 0) + Number(state === 'dead'),
    },
    now,
  )
}
