import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from './_generated/api'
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
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test('alert snapshot rejects dates that roll into the next month', async () => {
  const t = convexTest(schema, modules)
  await expect(
    t.action(internal.studio.alertSnapshot, { beforeUtc: '2026-02-29' }),
  ).rejects.toThrow('Use a UTC date')
})

test('alert snapshot returns only current subscriptions and a week of queued message counts', async () => {
  vi.useFakeTimers()
  const start = Date.parse('2026-12-07T00:00:00Z')
  vi.setSystemTime(start - 1000)
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const accounts = [
      ['verified', ['all', 'louisiana', 'acadia-parish']],
      ['verified', ['acadia-parish']],
      ['verified', []],
      ['pending', ['bossier-parish']],
      ['unsubscribed', ['allen-parish']],
    ] as const
    const subscribers = []
    for (const [i, [state, targets]] of accounts.entries()) {
      const subscriberId = await ctx.db.insert('emailSubscribers', {
        addressHash: `hash-${i}`,
        encryptedAddress: 'ciphertext',
        encryptionVersion: 1,
        state,
        createdAt: 0,
        updatedAt: 0,
      })
      for (const targetKey of targets) {
        await ctx.db.insert('follows', {
          subscriberId,
          targetType: 'jurisdiction',
          targetKey,
          cadence: 'both',
          createdAt: 0,
          updatedAt: 0,
        })
      }
      subscribers.push(subscriberId)
    }
    const emails = [
      [start - 1, 'weekly_roundup', 'early', 'queued'],
      [start, 'instant_alert', 'batch', 'queued'],
      [start, 'instant_alert', 'batch', 'queued'],
      [start, 'weekly_roundup', 'roundup', 'sent'],
      [start, 'ask_reply', 'reply', 'queued'],
      [start, 'verification', 'code', 'queued'],
      [start, 'weekly_roundup', 'failed', 'failed'],
      [Date.parse('2026-12-14T00:00:00Z'), 'instant_alert', 'late', 'queued'],
    ] as const
    for (const [index, [at, kind, outboundId, status]] of emails.entries()) {
      vi.setSystemTime(at)
      await ctx.db.insert('emailDeliveries', {
        subscriberId: subscribers[0],
        kind,
        outboundId,
        status,
        idempotencyKey: `key-${index}`,
        receiptIds: [],
        createdAt: at,
        updatedAt: at,
      })
    }
  })
  const snapshot = await t.action(internal.studio.alertSnapshot, {
    beforeUtc: '2026-12-14',
  })
  expect(snapshot).toEqual({
    current: { subscribedAddresses: 2, follows: 4, parishesFollowed: 1 },
    queued: {
      fromUtc: '2026-12-07',
      beforeUtc: '2026-12-14',
      alerts: 2,
      askReplies: 1,
    },
  })
})

test('a busy week counts each message once across pages and ignores unrelated mail', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-08T00:00:00Z'))
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (let i = 0; i < 105; i++) {
      const subscriberId = await ctx.db.insert('emailSubscribers', {
        addressHash: `hash-${i}`,
        encryptedAddress: 'private',
        encryptionVersion: 1,
        state: 'verified',
        createdAt: 0,
        updatedAt: 0,
      })
      await ctx.db.insert('follows', {
        subscriberId,
        targetType: 'jurisdiction',
        targetKey: i === 104 ? 'rapides-parish' : 'acadia-parish',
        cadence: 'instant',
        createdAt: 0,
        updatedAt: 0,
      })
      if (i !== 0) continue
      for (let row = 0; row < 4002; row++) {
        await ctx.db.insert('emailDeliveries', {
          subscriberId,
          kind: row === 0 ? 'verification' : 'instant_alert',
          outboundId: row === 0 ? 'code' : `mail-${Math.floor((row - 1) / 10)}`,
          status: 'queued',
          idempotencyKey: `key-${row}`,
          receiptIds: [],
          createdAt: 0,
          updatedAt: 0,
        })
      }
    }
  })
  const result = await t.action(internal.studio.alertSnapshot, {
    beforeUtc: '2026-12-14',
  })
  expect(result.current).toEqual({
    subscribedAddresses: 105,
    follows: 105,
    parishesFollowed: 2,
  })
  expect(result.queued).toEqual({
    fromUtc: '2026-12-07',
    beforeUtc: '2026-12-14',
    alerts: 401,
    askReplies: 0,
  })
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
