import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { env, internalAction } from '../_generated/server'
import { processDocumentWith } from '../receipts/pipeline'
import type { FoundDocument } from './adapters'
import { listDocuments } from './adapters'
import { sourceConfig } from './registry'

// Candidates looked at per listing. Older links on a page are left alone.
const CANDIDATES_PER_LISTING = 15
// Cap sources launched per hourly cron tick so expanding to dozens of sources
// spreads load smoothly instead of spiking upstream portals and AI providers.
export const MAX_SOURCES_PER_TICK = 8

const runSummary = v.object({
  status: v.union(
    v.literal('succeeded'),
    v.literal('failed'),
    v.literal('skipped'),
  ),
  documentIds: v.array(v.id('sourceDocuments')),
  scheduledFetches: v.number(),
  problems: v.array(v.string()),
})

// One source, start to finish (V8): check AI spending guard, list candidate
// documents, skip known/backed-off URLs, atomically claim candidates, and fan
// out one Node fetchAndStore action per new document so each PDF gets its own
// 10-minute budget and 512 MiB heap. When fetches are scheduled, the run stays
// open ('running') until the last fetchAndStore finishes and sets final status.
// From the CLI:
//   npx convex run sources/run:runSource '{"slug":"lpsc"}'
export const runSource = internalAction({
  args: { slug: v.string() },
  returns: runSummary,
  handler: async (ctx, args): Promise<Infer<typeof runSummary>> => {
    const config = sourceConfig(args.slug)
    if (!config) throw new Error(`Unknown source ${args.slug}.`)
    const started = await ctx.runMutation(internal.sources.store.startRun, {
      slug: args.slug,
    })
    if (!started) {
      return {
        status: 'skipped' as const,
        documentIds: [],
        scheduledFetches: 0,
        problems: ['The source is not seeded, paused, or a run is already going.'],
      }
    }
    const { runId, sourceId } = started
    const fail = async (problem: string): Promise<Infer<typeof runSummary>> => {
      await ctx.runMutation(internal.sources.store.finishRun, {
        runId,
        status: 'failed',
        docsFound: 0,
        error: problem,
      })
      return {
        status: 'failed' as const,
        documentIds: [],
        scheduledFetches: 0,
        problems: [problem],
      }
    }

    const now = new Date()
    if (env.AI_SPENDING_GUARD_ENABLED !== 'true') {
      return await fail('Paid AI processing is off on this deployment.')
    }
    const stop = await ctx.runQuery(internal.sources.store.spendingStop, {
      now: now.getTime(),
    })
    if (stop !== null) return await fail(stop)

    // One failing listing does not stop the others.
    const problems: string[] = []
    const perListing: FoundDocument[][] = []
    for (const listing of config.listings) {
      try {
        const found = await listDocuments(config, listing, now)
        if (found.length === 0) problems.push(`${listing.label}: no documents.`)
        perListing.push(found.slice(0, CANDIDATES_PER_LISTING))
      } catch (error) {
        problems.push(`${listing.label}: ${errorText(error)}`)
        perListing.push([])
      }
    }
    if (perListing.every((found) => found.length === 0)) {
      return await fail(problems.join(' | ') || 'No listing returned links.')
    }

    const known = new Set(
      await ctx.runQuery(internal.sources.store.knownUrls, {
        sourceId,
        urls: perListing.flat().map((doc) => doc.url),
        now: now.getTime(),
      }),
    )
    // Take turns across listings, so each body gets a document in a run.
    const queue = interleave(
      perListing.map((found) => found.filter((doc) => !known.has(doc.url))),
    ).slice(0, config.maxDocsPerRun)

    const claimedUrls = new Set(
      await ctx.runMutation(internal.sources.store.claimFetchUrls, {
        runId,
        sourceId,
        urls: queue.map((doc) => doc.url),
        ...(problems.length === 0 ? {} : { listingError: problems.join(' | ') }),
      }),
    )
    const toFetch = queue.filter((doc) => claimedUrls.has(doc.url))

    if (toFetch.length === 0) {
      await ctx.runMutation(internal.sources.store.finishRun, {
        runId,
        status: 'succeeded',
        docsFound: 0,
        ...(problems.length === 0 ? {} : { error: problems.join(' | ') }),
      })
      return {
        status: 'succeeded',
        documentIds: [] as Array<Id<'sourceDocuments'>>,
        scheduledFetches: 0,
        problems,
      }
    }

    // Schedule each claimed document fetch in its own Node action. The run
    // stays 'running' until the final fetchAndStore worker resolves.
    for (const [index, doc] of toFetch.entries()) {
      await ctx.scheduler.runAfter(
        index * 5_000,
        internal.sources.fetchNode.fetchAndStore,
        {
          runId,
          sourceSlug: config.slug,
          sourceId,
          url: doc.url,
          title: doc.title || doc.url,
          ...(doc.publishedDate === undefined
            ? {}
            : { publishedDate: doc.publishedDate }),
        },
      )
    }

    return {
      status: 'succeeded',
      documentIds: [] as Array<Id<'sourceDocuments'>>,
      scheduledFetches: toFetch.length,
      problems,
    }
  },
})

export const processForRun = internalAction({
  args: {
    runId: v.id('ingestionRuns'),
    documentId: v.id('sourceDocuments'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const summary = await processDocumentWith(ctx, args.documentId)
    await ctx.runMutation(internal.sources.store.recordDocumentResult, {
      runId: args.runId,
      reviewStates: summary.receipts.map((receipt) => receipt.reviewState),
    })
    return null
  },
})

// The cron entry point. SOURCE_MONITORING_ENABLED must be "true", so a
// deployment never spends on a schedule by accident.
export const runDue = internalAction({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx): Promise<string[]> => {
    if (env.SOURCE_MONITORING_ENABLED !== 'true') return []
    const due: string[] = (
      await ctx.runQuery(internal.sources.store.dueSources, {
        now: Date.now(),
      })
    ).slice(0, MAX_SOURCES_PER_TICK)
    // Spread the runs out so they do not all hit upstream portals at once.
    for (const [index, slug] of due.entries()) {
      await ctx.scheduler.runAfter(
        index * 45_000,
        internal.sources.run.runSource,
        {
          slug,
        },
      )
    }
    return due
  },
})

export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = []
  const longest = Math.max(0, ...lists.map((list) => list.length))
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) if (i < list.length) out.push(list[i])
  }
  return out
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}
