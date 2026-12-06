import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { env, internalAction } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { processDocumentWith } from '../receipts/pipeline'
import type { FoundDocument } from './adapters'
import { fetchDocument, listDocuments } from './adapters'
import { sourceConfig } from './registry'

// Candidates looked at per listing. Older links on a page are left alone.
const CANDIDATES_PER_LISTING = 15

const runSummary = v.object({
  status: v.union(
    v.literal('succeeded'),
    v.literal('failed'),
    v.literal('skipped'),
  ),
  documentIds: v.array(v.id('sourceDocuments')),
  problems: v.array(v.string()),
})

// One source, start to finish: list, skip known URLs, fetch a few new
// documents, store them, and hand each to the receipt pipeline in its own
// action so a slow document cannot push the run past the action time limit.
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
        problems: ['The source is not seeded, or a run is already going.'],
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
    const apiKey = env.FIRECRAWL_API_KEY?.trim()
    if (!apiKey) return await fail('FIRECRAWL_API_KEY is not set.')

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
      }),
    )
    // Take turns across listings, so each body gets a document in a run.
    const queue = interleave(
      perListing.map((found) => found.filter((doc) => !known.has(doc.url))),
    )
    const documentIds: Array<Id<'sourceDocuments'>> = []
    let attempts = 0
    for (const doc of queue) {
      if (documentIds.length >= config.maxDocsPerRun) break
      if (attempts >= config.maxDocsPerRun + 2) break
      attempts += 1
      try {
        const fetched = await fetchDocument(config, doc.url, apiKey)
        const documentId = await ctx.runMutation(
          internal.sources.store.storeDocument,
          {
            sourceId,
            url: doc.url,
            title: doc.title || doc.url,
            text: fetched.text,
            truncated: fetched.truncated,
            contentHash: await sha256HexOfText(fetched.text),
            ...(doc.publishedDate === undefined
              ? {}
              : { publishedDate: doc.publishedDate }),
          },
        )
        if (documentId === null) continue
        documentIds.push(documentId)
        await ctx.scheduler.runAfter(0, internal.sources.run.processForRun, {
          runId,
          documentId,
        })
      } catch (error) {
        problems.push(`${doc.url}: ${errorText(error)}`)
      }
    }

    const status =
      documentIds.length > 0 || queue.length === 0 ? 'succeeded' : 'failed'
    await ctx.runMutation(internal.sources.store.finishRun, {
      runId,
      status,
      docsFound: documentIds.length,
      ...(problems.length === 0 ? {} : { error: problems.join(' | ') }),
    })
    return { status, documentIds, problems }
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
    const due: string[] = await ctx.runQuery(
      internal.sources.store.dueSources,
      {
        now: Date.now(),
      },
    )
    // Spread the runs out a little so they do not all hit Firecrawl at once.
    for (const [index, slug] of due.entries()) {
      await ctx.scheduler.runAfter(
        index * 30_000,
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
