import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'

import { api } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import type { JurisdictionSlug, ReceiptCategory } from '../validators'

type Row = {
  slug: string
  place: JurisdictionSlug
  category: ReceiptCategory
  heat: number
  amountUsd?: number
  reviewState?: 'verified' | 'flagged'
  onTracker?: boolean
}

const ROWS: Array<Row> = [
  // Three receipts cite the same $265 million. It counts once.
  {
    slug: 'a',
    place: 'louisiana',
    category: 'utilities',
    heat: 88,
    amountUsd: 265_000_000,
    onTracker: true,
  },
  {
    slug: 'b',
    place: 'louisiana',
    category: 'utilities',
    heat: 85,
    amountUsd: 265_000_000,
    onTracker: true,
  },
  {
    slug: 'c',
    place: 'louisiana',
    category: 'contracts_spending',
    heat: 40,
    amountUsd: 265_000_000,
  },
  { slug: 'd', place: 'louisiana', category: 'utilities', heat: 45 },
  // The same figure in another place is a different figure.
  {
    slug: 'e',
    place: 'lafayette-parish',
    category: 'utilities',
    heat: 65,
    amountUsd: 265_000_000,
  },
  {
    slug: 'f',
    place: 'lafayette-parish',
    category: 'coastal_infra',
    heat: 71,
    amountUsd: -2_000_000,
    onTracker: true,
  },
  // Flagged receipts are never public.
  {
    slug: 'g',
    place: 'louisiana',
    category: 'utilities',
    heat: 99,
    amountUsd: 9_000_000,
    reviewState: 'flagged',
  },
]

async function setup() {
  const t = convexTest(schema, modules)
  const trackerId = await t.run(async (ctx) => {
    const tracker: Id<'trackers'> = await ctx.db.insert('trackers', {
      slug: 'bills',
      title: 'Bills',
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      summaryPlainEnglish: 'Summary.',
      totalDollarsLabel: 'No running total yet',
      statusLabel: 'Watching',
      featuredRank: 0,
      updatedAt: 0,
    })
    const sourceIds = []
    for (const slug of ['lpsc', 'lafayette']) {
      sourceIds.push(
        await ctx.db.insert('sources', {
          slug,
          name: slug,
          jurisdictionSlug: 'louisiana',
          category: 'utility',
          rootUrl: 'https://example.gov',
          allowedHosts: ['example.gov'],
          adapterType: 'html',
          cadenceHours: 48,
          status: 'active',
        }),
      )
    }
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId: sourceIds[0],
      url: 'https://example.gov/a.pdf',
      title: 'A',
      contentHash: 'h',
      extractedText: 'text',
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    for (const row of ROWS) {
      await ctx.db.insert('receipts', {
        slug: row.slug,
        sourceId: sourceIds[row.place === 'louisiana' ? 0 : 1],
        documentId,
        jurisdictionSlug: row.place,
        category: row.category,
        headline: `Headline ${row.slug}`,
        tldrBullets: ['One.'],
        moneyImpact: {
          summary: 'Money.',
          ...(row.amountUsd === undefined ? {} : { amountUsd: row.amountUsd }),
        },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: row.heat,
        heatSignals: ['infrastructure_project'],
        heatReason: 'r',
        heatModelScore: row.heat,
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Not stated',
            url: 'https://example.gov/a.pdf',
          },
        ],
        trackerIds: row.onTracker ? [tracker] : [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed',
        reviewState: row.reviewState ?? 'verified',
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt: 1,
        searchText: row.slug,
      })
    }
    return tracker
  })
  return { t, trackerId }
}

describe('receipts overview', () => {
  test('counts a repeated dollar figure once per place and once per tracker', async () => {
    const { t, trackerId } = await setup()
    const overview = await t.query(api.receipts.public.overview, {})
    const cell = (place: JurisdictionSlug, category: ReceiptCategory) =>
      overview.cells.find(
        (entry) =>
          entry.jurisdictionSlug === place && entry.category === category,
      )

    expect(cell('louisiana', 'utilities')).toMatchObject({
      receipts: 3,
      dollars: 265_000_000,
    })
    // The figure already landed on the hotter utilities receipt.
    expect(cell('louisiana', 'contracts_spending')).toMatchObject({
      receipts: 1,
      dollars: 0,
    })
    expect(cell('lafayette-parish', 'utilities')?.dollars).toBe(265_000_000)
    // A cut still counts as dollars tracked.
    expect(cell('lafayette-parish', 'coastal_infra')?.dollars).toBe(2_000_000)

    const receipts = overview.cells.reduce((sum, c) => sum + c.receipts, 0)
    expect(receipts).toBe(6)
    expect(overview.sources).toBe(2)
    expect(overview.capped).toBe(false)
    expect(overview.trackers).toEqual([
      { trackerId, receipts: 3, dollars: 267_000_000 },
    ])
  })
})

describe('home feed', () => {
  test('shows every verified receipt by default, hottest first', async () => {
    const { t } = await setup()
    const all = await t.query(api.receipts.public.feed, {
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(all.page.map((receipt) => receipt.slug)).toEqual([
      'a',
      'b',
      'f',
      'e',
      'd',
      'c',
    ])
    // An explicit minHeat still hides routine filings.
    const hot = await t.query(api.receipts.public.feed, {
      minHeat: 50,
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(hot.page.map((receipt) => receipt.slug)).toEqual([
      'a',
      'b',
      'f',
      'e',
    ])
  })

  test('narrows to a category, with and without a place', async () => {
    const { t } = await setup()
    const page = (args: {
      category: ReceiptCategory
      jurisdictionSlug?: JurisdictionSlug
    }) =>
      t.query(api.receipts.public.feed, {
        ...args,
        minHeat: 1,
        paginationOpts: { numItems: 20, cursor: null },
      })

    const utilities = await page({ category: 'utilities' })
    expect(utilities.page.map((receipt) => receipt.slug)).toEqual([
      'a',
      'b',
      'e',
      'd',
    ])
    const lafayette = await page({
      category: 'utilities',
      jurisdictionSlug: 'lafayette-parish',
    })
    expect(lafayette.page.map((receipt) => receipt.slug)).toEqual(['e'])
  })

  test('a parish with no source yet has an empty feed, not an error', async () => {
    const { t } = await setup()
    const winn = await t.query(api.receipts.public.feed, {
      jurisdictionSlug: 'winn-parish',
      paginationOpts: { numItems: 20, cursor: null },
    })
    expect(winn.page).toEqual([])
    expect(winn.isDone).toBe(true)
  })
})
