import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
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

// Failed records include the full PDF text. Stop well below the transaction
// byte limit and report when the displayed counts are lower bounds.
const FAILED_DOCUMENTS_SCAN_LIMIT = 200

// An upstream exception may contain a request URL or provider response.
function failureReason(detail: string | undefined) {
  if (/allowance|budget_exceeded/i.test(detail ?? '')) {
    return 'Check the sources AI allowance before retrying.'
  }
  if (detail?.startsWith('Triage stopped')) return 'Triage stopped.'
  if (detail?.startsWith('Saving receipts failed'))
    return 'Could not save receipts.'
  return 'Could not extract receipts.'
}

const runView = v.object({
  startedAt: v.number(),
  finishedAt: v.optional(v.number()),
  status: ingestionRunStatus,
  docsFound: v.number(),
  pendingFetches: v.number(),
  failedFetches: v.number(),
  failedExtractions: v.number(),
  hasPartialFailure: v.boolean(),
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

const failedDocumentsView = v.object({
  count: v.number(),
  latestTitle: v.optional(v.string()),
  latestDetail: v.optional(v.string()),
  latestFetchedAt: v.optional(v.number()),
  scanCapped: v.boolean(),
})

const healthRow = v.object({
  slug: v.string(),
  name: v.string(),
  jurisdictionSlug,
  category: sourceCategory,
  cadenceHours: v.number(),
  status: v.union(sourceStatus, v.literal('not_seeded')),
  lastSuccessAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
  failedDocuments: failedDocumentsView,
  lastRun: v.union(runView, v.null()),
})

// Owner screen: the registry's sources with their last run, partial listing or
// fetch errors on succeeded runs, and any stored sourceDocuments whose
// extraction failed (kept distinct from flagged receipt drafts).
export const health = query({
  args: {},
  returns: v.array(healthRow),
  handler: async (ctx): Promise<Array<Infer<typeof healthRow>>> => {
    await requireOwner(ctx)
    const failedDocs = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_status_and_fetchedAt', (q) => q.eq('status', 'failed'))
      .order('desc')
      .paginate({
        numItems: FAILED_DOCUMENTS_SCAN_LIMIT,
        maximumBytesRead: 4 * 1024 * 1024,
        cursor: null,
      })
    const scanCapped = !failedDocs.isDone
    const failedBySource = new Map<
      Id<'sources'>,
      Infer<typeof failedDocumentsView>
    >()
    for (const doc of failedDocs.page) {
      const entry = failedBySource.get(doc.sourceId)
      if (!entry) {
        failedBySource.set(doc.sourceId, {
          count: 1,
          latestTitle: doc.title,
          latestDetail: failureReason(doc.statusDetail),
          scanCapped,
          latestFetchedAt: doc.fetchedAt,
        })
      } else {
        entry.count += 1
      }
    }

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
        rows.push({
          ...base,
          status: 'not_seeded' as const,
          failedDocuments: { count: 0, scanCapped },
          lastRun: null,
        })
        continue
      }
      const run = await ctx.db
        .query('ingestionRuns')
        .withIndex('by_sourceId_and_startedAt', (q) =>
          q.eq('sourceId', source._id),
        )
        .order('desc')
        .first()
      const failed = failedBySource.get(source._id)
      const failedFetches = run?.failedFetches ?? 0
      const pendingFetches = run?.pendingFetches ?? 0
      const failedExtractions = run?.failedExtractions ?? 0
      const hasPartialFailure =
        run !== null &&
        run.status === 'succeeded' &&
        (failedFetches > 0 ||
          failedExtractions > 0 ||
          (run.error !== undefined && run.error.trim().length > 0))
      rows.push({
        ...base,
        status: source.status,
        ...(source.lastSuccessAt === undefined
          ? {}
          : { lastSuccessAt: source.lastSuccessAt }),
        ...(source.lastError === undefined
          ? {}
          : { lastError: source.lastError }),
        failedDocuments: failed ?? { count: 0, scanCapped },
        lastRun: run
          ? {
              startedAt: run.startedAt,
              ...(run.finishedAt === undefined
                ? {}
                : { finishedAt: run.finishedAt }),
              status: run.status,
              docsFound: run.docsFound,
              pendingFetches,
              failedFetches,
              failedExtractions,
              hasPartialFailure,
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
