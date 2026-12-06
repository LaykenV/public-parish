import { v } from 'convex/values'

import type { Doc } from '../_generated/dataModel'
import { internalMutation, internalQuery } from '../_generated/server'
import { reviewState } from '../validators'
import { SOURCES } from './registry'

const HOUR_MS = 60 * 60 * 1000
// A run still marked running after this long died without finishing.
export const STALE_RUN_MS = 30 * 60 * 1000
// Stop before a run when less than this is left, so one document does not
// fail halfway through for lack of money.
const MIN_HEADROOM_MICROS = 500_000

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

export function isDue(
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

export const dueSources = internalQuery({
  args: { now: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const due: string[] = []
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
      if (isDue(lastRun, source.cadenceHours, args.now)) due.push(source.slug)
    }
    return due
  },
})

// Opens a run, or returns null when the source is missing or a live run
// already holds it.
export const startRun = internalMutation({
  args: { slug: v.string() },
  returns: v.union(
    v.null(),
    v.object({ runId: v.id('ingestionRuns'), sourceId: v.id('sources') }),
  ),
  handler: async (ctx, args) => {
    const source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    if (!source) return null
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
        error: 'The run stopped without finishing.',
      })
    }
    const runId = await ctx.db.insert('ingestionRuns', {
      sourceId: source._id,
      startedAt: now,
      docsFound: 0,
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

export const knownUrls = internalQuery({
  args: { sourceId: v.id('sources'), urls: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const known: string[] = []
    for (const url of args.urls.slice(0, 200)) {
      const row = await ctx.db
        .query('sourceDocuments')
        .withIndex('by_sourceId_and_url', (q) =>
          q.eq('sourceId', args.sourceId).eq('url', url),
        )
        .first()
      if (row) known.push(url)
    }
    return known
  },
})

// Stores a fetched document, or returns null when this source already has
// the URL or the same text under another URL.
export const storeDocument = internalMutation({
  args: {
    sourceId: v.id('sources'),
    runId: v.id('ingestionRuns'),
    url: v.string(),
    title: v.string(),
    text: v.string(),
    truncated: v.boolean(),
    contentHash: v.string(),
    publishedDate: v.optional(v.string()),
  },
  returns: v.union(v.id('sourceDocuments'), v.null()),
  handler: async (ctx, args) => {
    const byUrl = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', args.sourceId).eq('url', args.url),
      )
      .first()
    const byHash = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_contentHash', (q) =>
        q.eq('sourceId', args.sourceId).eq('contentHash', args.contentHash),
      )
      .first()
    if (byUrl || byHash) return null
    return await ctx.db.insert('sourceDocuments', {
      sourceId: args.sourceId,
      url: args.url,
      title: args.title.slice(0, 300),
      contentHash: args.contentHash,
      extractedText: args.text,
      extractedTextTruncated: args.truncated,
      ...(args.publishedDate === undefined
        ? {}
        : { publishedDate: args.publishedDate }),
      fetchedAt: Date.now(),
      status: 'fetched',
      ingestionRunId: args.runId,
    })
  },
})

export const finishRun = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    status: v.union(v.literal('succeeded'), v.literal('failed')),
    docsFound: v.number(),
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
      docsFound: args.docsFound,
      error,
    })
    const source = await ctx.db.get('sources', run.sourceId)
    if (!source) return null
    await ctx.db.patch('sources', source._id, {
      ...(source.status === 'paused'
        ? {}
        : { status: args.status === 'succeeded' ? 'active' : 'failing' }),
      ...(args.status === 'succeeded' ? { lastSuccessAt: now } : {}),
      lastError: error,
    })
    return null
  },
})

// Adds one document's pipeline result to its run. A stop reason, such as an
// empty allowance, is written to the run and the source.
export const recordDocumentResult = internalMutation({
  args: {
    runId: v.id('ingestionRuns'),
    reviewStates: v.array(reviewState),
    stopReason: v.optional(v.string()),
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
      ...(args.stopReason === undefined
        ? {}
        : { error: args.stopReason.slice(0, 1_000) }),
    })
    if (args.stopReason !== undefined) {
      await ctx.db.patch('sources', run.sourceId, {
        lastError: args.stopReason.slice(0, 1_000),
      })
    }
    return null
  },
})
