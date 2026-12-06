import { v } from 'convex/values'

import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalMutation } from './_generated/server'
import type { JurisdictionSlug, ReceiptCategory } from './validators'

// The six seeded trackers and the plain rules that put a receipt on them.
// No model call: a receipt joins a tracker when any one rule matches.
// A rule matches when every part it names holds: the receipt came from that
// source, has that category, and its text holds each phrase as whole words.

type Rule = {
  source?: string
  category?: ReceiptCategory
  phrases?: string[]
}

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

const NO_TOTAL = 'No running total yet'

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

// The slugs of the trackers a receipt belongs on.
export function matchTrackers(receipt: {
  sourceSlug: string
  category: ReceiptCategory
  text: string
}): string[] {
  return TRACKERS.filter((tracker) =>
    tracker.rules.some(
      (rule) =>
        (rule.source === undefined || rule.source === receipt.sourceSlug) &&
        (rule.category === undefined || rule.category === receipt.category) &&
        (rule.phrases ?? []).every((phrase) => hasPhrase(receipt.text, phrase)),
    ),
  ).map((tracker) => tracker.slug)
}

// Safe to run again. It updates copy by slug and keeps updatedAt honest.
//   npx convex run trackerLinks:seed
export const seed = internalMutation({
  args: {},
  returns: v.object({ created: v.number(), updated: v.number() }),
  handler: async (ctx) => {
    let created = 0
    let updated = 0
    for (const { rules: _rules, ...tracker } of TRACKERS) {
      const existing = await ctx.db
        .query('trackers')
        .withIndex('by_slug', (q) => q.eq('slug', tracker.slug))
        .unique()
      if (existing) {
        await ctx.db.patch('trackers', existing._id, tracker)
        updated += 1
      } else {
        await ctx.db.insert('trackers', { ...tracker, updatedAt: Date.now() })
        created += 1
      }
    }
    return { created, updated }
  },
})

// Runs when a receipt becomes verified. Adds matching trackers to any it
// already has, through the store's one writer of tracker links.
export const linkReceipt = internalMutation({
  args: { receiptId: v.id('receipts') },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get('receipts', args.receiptId)
    if (!receipt || receipt.reviewState !== 'verified') return []
    const source = await ctx.db.get('sources', receipt.sourceId)
    const slugs = matchTrackers({
      sourceSlug: source?.slug ?? '',
      category: receipt.category,
      text: receipt.searchText,
    })
    const trackerIds: Array<Id<'trackers'>> = [...receipt.trackerIds]
    for (const slug of slugs) {
      const tracker = await ctx.db
        .query('trackers')
        .withIndex('by_slug', (q) => q.eq('slug', slug))
        .unique()
      if (tracker && !trackerIds.includes(tracker._id)) {
        trackerIds.push(tracker._id)
      }
    }
    if (trackerIds.length > receipt.trackerIds.length) {
      await ctx.runMutation(internal.receipts.store.setReceiptTrackers, {
        receiptId: receipt._id,
        trackerIds,
      })
    }
    return slugs
  },
})
