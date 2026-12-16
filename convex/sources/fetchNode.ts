'use node'

import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { env, internalAction } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { result as budgetResult } from '../receipts/budgetRepair'
import { documentFetchMethod } from '../validators'
import { extractPublishedDate, fetchDocument, FirecrawlError } from './adapters'
import { monthKeyFor } from './firecrawlLedger'
import {
  fetchAllowed,
  isPdfBytes,
  MAX_PDF_BYTES,
  readBoundedBytes,
  USER_AGENT,
} from './http'
import { extractPdfText, MAX_PDF_PAGES } from './pdfText'
import { sourceConfig } from './registry'

const fetchResult = v.object({
  status: v.union(
    v.literal('stored'),
    v.literal('duplicate'),
    v.literal('skipped'),
    v.literal('failed'),
  ),
  documentId: v.optional(v.id('sourceDocuments')),
  fetchMethod: v.optional(documentFetchMethod),
  firecrawlCredits: v.number(),
  error: v.optional(v.string()),
})
type FetchResult = Infer<typeof fetchResult>

// Fetches one candidate document inside a dedicated Node action so every PDF
// gets its own 512 MiB heap and 10-minute budget, and raw PDF bytes never
// cross the Convex action boundary.
//
// Retrieval waterfall:
// 1. Direct HTTP download (streaming 25 MiB cap) + Convex File Storage archive
//    (ONLY when %PDF magic bytes verify) + sequential page-by-page unpdf
//    extraction with [[Page N]] markers (0 Firecrawl credits).
// 2. Firecrawl Cloud fallback ONLY when direct fetch fails/blocks, the file is
//    not a PDF, or unpdf detects a scanned / garbled / mixed-scan packet.
//    Forces OCR mode when direct extraction already proved a bad text layer.
//    Protected by atomic reserve-then-settle monthly credit caps reserving the
//    maximum billable cost (MAX_PDF_PAGES unless direct fetch proved HTML).
export const fetchAndStore = internalAction({
  args: {
    runId: v.id('ingestionRuns'),
    sourceSlug: v.string(),
    sourceId: v.id('sources'),
    url: v.string(),
    title: v.string(),
    publishedDate: v.optional(v.string()),
  },
  returns: fetchResult,
  handler: async (ctx, args): Promise<FetchResult> => {
    const config = sourceConfig(args.sourceSlug)
    if (!config) {
      const problem = `Unknown source ${args.sourceSlug}.`
      await ctx.runMutation(internal.sources.store.completeFetchAttempt, {
        runId: args.runId,
        sourceId: args.sourceId,
        url: args.url,
        outcome: 'failed',
        problem,
      })
      return { status: 'failed', firecrawlCredits: 0, error: problem }
    }

    const paused = await ctx.runQuery(internal.sources.store.isSourcePaused, {
      sourceId: args.sourceId,
    })
    if (paused) {
      await ctx.runMutation(internal.sources.store.completeFetchAttempt, {
        runId: args.runId,
        sourceId: args.sourceId,
        url: args.url,
        outcome: 'skipped',
      })
      return { status: 'skipped', firecrawlCredits: 0 }
    }

    const policy = config.firecrawl ?? 'auto'
    let storageId: Id<'_storage'> | undefined
    let directError: string | null = null
    let knownHtml = false
    let needsForcedOcr = false
    let parsedPages: number | undefined
    let emptyPages: number | undefined

    const cleanupStorage = async () => {
      if (storageId !== undefined) {
        await ctx.storage.delete(storageId).catch(() => {})
        storageId = undefined
      }
    }

    const fail = async (message: string): Promise<FetchResult> => {
      await cleanupStorage()
      const problem = `${args.url}: ${message}`.slice(0, 300)
      await ctx.runMutation(internal.sources.store.completeFetchAttempt, {
        runId: args.runId,
        sourceId: args.sourceId,
        url: args.url,
        outcome: 'failed',
        problem,
      })
      return { status: 'failed', firecrawlCredits: 0, error: problem }
    }

    // Tier 1: Direct HTTP + born-digital PDF extraction (0 Firecrawl credits).
    if (policy !== 'always') {
      try {
        const { response } = await fetchAllowed(
          args.url,
          { headers: { 'User-Agent': USER_AGENT } },
          config.allowedHosts,
          30_000,
        )
        if (!response.ok) {
          directError = `HTTP ${response.status}`
        } else {
          const contentType = (
            response.headers.get('content-type') ?? ''
          ).toLowerCase()
          const bytes = await readBoundedBytes(response, args.url, MAX_PDF_BYTES)
          // Only archive and parse as PDF when the actual magic bytes are %PDF.
          if (isPdfBytes(bytes)) {
            const pdfBlob = new Blob([bytes.slice()], {
              type: 'application/pdf',
            })
            storageId = await ctx.storage.store(pdfBlob)

            const extracted = await extractPdfText(bytes, MAX_PDF_PAGES)
            parsedPages = extracted.parsedPages
            emptyPages = extracted.emptyPages

            if (!extracted.needsOcrFallback) {
              const inferredDate =
                args.publishedDate ??
                extractPublishedDate('', extracted.text.slice(0, 600))
              const documentId = await ctx.runMutation(
                internal.sources.store.storeDocumentAndProcess,
                {
                  runId: args.runId,
                  sourceId: args.sourceId,
                  url: args.url,
                  title: args.title || args.url,
                  text: extracted.text,
                  truncated: extracted.truncated,
                  contentHash: await sha256HexOfText(extracted.text),
                  ...(inferredDate === undefined
                    ? {}
                    : { publishedDate: inferredDate }),
                  storageId,
                  fetchMethod: 'direct_pdf',
                  firecrawlCredits: 0,
                  parsedPages: extracted.parsedPages,
                  emptyPages: extracted.emptyPages,
                },
              )
              if (documentId === null) {
                await cleanupStorage()
                return {
                  status: 'duplicate',
                  fetchMethod: 'direct_pdf',
                  firecrawlCredits: 0,
                }
              }
              return {
                status: 'stored',
                documentId,
                fetchMethod: 'direct_pdf',
                firecrawlCredits: 0,
              }
            }
            needsForcedOcr = true
            directError = `PDF needs OCR (${extracted.emptyPages}/${extracted.parsedPages} low-text pages or garbled encoding)`
          } else {
            if (contentType.includes('text/html')) knownHtml = true
            directError = `non-PDF content (${contentType || 'unknown'})`
          }
        }
      } catch (error) {
        directError = errorText(error)
      }
    }

    // Tier 2: Firecrawl Cloud fallback (only when allowed by policy).
    if (policy === 'never') {
      return await fail(
        `Direct PDF extraction failed and Firecrawl is disabled (${directError ?? 'unknown error'}).`,
      )
    }
    const apiKey = env.FIRECRAWL_API_KEY?.trim()
    if (!apiKey) {
      return await fail(
        `Direct fetch needed Firecrawl fallback (${directError ?? 'policy=always'}), but FIRECRAWL_API_KEY is not set.`,
      )
    }

    // Reserve the maximum billable cost for the parser options we send
    // (MAX_PDF_PAGES unless direct fetch already proved an HTML response) so
    // extensionless CivicClerk/Legistar/CivicPlus URLs can never overrun the cap.
    const month = monthKeyFor(Date.now())
    const reserved = knownHtml ? 1 : MAX_PDF_PAGES
    const reservation = await ctx.runMutation(
      internal.sources.firecrawlLedger.reserveCredits,
      { month, credits: reserved },
    )
    if (!reservation.reserved) {
      return await fail(
        `Monthly Firecrawl credit cap reached (${reservation.creditsCharged}/${reservation.cap} for ${month}).`,
      )
    }

    try {
      const fetched = await fetchDocument(config, args.url, apiKey, {
        pdfMode: needsForcedOcr ? 'ocr' : 'auto',
      })
      await ctx.runMutation(internal.sources.firecrawlLedger.settleCredits, {
        month,
        reserved,
        actual: fetched.creditsUsed,
      })
      const inferredDate =
        args.publishedDate ??
        extractPublishedDate('', fetched.text.slice(0, 600))
      const documentId = await ctx.runMutation(
        internal.sources.store.storeDocumentAndProcess,
        {
          runId: args.runId,
          sourceId: args.sourceId,
          url: args.url,
          title: args.title || args.url,
          text: fetched.text,
          truncated: fetched.truncated,
          contentHash: await sha256HexOfText(fetched.text),
          ...(inferredDate === undefined ? {} : { publishedDate: inferredDate }),
          ...(storageId === undefined ? {} : { storageId }),
          fetchMethod: 'firecrawl',
          firecrawlCredits: fetched.creditsUsed,
          ...(parsedPages === undefined ? {} : { parsedPages }),
          ...(emptyPages === undefined ? {} : { emptyPages }),
        },
      )
      if (documentId === null) {
        await cleanupStorage()
        return {
          status: 'duplicate',
          fetchMethod: 'firecrawl',
          firecrawlCredits: fetched.creditsUsed,
        }
      }
      return {
        status: 'stored',
        documentId,
        fetchMethod: 'firecrawl',
        firecrawlCredits: fetched.creditsUsed,
      }
    } catch (error) {
      // Only release the reservation if Firecrawl clearly rejected the call
      // before billing credits; ambiguous timeouts keep the conservative hold.
      if (error instanceof FirecrawlError && error.noBilling) {
        await ctx.runMutation(internal.sources.firecrawlLedger.settleCredits, {
          month,
          reserved,
          actual: 0,
        })
      }
      return await fail(errorText(error))
    }
  },
})

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

// Preview with {}. Passing {commit:true} applies both corrections atomically.
export const repairLafayetteBudgets = internalAction({
  args: { commit: v.optional(v.boolean()) },
  returns: budgetResult,
  handler: async (ctx, { commit }): Promise<Infer<typeof budgetResult>> => {
    const archives = await ctx.runQuery(
      internal.receipts.budgetRepair.archives,
      {},
    )
    const texts: string[] = []
    for (const { storageId } of archives) {
      const file = await ctx.storage.get(storageId)
      if (!file) throw new Error('Missing archived PDF')
      const extracted = await extractPdfText(
        new Uint8Array(await file.arrayBuffer()),
      )
      texts.push(extracted.text)
    }
    return ctx.runMutation(internal.receipts.budgetRepair.apply, {
      commit: commit === true,
      texts,
    })
  },
})
