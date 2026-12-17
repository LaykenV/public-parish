import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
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
  test('keeps place figures but exposes only receipt counts for trackers', async () => {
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
    expect(overview.trackers).toEqual([{ trackerId, receipts: 3 }])
  })

  test('rebuildOverview paginates across bounded pages with exact figure dedup and persists the rollup', async () => {
    const { t, trackerId } = await setup()
    // Page size 2 forces 3 bounded pages across the 6 verified receipts, splitting
    // the repeated $265M across separate pages while preserving hottest-first dedup.
    const rebuilt = await t.action(internal.receipts.public.rebuildOverview, {
      pageSize: 2,
    })
    expect(rebuilt).toEqual({ receipts: 6, pages: 3, capped: false })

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
    expect(cell('louisiana', 'contracts_spending')).toMatchObject({
      receipts: 1,
      dollars: 0,
    })
    expect(cell('lafayette-parish', 'utilities')?.dollars).toBe(265_000_000)
    expect(cell('lafayette-parish', 'coastal_infra')?.dollars).toBe(2_000_000)
    expect(overview.sources).toBe(2)
    expect(overview.capped).toBe(false)
    expect(overview.trackers).toEqual([{ trackerId, receipts: 3 }])
  })

  test('an older stored snapshot cannot leak a mixed tracker sum', async () => {
    const { t, trackerId } = await setup()
    await t.run((ctx) =>
      ctx.db.insert('overviewRollups', {
        key: 'home',
        updatedAt: 0,
        cells: [],
        places: [],
        sources: 2,
        capped: false,
        trackers: [{ trackerId, receipts: 3, dollars: 267_000_000 }],
      }),
    )
    expect((await t.query(api.receipts.public.overview, {})).trackers).toEqual([
      { trackerId, receipts: 3 },
    ])
  })

  test('a late rebuild cannot overwrite newer totals, and an idle cron does no work', async () => {
    const { t } = await setup()
    const generation = await t.mutation(
      internal.receipts.store.claimOverviewRebuild,
      {},
    )
    await t.action(internal.receipts.public.rebuildOverview, {})
    const snapshot = {
      cells: [],
      places: [],
      trackers: [],
      sources: 0,
      capped: false,
    }
    expect(
      await t.mutation(internal.receipts.store.saveOverviewRollup, {
        generation,
        snapshot,
      }),
    ).toBe(false)
    expect((await t.query(api.receipts.public.overview, {})).sources).toBe(2)
    await t.mutation(internal.receipts.store.ensureOverview, {})
    const state = await t.run((ctx) =>
      ctx.db.query('overviewRebuildState').unique(),
    )
    expect(state).toMatchObject({ scheduledFor: 0, dirty: false })
  })

  test('the cron initializes totals and tracker changes queue one follow-up during a rebuild', async () => {
    vi.useFakeTimers()
    try {
      const { t, trackerId } = await setup()
      await t.mutation(internal.receipts.store.ensureOverview, {})
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      const state = () =>
        t.run((ctx) => ctx.db.query('overviewRebuildState').unique())
      expect(await state()).toMatchObject({ generation: 1, dirty: false })
      const { cells, places, sources, trackers, capped } = (await t.run((ctx) =>
        ctx.db.query('overviewRollups').unique(),
      ))!
      const snapshot = { cells, places, sources, trackers, capped }
      const generation = await t.mutation(
        internal.receipts.store.claimOverviewRebuild,
        {},
      )
      for (const slug of ['a', 'b']) {
        const row = await t.run((ctx) =>
          ctx.db
            .query('receipts')
            .withIndex('by_slug', (q) => q.eq('slug', slug))
            .unique(),
        )
        await t.mutation(internal.receipts.store.setReceiptTrackers, {
          receiptId: row!._id,
          trackerIds: [],
        })
      }
      await t.mutation(internal.receipts.store.saveOverviewRollup, {
        generation,
        snapshot,
      })
      expect(await state()).toMatchObject({ dirty: true })
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      expect(await state()).toMatchObject({ generation: 3, dirty: false })
      const result = await t.query(api.receipts.public.overview, {})
      expect(result.trackers).toEqual([{ trackerId, receipts: 1 }])
    } finally {
      vi.useRealTimers()
    }
  })

  test('stored rollup handles >500 verified receipts uncapped with exact dedup and parish availability', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const stateSource = await ctx.db.insert('sources', {
        slug: 'lpsc',
        name: 'LPSC',
        jurisdictionSlug: 'louisiana',
        category: 'utility',
        rootUrl: 'https://lpsc.louisiana.gov',
        allowedHosts: ['lpsc.louisiana.gov'],
        adapterType: 'html',
        cadenceHours: 24,
        status: 'active',
      })
      const parishSource = await ctx.db.insert('sources', {
        slug: 'vermilion-parish',
        name: 'Vermilion Parish Police Jury',
        jurisdictionSlug: 'vermilion-parish',
        category: 'parish',
        rootUrl: 'https://www.vppj.org',
        allowedHosts: ['www.vppj.org'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: stateSource,
        url: 'https://lpsc.louisiana.gov/a.pdf',
        title: 'A',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      // Insert 503 hotter statewide receipts (sharing $1,000,000 across receipts)
      // plus 2 low-heat Vermilion Parish receipts that fall below the top 500.
      for (let i = 0; i < 503; i += 1) {
        await ctx.db.insert('receipts', {
          slug: `state-${i}`,
          sourceId: stateSource,
          documentId: docId,
          jurisdictionSlug: 'louisiana',
          category: i === 0 ? 'utilities' : 'contracts_spending',
          headline: `State ${i}`,
          tldrBullets: ['One.'],
          moneyImpact: {
            summary: 'Money.',
            ...(i < 3 ? { amountUsd: 1_000_000 } : {}),
          },
          status: 'approved',
          nextDeadline: {},
          citizenHeatScore: i === 0 ? 90 : 50,
          heatSignals: ['infrastructure_project'],
          heatReason: 'r',
          heatModelScore: i === 0 ? 90 : 50,
          citations: [
            {
              quote: 'q',
              pageOrSection: 'Page 1',
              url: 'https://lpsc.louisiana.gov/a.pdf',
            },
          ],
          trackerIds: [],
          videoBrief: { hook: 'Hook', beats: [] },
          filmedStatus: 'unfilmed',
          reviewState: 'verified',
          extractionModel: 'google/gemini-4-hydrogen',
          promptVersions: { extraction: 'x', review: 'y' },
          publishedAt: 100 + i,
          searchText: `state ${i}`,
        })
      }
      for (let i = 0; i < 2; i += 1) {
        await ctx.db.insert('receipts', {
          slug: `vermilion-${i}`,
          sourceId: parishSource,
          documentId: docId,
          jurisdictionSlug: 'vermilion-parish',
          category: 'coastal_infra',
          headline: `Vermilion ${i}`,
          tldrBullets: ['One.'],
          moneyImpact: { summary: 'Drainage.', amountUsd: 500_000 },
          status: 'approved',
          nextDeadline: {},
          citizenHeatScore: 10,
          heatSignals: ['routine'],
          heatReason: 'r',
          heatModelScore: 10,
          citations: [
            {
              quote: 'q',
              pageOrSection: 'Page 1',
              url: 'https://lpsc.louisiana.gov/a.pdf',
            },
          ],
          trackerIds: [],
          videoBrief: { hook: 'Hook', beats: [] },
          filmedStatus: 'unfilmed',
          reviewState: 'verified',
          extractionModel: 'google/gemini-4-hydrogen',
          promptVersions: { extraction: 'x', review: 'y' },
          publishedAt: 1 + i,
          searchText: `vermilion ${i}`,
        })
      }
    })

    // Before rebuild: fallback scan caps at 500 but still exposes vermilion-parish.
    const before = await t.query(api.receipts.public.overview, {})
    expect(before.capped).toBe(true)
    expect(
      before.places.some((p) => p.jurisdictionSlug === 'vermilion-parish'),
    ).toBe(true)

    // After paginated rebuild (3 bounded pages of 200): uncapped and exact.
    const rebuilt = await t.action(internal.receipts.public.rebuildOverview, {})
    expect(rebuilt).toEqual({ receipts: 505, pages: 3, capped: false })

    const after = await t.query(api.receipts.public.overview, {})
    expect(after.capped).toBe(false)
    expect(after.cells.reduce((s, c) => s + c.receipts, 0)).toBe(505)
    expect(after.sources).toBe(2)
    expect(
      after.cells.find(
        (c) => c.jurisdictionSlug === 'louisiana' && c.category === 'utilities',
      ),
    ).toMatchObject({ receipts: 1, dollars: 1_000_000 })
    expect(
      after.cells.find(
        (c) =>
          c.jurisdictionSlug === 'louisiana' &&
          c.category === 'contracts_spending',
      ),
    ).toMatchObject({ receipts: 502, dollars: 0 })
    expect(
      after.cells.find(
        (c) =>
          c.jurisdictionSlug === 'vermilion-parish' &&
          c.category === 'coastal_infra',
      ),
    ).toMatchObject({ receipts: 2, dollars: 500_000 })
  })

  test('rebuildOverview safety valve preserves parish availability when maxPages stops early', async () => {
    const { t } = await setup()
    // 6 verified receipts; reading 1 page of 2 stops early (capped=true), but
    // findMissingOverviewParishes still exposes lafayette-parish.
    const rebuilt = await t.action(internal.receipts.public.rebuildOverview, {
      pageSize: 2,
      maxPages: 1,
    })
    expect(rebuilt).toEqual({ receipts: 2, pages: 1, capped: true })
    const overview = await t.query(api.receipts.public.overview, {})
    expect(overview.capped).toBe(true)
    expect(
      overview.places.some((p) => p.jurisdictionSlug === 'lafayette-parish'),
    ).toBe(true)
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

describe('receipt card queries', () => {
  const pub = api.receipts.public
  const slugs = (rows: Array<{ slug: string }>) => rows.map((r) => r.slug)
  const pageOpts = (numItems: number, cursor: string | null = null) => ({
    paginationOpts: { numItems, cursor },
  })

  test('feedCards returns exact card shape, paginates, filters, and skips source reads', async () => {
    const { t } = await setup()
    const aId = await t.run(async (ctx) => {
      const a = (await ctx.db
        .query('receipts')
        .withIndex('by_slug', (q) => q.eq('slug', 'a'))
        .unique())!
      await ctx.db.patch(a._id, {
        plainEnglishSummary: 'Entergy credits.',
        whoIsAffected: 'Ratepayers.',
        nextDeadline: { date: '2026-10-15', action: 'LPSC hearing' },
      })
      return a._id
    })

    const p1 = await t.query(pub.feedCards, pageOpts(2))
    expect(p1.isDone).toBe(false)
    expect(p1.page[0]).toStrictEqual({
      _id: aId,
      slug: 'a',
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      headline: 'Headline a',
      moneyImpact: { amountUsd: 265_000_000 },
      status: 'approved',
      nextDeadline: { date: '2026-10-15' },
      citizenHeatScore: 88,
      publishedAt: 1,
    })
    expect(p1.page[1]).toMatchObject({ slug: 'b', nextDeadline: {} })

    const p2 = await t.query(pub.feedCards, pageOpts(2, p1.continueCursor))
    expect(slugs(p2.page)).toEqual(['f', 'e'])

    const filtered = await t.query(pub.feedCards, {
      category: 'utilities',
      jurisdictionSlug: 'lafayette-parish',
      ...pageOpts(10),
    })
    expect(slugs(filtered.page)).toEqual(['e'])

    const full = await t.query(pub.feed, pageOpts(1))
    expect(full.page[0]).toMatchObject({
      slug: 'a',
      sourceName: 'lpsc',
      plainEnglishSummary: 'Entergy credits.',
      moneyImpact: { amountUsd: 265_000_000, summary: 'Money.' },
      nextDeadline: { date: '2026-10-15', action: 'LPSC hearing' },
      citations: [{ quote: 'q', url: 'https://example.gov/a.pdf' }],
    })

    const reads = (fn: typeof pub.feed | typeof pub.feedCards) =>
      t.query(async (ctx) => {
        await ctx.runQuery(fn, pageOpts(20))
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used
      })
    expect((await reads(pub.feed)) - (await reads(pub.feedCards))).toBe(2)
  })

  test('trackerCards orders descending, limits, hides missing/non-public rows, and skips source reads', async () => {
    const { t, trackerId } = await setup()
    await t.run(async (ctx) => {
      const ids = new Map(
        (await ctx.db.query('receipts').collect()).map((r) => [r.slug, r._id]),
      )
      for (const [slug, patch, publishedAt] of [
        ['a', { publishedAt: 300 }, 300],
        ['c', { reviewState: 'pending' as const, publishedAt: 250 }, 250],
        ['f', { publishedAt: 200 }, 200],
        ['g', { publishedAt: 180 }, 180],
        ['d', { publishedAt: undefined }, 170],
        ['e', null, 150],
        ['b', { publishedAt: 100 }, 100],
      ] as const) {
        const receiptId = ids.get(slug)!
        if (patch) await ctx.db.patch(receiptId, patch)
        else await ctx.db.delete(receiptId)
        await ctx.db.insert('trackerReceipts', {
          trackerId,
          receiptId,
          publishedAt,
        })
      }
    })

    const bills = { trackerSlug: 'bills' }
    const cards = await t.query(pub.trackerCards, bills)
    expect(slugs(cards)).toEqual(['a', 'f', 'b'])
    const limited = await t.query(pub.trackerCards, { ...bills, limit: 3 })
    expect(slugs(limited)).toEqual(['a', 'f'])
    const missing = await t.query(pub.trackerCards, { trackerSlug: 'missing' })
    expect(missing).toEqual([])
    const feed = await t.query(pub.feedCards, pageOpts(20))
    expect(slugs(feed.page)).toEqual(['a', 'b', 'f'])

    const reads = (fn: typeof pub.byTracker | typeof pub.trackerCards) =>
      t.query(async (ctx) => {
        await ctx.runQuery(fn, bills)
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used
      })
    expect((await reads(pub.byTracker)) - (await reads(pub.trackerCards))).toBe(
      2,
    )
  })

  test('rankedFeed deduplicates stories, filters multi-topic, and keeps pages prefix-stable', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const insertSource = (slug: string, place: JurisdictionSlug) =>
        ctx.db.insert('sources', {
          slug,
          name: slug,
          jurisdictionSlug: place,
          category: place === 'louisiana' ? 'utility' : 'parish',
          rootUrl: 'https://example.gov',
          allowedHosts: ['example.gov'],
          adapterType: 'html',
          cadenceHours: 48,
          status: 'active',
        })
      const rapids = await insertSource('rapides-parish', 'rapides-parish')
      const lpsc = await insertSource('lpsc', 'louisiana')
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: rapids,
        url: 'https://example.gov/doc.pdf',
        title: 'Doc',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })

      const base = {
        documentId: docId,
        tldrBullets: ['One.'],
        heatSignals: ['infrastructure_project'] as const,
        heatReason: 'r',
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://example.gov/doc.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        reviewState: 'verified' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
      }

      await ctx.db.insert('receipts', {
        ...base,
        heatSignals: ['infrastructure_project'],
        slug: 'sunkhills-agenda',
        sourceId: rapids,
        jurisdictionSlug: 'rapides-parish',
        category: 'coastal_infra',
        headline:
          '$730,225 Sunkhill and Lena-Flatwoods road contract on October 12 Rapides agenda',
        status: 'upcoming_vote',
        nextDeadline: { date: '2026-10-12' },
        moneyImpact: { amountUsd: 730_225, summary: '$730,225 base bid.' },
        citizenHeatScore: 68,
        heatModelScore: 68,
        publishedAt: 100,
        searchText: 'sunkhills agenda',
      })
      await ctx.db.insert('receipts', {
        ...base,
        heatSignals: ['infrastructure_project'],
        slug: 'sunkhills-approved',
        sourceId: rapids,
        jurisdictionSlug: 'rapides-parish',
        category: 'coastal_infra',
        headline:
          '$730,225 contract awarded for Sunkhills and Lena-Flatwoods roads',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { amountUsd: 730_225, summary: '$730,225 base bid.' },
        citizenHeatScore: 68,
        heatModelScore: 68,
        publishedAt: 200,
        searchText: 'sunkhills approved',
      })
      await ctx.db.insert('receipts', {
        ...base,
        heatSignals: ['utility_rate_hike'],
        slug: 'swepco-rate',
        sourceId: lpsc,
        jurisdictionSlug: 'louisiana',
        category: 'utilities',
        headline:
          'Louisiana utility regulators approve interim rate increase for SWEPCO',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { summary: 'Interim rate increase.' },
        citizenHeatScore: 86,
        heatModelScore: 86,
        publishedAt: 300,
        searchText: 'swepco rate',
      })
      await ctx.db.insert('receipts', {
        ...base,
        heatSignals: ['tax_or_millage_increase'],
        slug: 'parcel-fee',
        sourceId: lpsc,
        jurisdictionSlug: 'louisiana',
        category: 'taxes_fees',
        headline: 'State board approves $150 parcel fee in District 4',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { amountUsd: 150, summary: '$150 fee.' },
        citizenHeatScore: 70,
        heatModelScore: 70,
        publishedAt: 400,
        searchText: 'parcel fee',
      })
    })

    const rapidsOnly = await t.query(pub.rankedFeed, {
      jurisdictionSlug: 'rapides-parish',
      today: '2026-12-16',
      offset: 0,
      limit: 6,
    })
    expect(slugs(rapidsOnly.items)).toEqual(['sunkhills-approved'])
    expect(rapidsOnly.hasMore).toBe(false)
    expect(rapidsOnly.tailCursors).toEqual([])

    const page1 = await t.query(pub.rankedFeed, {
      today: '2026-12-16',
      offset: 0,
      limit: 2,
    })
    const page2 = await t.query(pub.rankedFeed, {
      today: '2026-12-16',
      offset: page1.nextOffset,
      limit: 2,
    })
    expect(page1.hasMore).toBe(true)
    expect(page1.nextOffset).toBe(2)
    expect(page2.hasMore).toBe(false)
    expect([...slugs(page1.items), ...slugs(page2.items)]).toHaveLength(3)

    const multiTopic = await t.query(pub.rankedFeed, {
      categories: ['utilities', 'taxes_fees'],
      today: '2026-12-16',
      offset: 0,
      limit: 6,
    })
    expect(slugs(multiTopic.items)).toEqual(['swepco-rate', 'parcel-fee'])
  })

  test('rankedFeed continues past 240 rows via tailCursors, handles uneven topics, and surfaces distinct rows under heavy duplicates', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const lpsc = await ctx.db.insert('sources', {
        slug: 'lpsc',
        name: 'LPSC',
        jurisdictionSlug: 'louisiana',
        category: 'utility',
        rootUrl: 'https://example.gov',
        allowedHosts: ['example.gov'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const rapides = await ctx.db.insert('sources', {
        slug: 'rapides-parish',
        name: 'Rapides',
        jurisdictionSlug: 'rapides-parish',
        category: 'parish',
        rootUrl: 'https://example.gov',
        allowedHosts: ['example.gov'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: lpsc,
        url: 'https://example.gov/doc.pdf',
        title: 'Doc',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      const base = {
        documentId: docId,
        tldrBullets: ['One.'],
        heatSignals: ['utility_rate_hike'] as Array<'utility_rate_hike'>,
        heatReason: 'r',
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://example.gov/doc.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        reviewState: 'verified' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
      }

      // 255 unique utility receipts + 1 taxes_fees receipt + 1 audit_waste receipt
      for (let i = 0; i < 255; i += 1) {
        await ctx.db.insert('receipts', {
          ...base,
          slug: `util-${i}`,
          sourceId: lpsc,
          jurisdictionSlug: 'louisiana',
          category: 'utilities',
          headline: `Docket ${1000 + i} approves Town${i} substation upgrade`,
          status: 'approved',
          nextDeadline: {},
          moneyImpact: { amountUsd: 10_000 + i * 5_000, summary: 'Money.' },
          citizenHeatScore: 50 + (i % 40),
          heatModelScore: 50 + (i % 40),
          publishedAt: 1000 + i,
          searchText: `util ${i}`,
        })
      }
      await ctx.db.insert('receipts', {
        ...base,
        slug: 'tax-only',
        sourceId: rapides,
        jurisdictionSlug: 'rapides-parish',
        category: 'taxes_fees',
        headline: 'Rapides adopts unique District 9 library millage',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { summary: 'Millage.' },
        citizenHeatScore: 60,
        heatModelScore: 60,
        publishedAt: 2000,
        searchText: 'tax only',
      })
      await ctx.db.insert('receipts', {
        ...base,
        slug: 'audit-only',
        sourceId: rapides,
        jurisdictionSlug: 'rapides-parish',
        category: 'audit_waste',
        headline: 'State audit flags unique Harbor Authority card spending',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { summary: 'Audit.' },
        citizenHeatScore: 55,
        heatModelScore: 55,
        publishedAt: 2001,
        searchText: 'audit only',
      })
    })

    // 1) Uneven 3-topic query redistributes budget to hit the full 240 head
    //    scan and returns tailCursors to reach all 257 receipts without stopping.
    const seen = new Set<string>()
    let offset: number | undefined = 0
    let tailCursors: Array<{
      category?: ReceiptCategory
      maxHeat: number
      beforeCreationTime: number
      boundaryIds: Array<Id<'receipts'>>
    }> = []
    while (offset !== undefined) {
      const currentOffset: number = offset
      const page = await t.query(pub.rankedFeed, {
        categories: ['utilities', 'taxes_fees', 'audit_waste'],
        today: '2026-12-16',
        offset: currentOffset,
        limit: 60,
      })
      for (const item of page.items) seen.add(item.slug)
      offset = page.nextOffset
      tailCursors = page.tailCursors
    }
    expect(seen.size).toBe(240)
    expect(tailCursors.length).toBeGreaterThan(0)

    while (tailCursors.length > 0) {
      const currentCursors = tailCursors
      const tail = await t.query(pub.rankedFeedTail, {
        cursors: currentCursors,
        today: '2026-12-16',
        numItems: 12,
      })
      for (const item of tail.items) seen.add(item.slug)
      tailCursors = tail.nextCursors
    }
    expect(seen.size).toBe(257)
    expect(seen.has('tax-only')).toBe(true)
    expect(seen.has('audit-only')).toBe(true)

    // 2) Duplicate-heavy window: 245 duplicates at heat 90 plus 2 distinct low-heat
    //    parish receipts still surface the distinct receipts on page 1.
    const dupTest = convexTest(schema, modules)
    await dupTest.run(async (ctx) => {
      const lpsc = await ctx.db.insert('sources', {
        slug: 'lpsc',
        name: 'LPSC',
        jurisdictionSlug: 'louisiana',
        category: 'utility',
        rootUrl: 'https://example.gov',
        allowedHosts: ['example.gov'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const rapides = await ctx.db.insert('sources', {
        slug: 'rapides-parish',
        name: 'Rapides',
        jurisdictionSlug: 'rapides-parish',
        category: 'parish',
        rootUrl: 'https://example.gov',
        allowedHosts: ['example.gov'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: lpsc,
        url: 'https://example.gov/dup.pdf',
        title: 'Dup',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      const base = {
        documentId: docId,
        tldrBullets: ['One.'],
        heatSignals: ['utility_rate_hike'] as Array<'utility_rate_hike'>,
        heatReason: 'r',
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://example.gov/dup.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        reviewState: 'verified' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
      }
      for (let i = 0; i < 245; i += 1) {
        await ctx.db.insert('receipts', {
          ...base,
          slug: `dup-${i}`,
          sourceId: lpsc,
          jurisdictionSlug: 'louisiana',
          category: 'utilities',
          headline:
            'SpaceX announces $100 billion Vermilion Parish launch site',
          status: 'ongoing',
          nextDeadline: {},
          moneyImpact: { amountUsd: 100_000_000_000, summary: '$100B.' },
          citizenHeatScore: 90,
          heatModelScore: 90,
          publishedAt: 1000 + i,
          searchText: 'spacex',
        })
      }
      await ctx.db.insert('receipts', {
        ...base,
        slug: 'distinct-rapides-1',
        sourceId: rapides,
        jurisdictionSlug: 'rapides-parish',
        category: 'coastal_infra',
        headline: 'Rapides awards $730,225 Sunkhills Road repair contract',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { amountUsd: 730_225, summary: '$730,225.' },
        citizenHeatScore: 40,
        heatModelScore: 40,
        publishedAt: 2000,
        searchText: 'sunkhills',
      })
      await ctx.db.insert('receipts', {
        ...base,
        slug: 'distinct-rapides-2',
        sourceId: rapides,
        jurisdictionSlug: 'rapides-parish',
        category: 'contracts_spending',
        headline: 'Rapides buys $479,979 in Public Works dump trucks',
        status: 'approved',
        nextDeadline: {},
        moneyImpact: { amountUsd: 479_979, summary: '$479,979.' },
        citizenHeatScore: 35,
        heatModelScore: 35,
        publishedAt: 2001,
        searchText: 'dump trucks',
      })
    })

    const dupPage = await dupTest.query(pub.rankedFeed, {
      today: '2026-12-16',
      offset: 0,
      limit: 6,
    })
    expect(slugs(dupPage.items)).toContain('distinct-rapides-1')
    expect(slugs(dupPage.items)).toContain('distinct-rapides-2')
    expect(dupPage.items).toHaveLength(3)
    expect(dupPage.hasMore).toBe(false)

    // 3) 8-topic tail rotation: all 8 categories receive turns instead of
    //    starving categories 7 and 8 when numItems = 6.
    const eightTest = convexTest(schema, modules)
    const allCats: Array<ReceiptCategory> = [
      'utilities',
      'tax_breaks',
      'taxes_fees',
      'contracts_spending',
      'audit_waste',
      'industry_land',
      'coastal_infra',
      'other',
    ]
    await eightTest.run(async (ctx) => {
      const lpsc = await ctx.db.insert('sources', {
        slug: 'lpsc',
        name: 'LPSC',
        jurisdictionSlug: 'louisiana',
        category: 'utility',
        rootUrl: 'https://example.gov',
        allowedHosts: ['example.gov'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: lpsc,
        url: 'https://example.gov/eight.pdf',
        title: 'Eight',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      const base = {
        documentId: docId,
        tldrBullets: ['One.'],
        heatSignals: ['utility_rate_hike'] as Array<'utility_rate_hike'>,
        heatReason: 'r',
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://example.gov/eight.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        reviewState: 'verified' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
      }
      for (const [ci, cat] of allCats.entries()) {
        for (let i = 0; i < 34; i += 1) {
          await ctx.db.insert('receipts', {
            ...base,
            slug: `c${ci}-${i}`,
            sourceId: lpsc,
            jurisdictionSlug: 'louisiana',
            category: cat,
            headline: `Matter ${ci}-${i} for Agency${ci}Project${i}`,
            status: 'approved',
            nextDeadline: {},
            moneyImpact: {
              amountUsd: 50_000 + ci * 100_000 + i * 2_000,
              summary: 'M.',
            },
            citizenHeatScore: 50 + (i % 30),
            heatModelScore: 50 + (i % 30),
            publishedAt: 1000 + ci * 100 + i,
            searchText: `c${ci} ${i}`,
          })
        }
      }
    })

    const eightHead = await eightTest.query(pub.rankedFeed, {
      categories: allCats,
      today: '2026-12-16',
      offset: 0,
      limit: 6,
    })
    const tailCats = new Set<ReceiptCategory>()
    let cursors = eightHead.tailCursors
    for (let pageIdx = 0; pageIdx < 2 && cursors.length > 0; pageIdx += 1) {
      const tail = await eightTest.query(pub.rankedFeedTail, {
        cursors,
        today: '2026-12-16',
        numItems: 6,
      })
      for (const item of tail.items) tailCats.add(item.category)
      cursors = tail.nextCursors
    }
    // Across just 2 tail pages (12 items), all 8 categories must appear!
    expect(tailCats.size).toBe(8)
  })
})
