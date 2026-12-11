import { v } from 'convex/values'

import { internal } from '../_generated/api'
import { mutation, query } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import {
  ingestionRunStatus,
  jurisdictionSlug,
  sourceCategory,
  sourceStatus,
} from '../validators'
import { configuredMonthlyCap, monthKeyFor } from './firecrawlLedger'
import { SOURCES } from './registry'

// Owner-only source functions. All are gated by requireOwner.

const runView = v.object({
  startedAt: v.number(),
  finishedAt: v.optional(v.number()),
  status: ingestionRunStatus,
  docsFound: v.number(),
  receiptsCreated: v.number(),
  receiptCounts: v.optional(
    v.object({
      verified: v.number(),
      flagged: v.number(),
      pending: v.number(),
    }),
  ),
  error: v.optional(v.string()),
})

// Owner screen: the registry's sources with their last run.
export const health = query({
  args: {},
  returns: v.array(
    v.object({
      slug: v.string(),
      name: v.string(),
      jurisdictionSlug,
      category: sourceCategory,
      cadenceHours: v.number(),
      status: v.union(sourceStatus, v.literal('not_seeded')),
      lastSuccessAt: v.optional(v.number()),
      lastError: v.optional(v.string()),
      lastRun: v.union(runView, v.null()),
    }),
  ),
  handler: async (ctx) => {
    await requireOwner(ctx)
    const rows = []
    for (const config of SOURCES) {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', config.slug))
        .unique()
      const base = {
        slug: config.slug,
        name: config.name,
        jurisdictionSlug: config.jurisdictionSlug,
        category: config.category,
        cadenceHours: config.cadenceHours,
      }
      if (!source) {
        rows.push({ ...base, status: 'not_seeded' as const, lastRun: null })
        continue
      }
      const run = await ctx.db
        .query('ingestionRuns')
        .withIndex('by_sourceId_and_startedAt', (q) =>
          q.eq('sourceId', source._id),
        )
        .order('desc')
        .first()
      rows.push({
        ...base,
        status: source.status,
        ...(source.lastSuccessAt === undefined
          ? {}
          : { lastSuccessAt: source.lastSuccessAt }),
        ...(source.lastError === undefined
          ? {}
          : { lastError: source.lastError }),
        lastRun: run
          ? {
              startedAt: run.startedAt,
              ...(run.finishedAt === undefined
                ? {}
                : { finishedAt: run.finishedAt }),
              status: run.status,
              docsFound: run.docsFound,
              receiptsCreated: run.receiptsCreated,
              ...(run.receiptCounts === undefined
                ? {}
                : { receiptCounts: run.receiptCounts }),
              ...(run.error === undefined ? {} : { error: run.error }),
            }
          : null,
      })
    }
    return rows
  },
})

// Monthly Firecrawl fallback usage tracked on this deployment (local estimate
// against FIRECRAWL_MONTHLY_CREDIT_CAP; direct PDF parses use 0 credits).
export const firecrawlUsage = query({
  args: { now: v.number() },
  returns: v.object({
    month: v.string(),
    creditsCharged: v.number(),
    callsCount: v.number(),
    cap: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const month = monthKeyFor(args.now)
    const row = await ctx.db
      .query('firecrawlUsage')
      .withIndex('by_month', (q) => q.eq('month', month))
      .unique()
    return {
      month,
      creditsCharged: row?.creditsCharged ?? 0,
      callsCount: row?.callsCount ?? 0,
      cap: configuredMonthlyCap(),
    }
  },
})

// The "Run now" button. It spends from the sources allowance, so only the
// owner can press it.
export const runNow = mutation({
  args: { slug: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    if (!SOURCES.some((source) => source.slug === args.slug)) {
      throw new Error('Unknown source.')
    }
    await ctx.scheduler.runAfter(0, internal.sources.run.runSource, {
      slug: args.slug,
    })
    return null
  },
})
