import { v } from 'convex/values'

import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { internalMutation } from './_generated/server'
import { STATUS_WORDS, compactUsd, formatDeadlineDay } from './trackerStats'
import type {
  JurisdictionSlug,
  ReceiptCategory,
  TrackerRule,
} from './validators'

// The six seeded trackers and the plain rules that put a receipt on them.
// Trackers made by trackerLifecycle keep their rules on the row instead.
// No model call: a receipt joins a tracker when any one rule matches.
// A rule matches when every part it names holds: the receipt came from that
// source, has that category, and its text holds each phrase as whole words.

type Rule = TrackerRule

type TrackerDefinition = {
  slug: string
  title: string
  jurisdictionSlug: JurisdictionSlug
  category: ReceiptCategory
  summaryPlainEnglish: string
  // No dollar totals are tallied yet, so every label says so plainly.
  totalDollarsLabel: string
  statusLabel: string
  featuredRank: number
  rules: Rule[]
}

export const NO_TOTAL = 'No running total yet'
export const WATCHING = 'Watching for new records'

export const TRACKERS: TrackerDefinition[] = [
  {
    slug: 'meta-richland-parish-data-center',
    title: 'Meta Richland Parish Data Center & Power Grid',
    jurisdictionSlug: 'louisiana',
    category: 'industry_land',
    summaryPlainEnglish:
      'This tracker follows public records about the Meta data center in Richland Parish. That includes the power plants and power lines built to serve it, and who pays for them.',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new records',
    featuredRank: 1,
    rules: [
      { phrases: ['Hyperion'] },
      { phrases: ['Meta', 'Richland'] },
      { phrases: ['Meta Platforms'] },
    ],
  },
  {
    slug: 'louisiana-utility-bill-hikes',
    title: 'Louisiana Utility & Electric Bill Hikes (LPSC)',
    jurisdictionSlug: 'louisiana',
    category: 'utilities',
    summaryPlainEnglish:
      'This tracker follows Public Service Commission decisions on what Entergy, Cleco, SWEPCO, Atmos, and other utilities can charge you.',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new records',
    featuredRank: 2,
    rules: [
      { source: 'lpsc', category: 'utilities' },
      { category: 'utilities', phrases: ['Entergy'] },
      { category: 'utilities', phrases: ['Cleco'] },
      { category: 'utilities', phrases: ['SWEPCO'] },
      { category: 'utilities', phrases: ['Atmos'] },
    ],
  },
  {
    slug: 'itep-corporate-tax-breaks',
    title: 'ITEP Corporate Tax Breaks',
    jurisdictionSlug: 'louisiana',
    category: 'tax_breaks',
    summaryPlainEnglish:
      'This tracker follows property tax breaks for companies under the Industrial Tax Exemption Program (ITEP). The state Board of Commerce and Industry votes on them.',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new records',
    featuredRank: 3,
    rules: [
      { source: 'led-bci', category: 'tax_breaks' },
      { phrases: ['ITEP'] },
      { phrases: ['Industrial Tax Exemption'] },
    ],
  },
  {
    slug: 'louisiana-auditor-findings',
    title: 'Louisiana Auditor Waste & Mismanagement Findings (LLA)',
    jurisdictionSlug: 'louisiana',
    category: 'audit_waste',
    summaryPlainEnglish:
      'This tracker follows reports from the Louisiana Legislative Auditor. Auditors check how state and local agencies spend public money.',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new reports',
    featuredRank: 4,
    rules: [{ source: 'lla' }],
  },
  {
    slug: 'spacex-vermilion-parish',
    title: 'SpaceX in Vermilion Parish',
    jurisdictionSlug: 'louisiana',
    category: 'industry_land',
    summaryPlainEnglish:
      'This tracker follows public records that name SpaceX in Vermilion Parish, such as land, tax, and permit decisions.',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new records',
    featuredRank: 5,
    rules: [
      { phrases: ['SpaceX'] },
      { phrases: ['Space Exploration Technologies'] },
    ],
  },
  {
    slug: 'louisiana-coastal-drainage-spending',
    title: 'Louisiana Coastal & Drainage Spending (CPRA)',
    jurisdictionSlug: 'louisiana',
    category: 'coastal_infra',
    summaryPlainEnglish:
      'This tracker follows money for coastal restoration, levees, and drainage. Most of it runs through the Coastal Protection and Restoration Authority (CPRA).',
    totalDollarsLabel: NO_TOTAL,
    statusLabel: 'Watching for new records',
    featuredRank: 6,
    rules: [
      { source: 'cpra' },
      { category: 'coastal_infra', phrases: ['drainage'] },
      { category: 'coastal_infra', phrases: ['levee'] },
    ],
  },
]

function hasPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text)
}

export type MatchInput = {
  sourceSlug: string
  category: ReceiptCategory
  text: string
}

export function ruleMatches(rule: Rule, receipt: MatchInput): boolean {
  return (
    (rule.source === undefined || rule.source === receipt.sourceSlug) &&
    (rule.category === undefined || rule.category === receipt.category) &&
    (rule.phrases ?? []).every((phrase) => hasPhrase(receipt.text, phrase))
  )
}

// The slugs of the trackers a receipt belongs on. Seeded trackers always
// count. Pass the rows made by trackerLifecycle to check theirs too.
export function matchTrackers(
  receipt: MatchInput,
  extra: ReadonlyArray<{ slug: string; rules: readonly Rule[] }> = [],
): string[] {
  return [...TRACKERS, ...extra]
    .filter((tracker) =>
      tracker.rules.some((rule) => ruleMatches(rule, receipt)),
    )
    .map((tracker) => tracker.slug)
}

// Safe to run again. It updates copy by slug. Labels and ranks are set
// only when a tracker is first made, since refreshTrackerStats and
// trackerLifecycle own them after that.
//   npx convex run trackerLinks:seed
export const seed = internalMutation({
  args: {},
  returns: v.object({ created: v.number(), updated: v.number() }),
  handler: async (ctx) => {
    let created = 0
    let updated = 0
    for (const {
      rules: _rules,
      totalDollarsLabel,
      statusLabel,
      featuredRank,
      ...copy
    } of TRACKERS) {
      const existing = await ctx.db
        .query('trackers')
        .withIndex('by_slug', (q) => q.eq('slug', copy.slug))
        .unique()
      if (existing) {
        await ctx.db.patch('trackers', existing._id, {
          ...copy,
          managedBy: 'seeded',
        })
        updated += 1
      } else {
        await ctx.db.insert('trackers', {
          ...copy,
          totalDollarsLabel,
          statusLabel,
          featuredRank,
          managedBy: 'seeded',
          updatedAt: Date.now(),
        })
        created += 1
      }
    }
    return { created, updated }
  },
})

// The most tracker rows one link reads. Trackers are few; past this the
// newest ones would be skipped.
const TRACKER_SCAN_LIMIT = 200

// Trackers made by trackerLifecycle that still take new receipts.
export async function activeRuleTrackers(
  ctx: MutationCtx,
): Promise<Array<{ slug: string; rules: Rule[] }>> {
  const rows = await ctx.db.query('trackers').take(TRACKER_SCAN_LIMIT)
  return rows.flatMap((row) =>
    row.archivedAt === undefined && row.rules && row.rules.length > 0
      ? [{ slug: row.slug, rules: row.rules }]
      : [],
  )
}

// Adds every matching tracker to a verified receipt, through the store's
// one writer of tracker links, then refreshes each tracker it joined.
// Returns the slugs that matched.
export async function linkOne(
  ctx: MutationCtx,
  receiptId: Id<'receipts'>,
  extra?: Array<{ slug: string; rules: Rule[] }>,
): Promise<string[]> {
  const receipt = await ctx.db.get('receipts', receiptId)
  if (!receipt || receipt.reviewState !== 'verified') return []
  const source = await ctx.db.get('sources', receipt.sourceId)
  const slugs = matchTrackers(
    {
      sourceSlug: source?.slug ?? '',
      category: receipt.category,
      text: receipt.searchText,
    },
    extra ?? (await activeRuleTrackers(ctx)),
  )
  const trackerIds: Array<Id<'trackers'>> = [...receipt.trackerIds]
  const joined: Array<Id<'trackers'>> = []
  for (const slug of slugs) {
    const tracker = await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', slug))
      .unique()
    if (
      tracker &&
      tracker.archivedAt === undefined &&
      !trackerIds.includes(tracker._id)
    ) {
      trackerIds.push(tracker._id)
      joined.push(tracker._id)
    }
  }
  if (joined.length > 0) {
    await ctx.runMutation(internal.receipts.store.setReceiptTrackers, {
      receiptId: receipt._id,
      trackerIds,
    })
    for (const trackerId of joined) await refreshStats(ctx, trackerId)
  }
  return slugs
}

// Runs when a receipt becomes verified.
export const linkReceipt = internalMutation({
  args: { receiptId: v.id('receipts') },
  returns: v.array(v.string()),
  handler: async (ctx, args) => await linkOne(ctx, args.receiptId),
})

// The most linked receipts one refresh reads.
const STATS_SCAN_LIMIT = 200

// Recomputes the labels on one tracker from its verified receipts. A dollar
// figure counts once, as on the home overview, since an agenda, the minutes,
// and a press release often cite the same one.
export async function refreshStats(
  ctx: MutationCtx,
  trackerId: Id<'trackers'>,
): Promise<void> {
  const tracker = await ctx.db.get('trackers', trackerId)
  if (!tracker) return
  const links = await ctx.db
    .query('trackerReceipts')
    .withIndex('by_trackerId_and_publishedAt', (q) =>
      q.eq('trackerId', trackerId),
    )
    .order('desc')
    .take(STATS_SCAN_LIMIT)
  const receipts: Array<Doc<'receipts'>> = []
  for (const link of links) {
    const receipt = await ctx.db.get('receipts', link.receiptId)
    if (receipt && receipt.reviewState === 'verified') receipts.push(receipt)
  }
  await ctx.db.patch(
    'trackers',
    trackerId,
    trackerLabels(receipts, new Date().toISOString().slice(0, 10)),
  )
}

// The labels for a tracker from its verified receipts, newest first.
// `today` is YYYY-MM-DD.
export function trackerLabels(
  receipts: ReadonlyArray<
    Pick<Doc<'receipts'>, 'moneyImpact' | 'status' | 'nextDeadline'>
  >,
  today: string,
): {
  totalDollarsLabel: string
  statusLabel: string
  nextMilestone: string | undefined
  updatedAt: number
} {
  const figures = new Set<number>()
  for (const receipt of receipts) {
    const amount = Math.abs(receipt.moneyImpact.amountUsd ?? 0)
    if (amount > 0) figures.add(amount)
  }
  const dollars = [...figures].reduce((sum, amount) => sum + amount, 0)
  const count = receipts.length
  const totalDollarsLabel =
    dollars === 0
      ? NO_TOTAL
      : count === 1
        ? `${compactUsd(dollars)} tracked`
        : `${compactUsd(dollars)} across ${count} receipts`
  const latest = receipts.length > 0 ? receipts[0] : undefined
  const statusLabel =
    latest === undefined ? WATCHING : `Latest: ${STATUS_WORDS[latest.status]}`
  const upcoming = receipts
    .flatMap((receipt) => {
      const { date, action } = receipt.nextDeadline
      return date !== undefined && date >= today ? [{ date, action }] : []
    })
    .sort((a, b) => a.date.localeCompare(b.date))[0] as
    { date: string; action: string | undefined } | undefined
  const nextMilestone =
    upcoming === undefined
      ? undefined
      : upcoming.action
        ? `${formatDeadlineDay(upcoming.date)}: ${upcoming.action}`
        : formatDeadlineDay(upcoming.date)
  return {
    totalDollarsLabel,
    statusLabel,
    nextMilestone,
    updatedAt: Date.now(),
  }
}

export const refreshTrackerStats = internalMutation({
  args: { trackerId: v.id('trackers') },
  returns: v.null(),
  handler: async (ctx, args) => {
    await refreshStats(ctx, args.trackerId)
    return null
  },
})
