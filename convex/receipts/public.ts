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
import {
  activeGeneration,
  switchRow,
  releasedBySlug,
  releasedTracker,
  releasedSearch,
  releasedLatest,
  releaseRow,
  previousPublication,
} from '../pipeline/released'
import {
  releasedCard,
  releasedPage,
  releasedReceipt,
  rankedRelease,
} from '../pipeline/releaseRead'
import {
  receiptFields,
  releaseReceiptId,
  decisionSummary,
  eventLine,
} from '../pipeline/releaseSchema'
import {
  legacyNotice,
  legacyNoticeValidator,
} from '../pipeline/historyLegacyReview'
import { sourceNameForDocument } from '../sources/registry'
import {
  filmedStatus,
  jurisdictionSlug,
  PARISH_SLUGS,
  receiptCategory,
  storedMoneyImpact,
  storedNextDeadline,
  storedVideoBrief,
} from '../validators'
import { withHistory } from '../pipeline/releaseHistory'
import { rankAndDedupeReceipts } from './ranking'
import { isCalendarDay } from '../../src/lib/chicago-day'

// Every query here reads through an index that starts with
// reviewState = 'verified'. Pending and flagged receipts are never public.

// The feed shows every verified receipt by default, hottest first. A caller
// can still pass minHeat to hide routine filings.
const DEFAULT_FEED_MIN_HEAT = 1

export const publicReceipt = v.object({
  _id: releaseReceiptId,
  ...receiptFields,
  decision: v.optional(decisionSummary),
  history: v.optional(v.array(eventLine)),
  archive: v.optional(legacyNoticeValidator),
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

// A reactive list can be open during a release or a rollback. Both
// continueCursor and endCursor belong to exactly one index and scope.
// Never pass a previous table's keyset to the newly active reader.
async function currentPosition(ctx: QueryCtx, args: Infer<typeof feedArgs>) {
  const active = await switchRow(ctx)
  const prefix = active
    ? 'pp2/' +
      active.epoch +
      '/' +
      (args.jurisdictionSlug ?? '*') +
      '/' +
      (args.category ?? '*') +
      '/' +
      (args.minHeat ?? 'default') +
      '/'
    : ''
  const opts = args.paginationOpts
  const matches = (c?: string | null) =>
    c === null ||
    c === undefined ||
    (prefix ? c.startsWith(prefix) : !c.startsWith('pp2/'))
  if (!matches(opts.cursor) || !matches(opts.endCursor)) return null
  return {
    args: {
      ...args,
      paginationOpts: {
        ...opts,
        cursor: opts.cursor === null ? null : opts.cursor.slice(prefix.length),
        ...(opts.endCursor != null
          ? { endCursor: opts.endCursor.slice(prefix.length) }
          : {}),
      },
    },
    wrap: (page: { continueCursor: string; splitCursor?: string | null }) => ({
      continueCursor: prefix + page.continueCursor,
      ...(page.splitCursor ? { splitCursor: prefix + page.splitCursor } : {}),
    }),
  }
}

// Home feed: hottest first, newest first on ties. Routine filings show too,
// below the hot ones. A place, a category, or both narrow it.
export const feed = query({
  args: feedArgs.fields,
  returns: paginationResultValidator(publicReceipt),
  handler: async (ctx, original) => {
    const position = await currentPosition(ctx, original)
    if (!position) return { page: [], continueCursor: '', isDone: true }
    const { args, wrap } = position
    const generation = await activeGeneration(ctx)
    if (generation) {
      const page = await releasedPage(ctx, generation, args)
      return { ...page, ...wrap(page), page: page.page.map(releasedReceipt) }
    }
    const page = await paginateFeedReceipts(ctx, args)
    return { ...page, ...wrap(page), page: await toPublicList(ctx, page.page) }
  },
})

// Lean home feed for ReceiptEntry cards: skips source and sourceDocument
// lookups and omits fields only shown on full receipt pages.
export const feedCards = query({
  args: feedArgs.fields,
  returns: paginationResultValidator(publicReceiptCard),
  handler: async (ctx, original) => {
    const position = await currentPosition(ctx, original)
    if (!position) return { page: [], continueCursor: '', isDone: true }
    const { args, wrap } = position
    const generation = await activeGeneration(ctx)
    if (generation) {
      const page = await releasedPage(ctx, generation, args)
      return { ...page, ...wrap(page), page: page.page.map(releasedCard) }
    }
    const page = await paginateFeedReceipts(ctx, args)
    return { ...page, ...wrap(page), page: toPublicCardList(page.page) }
  },
})

const RANKED_FEED_SCAN_LIMIT = 240
const RANKED_FEED_EXTENDED_SCAN_LIMIT = 480
const RANKED_FEED_MIN_UNIQUE = 12
const RANKED_FEED_MAX_LIMIT = 120
const RANKED_TAIL_MAX_ITEMS = 24
const RANKED_TAIL_MAX_ROUNDS = 4

const tailCursorValidator = v.object({
  category: v.optional(receiptCategory),
  maxHeat: v.number(),
  beforeCreationTime: v.number(),
  boundaryIds: v.array(v.id('receipts')),
  releaseEpoch: v.optional(v.number()),
  beforePriority: v.optional(v.number()),
})

type TailCursor = Infer<typeof tailCursorValidator>

type KeysetCursor = {
  maxHeat: number
  beforeCreationTime: number
  boundaryIds: Array<Id<'receipts'>>
}

type KeysetBound =
  | { kind: 'all' }
  | { kind: 'sameHeat'; heat: number; atOrBeforeCreationTime: number }
  | { kind: 'belowHeat'; maxHeat: number }

async function takeFromIndex(
  ctx: QueryCtx,
  place: Doc<'receipts'>['jurisdictionSlug'] | undefined,
  category: Doc<'receipts'>['category'] | undefined,
  bound: KeysetBound,
  count: number,
): Promise<Array<Doc<'receipts'>>> {
  if (count <= 0) return []
  const table = ctx.db.query('receipts')

  if (place !== undefined && category !== undefined) {
    return await table
      .withIndex(
        'by_reviewState_jurisdictionSlug_category_citizenHeatScore',
        (q) => {
          const base = q
            .eq('reviewState', 'verified')
            .eq('jurisdictionSlug', place)
            .eq('category', category)
          if (bound.kind === 'sameHeat') {
            return base
              .eq('citizenHeatScore', bound.heat)
              .lte('_creationTime', bound.atOrBeforeCreationTime)
          }
          if (bound.kind === 'belowHeat') {
            return base
              .gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
              .lt('citizenHeatScore', bound.maxHeat)
          }
          return base.gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
        },
      )
      .order('desc')
      .take(count)
  }

  if (place !== undefined) {
    return await table
      .withIndex(
        'by_reviewState_and_jurisdictionSlug_and_citizenHeatScore',
        (q) => {
          const base = q
            .eq('reviewState', 'verified')
            .eq('jurisdictionSlug', place)
          if (bound.kind === 'sameHeat') {
            return base
              .eq('citizenHeatScore', bound.heat)
              .lte('_creationTime', bound.atOrBeforeCreationTime)
          }
          if (bound.kind === 'belowHeat') {
            return base
              .gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
              .lt('citizenHeatScore', bound.maxHeat)
          }
          return base.gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
        },
      )
      .order('desc')
      .take(count)
  }

  if (category !== undefined) {
    return await table
      .withIndex('by_reviewState_and_category_and_citizenHeatScore', (q) => {
        const base = q.eq('reviewState', 'verified').eq('category', category)
        if (bound.kind === 'sameHeat') {
          return base
            .eq('citizenHeatScore', bound.heat)
            .lte('_creationTime', bound.atOrBeforeCreationTime)
        }
        if (bound.kind === 'belowHeat') {
          return base
            .gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
            .lt('citizenHeatScore', bound.maxHeat)
        }
        return base.gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
      })
      .order('desc')
      .take(count)
  }

  return await table
    .withIndex('by_reviewState_and_citizenHeatScore', (q) => {
      const base = q.eq('reviewState', 'verified')
      if (bound.kind === 'sameHeat') {
        return base
          .eq('citizenHeatScore', bound.heat)
          .lte('_creationTime', bound.atOrBeforeCreationTime)
      }
      if (bound.kind === 'belowHeat') {
        return base
          .gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
          .lt('citizenHeatScore', bound.maxHeat)
      }
      return base.gte('citizenHeatScore', DEFAULT_FEED_MIN_HEAT)
    })
    .order('desc')
    .take(count)
}

async function queryFeedBucket(
  ctx: QueryCtx,
  place: Doc<'receipts'>['jurisdictionSlug'] | undefined,
  category: Doc<'receipts'>['category'] | undefined,
  numItems: number,
  cursor: KeysetCursor | null,
): Promise<{
  page: Array<Doc<'receipts'>>
  isDone: boolean
  continueCursor: KeysetCursor | null
}> {
  const want = numItems + 1
  let rows: Array<Doc<'receipts'>>
  if (cursor === null) {
    rows = await takeFromIndex(ctx, place, category, { kind: 'all' }, want)
  } else {
    const seenAtBoundary = new Set<Id<'receipts'>>(cursor.boundaryIds)
    const rawSameHeat = await takeFromIndex(
      ctx,
      place,
      category,
      {
        kind: 'sameHeat',
        heat: cursor.maxHeat,
        atOrBeforeCreationTime: cursor.beforeCreationTime,
      },
      want + seenAtBoundary.size,
    )
    const sameHeat = rawSameHeat.filter((row) => !seenAtBoundary.has(row._id))
    if (sameHeat.length >= want || cursor.maxHeat <= DEFAULT_FEED_MIN_HEAT) {
      rows = sameHeat
    } else {
      const belowHeat = await takeFromIndex(
        ctx,
        place,
        category,
        { kind: 'belowHeat', maxHeat: cursor.maxHeat },
        want - sameHeat.length,
      )
      rows = [...sameHeat, ...belowHeat]
    }
  }

  const isDone = rows.length <= numItems
  const page = isDone ? rows : rows.slice(0, numItems)
  let continueCursor: KeysetCursor | null = null
  if (!isDone && page.length > 0) {
    const last = page[page.length - 1]
    const samePointAsPrev =
      cursor !== null &&
      cursor.maxHeat === last.citizenHeatScore &&
      cursor.beforeCreationTime === last._creationTime
    const pageBoundaryIds = page
      .filter(
        (row) =>
          row.citizenHeatScore === last.citizenHeatScore &&
          row._creationTime === last._creationTime,
      )
      .map((row) => row._id)
    continueCursor = {
      maxHeat: last.citizenHeatScore,
      beforeCreationTime: last._creationTime,
      boundaryIds: samePointAsPrev
        ? [...cursor.boundaryIds, ...pageBoundaryIds]
        : pageBoundaryIds,
    }
  }
  return { page, isDone, continueCursor }
}

type BucketState = {
  category: Doc<'receipts'>['category'] | undefined
  cursor: KeysetCursor | null
  isDone: boolean
}

// Reads up to `budget` rows across one or more buckets using index keyset
// cursors (zero `.paginate()` calls so multiple topics and rounds stay legal
// in one Convex query), dynamically redistributing unused capacity from sparse
// topics to fuller ones and rotating unserved buckets to the front when more
// topics are active than `budget` allows.
async function scanBuckets(
  ctx: QueryCtx,
  place: Doc<'receipts'>['jurisdictionSlug'] | undefined,
  buckets: Array<BucketState>,
  budget: number,
  collected: Array<Doc<'receipts'>>,
): Promise<void> {
  let remaining = budget
  let startIndex = 0
  while (remaining > 0) {
    const active: Array<{ bucket: BucketState; rawIndex: number }> = []
    for (let i = 0; i < buckets.length; i += 1) {
      const rawIndex = (startIndex + i) % buckets.length
      const bucket = buckets[rawIndex]
      if (!bucket.isDone) active.push({ bucket, rawIndex })
    }
    if (active.length === 0) break
    const perBucket = Math.max(Math.floor(remaining / active.length), 1)
    let fetchedThisRound = 0
    let lastServedRawIndex = -1
    for (const [index, { bucket, rawIndex }] of active.entries()) {
      if (remaining <= 0) break
      const share =
        index === active.length - 1 ? remaining : Math.min(perBucket, remaining)
      const page = await queryFeedBucket(
        ctx,
        place,
        bucket.category,
        share,
        bucket.cursor,
      )
      collected.push(...page.page)
      fetchedThisRound += page.page.length
      remaining -= page.page.length
      lastServedRawIndex = rawIndex
      bucket.isDone = page.isDone
      bucket.cursor = page.isDone ? null : page.continueCursor
    }
    if (lastServedRawIndex !== -1) {
      startIndex = (lastServedRawIndex + 1) % buckets.length
    }
    if (fetchedThisRound === 0) break
  }
  // Rotate `buckets` in place so any topic skipped due to a small page budget
  // (e.g. 8 selected topics on a 6-item tail page) goes first next time.
  if (startIndex > 0 && buckets.length > 1) {
    const rotated = [
      ...buckets.slice(startIndex),
      ...buckets.slice(0, startIndex),
    ]
    buckets.splice(0, buckets.length, ...rotated)
  }
}

function collectTailCursors(
  buckets: ReadonlyArray<BucketState>,
): Array<TailCursor> {
  const out: Array<TailCursor> = []
  for (const bucket of buckets) {
    if (!bucket.isDone && bucket.cursor !== null) {
      out.push(
        bucket.category === undefined
          ? {
              maxHeat: bucket.cursor.maxHeat,
              beforeCreationTime: bucket.cursor.beforeCreationTime,
              boundaryIds: bucket.cursor.boundaryIds,
            }
          : {
              category: bucket.category,
              maxHeat: bucket.cursor.maxHeat,
              beforeCreationTime: bucket.cursor.beforeCreationTime,
              boundaryIds: bucket.cursor.boundaryIds,
            },
      )
    }
  }
  return out
}

function normalizeLimit(raw: number, max: number): number {
  if (!Number.isFinite(raw)) return 1
  return Math.min(Math.max(Math.floor(raw), 1), max)
}

function normalizeOffset(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return 0
  return Math.max(Math.floor(raw), 0)
}

// Deduplicated and ranked home feed. Reads a bounded head window (dynamically
// redistributing capacity across uneven multi-topic selections), collapses
// duplicate agenda/vote/budget records to their strongest canonical receipt,
// decays stale past-date agendas, balances statewide vs. local parishes on the
// unfiltered homepage, and returns continuation cursors whenever more verified
// receipts remain beyond the ranked head.
export const rankedFeed = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    categories: v.optional(v.array(receiptCategory)),
    today: v.string(),
    offset: v.optional(v.number()),
    limit: v.number(),
  },
  returns: v.object({
    items: v.array(publicReceipt),
    hasMore: v.boolean(),
    nextOffset: v.optional(v.number()),
    tailCursors: v.array(tailCursorValidator),
  }),
  handler: async (ctx, args) => {
    const limit = normalizeLimit(args.limit, RANKED_FEED_MAX_LIMIT)
    const offset = normalizeOffset(args.offset)
    const { today } = args
    if (!isCalendarDay(today))
      throw new Error('Expected a Chicago calendar day.')
    const place = args.jurisdictionSlug
    const uniqueCategories = args.categories
      ? [...new Set(args.categories)]
      : []

    const generation = await activeGeneration(ctx)
    if (generation) {
      const page = await rankedRelease(ctx, generation, {
        place,
        categories: uniqueCategories,
        limit,
        offset,
      })
      return { ...page, nextOffset: undefined }
    }

    const buckets: Array<BucketState> =
      uniqueCategories.length === 0
        ? [{ category: undefined, cursor: null, isDone: false }]
        : uniqueCategories.map((category) => ({
            category,
            cursor: null,
            isDone: false,
          }))

    const candidates: Array<Doc<'receipts'>> = []
    await scanBuckets(ctx, place, buckets, RANKED_FEED_SCAN_LIMIT, candidates)

    const diversifyPlaces = place === undefined && uniqueCategories.length === 0
    let ranked = rankAndDedupeReceipts(candidates.filter(isPublicReceipt), {
      today,
      diversifyPlaces,
    })

    // If heavy duplicates collapsed the initial scan window to very few unique
    // stories while more verified records exist, pull a bounded extra window
    // using a constant threshold so every offset sees the exact same ranked head.
    while (
      ranked.length < RANKED_FEED_MIN_UNIQUE &&
      candidates.length < RANKED_FEED_EXTENDED_SCAN_LIMIT &&
      buckets.some((b) => !b.isDone)
    ) {
      const before = candidates.length
      await scanBuckets(
        ctx,
        place,
        buckets,
        Math.min(120, RANKED_FEED_EXTENDED_SCAN_LIMIT - candidates.length),
        candidates,
      )
      if (candidates.length === before) break
      ranked = rankAndDedupeReceipts(candidates.filter(isPublicReceipt), {
        today,
        diversifyPlaces,
      })
    }

    const slice = ranked.slice(offset, offset + limit)
    const nextOffset =
      offset + slice.length < ranked.length ? offset + slice.length : undefined
    const tailCursors = collectTailCursors(buckets)
    const hasMore = nextOffset !== undefined || tailCursors.length > 0

    return {
      items: await toPublicList(ctx, slice),
      hasMore,
      ...(nextOffset === undefined ? {} : { nextOffset }),
      tailCursors,
    }
  },
})

// Cursor-based continuation past the ranked head window so readers can reach
// every verified receipt without hitting a silent cap.
export const rankedFeedTail = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    cursors: v.array(tailCursorValidator),
    today: v.string(),
    numItems: v.number(),
  },
  returns: v.object({
    items: v.array(publicReceipt),
    nextCursors: v.array(tailCursorValidator),
    hasMore: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const numItems = normalizeLimit(args.numItems, RANKED_TAIL_MAX_ITEMS)
    const { today } = args
    if (!isCalendarDay(today))
      throw new Error('Expected a Chicago calendar day.')
    const place = args.jurisdictionSlug
    const generation = await activeGeneration(ctx)
    if (generation) {
      const next = await rankedRelease(ctx, generation, {
        place,
        cursors: args.cursors,
        limit: numItems,
      })
      return {
        items: next.items,
        nextCursors: next.tailCursors,
        hasMore: next.hasMore,
      }
    }
    if (args.cursors.some((c) => c.releaseEpoch !== undefined))
      return { items: [], nextCursors: [], hasMore: false }

    const buckets: Array<BucketState> = args.cursors.map((entry) => ({
      category: entry.category,
      cursor: {
        maxHeat: entry.maxHeat,
        beforeCreationTime: entry.beforeCreationTime,
        boundaryIds: entry.boundaryIds,
      },
      isDone: false,
    }))

    const collected: Array<Doc<'receipts'>> = []
    let ranked: Array<Doc<'receipts'>> = []
    for (let round = 0; round < RANKED_TAIL_MAX_ROUNDS; round += 1) {
      if (!buckets.some((b) => !b.isDone)) break
      const before = collected.length
      await scanBuckets(ctx, place, buckets, numItems, collected)
      if (collected.length === before) break
      ranked = rankAndDedupeReceipts(collected.filter(isPublicReceipt), {
        today,
        diversifyPlaces: false,
      })
      if (ranked.length >= numItems) break
    }

    const nextCursors = collectTailCursors(buckets)
    return {
      items: await toPublicList(ctx, ranked),
      nextCursors,
      hasMore: nextCursors.length > 0,
    }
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
    trackers: new Map<Id<'trackers'>, number>(),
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
    acc.trackers.set(trackerId, (acc.trackers.get(trackerId) ?? 0) + 1)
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
    // The stored schema still requires a numeric placeholder. Public
    // readers get counts only, even from snapshots built before this change.
    trackers: [...acc.trackers].map(([trackerId, receipts]) => ({
      trackerId,
      receipts,
      dollars: 0,
    })),
    capped,
  }
}

// Rebuilds the stored home overview rollup across bounded paginated pages of
// verified receipts (hottest first), preserving exact figure deduplication per
// place and exact parish availability well past 500 receipts.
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

const publicOverview = overviewResult.omit('trackers').extend({
  hasQuestions: v.optional(v.boolean()),
  trackers: v.array(
    v.object({ trackerId: v.id('trackers'), receipts: v.number() }),
  ),
})

function trackerCounts(rows: Infer<typeof overviewResult>['trackers']) {
  return rows.map(({ trackerId, receipts }) => ({ trackerId, receipts }))
}

// Use the stored snapshot, or a bounded scan before the first rebuild.
export const overview = query({
  args: {},
  returns: publicOverview,
  handler: async (ctx): Promise<Infer<typeof publicOverview>> => {
    const generation = await activeGeneration(ctx)
    if (generation)
      return {
        ...(await releaseRow(ctx, generation))!.overview,
        hasQuestions: true,
      }
    const stored = await ctx.db
      .query('overviewRollups')
      .withIndex('by_key', (q) => q.eq('key', 'home'))
      .unique()
    if (stored) {
      return {
        cells: stored.cells,
        places: stored.places,
        sources: stored.sources,
        trackers: trackerCounts(stored.trackers),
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
    const snapshot = finalizeOverview(acc, capped)
    return { ...snapshot, trackers: trackerCounts(snapshot.trackers) }
  },
})

export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(publicReceipt, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof publicReceipt> | null> => {
    const generation = await activeGeneration(ctx)
    if (generation) {
      const row = await releasedBySlug(ctx, generation, args.slug)
      if (row) return await withHistory(ctx, row)
    }
    const receipt = await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    if (receipt === null) {
      const prior = await previousPublication(ctx, args.slug)
      return prior ? await withHistory(ctx, prior) : null
    }
    if (!isPublicReceipt(receipt)) return null
    const archive = await legacyNotice(ctx, receipt)
    if (archive?.redirectEventKey && generation) {
      const match = await ctx.db
        .query('pipelinePublications')
        .withIndex('by_generation_and_eventKey', (q) =>
          q
            .eq('generation', generation)
            .eq('eventKey', archive.redirectEventKey!),
        )
        .unique()
      if (match) return await withHistory(ctx, match)
    }
    const original = (await toPublicList(ctx, [receipt]))[0]
    if (archive) return { ...original, archive }
    if (generation)
      return {
        ...original,
        archive: {
          state: 'archive',
          publishedAt: receipt.publishedAt,
          notices: [],
        },
      }
    return original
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
    const generation = await activeGeneration(ctx)
    if (generation)
      return (await releasedSearch(ctx, generation, { ...args, text }, 10)).map(
        releasedReceipt,
      )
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
  handler: async (ctx, args): Promise<Infer<typeof publicReceipt>[]> => {
    const generation = await activeGeneration(ctx)
    if (generation)
      return (
        await releasedTracker(
          ctx,
          generation,
          args.trackerSlug,
          normalizeLimit(args.limit ?? 25, 50),
        )
      ).map(releasedReceipt)
    return await toPublicList(ctx, await loadTrackerReceipts(ctx, args))
  },
})

export const trackerCards = query({
  args: trackerReceiptsArgs.fields,
  returns: v.array(publicReceiptCard),
  handler: async (ctx, args) => {
    const generation = await activeGeneration(ctx)
    if (generation)
      return (
        await releasedTracker(
          ctx,
          generation,
          args.trackerSlug,
          normalizeLimit(args.limit ?? 25, 50),
        )
      ).map(releasedCard)
    return toPublicCardList(await loadTrackerReceipts(ctx, args))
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
    const generation = await activeGeneration(ctx)
    if (generation)
      return (
        await releasedLatest(
          ctx,
          generation,
          args.jurisdictionSlug,
          limit,
          args.publishedSince,
        )
      ).map(releasedReceipt)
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
