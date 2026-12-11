import { v } from 'convex/values'

import { env, internalMutation, internalQuery } from '../_generated/server'

// Reserve 1,500 credits/month of the 5,000/month Firecrawl plan for manual
// bursts and ad-hoc runs. Automated fallback stops once this deployment's
// monthly reservation + settlement reaches this cap.
export const DEFAULT_MONTHLY_CREDIT_CAP = 3_500

export function monthKeyFor(now: number): string {
  return new Date(now).toISOString().slice(0, 7)
}

export function configuredMonthlyCap(): number {
  const raw = env.FIRECRAWL_MONTHLY_CREDIT_CAP?.trim()
  if (!raw) return DEFAULT_MONTHLY_CREDIT_CAP
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0
    ? Math.floor(parsed)
    : DEFAULT_MONTHLY_CREDIT_CAP
}

// Atomically reserves worst-case credits BEFORE calling Firecrawl so parallel
// fetch actions cannot race past the monthly cap.
export const reserveCredits = internalMutation({
  args: {
    month: v.string(),
    credits: v.number(),
  },
  returns: v.object({
    reserved: v.boolean(),
    creditsCharged: v.number(),
    cap: v.number(),
  }),
  handler: async (ctx, args) => {
    const credits = Math.max(0, Math.ceil(args.credits))
    const cap = configuredMonthlyCap()
    const row = await ctx.db
      .query('firecrawlUsage')
      .withIndex('by_month', (q) => q.eq('month', args.month))
      .unique()
    const current = row?.creditsCharged ?? 0
    if (current + credits > cap) {
      return { reserved: false, creditsCharged: current, cap }
    }
    const next = current + credits
    const now = Date.now()
    if (row) {
      await ctx.db.patch('firecrawlUsage', row._id, {
        creditsCharged: next,
        callsCount: row.callsCount + 1,
        updatedAt: now,
      })
    } else {
      await ctx.db.insert('firecrawlUsage', {
        month: args.month,
        creditsCharged: next,
        callsCount: 1,
        updatedAt: now,
      })
    }
    return { reserved: true, creditsCharged: next, cap }
  },
})

// Settles a prior reservation to the actual credits billed. When a Firecrawl
// request times out ambiguously, callers skip settlement so the conservative
// reservation stays charged.
export const settleCredits = internalMutation({
  args: {
    month: v.string(),
    reserved: v.number(),
    actual: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('firecrawlUsage')
      .withIndex('by_month', (q) => q.eq('month', args.month))
      .unique()
    if (!row) return 0
    const reserved = Math.max(0, Math.ceil(args.reserved))
    const actual = Math.max(0, Math.ceil(args.actual))
    const next = Math.max(0, row.creditsCharged - reserved + actual)
    await ctx.db.patch('firecrawlUsage', row._id, {
      creditsCharged: next,
      updatedAt: Date.now(),
    })
    return next
  },
})

export const monthlySummary = internalQuery({
  args: { month: v.string() },
  returns: v.object({
    month: v.string(),
    creditsCharged: v.number(),
    callsCount: v.number(),
    cap: v.number(),
  }),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('firecrawlUsage')
      .withIndex('by_month', (q) => q.eq('month', args.month))
      .unique()
    return {
      month: args.month,
      creditsCharged: row?.creditsCharged ?? 0,
      callsCount: row?.callsCount ?? 0,
      cap: configuredMonthlyCap(),
    }
  },
})
