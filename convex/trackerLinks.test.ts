import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'

import { api, internal } from './_generated/api'
import schema from './schema'
import { modules } from './test.setup'
import { matchTrackers } from './trackerLinks'

describe('tracker matching', () => {
  test('rules match by source, category, and whole words', () => {
    expect(
      matchTrackers({
        sourceSlug: 'lla',
        category: 'other',
        text: 'A routine audit.',
      }),
    ).toEqual(['louisiana-auditor-findings'])
    expect(
      matchTrackers({
        sourceSlug: 'lpsc',
        category: 'industry_land',
        text: 'Power plants for the Hyperion data center.',
      }),
    ).toEqual(['meta-richland-parish-data-center'])
    // Meta without Richland, or "meta" inside another word, is not enough.
    expect(
      matchTrackers({
        sourceSlug: 'jlcb',
        category: 'other',
        text: 'Meta signs a lease.',
      }),
    ).toEqual([])
    expect(
      matchTrackers({
        sourceSlug: 'jlcb',
        category: 'other',
        text: 'Updated metadata in Richland.',
      }),
    ).toEqual([])
    expect(
      matchTrackers({
        sourceSlug: 'lpsc',
        category: 'utilities',
        text: 'Entergy asks for a rate increase.',
      }),
    ).toEqual(['louisiana-utility-bill-hikes'])
  })
})

describe('linking', () => {
  test('a verified receipt lands on its trackers once; a flagged one does not', async () => {
    const t = convexTest(schema, modules)
    expect(await t.mutation(internal.trackerLinks.seed, {})).toEqual({
      created: 6,
      updated: 0,
    })
    await t.mutation(internal.sources.store.seed, {})
    const [verified, flagged] = await t.run(async (ctx) => {
      const source = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lla'))
        .unique())!
      const documentId = await ctx.db.insert('sourceDocuments', {
        sourceId: source._id,
        url: 'https://lla.la.gov/report.pdf',
        title: 'Report',
        contentHash: 'h',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'extracted',
      })
      const base = {
        sourceId: source._id,
        documentId,
        jurisdictionSlug: 'louisiana' as const,
        category: 'audit_waste' as const,
        headline: 'Auditor finds missing money',
        tldrBullets: ['One.'],
        moneyImpact: { summary: 'Money is missing.' },
        status: 'audit_finding' as const,
        nextDeadline: {},
        citizenHeatScore: 85,
        heatSignals: ['auditor_finding' as const],
        heatReason: 'Audit.',
        heatModelScore: 85,
        citations: [],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
        searchText: 'Auditor finds missing money',
      }
      return [
        await ctx.db.insert('receipts', {
          ...base,
          slug: 'a',
          reviewState: 'verified',
          publishedAt: 1,
        }),
        await ctx.db.insert('receipts', {
          ...base,
          slug: 'b',
          reviewState: 'flagged',
        }),
      ]
    })
    await t.mutation(internal.trackerLinks.linkReceipt, { receiptId: verified })
    await t.mutation(internal.trackerLinks.linkReceipt, { receiptId: verified })
    await t.mutation(internal.trackerLinks.linkReceipt, { receiptId: flagged })
    const onTracker = await t.query(api.receipts.public.byTracker, {
      trackerSlug: 'louisiana-auditor-findings',
    })
    expect(onTracker.map((receipt) => receipt.slug)).toEqual(['a'])
  })
})
