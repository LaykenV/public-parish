import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  env,
  internalMutation,
  internalQuery,
  query,
} from '../_generated/server'
import {
  documentFetchMethod,
  jurisdictionSlug,
  reviewState,
} from '../validators'
import { activeGeneration } from '../pipeline/released'
import { agency, publishedChecks } from '../pipeline/publicCoverage'
import { SOURCES } from './registry'

const HOUR_MS = 60 * 60 * 1000
// A run still marked running after this long died without finishing.
const STALE_RUN_MS = 30 * 60 * 1000
// Stop before a run when less than this is left, so even a large 80k-char
// document does not pass preflight and fail mid-reservation for lack of budget.
const MIN_HEADROOM_MICROS = 1_000_000
// Exponential backoff for failed document URLs (6h -> 12h -> 24h -> 48h -> 96h -> 7d)
// so a stuck/404/scanned URL cannot starve a source or burn Firecrawl credits daily.
const BASE_RETRY_BACKOFF_MS = 6 * HOUR_MS
const MAX_RETRY_BACKOFF_MS = 7 * 24 * HOUR_MS
const PERMANENT_SKIP_MS = Number.MAX_SAFE_INTEGER

// Copies the registry into the sources table. Safe to run again: it updates
// rows by slug and never touches status set by runs or the owner.
export const seed = internalMutation({
  args: {},
  returns: v.object({ created: v.number(), updated: v.number() }),
  handler: async (ctx) => {
    let created = 0
    let updated = 0
    for (const config of SOURCES) {
      const fields = {
        slug: config.slug,
        name: config.name,
        jurisdictionSlug: config.jurisdictionSlug,
        category: config.category,
        rootUrl: config.rootUrl,
        allowedHosts: config.allowedHosts,
        adapterType: [...new Set(config.listings.map((l) => l.kind))].join('+'),
        cadenceHours: config.cadenceHours,
      }
      const existing = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', config.slug))
        .unique()
      if (existing) {
        await ctx.db.patch('sources', existing._id, fields)
        updated += 1
      } else {
        await ctx.db.insert('sources', { ...fields, status: 'active' })
        created += 1
      }
    }
    return { created, updated }
  },
})

// Public coverage dates only. Provider errors and document details stay in Studio.
export const publicChecks = query({
  args: { place: jurisdictionSlug },
  returns: v.array(
    v.object({
      slug: v.string(),
      released: v.optional(agency),
      lastSuccessAt: v.optional(v.number()),
      scheduled: v.boolean(),
      failed: v.boolean(),
      partial: v.boolean(),
      gap: v.optional(v.string()),
      gapName: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { place }) => {
    const active = await activeGeneration(ctx)
    if (active) return publishedChecks(ctx, active, place)
    const checks = []
    for (const config of SOURCES) {
      if (config.jurisdictionSlug !== place) continue
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', config.slug))
        .unique()
      if (!source) {
        checks.push({
          slug: config.slug,
          released: undefined,
          scheduled: false,
          partial: false,
          failed: false,
        })
        continue
      }
      // startRun allows one live retry. Keep showing the last finished check.
      const run = await ctx.db
        .query('ingestionRuns')
        .withIndex('by_sourceId_and_startedAt', (q) =>
          q.eq('sourceId', source._id),
        )
        .order('desc')
        .filter((q) => q.neq(q.field('status'), 'running'))
        .first()
      checks.push({
        slug: config.slug,
        released: undefined,
        lastSuccessAt: source.lastSuccessAt,
        scheduled:
          env.SOURCE_MONITORING_ENABLED === 'true' &&
          source.status !== 'paused',
        failed: run?.status === 'failed',
        partial:
          run?.status === 'succeeded' &&
          !!(run.failedFetches || run.failedExtractions || run.error?.trim()),
      })
    }
    return checks
  },
})

function isDue(
  lastRun: Pick<Doc<'ingestionRuns'>, 'startedAt' | 'status'> | null,
  cadenceHours: number,
  now: number,
): boolean {
  if (lastRun === null) return true
  if (lastRun.status === 'running' && lastRun.startedAt + STALE_RUN_MS > now) {
    return false
  }
  return lastRun.startedAt + cadenceHours * HOUR_MS <= now
}

// Returns due source slugs ordered stalest-first (never-run sources first,
// then oldest lastSuccessAt) so per-tick caps never starve any source.
export const dueSources = internalQuery({
  args: { now: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    if (await activeGeneration(ctx)) return []
    const due: Array<{ slug: string; staleness: number }> = []
    for (const config of SOURCES) {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', config.slug))
        .unique()
      if (!source || source.status === 'paused') continue
      const lastRun = await ctx.db
        .query('ingestionRuns')
        .withIndex('by_sourceId_and_startedAt', (q) =>
          q.eq('sourceId', source._id),
        )
        .order('desc')
        .first()
      if (isDue(lastRun, source.cadenceHours, args.now)) {
        due.push({ slug: source.slug, staleness: source.lastSuccessAt ?? 0 })
      }
    }
    due.sort((a, b) => a.staleness - b.staleness)
    return due.map((entry) => entry.slug)
  },
})

export const isSourcePaused = internalQuery({
  args: { sourceId: v.id('sources') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const source = await ctx.db.get('sources', args.sourceId)
    return !source || source.status === 'paused'
  },
})

// Opens a run, or returns null when the source is missing, paused, or a live
// run already holds it.
export const startRun = internalMutation({
  args: { slug: v.string() },
  returns: v.union(
    v.null(),
    v.object({ runId: v.id('ingestionRuns'), sourceId: v.id('sources') }),
  ),
  handler: async (ctx, args) => {
    if (await activeGeneration(ctx)) return null
    const source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    if (!source || source.status === 'paused') return null
    const now = Date.now()
    const lastRun = await ctx.db
      .query('ingestionRuns')
      .withIndex('by_sourceId_and_startedAt', (q) =>
        q.eq('sourceId', source._id),
      )
      .order('desc')
      .first()
    if (lastRun?.status === 'running') {
      if (lastRun.startedAt + STALE_RUN_MS > now) return null
      await ctx.db.patch('ingestionRuns', lastRun._id, {
        status: 'failed',
        finishedAt: now,
        error: lastRun.error ?? 'The run stopped without finishing.',
      })
    }
    const runId = await ctx.db.insert('ingestionRuns', {
      sourceId: source._id,
      startedAt: now,
      docsFound: 0,
      pendingFetches: 0,
      failedFetches: 0,
      receiptsCreated: 0,
      status: 'running',
    })
    return { runId, sourceId: source._id }
  },
})

// Why a run should not spend, or null when it may.
export const spendingStop = internalQuery({
  args: { now: v.number() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const allowance = await ctx.db
      .query('aiSpendingAllowances')
      .withIndex('by_scope', (q) => q.eq('scope', 'sources'))
      .unique()
    if (!allowance?.enabled) return 'The sources AI allowance is off.'
    if (allowance.expiresAt <= args.now) {
      return 'The sources AI allowance has expired.'
    }
    if (
      allowance.allowanceMicros - allowance.chargedMicros <
      MIN_HEADROOM_MICROS
    ) {
      return 'The sources AI allowance is used up.'
    }
    return null
  },
})

// Returns URLs that should be skipped: already stored in sourceDocuments,
// permanently marked duplicate, currently in-flight, or in failure backoff.
export const knownUrls = internalQuery({
  args: {
    sourceId: v.id('sources'),
    urls: v.array(v.string()),
    now: v.optional(v.number()),
  },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const now = args.now ?? 0
    const known: string[] = []
    for (const url of args.urls.slice(0, 200)) {
      const doc = await ctx.db
        .query('sourceDocuments')
        .withIndex('by_sourceId_and_url', (q) =>
          q.eq('sourceId', args.sourceId).eq('url', url),
        )
        .first()
      if (doc) {
        known.push(url)
        continue
      }
      const attempt = await ctx.db
        .query('sourceFetchAttempts')
        .withIndex('by_sourceId_and_url', (q) =>
          q.eq('sourceId', args.sourceId).eq('url', url),
        )
        .first()
      if (
        attempt &&
        (attempt.outcome === 'duplicate' || attempt.retryAfter > now)
      ) {
        known.push(url)
      }
    }
    return known
  },
})

// Claims each candidate URL as in-flight before scheduling Node fetch workers,
// keeping the ingestion run open until every scheduled fetch finishes.
export const claimFetchUrls = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    sourceId: v.id('sources'),
    urls: v.array(v.string()),
    listingError: v.optional(v.string()),
  },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const now = Date.now()
    const claimed: string[] = []
    for (const url of args.urls) {
      const doc = await ctx.db
        .query('sourceDocuments')
        .withIndex('by_sourceId_and_url', (q) =>
          q.eq('sourceId', args.sourceId).eq('url', url),
        )
        .first()
      if (doc) continue
      const existing = await ctx.db
        .query('sourceFetchAttempts')
        .withIndex('by_sourceId_and_url', (q) =>
          q.eq('sourceId', args.sourceId).eq('url', url),
        )
        .first()
      if (
        existing &&
        (existing.outcome === 'duplicate' || existing.retryAfter > now)
      ) {
        continue
      }
      if (existing) {
        await ctx.db.patch('sourceFetchAttempts', existing._id, {
          outcome: 'in_flight',
          retryAfter: now + STALE_RUN_MS,
          updatedAt: now,
        })
      } else {
        await ctx.db.insert('sourceFetchAttempts', {
          sourceId: args.sourceId,
          url,
          outcome: 'in_flight',
          attempts: 0,
          retryAfter: now + STALE_RUN_MS,
          updatedAt: now,
        })
      }
      claimed.push(url)
    }

    const run = await ctx.db.get('ingestionRuns', args.runId)
    if (run) {
      const error = args.listingError?.slice(0, 1_000)
      await ctx.db.patch('ingestionRuns', run._id, {
        pendingFetches: claimed.length,
        failedFetches: 0,
        ...(error === undefined ? {} : { error }),
      })
    }
    return claimed
  },
})

async function finalizeRunIfDone(
  ctx: MutationCtx,
  runId: Id<'ingestionRuns'>,
  deltas: {
    docsAdded?: number
    failedAdded?: number
    problem?: string
  },
): Promise<void> {
  const run = await ctx.db.get('ingestionRuns', runId)
  if (!run) return
  const nextDocs = run.docsFound + (deltas.docsAdded ?? 0)
  const nextFailed = (run.failedFetches ?? 0) + (deltas.failedAdded ?? 0)
  const nextPending = Math.max(0, (run.pendingFetches ?? 1) - 1)
  const nextError = deltas.problem
    ? run.error
      ? `${run.error} | ${deltas.problem}`.slice(0, 1_000)
      : deltas.problem.slice(0, 1_000)
    : run.error

  if (nextPending > 0) {
    await ctx.db.patch('ingestionRuns', run._id, {
      docsFound: nextDocs,
      failedFetches: nextFailed,
      pendingFetches: nextPending,
      ...(nextError === undefined ? {} : { error: nextError }),
    })
    return
  }

  // Last scheduled fetch completed: finalize the run truthfully.
  const now = Date.now()
  const finalStatus: 'succeeded' | 'failed' =
    nextDocs === 0 && nextFailed > 0 ? 'failed' : 'succeeded'
  await ctx.db.patch('ingestionRuns', run._id, {
    docsFound: nextDocs,
    failedFetches: nextFailed,
    pendingFetches: 0,
    status: finalStatus,
    finishedAt: now,
    ...(nextError === undefined ? {} : { error: nextError }),
  })
  const source = await ctx.db.get('sources', run.sourceId)
  if (!source) return
  await ctx.db.patch('sources', source._id, {
    ...(source.status === 'paused'
      ? {}
      : { status: finalStatus === 'succeeded' ? 'active' : 'failing' }),
    ...(finalStatus === 'succeeded' ? { lastSuccessAt: now } : {}),
    lastError: nextError,
  })
}

const storeDocumentArgs = {
  sourceId: v.id('sources'),
  url: v.string(),
  title: v.string(),
  text: v.string(),
  truncated: v.boolean(),
  contentHash: v.string(),
  publishedDate: v.optional(v.string()),
  storageId: v.optional(v.id('_storage')),
  fetchMethod: v.optional(documentFetchMethod),
  firecrawlCredits: v.optional(v.number()),
  parsedPages: v.optional(v.number()),
  emptyPages: v.optional(v.number()),
}

// Atomically stores a fetched document, clears its in-flight attempt (or marks
// duplicate permanently), updates run progress, and enqueues the receipt
// pipeline in the same transaction so a crash can never leave an orphaned doc.
export const storeDocumentAndProcess = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    ...storeDocumentArgs,
  },
  returns: v.union(v.id('sourceDocuments'), v.null()),
  handler: async (ctx, args) => {
    const { runId, ...doc } = args
    const now = Date.now()
    const attempt = await ctx.db
      .query('sourceFetchAttempts')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', doc.sourceId).eq('url', doc.url),
      )
      .first()

    const byUrl = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', doc.sourceId).eq('url', doc.url),
      )
      .first()
    const byHash = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_contentHash', (q) =>
        q.eq('sourceId', doc.sourceId).eq('contentHash', doc.contentHash),
      )
      .first()

    if (byUrl || byHash) {
      // Permanently mark duplicate URLs so another URL with identical text
      // does not keep re-downloading or burning Firecrawl credits on every run.
      if (attempt) {
        await ctx.db.patch('sourceFetchAttempts', attempt._id, {
          outcome: 'duplicate',
          retryAfter: PERMANENT_SKIP_MS,
          updatedAt: now,
        })
      } else {
        await ctx.db.insert('sourceFetchAttempts', {
          sourceId: doc.sourceId,
          url: doc.url,
          outcome: 'duplicate',
          attempts: 1,
          retryAfter: PERMANENT_SKIP_MS,
          updatedAt: now,
        })
      }
      await finalizeRunIfDone(ctx, runId, {})
      return null
    }

    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId: doc.sourceId,
      url: doc.url,
      title: doc.title.slice(0, 300),
      contentHash: doc.contentHash,
      extractedText: doc.text,
      extractedTextTruncated: doc.truncated,
      ...(doc.publishedDate === undefined
        ? {}
        : { publishedDate: doc.publishedDate }),
      ...(doc.storageId === undefined ? {} : { storageId: doc.storageId }),
      ...(doc.fetchMethod === undefined
        ? {}
        : { fetchMethod: doc.fetchMethod }),
      ...(doc.firecrawlCredits === undefined
        ? {}
        : { firecrawlCredits: doc.firecrawlCredits }),
      ...(doc.parsedPages === undefined
        ? {}
        : { parsedPages: doc.parsedPages }),
      ...(doc.emptyPages === undefined ? {} : { emptyPages: doc.emptyPages }),
      fetchedAt: now,
      status: 'fetched',
    })

    if (attempt) {
      await ctx.db.delete('sourceFetchAttempts', attempt._id)
    }

    await ctx.scheduler.runAfter(0, internal.sources.run.processForRun, {
      runId,
      documentId,
    })

    await finalizeRunIfDone(ctx, runId, { docsAdded: 1 })
    return documentId
  },
})

// Records a failed or skipped document fetch, applies exponential backoff to
// failed URLs, and finalizes the ingestion run when the last worker completes.
export const completeFetchAttempt = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    sourceId: v.id('sources'),
    url: v.string(),
    outcome: v.union(v.literal('failed'), v.literal('skipped')),
    problem: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now()
    const attempt = await ctx.db
      .query('sourceFetchAttempts')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', args.sourceId).eq('url', args.url),
      )
      .first()

    if (args.outcome === 'failed') {
      const attempts = (attempt?.attempts ?? 0) + 1
      const backoff = Math.min(
        MAX_RETRY_BACKOFF_MS,
        BASE_RETRY_BACKOFF_MS * Math.pow(2, attempts - 1),
      )
      const lastError = args.problem?.slice(0, 300)
      if (attempt) {
        await ctx.db.patch('sourceFetchAttempts', attempt._id, {
          outcome: 'failed',
          attempts,
          retryAfter: now + backoff,
          lastError,
          updatedAt: now,
        })
      } else {
        await ctx.db.insert('sourceFetchAttempts', {
          sourceId: args.sourceId,
          url: args.url,
          outcome: 'failed',
          attempts,
          retryAfter: now + backoff,
          lastError,
          updatedAt: now,
        })
      }
      await finalizeRunIfDone(ctx, args.runId, {
        failedAdded: 1,
        problem: args.problem,
      })
      return null
    }

    if (attempt && attempt.outcome === 'in_flight') {
      await ctx.db.delete('sourceFetchAttempts', attempt._id)
    }
    await finalizeRunIfDone(ctx, args.runId, {})
    return null
  },
})

export const finishRun = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    status: v.union(v.literal('succeeded'), v.literal('failed')),
    docsFound: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get('ingestionRuns', args.runId)
    if (!run) return null
    const now = Date.now()
    const error = args.error?.slice(0, 1_000)
    await ctx.db.patch('ingestionRuns', run._id, {
      status: args.status,
      finishedAt: now,
      pendingFetches: 0,
      ...(args.docsFound === undefined ? {} : { docsFound: args.docsFound }),
      ...(error === undefined ? {} : { error }),
    })
    const source = await ctx.db.get('sources', run.sourceId)
    if (!source) return null
    await ctx.db.patch('sources', source._id, {
      ...(source.status === 'paused'
        ? {}
        : { status: args.status === 'succeeded' ? 'active' : 'failing' }),
      ...(args.status === 'succeeded' ? { lastSuccessAt: now } : {}),
      lastError: error ?? run.error,
    })
    return null
  },
})

// Adds one document's pipeline result to its run, including extraction
// failures so Studio surfaces them separately from flagged receipt drafts.
export const recordDocumentResult = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    reviewStates: v.array(reviewState),
    documentFailed: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get('ingestionRuns', args.runId)
    if (!run) return null
    const counts = run.receiptCounts ?? { verified: 0, flagged: 0, pending: 0 }
    for (const state of args.reviewStates) counts[state] += 1
    await ctx.db.patch('ingestionRuns', run._id, {
      receiptsCreated: run.receiptsCreated + args.reviewStates.length,
      receiptCounts: counts,
      failedExtractions:
        (run.failedExtractions ?? 0) + (args.documentFailed ? 1 : 0),
    })
    return null
  },
})
