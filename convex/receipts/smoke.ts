import { literals } from 'convex-helpers/validators'
import type { Infer } from 'convex/values'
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
  draftFromReceipt,
  pipelineSummary,
  processDocumentWith,
  reviewAndDecide,
} from './pipeline'
import { SMOKE_FIXTURE_KEYS, SMOKE_FIXTURES } from './smokeFixture'

// Dev smoke for the whole pipeline. Run from the CLI on dev only, never on a
// schedule:
//   npx convex run receipts/smoke:run '{"fixture":"lla_ebr_tax","effort":"low"}'
//   npx convex run receipts/smoke:plantFalseClaim '{"receiptId":"...","variant":"dollar"}'
//   npx convex run receipts/smoke:removePlantedReceipts
//   npx convex run receipts/smoke:usageForDocument '{"documentId":"..."}'
// Each run spends a few cents from the 'sources' allowance.

const fixtureKey = literals(...SMOKE_FIXTURE_KEYS)

export const insertFixture = internalMutation({
  args: { fixture: fixtureKey },
  returns: v.id('sourceDocuments'),
  handler: async (ctx, args) => {
    const fixture = SMOKE_FIXTURES[args.fixture]
    let source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', fixture.source.slug))
      .unique()
    if (!source) {
      const sourceId = await ctx.db.insert('sources', {
        ...fixture.source,
        adapterType: 'smoke_fixture',
        cadenceHours: 24,
        status: 'paused',
      })
      source = await ctx.db.get('sources', sourceId)
    }
    return await ctx.db.insert('sourceDocuments', {
      sourceId: source!._id,
      url: fixture.url,
      title: fixture.title,
      contentHash: await sha256HexOfText(fixture.text),
      extractedText: fixture.text,
      extractedTextTruncated: false,
      publishedDate: fixture.publishedDate,
      fetchedAt: Date.now(),
      status: 'fetched',
    })
  },
})

export const run = internalAction({
  args: {
    fixture: fixtureKey,
    effort: v.optional(literals('low', 'medium', 'high')),
  },
  returns: v.object({
    documentId: v.id('sourceDocuments'),
    summary: pipelineSummary,
  }),
  handler: async (ctx, args) => {
    const documentId: Id<'sourceDocuments'> = await ctx.runMutation(
      internal.receipts.smoke.insertFixture,
      { fixture: args.fixture },
    )
    return {
      documentId,
      summary: await processDocumentWith(ctx, documentId, {
        ...(args.effort === undefined ? {} : { extractionEffort: args.effort }),
      }),
    }
  },
})

export const receiptWithDocument = internalQuery({
  args: { receiptId: v.id('receipts') },
  returns: v.union(v.null(), schema.doc('receipts')),
  handler: async (ctx, args) => await ctx.db.get('receipts', args.receiptId),
})

// Removes rows the older plant smoke saved. Their slugs end in "-planted"
// or hold "-planted-". Dev only; run once from the CLI.
export const removePlantedReceipts = internalMutation({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const removed: string[] = []
    for await (const receipt of ctx.db.query('receipts')) {
      if (!/-planted(?:-|$)/.test(receipt.slug)) continue
      await ctx.db.delete('receipts', receipt._id)
      removed.push(receipt.slug)
    }
    return removed
  },
})

const PLANTED_FIGURE = '$9.4 million'
const PLANTED_CLAIM =
  'A judge ordered all of this money paid out on May 1, 2026.'

function plant(draft: ReceiptDraft, variant: 'dollar' | 'claim') {
  if (variant === 'dollar') {
    return {
      ...draft,
      headline: `${PLANTED_FIGURE} in tax money is stuck in court`,
      tldrBullets: [
        `A court is holding ${PLANTED_FIGURE} in property tax money.`,
        ...draft.tldrBullets.slice(1),
      ],
    }
  }
  return {
    ...draft,
    tldrBullets: [PLANTED_CLAIM, ...draft.tldrBullets.slice(1)],
  }
}

// Plants a false statement into a copy of a real receipt's draft and runs
// the live gate on it, in memory. 'dollar' plants a figure the record never
// states, which the code backstop must catch before any reviewer runs.
// 'claim' plants a false sentence with no dollar figure, which only the
// reviewer can catch. Nothing is written to receipts, so a planted draft
// can never publish or be left behind. Public-query exclusion of flagged
// and pending rows is proven in convex-test instead (pipeline.test.ts).
const plantResult = v.object({
  reviewState,
  reviewNotes: v.string(),
  reviewerRan: v.boolean(),
})

export const plantFalseClaim = internalAction({
  args: {
    receiptId: v.id('receipts'),
    variant: literals('dollar', 'claim'),
  },
  returns: plantResult,
  handler: async (ctx, args): Promise<Infer<typeof plantResult>> => {
    const receipt: Doc<'receipts'> | null = await ctx.runQuery(
      internal.receipts.smoke.receiptWithDocument,
      { receiptId: args.receiptId },
    )
    if (!receipt) throw new Error('Receipt not found.')
    const document = await ctx.runQuery(internal.receipts.store.loadDocument, {
      documentId: receipt.documentId,
    })
    if (!document) throw new Error('Document not found.')
    const draft = plant(draftFromReceipt(receipt), args.variant)
    const reviewed = await reviewAndDecide(ctx, document, draft)
    return {
      reviewState: reviewed.decision.reviewState,
      reviewNotes: reviewed.decision.reviewNotes,
      reviewerRan: reviewed.reviewModel !== null,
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
      .take(100)
    return recent.filter((row) => row.documentId === args.documentId)
  },
})

export const receiptsForDocument = internalQuery({
  args: { documentId: v.id('sourceDocuments') },
  returns: v.array(schema.doc('receipts')),
  handler: async (ctx, args) =>
    await ctx.db
      .query('receipts')
      .withIndex('by_documentId', (q) => q.eq('documentId', args.documentId))
      .take(10),
})
