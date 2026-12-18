// Adapt release records to the existing public card and receipt contracts.
// Never spread a stored publication. It includes the source excerpt for
// Ask and private IDs used for the audit.
import type { PaginationOptions } from 'convex/server'
import type { QueryCtx } from '../_generated/server'
import type { Id } from '../_generated/dataModel'
import type { JurisdictionSlug, ReceiptCategory } from '../validators'
import { materialize, placeChannel, switchRow } from './released'
import type { Publication, Placement } from './released'
import { interleaveByPlace } from '../receipts/ranking'

export function releasedReceipt(r: Publication) {
  return {
    _id: r._id,
    slug: r.slug,
    jurisdictionSlug: r.jurisdictionSlug,
    sourceName: r.sourceName,
    category: r.category,
    headline: r.headline,
    plainEnglishSummary: r.plainEnglishSummary,
    tldrBullets: r.tldrBullets,
    moneyImpact: r.moneyImpact,
    whoIsAffected: r.whoIsAffected,
    status: r.status,
    nextDeadline: r.nextDeadline,
    citizenHeatScore: r.citizenHeatScore,
    heatSignals: r.heatSignals,
    citations: r.citations,
    trackerIds: r.trackerIds,
    publishedAt: r.publishedAt,
    decision: r.decision,
  }
}
export function releasedCard(r: Publication) {
  return {
    _id: r._id,
    slug: r.slug,
    jurisdictionSlug: r.jurisdictionSlug,
    category: r.category,
    headline: r.headline,
    status: r.status,
    citizenHeatScore: r.citizenHeatScore,
    publishedAt: r.publishedAt,
    moneyImpact:
      r.moneyImpact.amountUsd === undefined
        ? {}
        : { amountUsd: r.moneyImpact.amountUsd },
    nextDeadline:
      r.nextDeadline.date === undefined ? {} : { date: r.nextDeadline.date },
  }
}

export async function releasedPage(
  ctx: QueryCtx,
  generation: string,
  args: {
    jurisdictionSlug?: JurisdictionSlug
    category?: ReceiptCategory
    minHeat?: number
    paginationOpts: PaginationOptions
  },
) {
  const channel = placeChannel(args.jurisdictionSlug)
  const heat = Math.max(0, Math.min(100, args.minHeat ?? 0))
  const root = ctx.db.query('pipelinePlacements')
  const index =
    args.category === undefined
      ? root.withIndex('by_generation_and_channel_and_heat', (q) =>
          q
            .eq('generation', generation)
            .eq('channel', channel)
            .gte('heat', heat),
        )
      : root.withIndex('by_generation_and_channel_and_category_and_heat', (q) =>
          q
            .eq('generation', generation)
            .eq('channel', channel)
            .eq('category', args.category!)
            .gte('heat', heat),
        )
  const page = await index.order('desc').paginate({
    ...args.paginationOpts,
    numItems: Math.min(80, args.paginationOpts.numItems),
  })
  return { ...page, page: await materialize(ctx, generation, page.page) }
}

type Cursor = {
  category?: ReceiptCategory
  maxHeat: number
  beforeCreationTime: number
  boundaryIds: Id<'receipts'>[]
  releaseEpoch?: number
  beforePriority?: number
}
type Bucket = {
  category?: ReceiptCategory
  before?: number
  buffer: Placement[]
  exhausted: boolean
}
const chunk = 8

async function refill(
  ctx: QueryCtx,
  generation: string,
  channel: string,
  bucket: Bucket,
) {
  if (bucket.exhausted || bucket.buffer.length) return
  const before = bucket.before ?? Number.MAX_SAFE_INTEGER
  const root = ctx.db.query('pipelinePlacements')
  const index = bucket.category
    ? root.withIndex(
        'by_generation_and_channel_and_category_and_priority',
        (q) =>
          q
            .eq('generation', generation)
            .eq('channel', channel)
            .eq('category', bucket.category!)
            .lt('priority', before),
      )
    : root.withIndex('by_generation_and_channel_and_priority', (q) =>
        q
          .eq('generation', generation)
          .eq('channel', channel)
          .lt('priority', before),
      )
  bucket.buffer = await index.order('desc').take(chunk + 1)
  bucket.exhausted = bucket.buffer.length <= chunk
}

export async function rankedRelease(
  ctx: QueryCtx,
  generation: string,
  options: {
    place?: JurisdictionSlug
    categories?: ReceiptCategory[]
    limit: number
    offset?: number
    cursors?: Cursor[]
  },
) {
  const { place, categories, limit, cursors } = options
  const active = await switchRow(ctx)
  const empty = { items: [], hasMore: false, tailCursors: [] }
  if (!active || active.generation !== generation) return empty
  const channel = placeChannel(place)
  const unique = [...new Set(categories)]
  const make = (category?: ReceiptCategory, before?: number): Bucket => ({
    category,
    before,
    buffer: [],
    exhausted: false,
  })
  let buckets: Bucket[]
  if (cursors) {
    if (
      cursors.length > 32 ||
      cursors.some(
        (c) =>
          c.releaseEpoch !== active.epoch ||
          !Number.isSafeInteger(c.beforePriority),
      )
    )
      return empty
    if (
      new Set(cursors.map((c) => c.category)).size !== cursors.length ||
      (cursors.length > 1 && cursors.some((c) => !c.category))
    )
      return empty
    buckets = cursors.map((c) => make(c.category, c.beforePriority))
  } else buckets = unique.length ? unique.map((c) => make(c)) : [make()]
  const chosen: Placement[] = []
  let skip = Math.min(options.offset ?? 0, 480)
  // Read only the front of each category. Store a keyset for every live
  // bucket so a short page, a tie or an uneven category cannot drop rows.
  while (chosen.length < limit) {
    await Promise.all(
      buckets.map((bucket) => refill(ctx, generation, channel, bucket)),
    )
    let next: Bucket | undefined
    for (const b of buckets) {
      if (
        b.buffer.length &&
        (!next || b.buffer[0].priority > next.buffer[0].priority)
      )
        next = b
    }
    if (!next) break
    const row = next.buffer.shift()!
    next.before = row.priority
    if (skip > 0) skip--
    else chosen.push(row)
  }
  await Promise.all(buckets.map((b) => refill(ctx, generation, channel, b)))
  const tailCursors: Cursor[] = []
  for (const b of buckets) {
    if (b.buffer.length)
      tailCursors.push({
        category: b.category,
        maxHeat: 0,
        beforeCreationTime: 0,
        boundaryIds: [],
        releaseEpoch: active.epoch,
        beforePriority: b.before ?? Number.MAX_SAFE_INTEGER,
      })
  }
  const hits = (await materialize(ctx, generation, chosen)).map(releasedReceipt)
  const scores = new Map(chosen.map((c) => [c.publicationId, c.priority]))
  const items = place
    ? hits
    : interleaveByPlace(hits, (r) => (scores.get(r._id) ?? 0) / 1e10)
  return { items, tailCursors, hasMore: tailCursors.length > 0 }
}
