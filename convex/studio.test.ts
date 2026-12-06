import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { modules } from './test.setup'

const KEY = 'studio-test-key-0123456789'

async function setup() {
  vi.stubEnv('STUDIO_API_KEY', KEY)
  vi.stubEnv('ADMIN_EMAIL', 'owner@example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://test-deployment.convex.site')
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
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
    const receiptIds: Array<Id<'receipts'>> = []
    const rows: Array<[string, number, 'unfilmed' | 'filmed']> = [
      ['a', 95, 'unfilmed'],
      ['b', 90, 'filmed'],
      ['c', 85, 'unfilmed'],
      ['d', 70, 'unfilmed'],
      ['e', 40, 'unfilmed'],
    ]
    for (const [slug, heat, filmed] of rows) {
      receiptIds.push(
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
        }),
      )
    }
    const userId = await ctx.db.insert('users', {
      googleAccountId: 'g-2',
      email: 'someone@example.com',
      emailVerified: true,
      createdAt: 0,
      updatedAt: 0,
      lastSignedInAt: 0,
    })
    return { receiptIds, userId }
  })
  return { t, ...ids }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('studio radar API', () => {
  test('refuses a missing or wrong bearer token', async () => {
    const { t } = await setup()
    const none = await t.fetch('/api/studio/radar', { method: 'GET' })
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({ error: 'unauthorized' })
    const wrong = await t.fetch('/api/studio/radar', {
      method: 'GET',
      headers: { Authorization: 'Bearer not-the-key-at-all-0000' },
    })
    expect(wrong.status).toBe(401)
  })

  test('returns the top 3 unfilmed verified receipts with the key', async () => {
    const { t } = await setup()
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

  test('fails closed when no key is configured', async () => {
    const { t } = await setup()
    vi.stubEnv('STUDIO_API_KEY', '')
    const response = await t.fetch('/api/studio/radar', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' },
    })
    expect(response.status).toBe(401)
  })
})

describe('setFilmedStatus', () => {
  test('rejects a user who is not the owner', async () => {
    const { t, receiptIds, userId } = await setup()
    await expect(
      t.withIdentity({ subject: userId }).mutation(api.studio.setFilmedStatus, {
        receiptId: receiptIds[0],
        filmedStatus: 'filmed',
      }),
    ).rejects.toThrow(/Owner access/)
  })
})
