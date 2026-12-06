import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import {
  internalAction,
  internalMutation,
  internalQuery,
} from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import schema from '../schema'
import type { ReceiptDraft } from '../validators'
import { reviewState } from '../validators'
import {
  pipelineSummary,
  processDocumentWith,
  receiptFields,
  reviewAndDecide,
} from './pipeline'
import { SMOKE_DOCUMENT } from './smokeFixture'
import { slugify } from './validation'

// Dev smoke for the whole pipeline. Run from the CLI, never on a schedule:
//   npx convex run receipts/smoke:run
//   npx convex run receipts/smoke:plantFalseFigure '{"receiptId":"..."}'
// Each run spends a few cents from the 'sources' allowance.

const SMOKE_SOURCE_SLUG = 'smoke-lla-ebr-tax-collector'

export const insertFixture = internalMutation({
  args: {},
  returns: v.id('sourceDocuments'),
  handler: async (ctx) => {
    let source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', SMOKE_SOURCE_SLUG))
      .unique()
    if (!source) {
      const sourceId = await ctx.db.insert('sources', {
        slug: SMOKE_SOURCE_SLUG,
        name: 'Louisiana Legislative Auditor (smoke fixture)',
        jurisdictionSlug: 'east-baton-rouge-parish',
        category: 'audit',
        rootUrl: 'https://lla.la.gov',
        allowedHosts: ['lla.la.gov', 'app.lla.la.gov'],
        adapterType: 'smoke_fixture',
        cadenceHours: 24,
        status: 'paused',
      })
      source = await ctx.db.get('sources', sourceId)
    }
    return await ctx.db.insert('sourceDocuments', {
      sourceId: source!._id,
      url: SMOKE_DOCUMENT.url,
      title: SMOKE_DOCUMENT.title,
      contentHash: await sha256HexOfText(SMOKE_DOCUMENT.text),
      extractedText: SMOKE_DOCUMENT.text,
      extractedTextTruncated: false,
      publishedDate: SMOKE_DOCUMENT.publishedDate,
      fetchedAt: Date.now(),
      status: 'fetched',
    })
  },
})

export const run = internalAction({
  args: {},
  returns: v.object({
    documentId: v.id('sourceDocuments'),
    summary: pipelineSummary,
  }),
  handler: async (ctx) => {
    const documentId: Id<'sourceDocuments'> = await ctx.runMutation(
      internal.receipts.smoke.insertFixture,
      {},
    )
    return { documentId, summary: await processDocumentWith(ctx, documentId) }
  },
})

export const receiptWithDocument = internalQuery({
  args: { receiptId: v.id('receipts') },
  returns: v.union(
    v.null(),
    v.object({
      receipt: schema.doc('receipts'),
      documentId: v.id('sourceDocuments'),
    }),
  ),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    return receipt === null ? null : { receipt, documentId: receipt.documentId }
  },
})

export function draftFromReceipt(receipt: Doc<'receipts'>): ReceiptDraft {
  return {
    headline: receipt.headline,
    category: receipt.category,
    tldrBullets: receipt.tldrBullets,
    moneyImpact: {
      amountUsd: receipt.moneyImpact.amountUsd ?? null,
      summary: receipt.moneyImpact.summary,
    },
    whoIsAffected: receipt.whoIsAffected,
    status: receipt.status,
    nextDeadline: {
      date: receipt.nextDeadline.date ?? null,
      action: receipt.nextDeadline.action ?? null,
    },
    citizenHeatScore: receipt.citizenHeatScore,
    heatSignals: receipt.heatSignals,
    heatReason: receipt.heatReason,
    citations: receipt.citations.map(({ quote, pageOrSection }) => ({
      quote,
      pageOrSection,
    })),
    videoBrief: receipt.videoBrief,
  }
}

// Plants a dollar figure the document never states into the headline and
// first bullet, leaves amountUsd alone so the code checks pass, and runs only
// the reviewer. The reviewer has to catch it.
export const plantFalseFigure = internalAction({
  args: { receiptId: v.id('receipts') },
  returns: v.object({
    slug: v.string(),
    reviewState,
    reviewNotes: v.string(),
    plantedHeadline: v.string(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    slug: string
    reviewState: Doc<'receipts'>['reviewState']
    reviewNotes: string
    plantedHeadline: string
  }> => {
    const found: {
      receipt: Doc<'receipts'>
      documentId: Id<'sourceDocuments'>
    } | null = await ctx.runQuery(
      internal.receipts.smoke.receiptWithDocument,
      args,
    )
    if (!found) throw new Error('Receipt not found.')
    const document = await ctx.runQuery(internal.receipts.store.loadDocument, {
      documentId: found.documentId,
    })
    if (!document) throw new Error('Document not found.')
    const planted = '$9.4 million'
    const draft = draftFromReceipt(found.receipt)
    const plantedDraft: ReceiptDraft = {
      ...draft,
      headline: `${planted} in tax money is stuck in court`.slice(0, 100),
      tldrBullets: [
        `A court is holding ${planted} in property tax money.`,
        ...draft.tldrBullets.slice(1),
      ],
    }
    const reviewed = await reviewAndDecide(ctx, document, plantedDraft)
    const { slug } = await ctx.runMutation(
      internal.receipts.store.saveReceipt,
      {
        baseSlug: `${slugify(plantedDraft.headline)}-planted`,
        receipt: receiptFields(
          document,
          plantedDraft,
          found.receipt.extractionModel,
          reviewed,
        ),
      },
    )
    return {
      slug,
      reviewState: reviewed.decision.reviewState,
      reviewNotes: reviewed.decision.reviewNotes,
      plantedHeadline: plantedDraft.headline,
    }
  },
})

export const usageForDocument = internalQuery({
  args: { documentId: v.id('sourceDocuments') },
  returns: v.array(schema.doc('aiUsageLogs')),
  handler: async (ctx, args) => {
    const recent = await ctx.db
      .query('aiUsageLogs')
      .withIndex('by_createdAt')
      .order('desc')
      .take(50)
    return recent.filter((row) => row.documentId === args.documentId)
  },
})
