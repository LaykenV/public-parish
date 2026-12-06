import { literals } from 'convex-helpers/validators'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { api, internal } from '../_generated/api'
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
import type { publicReceipt } from './public'
import {
  draftFromReceipt,
  pipelineSummary,
  processDocumentWith,
  receiptFields,
  reviewAndDecide,
} from './pipeline'
import { SMOKE_FIXTURE_KEYS, SMOKE_FIXTURES } from './smokeFixture'
import { slugify } from './validation'

// Dev smoke for the whole pipeline. Run from the CLI on dev only, never on a
// schedule:
//   npx convex run receipts/smoke:run '{"fixture":"lla_ebr_tax","effort":"low"}'
//   npx convex run receipts/smoke:plantFalseClaim '{"receiptId":"...","variant":"dollar"}'
//   npx convex run receipts/smoke:usageForDocument '{"documentId":"..."}'
// Each run spends a few cents from the 'sources' allowance.

const fixtureKey = literals(...SMOKE_FIXTURE_KEYS)
type PublicReceipt = Infer<typeof publicReceipt>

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

const plantedReceipt = schema.tables.receipts.validator.omit(
  'slug',
  'publishedAt',
  'trackerIds',
  'filmedStatus',
)

export const savePlanted = internalMutation({
  args: { slug: v.string(), receipt: plantedReceipt },
  returns: v.id('receipts'),
  handler: async (ctx, args) =>
    await ctx.db.insert('receipts', {
      ...args.receipt,
      slug: args.slug,
      trackerIds: [],
      filmedStatus: 'unfilmed',
      ...(args.receipt.reviewState === 'verified'
        ? { publishedAt: Date.now() }
        : {}),
    }),
})

export const deletePlanted = internalMutation({
  args: { receiptId: v.id('receipts') },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.delete('receipts', args.receiptId)
    return null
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

// Plants a false statement into a copy of a real receipt and runs the
// checks. 'dollar' plants a figure the record never states, which the code
// backstop must catch before any reviewer runs. 'claim' plants a false
// sentence with no dollar figure, which only the reviewer can catch. The
// planted receipt is saved, checked against every public query, and deleted
// in this same action.
const plantResult = v.object({
  reviewState,
  reviewNotes: v.string(),
  reviewerRan: v.boolean(),
  shownBySlug: v.boolean(),
  shownInFeed: v.boolean(),
  shownInSearch: v.boolean(),
  deleted: v.boolean(),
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
    const slug = `${slugify(draft.headline).slice(0, 70)}-planted-${Date.now()}`
    const plantedId: Id<'receipts'> = await ctx.runMutation(
      internal.receipts.smoke.savePlanted,
      {
        slug,
        receipt: receiptFields(
          document,
          draft,
          receipt.extractionModel,
          reviewed,
        ),
      },
    )
    try {
      const bySlug: PublicReceipt | null = await ctx.runQuery(
        api.receipts.public.bySlug,
        { slug },
      )
      const feed: { page: PublicReceipt[] } = await ctx.runQuery(
        api.receipts.public.feed,
        { minHeat: 1, paginationOpts: { numItems: 100, cursor: null } },
      )
      const search: PublicReceipt[] = await ctx.runQuery(
        api.receipts.public.search,
        {
          text: args.variant === 'dollar' ? '9.4 million' : 'judge ordered',
        },
      )
      return {
        reviewState: reviewed.decision.reviewState,
        reviewNotes: reviewed.decision.reviewNotes,
        reviewerRan: reviewed.reviewModel !== null,
        shownBySlug: bySlug !== null,
        shownInFeed: feed.page.some((row) => row._id === plantedId),
        shownInSearch: search.some((row) => row._id === plantedId),
        deleted: true,
      }
    } finally {
      await ctx.runMutation(internal.receipts.smoke.deletePlanted, {
        receiptId: plantedId,
      })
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
