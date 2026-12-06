import { v } from 'convex/values'

import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import schema from '../schema'
import { jurisdictionSlug, sourceCategory } from '../validators'
import { isValidSlug } from './validation'

export const documentForPipeline = v.object({
  documentId: v.id('sourceDocuments'),
  sourceId: v.id('sources'),
  sourceName: v.string(),
  jurisdictionSlug,
  sourceCategory,
  title: v.string(),
  url: v.string(),
  publishedDate: v.union(v.string(), v.null()),
  text: v.string(),
  textTruncated: v.boolean(),
})

export const loadDocument = internalQuery({
  args: { documentId: v.id('sourceDocuments') },
  returns: v.union(documentForPipeline, v.null()),
  handler: async (ctx, args) => {
    const document = await ctx.db.get('sourceDocuments', args.documentId)
    if (!document) return null
    const source = await ctx.db.get('sources', document.sourceId)
    if (!source) return null
    return {
      documentId: document._id,
      sourceId: source._id,
      sourceName: source.name,
      jurisdictionSlug: source.jurisdictionSlug,
      sourceCategory: source.category,
      title: document.title,
      url: document.url,
      publishedDate: document.publishedDate ?? null,
      text: document.extractedText,
      textTruncated: document.extractedTextTruncated,
    }
  },
})

// Only a fresh or failed document can start a run, and only one run at a
// time. A document that already has receipts never runs again.
export const claimDocument = internalMutation({
  args: { documentId: v.id('sourceDocuments') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const document = await ctx.db.get('sourceDocuments', args.documentId)
    if (!document) return false
    if (document.status !== 'fetched' && document.status !== 'failed') {
      return false
    }
    const existing = await ctx.db
      .query('receipts')
      .withIndex('by_documentId', (q) => q.eq('documentId', args.documentId))
      .first()
    if (existing) return false
    await ctx.db.patch('sourceDocuments', document._id, {
      status: 'extracting',
      statusDetail: undefined,
    })
    return true
  },
})

export const finishDocument = internalMutation({
  args: {
    documentId: v.id('sourceDocuments'),
    status: v.union(
      v.literal('extracted'),
      v.literal('no_receipts'),
      v.literal('failed'),
    ),
    detail: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch('sourceDocuments', args.documentId, {
      status: args.status,
      statusDetail: args.detail?.slice(0, 1_000),
    })
    return null
  },
})

const newReceipt = schema.tables.receipts.validator.omit(
  'slug',
  'publishedAt',
  'trackerIds',
  'filmedStatus',
)

export const saveReceipt = internalMutation({
  args: { baseSlug: v.string(), receipt: newReceipt },
  returns: v.object({ receiptId: v.id('receipts'), slug: v.string() }),
  handler: async (ctx, args) => {
    const slug = await uniqueSlug(ctx, args.baseSlug)
    const receiptId = await ctx.db.insert('receipts', {
      ...args.receipt,
      slug,
      trackerIds: [],
      filmedStatus: 'unfilmed',
      ...(args.receipt.reviewState === 'verified'
        ? { publishedAt: Date.now() }
        : {}),
    })
    return { receiptId, slug }
  },
})

async function uniqueSlug(ctx: MutationCtx, baseSlug: string): Promise<string> {
  if (!isValidSlug(baseSlug)) throw new Error(`Invalid slug: ${baseSlug}`)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = attempt === 0 ? baseSlug : `${baseSlug}-${attempt + 1}`
    const taken = await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', candidate))
      .unique()
    if (!taken) return candidate
  }
  throw new Error(`No free slug near ${baseSlug}`)
}

// Keeps trackerIds and the trackerReceipts index in step. Join rows exist
// only while the receipt is verified, so tracker pages start from verified
// receipts. Wave 3 tracker matching calls this.
export const setReceiptTrackers = internalMutation({
  args: { receiptId: v.id('receipts'), trackerIds: v.array(v.id('trackers')) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (!receipt) throw new Error('Receipt not found.')
    const trackerIds = [...new Set(args.trackerIds)].slice(0, 5) as Array<
      Id<'trackers'>
    >
    for (const trackerId of trackerIds) {
      if (!(await ctx.db.get('trackers', trackerId))) {
        throw new Error('Tracker not found.')
      }
    }
    await ctx.db.patch('receipts', receipt._id, { trackerIds })
    const existing = await ctx.db
      .query('trackerReceipts')
      .withIndex('by_receiptId', (q) => q.eq('receiptId', receipt._id))
      .take(10)
    for (const row of existing) await ctx.db.delete('trackerReceipts', row._id)
    if (
      receipt.reviewState === 'verified' &&
      receipt.publishedAt !== undefined
    ) {
      for (const trackerId of trackerIds) {
        await ctx.db.insert('trackerReceipts', {
          trackerId,
          receiptId: receipt._id,
          publishedAt: receipt.publishedAt,
        })
      }
    }
    return null
  },
})
