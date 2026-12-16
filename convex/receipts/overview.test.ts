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
    expect(overview.trackers).toEqual([
      { trackerId, receipts: 3, dollars: 267_000_000 },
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
      const snapshot = await t.query(api.receipts.public.overview, {})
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
      expect(result.trackers).toEqual([
        { trackerId, receipts: 1, dollars: 2_000_000 },
      ])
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

const EXPECTED_CARD_KEYS = [
  '_id',
  'category',
  'citizenHeatScore',
  'headline',
  'jurisdictionSlug',
  'moneyImpact',
  'nextDeadline',
  'publishedAt',
  'slug',
  'status',
]

function projectCard(receipt: {
  _id: Id<'receipts'>
  slug: string
  jurisdictionSlug: JurisdictionSlug
  category: ReceiptCategory
  headline: string
  moneyImpact: { amountUsd?: number }
  status: string
  nextDeadline: { date?: string }
  citizenHeatScore: number
  publishedAt: number
}) {
  return {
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
  }
}

describe('receipt card queries', () => {
  test('feedCards returns only card fields and matches feed filtering, ordering, and pagination', async () => {
    const { t } = await setup()
    await t.run(async (ctx) => {
      const first = await ctx.db
        .query('receipts')
        .withIndex('by_slug', (q) => q.eq('slug', 'a'))
        .unique()
      await ctx.db.patch(first!._id, {
        plainEnglishSummary: 'Entergy customers receive credits.',
        whoIsAffected: 'Entergy Louisiana ratepayers.',
        nextDeadline: { date: '2026-10-15', action: 'LPSC hearing' },
      })
    })

    const full = await t.query(api.receipts.public.feed, {
      paginationOpts: { numItems: 20, cursor: null },
    })
    const cards = await t.query(api.receipts.public.feedCards, {
      paginationOpts: { numItems: 20, cursor: null },
    })

    expect(cards.page).toEqual(full.page.map(projectCard))
    for (const card of cards.page) {
      expect(Object.keys(card).sort()).toEqual(EXPECTED_CARD_KEYS)
      expect(Object.keys(card.moneyImpact)).toEqual(
        card.moneyImpact.amountUsd === undefined ? [] : ['amountUsd'],
      )
      expect(Object.keys(card.nextDeadline)).toEqual(
        card.nextDeadline.date === undefined ? [] : ['date'],
      )
    }
    // Full feed preserves sourceName, evidence, and detail fields.
    expect(full.page[0]).toMatchObject({
      slug: 'a',
      sourceName: 'lpsc',
      plainEnglishSummary: 'Entergy customers receive credits.',
      whoIsAffected: 'Entergy Louisiana ratepayers.',
      moneyImpact: { amountUsd: 265_000_000, summary: 'Money.' },
      nextDeadline: { date: '2026-10-15', action: 'LPSC hearing' },
    })
    expect(full.page[0].citations).toHaveLength(1)

    // Pagination yields the exact same ordered sequence as feed.
    const pagedSlugs: Array<string> = []
    let cursor: string | null = null
    for (let i = 0; i < 10; i += 1) {
      const next: {
        page: Array<{ slug: string }>
        isDone: boolean
        continueCursor: string
      } = await t.query(api.receipts.public.feedCards, {
        paginationOpts: { numItems: 2, cursor },
      })
      pagedSlugs.push(...next.page.map((r) => r.slug))
      if (next.isDone) break
      cursor = next.continueCursor
    }
    expect(pagedSlugs).toEqual(full.page.map((r) => r.slug))

    // Filtering matches feed for minHeat, place, category, both, and empty parish.
    const filterCases = [
      { minHeat: 50 },
      { category: 'utilities' as const },
      { jurisdictionSlug: 'lafayette-parish' as const },
      {
        category: 'utilities' as const,
        jurisdictionSlug: 'lafayette-parish' as const,
      },
      { jurisdictionSlug: 'winn-parish' as const },
    ]
    for (const filter of filterCases) {
      const [expected, actual] = await Promise.all([
        t.query(api.receipts.public.feed, {
          ...filter,
          paginationOpts: { numItems: 20, cursor: null },
        }),
        t.query(api.receipts.public.feedCards, {
          ...filter,
          paginationOpts: { numItems: 20, cursor: null },
        }),
      ])
      expect(actual.page).toEqual(expected.page.map(projectCard))
      expect(actual.isDone).toBe(expected.isDone)
    }
  })

  test('trackerCards preserves descending order, respects limit, and skips missing or non-public links', async () => {
    const { t, trackerId } = await setup()
    await t.run(async (ctx) => {
      const bySlug = async (slug: string) =>
        (await ctx.db
          .query('receipts')
          .withIndex('by_slug', (q) => q.eq('slug', slug))
          .unique())!
      const [a, b, f, g] = await Promise.all([
        bySlug('a'),
        bySlug('b'),
        bySlug('f'),
        bySlug('g'),
      ])
      await ctx.db.patch(a._id, { publishedAt: 300 })
      await ctx.db.patch(f._id, { publishedAt: 200 })
      await ctx.db.patch(b._id, { publishedAt: 100 })
      const { _id: _omitId, _creationTime: _omitTime, ...baseReceipt } = a
      // Create and delete a receipt to produce a dangling link.
      const deletedId = await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'deleted-row',
      })
      await ctx.db.delete(deletedId)
      // Pending and verified-without-publishedAt rows must stay hidden.
      const pendingId = await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'pending-row',
        reviewState: 'pending',
        publishedAt: 250,
      })
      const unpublishedId = await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'unpublished-row',
        reviewState: 'verified',
        publishedAt: undefined,
      })

      for (const [receiptId, publishedAt] of [
        [a._id, 300],
        [pendingId, 250],
        [f._id, 200],
        [g._id, 180],
        [unpublishedId, 170],
        [deletedId, 150],
        [b._id, 100],
      ] as const) {
        await ctx.db.insert('trackerReceipts', {
          trackerId,
          receiptId,
          publishedAt,
        })
      }
    })

    const [fullTracker, cardsTracker] = await Promise.all([
      t.query(api.receipts.public.byTracker, { trackerSlug: 'bills' }),
      t.query(api.receipts.public.trackerCards, { trackerSlug: 'bills' }),
    ])
    expect(cardsTracker.map((c) => c.slug)).toEqual(['a', 'f', 'b'])
    expect(cardsTracker).toEqual(fullTracker.map(projectCard))

    const limited = await t.query(api.receipts.public.trackerCards, {
      trackerSlug: 'bills',
      limit: 3,
    })
    expect(limited.map((c) => c.slug)).toEqual(['a', 'f'])

    expect(
      await t.query(api.receipts.public.trackerCards, {
        trackerSlug: 'does-not-exist',
      }),
    ).toEqual([])

    // Feed cards also exclude flagged, pending, and unpublished receipts.
    const feedSlugs = (
      await t.query(api.receipts.public.feedCards, {
        paginationOpts: { numItems: 20, cursor: null },
      })
    ).page.map((c) => c.slug)
    expect(feedSlugs).not.toContain('g')
    expect(feedSlugs).not.toContain('pending-row')
    expect(feedSlugs).not.toContain('unpublished-row')
  })

  test('card queries skip source and sourceDocument lookups while full endpoints preserve Bossier sourceName', async () => {
    const { t, trackerId } = await setup()
    const { bossierSource, bossierDoc } = await t.run(async (ctx) => {
      const sourceId = await ctx.db.insert('sources', {
        slug: 'bossier-city',
        name: 'Bossier City Council',
        jurisdictionSlug: 'bossier-parish',
        category: 'parish',
        rootUrl: 'https://www.bossiercity.org',
        allowedHosts: ['www.bossiercity.org'],
        adapterType: 'html',
        cadenceHours: 48,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_01012026-1',
        title: 'Administrative Council Minutes',
        contentHash: 'bossier-admin',
        extractedText:
          'PROCEEDINGS OF THE ADMINISTRATIVE COUNCIL OF THE CITY OF BOSSIER CITY',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      const receiptId = await ctx.db.insert('receipts', {
        slug: 'bossier-admin-item',
        sourceId,
        documentId: docId,
        jurisdictionSlug: 'bossier-parish',
        category: 'contracts_spending',
        headline: 'Bossier drainage paving contract',
        tldrBullets: ['Approved paving contract.'],
        moneyImpact: {
          amountUsd: 450_000,
          summary: '$450,000 drainage paving.',
        },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: 75,
        heatSignals: ['contract_over_100k'],
        heatReason: 'Contract over $100k.',
        heatModelScore: 75,
        citations: [
          {
            quote: 'Approved $450,000 drainage paving contract.',
            pageOrSection: 'Page 2',
            url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_01012026-1',
          },
        ],
        trackerIds: [trackerId],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed',
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-hydrogen',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt: 500,
        searchText: 'bossier drainage paving contract',
      })
      await ctx.db.insert('trackerReceipts', {
        trackerId,
        receiptId,
        publishedAt: 500,
      })
      return { bossierSource: sourceId, bossierDoc: docId }
    })

    const [bySlug, fullFeed, cardFeed, fullTracker, cardTracker] =
      await Promise.all([
        t.query(api.receipts.public.bySlug, { slug: 'bossier-admin-item' }),
        t.query(api.receipts.public.feed, {
          jurisdictionSlug: 'bossier-parish',
          paginationOpts: { numItems: 6, cursor: null },
        }),
        t.query(api.receipts.public.feedCards, {
          jurisdictionSlug: 'bossier-parish',
          paginationOpts: { numItems: 6, cursor: null },
        }),
        t.query(api.receipts.public.byTracker, { trackerSlug: 'bills' }),
        t.query(api.receipts.public.trackerCards, { trackerSlug: 'bills' }),
      ])

    expect(bySlug?.sourceName).toBe('Bossier City Administrative Council')
    expect(fullFeed.page[0]?.sourceName).toBe(
      'Bossier City Administrative Council',
    )
    expect(fullTracker[0]?.sourceName).toBe(
      'Bossier City Administrative Council',
    )
    expect(cardFeed.page).toEqual(fullFeed.page.map(projectCard))
    expect(cardTracker).toEqual(fullTracker.map(projectCard))
    expect('sourceName' in cardFeed.page[0]).toBe(false)
    expect('citations' in cardFeed.page[0]).toBe(false)

    // Deleting source and sourceDocument leaves card queries unaffected.
    await t.run(async (ctx) => {
      await ctx.db.delete(bossierDoc)
      await ctx.db.delete(bossierSource)
    })
    expect(
      (
        await t.query(api.receipts.public.feedCards, {
          jurisdictionSlug: 'bossier-parish',
          paginationOpts: { numItems: 6, cursor: null },
        })
      ).page,
    ).toEqual(cardFeed.page)
    expect(
      await t.query(api.receipts.public.trackerCards, {
        trackerSlug: 'bills',
      }),
    ).toEqual(cardTracker)
  })
})
