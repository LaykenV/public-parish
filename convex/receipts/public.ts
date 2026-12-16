import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { internalAction, query } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import schema from '../schema'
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
import { illustrationSubject } from './illustration'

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

export const publicReceiptCard = publicReceipt
  .pick(
    '_id',
    'slug',
    'jurisdictionSlug',
    'category',
    'headline',
    'status',
    'citizenHeatScore',
    'publishedAt',
  )
  .extend({
    moneyImpact: storedMoneyImpact.pick('amountUsd'),
    nextDeadline: storedNextDeadline.pick('date'),
  })

function isPublicReceipt(
  receipt: Doc<'receipts'>,
): receipt is Doc<'receipts'> & {
  reviewState: 'verified'
  publishedAt: number
} {
  return receipt.reviewState === 'verified' && receipt.publishedAt !== undefined
}

function toPublicCardList(
  receipts: Array<Doc<'receipts'>>,
): Array<Infer<typeof publicReceiptCard>> {
  const cards: Array<Infer<typeof publicReceiptCard>> = []
  for (const receipt of receipts) {
    if (!isPublicReceipt(receipt)) continue
    cards.push({
      _id: receipt._id,
      slug: receipt.slug,
      jurisdictionSlug: receipt.jurisdictionSlug,
      category: receipt.category,
      headline: receipt.headline,
      moneyImpact:
        receipt.moneyImpact.amountUsd === undefined
          ? {}
          : { amountUsd: receipt.moneyImpact.amountUsd },
      status: receipt.status,
      nextDeadline:
        receipt.nextDeadline.date === undefined
          ? {}
          : { date: receipt.nextDeadline.date },
      citizenHeatScore: receipt.citizenHeatScore,
      publishedAt: receipt.publishedAt,
    })
  }
  return cards
}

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
    if (!isPublicReceipt(receipt)) continue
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

const feedArgs = v.object({
  jurisdictionSlug: v.optional(jurisdictionSlug),
  category: v.optional(receiptCategory),
  minHeat: v.optional(v.number()),
  paginationOpts: paginationOptsValidator,
})

async function paginateFeedReceipts(
  ctx: QueryCtx,
  args: Infer<typeof feedArgs>,
) {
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
              q.eq('reviewState', 'verified').gte('citizenHeatScore', minHeat),
            )
  return await rows.order('desc').paginate(args.paginationOpts)
}

// Home feed: hottest first, newest first on ties. Routine filings show too,
// below the hot ones. A place, a category, or both narrow it.
export const feed = query({
  args: feedArgs.fields,
  returns: paginationResultValidator(publicReceipt),
  handler: async (ctx, args) => {
    const page = await paginateFeedReceipts(ctx, args)
    return { ...page, page: await toPublicList(ctx, page.page) }
  },
})

// Lean home feed for ReceiptEntry cards: skips source and sourceDocument
// lookups and omits fields only shown on full receipt pages.
export const feedCards = query({
  args: feedArgs.fields,
  returns: paginationResultValidator(publicReceiptCard),
  handler: async (ctx, args) => {
    const page = await paginateFeedReceipts(ctx, args)
    return { ...page, page: toPublicCardList(page.page) }
  },
})

// Fallback live scan cap used only before the stored overview rollup is built.
const OVERVIEW_SCAN_LIMIT = 500
// Paginated rollup rebuild bounds: at most 200 rows per query and 250 pages
// (50,000 receipts) per rebuild so every database read stays strictly bounded.
const OVERVIEW_REBUILD_PAGE_SIZE = 200
const OVERVIEW_REBUILD_MAX_PAGES = 250

const overviewResult = schema.tables.overviewRollups.validator.omit(
  'key',
  'updatedAt',
)

type OverviewReceiptInput = {
  jurisdictionSlug: Doc<'receipts'>['jurisdictionSlug']
  category: Doc<'receipts'>['category']
  sourceId: Id<'sources'>
  amountUsd?: number
  trackerIds: Array<Id<'trackers'>>
  publishedAt?: number
}

function createOverviewAccumulator() {
  return {
    cells: new Map<
      string,
      {
        jurisdictionSlug: Doc<'receipts'>['jurisdictionSlug']
        category: Doc<'receipts'>['category']
        receipts: number
        dollars: number
      }
    >(),
    placeSources: new Map<
      Doc<'receipts'>['jurisdictionSlug'],
      Set<Id<'sources'>>
    >(),
    allSources: new Set<Id<'sources'>>(),
    trackers: new Map<
      Id<'trackers'>,
      { receipts: number; dollars: number; seen: Set<number> }
    >(),
    seenFigures: new Set<string>(),
    receiptCount: 0,
  }
}

type OverviewAccumulator = ReturnType<typeof createOverviewAccumulator>

function addReceiptToOverview(
  acc: OverviewAccumulator,
  receipt: OverviewReceiptInput,
): void {
  if (receipt.publishedAt === undefined) return
  acc.receiptCount += 1
  const place = receipt.jurisdictionSlug
  const key = `${place}|${receipt.category}`
  let cell = acc.cells.get(key)
  if (!cell) {
    cell = {
      jurisdictionSlug: place,
      category: receipt.category,
      receipts: 0,
      dollars: 0,
    }
    acc.cells.set(key, cell)
  }
  cell.receipts += 1

  let sources = acc.placeSources.get(place)
  if (!sources) {
    sources = new Set()
    acc.placeSources.set(place, sources)
  }
  sources.add(receipt.sourceId)
  acc.allSources.add(receipt.sourceId)

  const amount = receipt.amountUsd
  const figure = amount === undefined ? 0 : Math.abs(amount)
  if (figure > 0 && !acc.seenFigures.has(`${place}|${figure}`)) {
    acc.seenFigures.add(`${place}|${figure}`)
    cell.dollars += figure
  }
  for (const trackerId of receipt.trackerIds) {
    let tracker = acc.trackers.get(trackerId)
    if (!tracker) {
      tracker = { receipts: 0, dollars: 0, seen: new Set() }
      acc.trackers.set(trackerId, tracker)
    }
    tracker.receipts += 1
    if (figure > 0 && !tracker.seen.has(figure)) {
      tracker.seen.add(figure)
      tracker.dollars += figure
    }
  }
}

function finalizeOverview(
  acc: OverviewAccumulator,
  capped: boolean,
): Infer<typeof overviewResult> {
  return {
    cells: [...acc.cells.values()],
    places: [...acc.placeSources].map(([place, sources]) => ({
      jurisdictionSlug: place,
      sources: sources.size,
    })),
    sources: acc.allSources.size,
    trackers: [...acc.trackers].map(([trackerId, tracker]) => ({
      trackerId,
      receipts: tracker.receipts,
      dollars: tracker.dollars,
    })),
    capped,
  }
}

// Rebuilds the stored home overview rollup across bounded paginated pages of
// verified receipts (hottest first), preserving exact figure deduplication per
// place/tracker and exact parish availability well past 500 receipts.
export const rebuildOverview = internalAction({
  args: {
    pageSize: v.optional(v.number()),
    maxPages: v.optional(v.number()),
  },
  returns: v.object({
    receipts: v.number(),
    pages: v.number(),
    capped: v.boolean(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{ receipts: number; pages: number; capped: boolean }> => {
    const generation: number = await ctx.runMutation(
      internal.receipts.store.claimOverviewRebuild,
      {},
    )
    const pageSize = Math.min(
      Math.max(Math.floor(args.pageSize ?? OVERVIEW_REBUILD_PAGE_SIZE), 1),
      OVERVIEW_REBUILD_PAGE_SIZE,
    )
    const maxPages = Math.min(
      Math.max(Math.floor(args.maxPages ?? OVERVIEW_REBUILD_MAX_PAGES), 1),
      OVERVIEW_REBUILD_MAX_PAGES,
    )

    const acc = createOverviewAccumulator()
    let cursor: string | null = null
    let pages = 0
    let isDone = false

    while (!isDone && pages < maxPages) {
      const page: {
        page: Array<OverviewReceiptInput>
        isDone: boolean
        continueCursor: string
      } = await ctx.runQuery(internal.receipts.store.readOverviewPage, {
        paginationOpts: {
          numItems: pageSize,
          cursor,
          maximumBytesRead: 6 * 1024 * 1024,
        },
      })
      for (const receipt of page.page) {
        addReceiptToOverview(acc, receipt)
      }
      pages += 1
      isDone = page.isDone
      cursor = page.continueCursor
    }

    const capped = !isDone
    if (capped) {
      const missing: Array<{
        jurisdictionSlug: Doc<'receipts'>['jurisdictionSlug']
        sourceId: Id<'sources'>
      }> = await ctx.runQuery(
        internal.receipts.store.findMissingOverviewParishes,
        { seenParishes: [...acc.placeSources.keys()] },
      )
      for (const entry of missing) {
        if (!acc.placeSources.has(entry.jurisdictionSlug)) {
          acc.placeSources.set(
            entry.jurisdictionSlug,
            new Set([entry.sourceId]),
          )
        }
      }
    }

    const snapshot = finalizeOverview(acc, capped)
    await ctx.runMutation(internal.receipts.store.saveOverviewRollup, {
      generation,
      snapshot,
    })
    return { receipts: acc.receiptCount, pages, capped }
  },
})

// Counts and dollars behind the home picker, the money bar, and the tracker
// cards. Reads the single precomputed overviewRollups snapshot when available;
// falls back to a bounded 500-receipt scan only before the first rollup runs.
// Several receipts often cite the same dollar figure (an agenda, the minutes,
// a press release), so a figure counts once per place, and once per tracker.
// It lands on the category of the hottest receipt that names it.
export const overview = query({
  args: {},
  returns: overviewResult,
  handler: async (ctx) => {
    const stored = await ctx.db
      .query('overviewRollups')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    if (stored) {
      return {
        cells: stored.cells,
        places: stored.places,
        sources: stored.sources,
        trackers: stored.trackers,
        capped: stored.capped,
      }
    }

    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .order('desc')
      .take(OVERVIEW_SCAN_LIMIT + 1)
    const capped = rows.length > OVERVIEW_SCAN_LIMIT
    const acc = createOverviewAccumulator()
    for (const receipt of rows.slice(0, OVERVIEW_SCAN_LIMIT)) {
      addReceiptToOverview(acc, {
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
      })
    }
    // When the fallback scan hits 500 receipts, do a cheap single-row
    // existence check for any parish not yet seen so ParishPicker never hides
    // a covered parish whose receipts sat below the top 500 by heat.
    if (capped) {
      for (const slug of PARISH_SLUGS) {
        if (acc.placeSources.has(slug)) continue
        const found = await ctx.db
          .query('receipts')
          .withIndex(
            'by_reviewState_and_jurisdictionSlug_and_publishedAt',
            (q) => q.eq('reviewState', 'verified').eq('jurisdictionSlug', slug),
          )
          .order('desc')
          .first()
        if (found && found.publishedAt !== undefined) {
          acc.placeSources.set(slug, new Set([found.sourceId]))
        }
      }
    }
    return finalizeOverview(acc, capped)
  },
})

const receiptDetail = publicReceipt.extend({
  illustrationUrl: v.optional(v.string()),
})

export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(receiptDetail, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof receiptDetail> | null> => {
    const receipt = await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    if (!receipt || !isPublicReceipt(receipt)) return null
    const [detail] = await toPublicList(ctx, [receipt])
    const image = receipt.illustration
    if (typeof image === 'object' && illustrationSubject(receipt)) {
      const illustrationUrl = await ctx.storage.getUrl(image.storageId)
      if (illustrationUrl) return { ...detail, illustrationUrl }
    }
    return detail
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

const trackerReceiptsArgs = v.object({
  trackerSlug: v.string(),
  limit: v.optional(v.number()),
})

async function loadTrackerReceipts(
  ctx: QueryCtx,
  args: Infer<typeof trackerReceiptsArgs>,
): Promise<Array<Doc<'receipts'>>> {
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
  const rows = await Promise.all(
    links.map((link) => ctx.db.get('receipts', link.receiptId)),
  )
  return rows.filter((receipt): receipt is Doc<'receipts'> => receipt !== null)
}

export const byTracker = query({
  args: trackerReceiptsArgs.fields,
  returns: v.array(publicReceipt),
  handler: async (ctx, args) =>
    await toPublicList(ctx, await loadTrackerReceipts(ctx, args)),
})

export const trackerCards = query({
  args: trackerReceiptsArgs.fields,
  returns: v.array(publicReceiptCard),
  handler: async (ctx, args) =>
    toPublicCardList(await loadTrackerReceipts(ctx, args)),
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
