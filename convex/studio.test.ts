import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { api } from './_generated/api'
import schema from './schema'
import { modules } from './test.setup'

const KEY = 'studio-test-key-0123456789'

async function setup() {
  vi.stubEnv('STUDIO_API_KEY', KEY)
  vi.stubEnv('CONVEX_SITE_URL', 'https://test-deployment.convex.site')
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const sourceId = await ctx.db.insert('sources', {
      slug: 'cpra',
      name: 'CPRA',
      jurisdictionSlug: 'louisiana',
      category: 'coastal',
      rootUrl: 'https://coastal.la.gov',
      allowedHosts: ['coastal.la.gov'],
      adapterType: 'html',
      cadenceHours: 48,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://coastal.la.gov/agenda.pdf',
      title: 'Agenda',
      contentHash: 'h',
      extractedText: 'text',
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    const rows: Array<[string, number, 'unfilmed' | 'filmed']> = [
      ['a', 95, 'unfilmed'],
      ['b', 90, 'filmed'],
      ['c', 85, 'unfilmed'],
      ['d', 70, 'unfilmed'],
      ['e', 40, 'unfilmed'],
    ]
    for (const [slug, heat, filmed] of rows) {
      await ctx.db.insert('receipts', {
        slug,
        sourceId,
        documentId,
        jurisdictionSlug: 'louisiana',
        category: 'coastal_infra',
        headline: `Headline ${slug}`,
        tldrBullets: ['One.'],
        moneyImpact: { summary: 'Money.' },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: heat,
        heatSignals: ['infrastructure_project'],
        heatReason: 'r',
        heatModelScore: heat,
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Not stated',
            url: 'https://coastal.la.gov/agenda.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: filmed,
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt: 1,
        searchText: slug,
      })
    }
  })
  return t
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('studio radar API', () => {
  test('refuses a missing or wrong bearer token, and fails closed with no key set', async () => {
    const t = await setup()
    const none = await t.fetch('/api/studio/radar', { method: 'GET' })
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({ error: 'unauthorized' })
    const wrong = await t.fetch('/api/studio/radar', {
      method: 'GET',
      headers: { Authorization: 'Bearer not-the-key-at-all-0000' },
    })
    expect(wrong.status).toBe(401)
    vi.stubEnv('STUDIO_API_KEY', '')
    const empty = await t.fetch('/api/studio/radar', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' },
    })
    expect(empty.status).toBe(401)
  })

  test('returns the top 3 unfilmed verified receipts with the key', async () => {
    const t = await setup()
    const response = await t.fetch('/api/studio/radar', {
      method: 'GET',
      headers: { Authorization: `Bearer ${KEY}` },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = (await response.json()) as {
      items: Array<Record<string, unknown>>
    }
    expect(body.items.map((item) => item.slug)).toEqual(['a', 'c', 'd'])
    expect(body.items[0]).toMatchObject({
      receiptUrl: 'https://test-deployment.convex.site/receipt/a',
      pdfUrl: 'https://coastal.la.gov/agenda.pdf',
      videoBrief: { hook: 'Hook', beats: [] },
    })
  })
})

describe('video radar for the owner', () => {
  async function asOwner(t: Awaited<ReturnType<typeof setup>>) {
    vi.stubEnv('ADMIN_EMAIL', 'owner@example.com')
    const userId = await t.run(
      async (ctx) =>
        await ctx.db.insert('users', {
          googleAccountId: 'g-owner',
          email: 'owner@example.com',
          emailVerified: true,
          createdAt: 0,
          updatedAt: 0,
          lastSignedInAt: 0,
        }),
    )
    return t.withIdentity({ subject: userId })
  }

  test('lists unfilmed by default, filters by status, and names the source', async () => {
    const t = await setup()
    const owner = await asOwner(t)
    const unfilmed = await owner.query(api.receipts.public.videoRadar, {})
    expect(unfilmed.map((item) => item.receipt.slug)).toEqual([
      'a',
      'c',
      'd',
      'e',
    ])
    expect(unfilmed[0].receipt.sourceName).toBe('CPRA')
    const filmed = await owner.query(api.receipts.public.videoRadar, {
      filmedStatus: 'filmed',
    })
    expect(filmed.map((item) => item.receipt.slug)).toEqual(['b'])
  })

  test('moving an item back puts it on the unfilmed list again', async () => {
    const t = await setup()
    const owner = await asOwner(t)
    const [filmed] = await owner.query(api.receipts.public.videoRadar, {
      filmedStatus: 'filmed',
    })
    await owner.mutation(api.studio.setFilmedStatus, {
      receiptId: filmed.receipt._id,
      filmedStatus: 'unfilmed',
    })
    const unfilmed = await owner.query(api.receipts.public.videoRadar, {})
    expect(unfilmed.map((item) => item.receipt.slug)).toContain('b')
  })

  test('refuses a visitor who is not signed in', async () => {
    const t = await setup()
    await expect(t.query(api.receipts.public.videoRadar, {})).rejects.toThrow()
  })
})
