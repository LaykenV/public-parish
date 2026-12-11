import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'

import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { query } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import { sourceNameForDocument } from '../sources/registry'
import {
  filmedStatus,
  heatSignal,
  jurisdictionSlug,
  PARISH_SLUGS,
  receiptCategory,
  receiptStatus,
  storedCitation,
  storedMoneyImpact,
  storedNextDeadline,
  storedVideoBrief,
} from '../validators'

// Every query here reads through an index that starts with
// reviewState = 'verified'. Pending and flagged receipts are never public.

// The feed shows every verified receipt by default, hottest first. A caller
// can still pass minHeat to hide routine filings.
const DEFAULT_FEED_MIN_HEAT = 1

export const publicReceipt = v.object({
  _id: v.id('receipts'),
  slug: v.string(),
  jurisdictionSlug,
  // The name of the agency whose record this is, for the source stamp.
  sourceName: v.string(),
  category: receiptCategory,
  headline: v.string(),
  plainEnglishSummary: v.optional(v.string()),
  tldrBullets: v.array(v.string()),
  moneyImpact: storedMoneyImpact,
  whoIsAffected: v.optional(v.string()),
  status: receiptStatus,
  nextDeadline: storedNextDeadline,
  citizenHeatScore: v.number(),
  heatSignals: v.array(heatSignal),
  citations: v.array(storedCitation),
  trackerIds: v.array(v.id('trackers')),
  publishedAt: v.number(),
})

// Public views of verified receipts, in order. Each source is read once per
// call. For bossier-city, also checks the backing sourceDocument so legacy
// Administrative Council minutes are never stamped as Bossier City Council.
async function toPublicList(ctx: QueryCtx, receipts: Array<Doc<'receipts'>>) {
  const sources = new Map<Id<'sources'>, Doc<'sources'> | null>()
  const bossierDocs = new Map<
    Id<'sourceDocuments'>,
    Doc<'sourceDocuments'> | null
  >()
  const views = []
  for (const receipt of receipts) {
    if (
      receipt.reviewState !== 'verified' ||
      receipt.publishedAt === undefined
    ) {
      continue
    }
    let source = sources.get(receipt.sourceId)
    if (source === undefined) {
      source = await ctx.db.get('sources', receipt.sourceId)
      sources.set(receipt.sourceId, source)
    }
    let sourceName = source?.name ?? ''
    if (source?.slug === 'bossier-city') {
      let doc = bossierDocs.get(receipt.documentId)
      if (doc === undefined) {
        doc = await ctx.db.get('sourceDocuments', receipt.documentId)
        bossierDocs.set(receipt.documentId, doc)
      }
      sourceName = sourceNameForDocument(source, doc)
    }
    views.push({
      _id: receipt._id,
      slug: receipt.slug,
      jurisdictionSlug: receipt.jurisdictionSlug,
      sourceName,
      category: receipt.category,
      headline: receipt.headline,
      ...(receipt.plainEnglishSummary === undefined
        ? {}
        : { plainEnglishSummary: receipt.plainEnglishSummary }),
      tldrBullets: receipt.tldrBullets,
      moneyImpact: receipt.moneyImpact,
      ...(receipt.whoIsAffected === undefined
        ? {}
        : { whoIsAffected: receipt.whoIsAffected }),
      status: receipt.status,
      nextDeadline: receipt.nextDeadline,
      citizenHeatScore: receipt.citizenHeatScore,
      heatSignals: receipt.heatSignals,
      citations: receipt.citations,
      trackerIds: receipt.trackerIds,
      publishedAt: receipt.publishedAt,
    })
  }
  return views
}

// Home feed: hottest first, newest first on ties. Routine filings show too,
// below the hot ones. A place, a category, or both narrow it.
export const feed = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    category: v.optional(receiptCategory),
    minHeat: v.optional(v.number()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(publicReceipt),
  handler: async (ctx, args) => {
    const minHeat = Math.min(
      Math.max(args.minHeat ?? DEFAULT_FEED_MIN_HEAT, 1),
      100,
    )
    const place = args.jurisdictionSlug
    const category = args.category
    const table = ctx.db.query('receipts')
    const rows =
      place !== undefined && category !== undefined
        ? table.withIndex(
            'by_reviewState_jurisdictionSlug_category_citizenHeatScore',
            (q) =>
              q
                .eq('reviewState', 'verified')
                .eq('jurisdictionSlug', place)
                .eq('category', category)
                .gte('citizenHeatScore', minHeat),
          )
        : place !== undefined
          ? table.withIndex(
              'by_reviewState_and_jurisdictionSlug_and_citizenHeatScore',
              (q) =>
                q
                  .eq('reviewState', 'verified')
                  .eq('jurisdictionSlug', place)
                  .gte('citizenHeatScore', minHeat),
            )
          : category !== undefined
            ? table.withIndex(
                'by_reviewState_and_category_and_citizenHeatScore',
                (q) =>
                  q
                    .eq('reviewState', 'verified')
                    .eq('category', category)
                    .gte('citizenHeatScore', minHeat),
              )
            : table.withIndex('by_reviewState_and_citizenHeatScore', (q) =>
                q
                  .eq('reviewState', 'verified')
                  .gte('citizenHeatScore', minHeat),
              )
    const page = await rows.order('desc').paginate(args.paginationOpts)
    return { ...page, page: await toPublicList(ctx, page.page) }
  },
})

// The most receipts one overview reads. Past this the totals carry a plus
// sign. Move to a stored rollup before the table gets near it.
const OVERVIEW_SCAN_LIMIT = 500

// Counts and dollars behind the home picker, the money bar, and the tracker
// cards. Several receipts often cite the same dollar figure (an agenda, the
// minutes, a press release), so a figure counts once per place, and once per
// tracker. It lands on the category of the hottest receipt that names it.
export const overview = query({
  args: {},
  returns: v.object({
    cells: v.array(
      v.object({
        jurisdictionSlug,
        category: receiptCategory,
        receipts: v.number(),
        dollars: v.number(),
      }),
    ),
    places: v.array(v.object({ jurisdictionSlug, sources: v.number() })),
    sources: v.number(),
    trackers: v.array(
      v.object({
        trackerId: v.id('trackers'),
        receipts: v.number(),
        dollars: v.number(),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .order('desc')
      .take(OVERVIEW_SCAN_LIMIT + 1)
    const capped = rows.length > OVERVIEW_SCAN_LIMIT
    const cells = new Map<
      string,
      {
        jurisdictionSlug: Doc<'receipts'>['jurisdictionSlug']
        category: Doc<'receipts'>['category']
        receipts: number
        dollars: number
      }
    >()
    const placeSources = new Map<string, Set<Id<'sources'>>>()
    const allSources = new Set<Id<'sources'>>()
    const trackers = new Map<
      Id<'trackers'>,
      { receipts: number; dollars: number; seen: Set<number> }
    >()
    const seenFigures = new Set<string>()
    for (const receipt of rows.slice(0, OVERVIEW_SCAN_LIMIT)) {
      if (receipt.publishedAt === undefined) continue
      const place = receipt.jurisdictionSlug
      const key = `${place}|${receipt.category}`
      let cell = cells.get(key)
      if (!cell) {
        cell = {
          jurisdictionSlug: place,
          category: receipt.category,
          receipts: 0,
          dollars: 0,
        }
        cells.set(key, cell)
      }
      cell.receipts += 1

      let sources = placeSources.get(place)
      if (!sources) {
        sources = new Set()
        placeSources.set(place, sources)
      }
      sources.add(receipt.sourceId)
      allSources.add(receipt.sourceId)

      const amount = receipt.moneyImpact.amountUsd
      const figure = amount === undefined ? 0 : Math.abs(amount)
      if (figure > 0 && !seenFigures.has(`${place}|${figure}`)) {
        seenFigures.add(`${place}|${figure}`)
        cell.dollars += figure
      }
      for (const trackerId of receipt.trackerIds) {
        let tracker = trackers.get(trackerId)
        if (!tracker) {
          tracker = { receipts: 0, dollars: 0, seen: new Set() }
          trackers.set(trackerId, tracker)
        }
        tracker.receipts += 1
        if (figure > 0 && !tracker.seen.has(figure)) {
          tracker.seen.add(figure)
          tracker.dollars += figure
        }
      }
    }
    // When the overview hit its 500-receipt scan limit, do a cheap single-row
    // existence check for any parish not yet seen so ParishPicker never hides
    // a covered parish whose receipts sat below the top 500 by heat.
    if (capped) {
      for (const slug of PARISH_SLUGS) {
        if (placeSources.has(slug)) continue
        const found = await ctx.db
          .query('receipts')
          .withIndex('by_reviewState_and_jurisdictionSlug_and_publishedAt', (q) =>
            q.eq('reviewState', 'verified').eq('jurisdictionSlug', slug),
          )
          .order('desc')
          .first()
        if (found && found.publishedAt !== undefined) {
          placeSources.set(slug, new Set([found.sourceId]))
        }
      }
    }
    return {
      cells: [...cells.values()],
      places: [...placeSources].map(([place, sources]) => ({
        jurisdictionSlug: place as Doc<'receipts'>['jurisdictionSlug'],
        sources: sources.size,
      })),
      sources: allSources.size,
      trackers: [...trackers].map(([trackerId, tracker]) => ({
        trackerId,
        receipts: tracker.receipts,
        dollars: tracker.dollars,
      })),
      capped,
    }
  },
})

export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(publicReceipt, v.null()),
  handler: async (ctx, args) => {
    const receipt = await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    if (receipt === null) return null
    return (await toPublicList(ctx, [receipt]))[0] ?? null
  },
})

export const search = query({
  args: {
    text: v.string(),
    jurisdictionSlug: v.optional(jurisdictionSlug),
    category: v.optional(receiptCategory),
  },
  returns: v.array(publicReceipt),
  handler: async (ctx, args) => {
    const text = args.text.trim().slice(0, 200)
    if (text.length === 0) return []
    const results = await ctx.db
      .query('receipts')
      .withSearchIndex('search_searchText', (q) => {
        let filtered = q
          .search('searchText', text)
          .eq('reviewState', 'verified')
        if (args.jurisdictionSlug !== undefined) {
          filtered = filtered.eq('jurisdictionSlug', args.jurisdictionSlug)
        }
        if (args.category !== undefined) {
          filtered = filtered.eq('category', args.category)
        }
        return filtered
      })
      .take(10)
    return await toPublicList(ctx, results)
  },
})

export const byTracker = query({
  args: { trackerSlug: v.string(), limit: v.optional(v.number()) },
  returns: v.array(publicReceipt),
  handler: async (ctx, args) => {
    const tracker = await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', args.trackerSlug))
      .unique()
    if (!tracker) return []
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 25), 1), 50)
    const links = await ctx.db
      .query('trackerReceipts')
      .withIndex('by_trackerId_and_publishedAt', (q) =>
        q.eq('trackerId', tracker._id),
      )
      .order('desc')
      .take(limit)
    const receipts = []
    for (const link of links) {
      const receipt = await ctx.db.get('receipts', link.receiptId)
      if (receipt !== null) receipts.push(receipt)
    }
    return await toPublicList(ctx, receipts)
  },
})

// Owner-only Video Radar for /studio: verified receipts in one filmed
// status (unfilmed by default), hottest first.
export const videoRadar = query({
  args: {
    limit: v.optional(v.number()),
    filmedStatus: v.optional(filmedStatus),
  },
  returns: v.array(
    v.object({
      receipt: publicReceipt,
      videoBrief: storedVideoBrief,
      filmedStatus,
    }),
  ),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 15), 1), 50)
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_filmedStatus_and_citizenHeatScore', (q) =>
        q
          .eq('reviewState', 'verified')
          .eq('filmedStatus', args.filmedStatus ?? 'unfilmed'),
      )
      .order('desc')
      .take(limit)
    const views = await toPublicList(ctx, rows)
    const byId = new Map(rows.map((row) => [row._id, row]))
    return views.flatMap((view) => {
      const row = byId.get(view._id)
      return row
        ? [
            {
              receipt: view,
              videoBrief: row.videoBrief,
              filmedStatus: row.filmedStatus,
            },
          ]
        : []
    })
  },
})

// Newest verified receipts in one place since a time the caller passes, for
// "what happened this week" lists and the weekly roundup.
export const latestInJurisdiction = query({
  args: {
    jurisdictionSlug,
    publishedSince: v.number(),
    limit: v.optional(v.number()),
  },
  returns: v.array(publicReceipt),
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 20), 1), 50)
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_jurisdictionSlug_and_publishedAt', (q) =>
        q
          .eq('reviewState', 'verified')
          .eq('jurisdictionSlug', args.jurisdictionSlug)
          .gte('publishedAt', args.publishedSince),
      )
      .order('desc')
      .take(limit)
    return await toPublicList(ctx, rows)
  },
})
