import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import schema from '../schema'
import { sourceNameForDocument } from '../sources/registry'
import {
  heatSignal,
  jurisdictionSlug,
  PARISH_SLUGS,
  receiptCategory,
  reviewState,
  sourceCategory,
} from '../validators'
import { illustrationSubject } from './illustration'
import { deriveCitations } from './locators'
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
      sourceName: sourceNameForDocument(source, document),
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

// A claim older than this can be taken over. Convex stops an action after
// 10 minutes, so a run that holds a claim this old has died. Completion
// also checks the claim's age, so even a run that somehow outlived it
// cannot save.
export const CLAIM_TIMEOUT_MS = 30 * 60 * 1000

function claimExpired(claimedAt: number | undefined, now: number): boolean {
  return claimedAt === undefined || claimedAt + CLAIM_TIMEOUT_MS <= now
}

// Only a fresh or failed document, or one whose claim expired, can start a
// run. A document that already has receipts never runs again.
export const claimDocument = internalMutation({
  args: { documentId: v.id('sourceDocuments'), attemptId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const document = await ctx.db.get('sourceDocuments', args.documentId)
    if (!document) return false
    const now = Date.now()
    const expired =
      document.status === 'extracting' && claimExpired(document.claimedAt, now)
    if (
      document.status !== 'fetched' &&
      document.status !== 'failed' &&
      !expired
    ) {
      return false
    }
    const existing = await ctx.db
      .query('receipts')
      .withIndex('by_documentId', (q) => q.eq('documentId', args.documentId))
      .first()
    if (existing) return false
    await ctx.db.patch('sourceDocuments', document._id, {
      status: 'extracting',
      statusDetail: expired
        ? 'An earlier run stopped without finishing.'
        : undefined,
      attemptId: args.attemptId,
      claimedAt: now,
    })
    return true
  },
})

async function schedulePublicationWork(
  ctx: MutationCtx,
  receiptId: Id<'receipts'>,
) {
  await ctx.scheduler.runAfter(0, internal.trackerLinks.linkReceipt, {
    receiptId,
  })
  const receipt = await ctx.db.get('receipts', receiptId)
  if (!receipt || receipt.illustration || !illustrationSubject(receipt)) return
  await ctx.db.patch('receipts', receiptId, { illustration: 'queued' })
  await ctx.scheduler.runAfter(0, internal.receipts.illustration.generate, {
    receiptId,
  })
}

const newReceipt = schema.tables.receipts.validator.omit(
  'illustration',
  'slug',
  'publishedAt',
  'trackerIds',
  'filmedStatus',
  'reviewAttemptId',
  'reviewClaimedAt',
)

// Saves every receipt for a document and its final status in one
// transaction, so a failure cannot leave half the receipts saved. Returns
// null, and saves nothing, when this attempt no longer holds the claim or
// the claim has expired.
export const completeDocument = internalMutation({
  args: {
    documentId: v.id('sourceDocuments'),
    attemptId: v.string(),
    status: v.union(
      v.literal('extracted'),
      v.literal('no_receipts'),
      v.literal('failed'),
    ),
    detail: v.optional(v.string()),
    receipts: v.array(v.object({ baseSlug: v.string(), receipt: newReceipt })),
  },
  returns: v.union(
    v.null(),
    v.array(v.object({ receiptId: v.id('receipts'), slug: v.string() })),
  ),
  handler: async (ctx, args) => {
    const document = await ctx.db.get('sourceDocuments', args.documentId)
    if (
      !document ||
      document.status !== 'extracting' ||
      document.attemptId !== args.attemptId ||
      claimExpired(document.claimedAt, Date.now())
    ) {
      return null
    }
    const saved = []
    let publishedVerified = false
    for (const { baseSlug, receipt } of args.receipts) {
      const slug = await uniqueSlug(ctx, baseSlug)
      const receiptId = await ctx.db.insert('receipts', {
        ...receipt,
        // Never trust a locator handed in. Read it again from the record.
        citations: deriveCitations(receipt.citations, document),
        slug,
        trackerIds: [],
        filmedStatus: 'unfilmed',
        ...(receipt.reviewState === 'verified'
          ? { publishedAt: Date.now() }
          : {}),
      })
      saved.push({ receiptId, slug })
      if (receipt.reviewState === 'verified') {
        publishedVerified = true
        await schedulePublicationWork(ctx, receiptId)
      }
    }
    if (publishedVerified) {
      await scheduleOverviewRebuild(ctx)
    }
    await ctx.db.patch('sourceDocuments', document._id, {
      status: args.status,
      statusDetail: args.detail?.slice(0, 1_000),
      attemptId: undefined,
      claimedAt: undefined,
    })
    return saved
  },
})

// A verified receipt with no plain-English summary and its record, for
// pipeline.backfillPlainSummary. null when there is nothing to fill.
export const receiptForSummary = internalQuery({
  args: { receiptId: v.id('receipts') },
  returns: v.union(
    v.null(),
    v.object({
      receipt: schema.doc('receipts'),
      document: documentForPipeline,
    }),
  ),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (
      !receipt ||
      receipt.reviewState !== 'verified' ||
      receipt.plainEnglishSummary !== undefined
    ) {
      return null
    }
    const document = await ctx.db.get('sourceDocuments', receipt.documentId)
    const source = document && (await ctx.db.get('sources', document.sourceId))
    if (!document || !source) return null
    return {
      receipt,
      document: {
        documentId: document._id,
        sourceId: source._id,
        sourceName: sourceNameForDocument(source, document),
        jurisdictionSlug: source.jurisdictionSlug,
        sourceCategory: source.category,
        title: document.title,
        url: document.url,
        publishedDate: document.publishedDate ?? null,
        text: document.extractedText,
        textTruncated: document.extractedTextTruncated,
      },
    }
  },
})

// The most receipts one backfill reads while looking for missing summaries.
const SUMMARY_SCAN_LIMIT = 500

export const receiptsMissingSummary = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.id('receipts')),
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.floor(args.limit), 1), 50)
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .order('desc')
      .take(SUMMARY_SCAN_LIMIT)
    return rows
      .filter((row) => row.plainEnglishSummary === undefined)
      .slice(0, limit)
      .map((row) => row._id)
  },
})

// Saves a checked summary on a verified receipt that still has none, and
// adds it to the search text.
export const setPlainSummary = internalMutation({
  args: { receiptId: v.id('receipts'), plainEnglishSummary: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (
      !receipt ||
      receipt.reviewState !== 'verified' ||
      receipt.plainEnglishSummary !== undefined
    ) {
      return false
    }
    await ctx.db.patch('receipts', receipt._id, {
      plainEnglishSummary: args.plainEnglishSummary,
      searchText: `${receipt.searchText}\n${args.plainEnglishSummary}`,
    })
    return true
  },
})

// Receipts a reviewer failure left pending, hottest first, for Wave 3 to
// retry with pipeline.retryReview.
export const pendingReviews = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.id('receipts')),
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.floor(args.limit), 1), 100)
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'pending'),
      )
      .order('desc')
      .take(limit)
    return rows.map((row) => row._id)
  },
})

// Claims a pending receipt for one review retry, before any model call, so
// two retries of the same receipt cannot both spend. Returns null when the
// receipt is not pending or another retry holds a live claim. With
// includeFlagged it also claims a flagged receipt and moves it to pending
// in the same transaction, so no other retry can take it in between.
export const claimPendingReview = internalMutation({
  args: {
    receiptId: v.id('receipts'),
    attemptId: v.string(),
    includeFlagged: v.optional(v.boolean()),
    // Take only a flagged receipt that was never published. A repair
    // rewrites the draft, so it must not pick up a pending one.
    flaggedOnly: v.optional(v.boolean()),
  },
  returns: v.union(
    v.null(),
    v.object({
      receipt: schema.doc('receipts'),
      documentText: v.string(),
      documentTitle: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (!receipt) return null
    const flagged =
      (args.includeFlagged === true || args.flaggedOnly === true) &&
      receipt.reviewState === 'flagged'
    if (args.flaggedOnly === true) {
      if (!flagged || receipt.publishedAt !== undefined) return null
    } else if (receipt.reviewState !== 'pending' && !flagged) {
      return null
    }
    const now = Date.now()
    if (
      receipt.reviewAttemptId !== undefined &&
      !claimExpired(receipt.reviewClaimedAt, now)
    ) {
      return null
    }
    const document = await ctx.db.get('sourceDocuments', receipt.documentId)
    if (!document) return null
    await ctx.db.patch('receipts', receipt._id, {
      ...(flagged ? { reviewState: 'pending' as const } : {}),
      reviewAttemptId: args.attemptId,
      reviewClaimedAt: now,
    })
    const claimed = (await ctx.db.get('receipts', receipt._id))!
    return {
      receipt: claimed,
      documentText: document.extractedText,
      documentTitle: document.title,
    }
  },
})

// Applies a retried review. Only the retry that holds a live claim on a
// still-pending receipt can save, so two retries cannot both publish.
export const applyRetriedReview = internalMutation({
  args: {
    receiptId: v.id('receipts'),
    attemptId: v.string(),
    reviewState,
    reviewNotes: v.string(),
    reviewModel: v.optional(v.string()),
    citizenHeatScore: v.number(),
    heatSignals: v.array(heatSignal),
    reviewPromptVersion: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    const now = Date.now()
    if (
      !receipt ||
      receipt.reviewState !== 'pending' ||
      receipt.reviewAttemptId !== args.attemptId ||
      claimExpired(receipt.reviewClaimedAt, now)
    ) {
      return false
    }
    const document = await ctx.db.get('sourceDocuments', receipt.documentId)
    if (!document) return false
    await ctx.db.patch('receipts', receipt._id, {
      reviewState: args.reviewState,
      reviewNotes: args.reviewNotes,
      // A stored locator is never trusted, even one this table saved.
      citations: deriveCitations(receipt.citations, document),
      ...(args.reviewModel === undefined
        ? {}
        : { reviewModel: args.reviewModel }),
      citizenHeatScore: args.citizenHeatScore,
      heatSignals: args.heatSignals,
      promptVersions: {
        ...receipt.promptVersions,
        review: args.reviewPromptVersion,
      },
      reviewAttemptId: undefined,
      reviewClaimedAt: undefined,
      ...(args.reviewState === 'verified' ? { publishedAt: now } : {}),
    })
    if (args.reviewState === 'verified') {
      await schedulePublicationWork(ctx, receipt._id)
      await scheduleOverviewRebuild(ctx)
    }
    return true
  },
})

// Reads a flagged receipt and its record for a review preview. Null when
// the receipt is not flagged.
export const flaggedReview = internalQuery({
  args: { receiptId: v.id('receipts') },
  returns: v.union(
    v.null(),
    v.object({
      receipt: schema.doc('receipts'),
      documentText: v.string(),
      documentTitle: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (!receipt || receipt.reviewState !== 'flagged') return null
    const document = await ctx.db.get('sourceDocuments', receipt.documentId)
    if (!document) return null
    return {
      receipt,
      documentText: document.extractedText,
      documentTitle: document.title,
    }
  },
})

// Puts a receipt claimed for a repair back to flagged when the repair
// could not produce a new draft. Its notes are untouched. Only the attempt
// that holds the claim can do it.
export const releaseRepairClaim = internalMutation({
  args: { receiptId: v.id('receipts'), attemptId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (
      !receipt ||
      receipt.reviewState !== 'pending' ||
      receipt.reviewAttemptId !== args.attemptId
    ) {
      return false
    }
    await ctx.db.patch('receipts', receipt._id, {
      reviewState: 'flagged',
      reviewAttemptId: undefined,
      reviewClaimedAt: undefined,
    })
    return true
  },
})

// Saves a repaired draft over the flagged receipt it came from, with its
// review decision. Only the attempt that holds a live claim can save. The
// receipt was never public, so it takes a new slug when its headline
// changed.
export const applyRepairedDraft = internalMutation({
  args: {
    receiptId: v.id('receipts'),
    attemptId: v.string(),
    baseSlug: v.string(),
    receipt: newReceipt,
  },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    const now = Date.now()
    if (
      !receipt ||
      receipt.reviewState !== 'pending' ||
      receipt.publishedAt !== undefined ||
      receipt.reviewAttemptId !== args.attemptId ||
      claimExpired(receipt.reviewClaimedAt, now) ||
      receipt.documentId !== args.receipt.documentId
    ) {
      return null
    }
    const document = await ctx.db.get('sourceDocuments', receipt.documentId)
    if (!document) return null
    // Keep the slug when the headline did not change, numbered or not.
    const suffix = receipt.slug.startsWith(`${args.baseSlug}-`)
      ? receipt.slug.slice(args.baseSlug.length + 1)
      : null
    const slug =
      receipt.slug === args.baseSlug || (suffix && /^\d+$/.test(suffix))
        ? receipt.slug
        : await uniqueSlug(ctx, args.baseSlug)
    await ctx.db.patch('receipts', receipt._id, {
      // Fields the new draft may leave out must not keep the old value.
      plainEnglishSummary: undefined,
      whoIsAffected: undefined,
      reviewModel: undefined,
      ...args.receipt,
      // Never trust a locator handed in. Read it again from the record.
      citations: deriveCitations(args.receipt.citations, document),
      slug,
      reviewAttemptId: undefined,
      reviewClaimedAt: undefined,
      ...(args.receipt.reviewState === 'verified' ? { publishedAt: now } : {}),
    })
    if (args.receipt.reviewState === 'verified') {
      await schedulePublicationWork(ctx, receipt._id)
      await scheduleOverviewRebuild(ctx)
    }
    return slug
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
      await scheduleOverviewRebuild(ctx)
    }
    return null
  },
})

const OVERVIEW_REBUILD_DEBOUNCE_MS = 5_000

// Coalesces overview rollup rebuilds after verified receipts publish or update
// tracker links, keeping scheduling state separate from overviewRollups so
// readers of the home overview are not invalidated while a rebuild is queued.
async function scheduleOverviewRebuild(ctx: MutationCtx): Promise<void> {
  const now = Date.now()
  const state = await ctx.db
    .query('overviewRebuildState')
    .withIndex('by_key', (q) => q.eq('key', 'home'))
    .unique()
  if (state && state.scheduledFor > now) return
  const scheduledFor = now + OVERVIEW_REBUILD_DEBOUNCE_MS
  if (state) {
    await ctx.db.patch('overviewRebuildState', state._id, {
      scheduledFor,
      dirty: true,
      updatedAt: now,
    })
  } else {
    await ctx.db.insert('overviewRebuildState', {
      key: 'home',
      generation: 0,
      scheduledFor,
      dirty: true,
      updatedAt: now,
    })
  }
  await ctx.scheduler.runAfter(
    OVERVIEW_REBUILD_DEBOUNCE_MS,
    internal.receipts.public.rebuildOverview,
    {},
  )
}

export const overviewReceiptItem = v.object({
  jurisdictionSlug,
  category: receiptCategory,
  sourceId: v.id('sources'),
  amountUsd: v.optional(v.number()),
  trackerIds: v.array(v.id('trackers')),
  publishedAt: v.optional(v.number()),
})

// Reads one bounded page of verified receipts in hottest-first order so
// rebuildOverview can compute exact figure deduplication across all receipts.
export const readOverviewPage = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(overviewReceiptItem),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .order('desc')
      .paginate(args.paginationOpts)
    return {
      ...page,
      page: page.page.map((receipt) => ({
        jurisdictionSlug: receipt.jurisdictionSlug,
        category: receipt.category,
        sourceId: receipt.sourceId,
        ...(receipt.moneyImpact.amountUsd === undefined
          ? {}
          : { amountUsd: receipt.moneyImpact.amountUsd }),
        trackerIds: receipt.trackerIds,
        ...(receipt.publishedAt === undefined
          ? {}
          : { publishedAt: receipt.publishedAt }),
      })),
    }
  },
})

// Single-row existence checks for parishes not yet seen if a rebuild ever hits
// its page safety valve, preserving exact parish availability.
export const findMissingOverviewParishes = internalQuery({
  args: { seenParishes: v.array(jurisdictionSlug) },
  returns: v.array(
    v.object({
      jurisdictionSlug,
      sourceId: v.id('sources'),
    }),
  ),
  handler: async (ctx, args) => {
    const seen = new Set(args.seenParishes)
    const missing: Array<{
      jurisdictionSlug: (typeof PARISH_SLUGS)[number]
      sourceId: Id<'sources'>
    }> = []
    for (const slug of PARISH_SLUGS) {
      if (seen.has(slug)) continue
      const found = await ctx.db
        .query('receipts')
        .withIndex('by_reviewState_and_jurisdictionSlug_and_publishedAt', (q) =>
          q.eq('reviewState', 'verified').eq('jurisdictionSlug', slug),
        )
        .order('desc')
        .first()
      if (found && found.publishedAt !== undefined) {
        missing.push({ jurisdictionSlug: slug, sourceId: found.sourceId })
      }
    }
    return missing
  },
})

// The cron initializes the rollup and retries interrupted builds. Skip full
// scans on idle deployments and leave recent scheduled work alone.
export const ensureOverview = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const state = await ctx.db
      .query('overviewRebuildState')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    if (!state || (state.dirty && Date.now() - state.updatedAt > 10 * 60_000)) {
      await scheduleOverviewRebuild(ctx)
    }
    return null
  },
})

// Only the most recently started rebuild can publish. Clearing scheduledFor
// lets a publication during pagination queue another pass.
export const claimOverviewRebuild = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const state = await ctx.db
      .query('overviewRebuildState')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    const generation = (state?.generation ?? 0) + 1
    const fields = {
      generation,
      dirty: true,
      scheduledFor: 0,
      updatedAt: Date.now(),
    }
    if (state) {
      await ctx.db.patch('overviewRebuildState', state._id, fields)
    } else {
      await ctx.db.insert('overviewRebuildState', { key: 'home', ...fields })
    }
    return generation
  },
})

export const saveOverviewRollup = internalMutation({
  args: {
    generation: v.number(),
    snapshot: schema.tables.overviewRollups.validator.omit('key', 'updatedAt'),
  },
  returns: v.boolean(),
  handler: async (ctx, { generation, snapshot }) => {
    const state = await ctx.db
      .query('overviewRebuildState')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    if (!state || state.generation !== generation || !state.dirty) return false
    const now = Date.now()
    const existing = await ctx.db
      .query('overviewRollups')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    const fields = { key: 'home' as const, ...snapshot, updatedAt: now }
    if (existing) {
      await ctx.db.replace('overviewRollups', existing._id, fields)
    } else {
      await ctx.db.insert('overviewRollups', fields)
    }
    await ctx.db.patch('overviewRebuildState', state._id, {
      dirty: state.scheduledFor !== 0,
      updatedAt: now,
    })
    return true
  },
})
