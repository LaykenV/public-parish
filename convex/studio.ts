import { v } from 'convex/values'

import { internal } from './_generated/api'
import { env, httpAction, internalQuery, mutation } from './_generated/server'
import { requireOwner } from './auth/authorization'
import { receiptUrl } from './email/alertEmails'
import { sha256HexOfText } from './lib/hashing'
import {
  PARISH_SLUGS,
  filmedStatus,
  jurisdictionSlug,
  receiptCategory,
  storedMoneyImpact,
  storedVideoBrief,
} from './validators'

// See docs/alert-snapshot.md. Keep subscriber and message IDs inside this query.
const SNAPSHOT_LIMIT = 4_000

export const alertSnapshot = internalQuery({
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
    const verified = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_state_and_createdAt', (q) => q.eq('state', 'verified'))
      .take(SNAPSHOT_LIMIT + 1)
    const follows = await ctx.db.query('follows').take(SNAPSHOT_LIMIT + 1)
    const deliveries = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_creation_time', (q) =>
        q.gte('_creationTime', start).lt('_creationTime', end),
      )
      .take(SNAPSHOT_LIMIT + 1)
    if (
      Math.max(verified.length, follows.length, deliveries.length) >
      SNAPSHOT_LIMIT
    ) {
      throw new Error(
        'Alert snapshot exceeds its row limit. No totals reported.',
      )
    }

    const eligible = new Set(verified.map((row) => row._id))
    const active = follows.filter((row) => eligible.has(row.subscriberId))
    const places = new Set(
      active
        .filter((row) => row.targetType === 'jurisdiction')
        .map((row) => row.targetKey),
    )
    // An instant alert has one delivery row per receipt in the same email.
    const alerts = new Set<string>()
    const replies = new Set<string>()
    for (const { kind, outboundId, status } of deliveries) {
      if (!outboundId || status === 'failed') continue
      if (kind === 'instant_alert' || kind === 'weekly_roundup') {
        alerts.add(outboundId)
      }
      if (kind === 'ask_reply') replies.add(outboundId)
    }
    return {
      current: {
        subscribedAddresses: new Set(active.map((row) => row.subscriberId))
          .size,
        follows: active.length,
        parishesFollowed: PARISH_SLUGS.filter((slug) => places.has(slug))
          .length,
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
