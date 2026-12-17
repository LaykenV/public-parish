import { paginationOptsValidator } from 'convex/server'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from './_generated/api'
import {
  env,
  httpAction,
  internalAction,
  internalQuery,
  mutation,
} from './_generated/server'
import { requireOwner } from './auth/authorization'
import { receiptUrl } from './email/alertEmails'
import { MAX_FOLLOWS_PER_SUBSCRIBER } from './email/subscriptions'
import { sha256HexOfText } from './lib/hashing'
import {
  PARISH_SLUGS,
  filmedStatus,
  jurisdictionSlug,
  receiptCategory,
  storedMoneyImpact,
  storedVideoBrief,
} from './validators'

// Keep addresses and subscriber IDs inside the query. Read each subscriber
// with all their follows so a page break never counts someone twice.
const subscriptionTotals = v.object({
  next: v.union(v.string(), v.null()),
  subscribedAddresses: v.number(),
  follows: v.number(),
  parishes: v.array(v.string()),
})

export const countSubscriptions = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: subscriptionTotals,
  handler: async (ctx, { paginationOpts }) => {
    const verified = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_state_and_createdAt', (q) => q.eq('state', 'verified'))
      .paginate(paginationOpts)
    let subscribedAddresses = 0
    let follows = 0
    const places = new Set<string>()
    for (const subscriber of verified.page) {
      const choices = await ctx.db
        .query('follows')
        .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
          q.eq('subscriberId', subscriber._id),
        )
        .take(MAX_FOLLOWS_PER_SUBSCRIBER + 1)
      if (choices.length > MAX_FOLLOWS_PER_SUBSCRIBER) {
        throw new Error('Unexpected follow count. No totals reported.')
      }
      if (choices.length) subscribedAddresses++
      follows += choices.length
      for (const choice of choices) {
        if (choice.targetType === 'jurisdiction') places.add(choice.targetKey)
      }
    }
    return {
      next: verified.isDone ? null : verified.continueCursor,
      subscribedAddresses,
      follows,
      parishes: PARISH_SLUGS.filter((slug) => places.has(slug)),
    }
  },
})

// An instant email has one row per receipt, sometimes across pages.
// Only pass fingerprints to the action for deduplication.
const messageKeys = v.object({
  next: v.union(v.string(), v.null()),
  alerts: v.array(v.string()),
  replies: v.array(v.string()),
})

export const queuedMessages = internalQuery({
  args: {
    start: v.number(),
    end: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: messageKeys,
  handler: async (ctx, { start, end, paginationOpts }) => {
    const deliveries = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_creation_time', (q) =>
        q.gte('_creationTime', start).lt('_creationTime', end),
      )
      .paginate(paginationOpts)
    const alerts = new Set<string>()
    const replies = new Set<string>()
    for (const { kind, outboundId, status } of deliveries.page) {
      if (!outboundId || status === 'failed') continue
      if (kind === 'instant_alert' || kind === 'weekly_roundup') {
        alerts.add(outboundId)
      }
      if (kind === 'ask_reply') replies.add(outboundId)
    }
    return {
      next: deliveries.isDone ? null : deliveries.continueCursor,
      alerts: await Promise.all([...alerts].map(sha256HexOfText)),
      replies: await Promise.all([...replies].map(sha256HexOfText)),
    }
  },
})

export const alertSnapshot = internalAction({
  args: { beforeUtc: v.string() },
  returns: v.object({
    current: v.object({
      subscribedAddresses: v.number(),
      follows: v.number(),
      parishesFollowed: v.number(),
    }),
    queued: v.object({
      fromUtc: v.string(),
      beforeUtc: v.string(),
      alerts: v.number(),
      askReplies: v.number(),
    }),
  }),
  handler: async (ctx, { beforeUtc }) => {
    const end = Date.parse(`${beforeUtc}T00:00:00Z`)
    if (
      !Number.isFinite(end) ||
      new Date(end).toISOString().slice(0, 10) !== beforeUtc
    ) {
      throw new Error('Use a UTC date in YYYY-MM-DD format.')
    }
    const start = end - 7 * 24 * 60 * 60 * 1000
    const parishes = new Set<string>()
    let subscribedAddresses = 0
    let follows = 0
    let cursor: string | null = null
    do {
      const totals: Infer<typeof subscriptionTotals> = await ctx.runQuery(
        internal.studio.countSubscriptions,
        { paginationOpts: { numItems: 100, cursor } },
      )
      subscribedAddresses += totals.subscribedAddresses
      follows += totals.follows
      for (const parish of totals.parishes) parishes.add(parish)
      cursor = totals.next
    } while (cursor !== null)

    const alerts = new Set<string>()
    const replies = new Set<string>()
    do {
      const keys: Infer<typeof messageKeys> = await ctx.runQuery(
        internal.studio.queuedMessages,
        {
          start,
          end,
          paginationOpts: {
            numItems: 500,
            cursor,
            maximumBytesRead: 4 * 1024 * 1024,
          },
        },
      )
      for (const key of keys.alerts) alerts.add(key)
      for (const key of keys.replies) replies.add(key)
      cursor = keys.next
    } while (cursor !== null)

    return {
      current: {
        subscribedAddresses,
        follows,
        parishesFollowed: parishes.size,
      },
      queued: {
        fromUtc: new Date(start).toISOString().slice(0, 10),
        beforeUtc,
        alerts: alerts.size,
        askReplies: replies.size,
      },
    }
  },
})

// The owner's content engine. The Video Radar list is
// receipts/public:videoRadar, and the AI budget gauge and 90-day renewal are
// ai/spendingLedger:overview and renew.

export const setFilmedStatus = mutation({
  args: { receiptId: v.id('receipts'), filmedStatus },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (!receipt) throw new Error('Receipt not found.')
    await ctx.db.patch('receipts', receipt._id, {
      filmedStatus: args.filmedStatus,
    })
    return null
  },
})

const radarItem = v.object({
  slug: v.string(),
  headline: v.string(),
  jurisdictionSlug,
  category: receiptCategory,
  citizenHeatScore: v.number(),
  moneyImpact: storedMoneyImpact,
  videoBrief: storedVideoBrief,
  receiptUrl: v.string(),
  pdfUrl: v.string(),
  publishedAt: v.number(),
})

// The top 3 verified receipts not filmed yet, hottest first.
export const radarItems = internalQuery({
  args: {},
  returns: v.array(radarItem),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_filmedStatus_and_citizenHeatScore', (q) =>
        q.eq('reviewState', 'verified').eq('filmedStatus', 'unfilmed'),
      )
      .order('desc')
      .take(3)
    return rows.flatMap((row) =>
      row.publishedAt === undefined
        ? []
        : [
            {
              slug: row.slug,
              headline: row.headline,
              jurisdictionSlug: row.jurisdictionSlug,
              category: row.category,
              citizenHeatScore: row.citizenHeatScore,
              moneyImpact: row.moneyImpact,
              videoBrief: row.videoBrief,
              receiptUrl: receiptUrl(env.CONVEX_SITE_URL, row.slug),
              pdfUrl: row.citations[0]?.url ?? '',
              publishedAt: row.publishedAt,
            },
          ],
    )
  },
})

// Compares digests, so the time taken does not depend on where the two
// strings first differ.
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    sha256HexOfText(given),
    sha256HexOfText(expected),
  ])
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

// GET /api/studio/radar for the HQ morning run. Bearer STUDIO_API_KEY.
// With no key configured the route refuses everyone.
export const radar = httpAction(async (ctx, request) => {
  const expected = env.STUDIO_API_KEY?.trim() ?? ''
  const header = request.headers.get('Authorization') ?? ''
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (
    expected.length < 16 ||
    given.length === 0 ||
    !(await sameSecret(given, expected))
  ) {
    return json(401, { error: 'unauthorized' })
  }
  const items = await ctx.runQuery(internal.studio.radarItems, {})
  return json(200, { items })
})
