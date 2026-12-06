import { v } from 'convex/values'

import { internal } from './_generated/api'
import { env, httpAction, internalQuery, mutation } from './_generated/server'
import { requireOwner } from './auth/authorization'
import { receiptUrl } from './email/alertEmails'
import { sha256HexOfText } from './lib/hashing'
import {
  filmedStatus,
  jurisdictionSlug,
  receiptCategory,
  storedMoneyImpact,
  storedVideoBrief,
} from './validators'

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
