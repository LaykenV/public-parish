import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { documentLinks, plainText } from './adapters'
import { SOURCES } from './registry'
import { isDue, STALE_RUN_MS } from './store'

// Trimmed from the live pages on 2026-12-06.
const EBR_SNIPPET = `
<a href="/AgendaCenter/ViewFile/Agenda/_12092026-2505">Metropolitan Council Regular Meeting Public Notice, December 9, 2026 (PDF)</a>
<a href="/AgendaCenter/ViewFile/Agenda/_12092026-2505">Agenda</a>
<a href="/AgendaCenter/ViewFile/Agenda/_12092026-2506">Metropolitan Council Regular Meeting Agenda, December 9, 2026 (PDF)</a>
<a href="/AgendaCenter/ViewFile/Agenda/_12082026-2504">Special Metropolitan Council Meeting Agenda (2027 budget approval), Tuesday, December 8, 2026</a>
<a href="https://evil.example.com/AgendaCenter/ViewFile/Agenda/_1">Metropolitan Council Agenda</a>
<a href="/AgendaCenter/Search/">Search agendas</a>`

const LPSC_SNIPPET = `
<a href="https://lpsc.louisiana.gov/docs/agenda/Nov_18_2026_AgendaRevised.pdf">November 18, 2026 Revised Agenda</a>
<a href="https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf">October 22, 2026</a>
<a href="https://lpsc.louisiana.gov/ADA">Information on ADA Policy</a>`

function config(slug: string) {
  return SOURCES.find((source) => source.slug === slug)!
}

describe('listing filters', () => {
  test('EBR keeps the two agendas and drops notices, repeats, and other hosts', () => {
    const ebr = config('east-baton-rouge-parish')
    const listing = ebr.listings[0]
    if (listing.kind !== 'html') throw new Error('expected html')
    const found = documentLinks(
      EBR_SNIPPET,
      'https://www.brla.gov/AgendaCenter/Metropolitan-Council-3',
      listing.match,
      ebr.allowedHosts,
    )
    expect(found.map((doc) => doc.url)).toEqual([
      'https://www.brla.gov/AgendaCenter/ViewFile/Agenda/_12092026-2506',
      'https://www.brla.gov/AgendaCenter/ViewFile/Agenda/_12082026-2504',
    ])
    expect(found[0].title).toContain('December 9, 2026')
  })
})

describe('stored text', () => {
  test('a wrapped hyphen, bold marks, and escapes do not break a quote', () => {
    expect(
      plainText(
        '**Tuesday, December 8, 2026**\nsubmitted by the Mayor-\nPresident for \\$320,000.00 <u>Cover</u>',
      ),
    ).toBe(
      'Tuesday, December 8, 2026\nsubmitted by the Mayor-President for $320,000.00 Cover',
    )
  })
})

describe('due sources', () => {
  const hour = 60 * 60 * 1000
  test('a source is due with no run, or once its cadence has passed', () => {
    const now = 100 * hour
    expect(isDue(null, 24, now)).toBe(true)
    expect(
      isDue({ startedAt: now - 23 * hour, status: 'succeeded' }, 24, now),
    ).toBe(false)
    expect(
      isDue({ startedAt: now - 24 * hour, status: 'failed' }, 24, now),
    ).toBe(true)
    // A live run blocks a new one; a stale one does not.
    expect(isDue({ startedAt: now - 60_000, status: 'running' }, 0, now)).toBe(
      false,
    )
    expect(
      isDue({ startedAt: now - STALE_RUN_MS - 1, status: 'running' }, 0, now),
    ).toBe(true)
  })

  test('dueSources skips paused sources and recent runs', async () => {
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const now = Date.now()
    await t.run(async (ctx) => {
      const bySlug = async (slug: string) =>
        (await ctx.db
          .query('sources')
          .withIndex('by_slug', (q) => q.eq('slug', slug))
          .unique())!
      await ctx.db.patch('sources', (await bySlug('jlcb'))._id, {
        status: 'paused',
      })
      await ctx.db.insert('ingestionRuns', {
        sourceId: (await bySlug('lpsc'))._id,
        startedAt: now - 60_000,
        docsFound: 1,
        receiptsCreated: 0,
        status: 'succeeded',
      })
    })
    const due = await t.query(internal.sources.store.dueSources, { now })
    expect(due).toHaveLength(6)
    expect(due).not.toContain('jlcb')
    expect(due).not.toContain('lpsc')
  })
})

describe('runSource', () => {
  beforeEach(() => {
    vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
    vi.stubEnv('FIRECRAWL_API_KEY', 'test-firecrawl-key')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  test('a URL already stored for the source is not fetched again', async () => {
    const scraped: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === 'https://lpsc.louisiana.gov/Agenda') {
          return new Response(LPSC_SNIPPET, { status: 200 })
        }
        if (url === 'https://api.firecrawl.dev/v2/scrape') {
          const body = JSON.parse(String(init?.body)) as { url: string }
          scraped.push(body.url)
          return Response.json({
            success: true,
            data: {
              markdown: `Minutes of the open session. ${'Entergy rate case. '.repeat(20)}`,
              metadata: {
                statusCode: 200,
                url: body.url,
                numPages: 3,
                totalPages: 3,
              },
            },
          })
        }
        throw new Error(`Unexpected fetch ${url}`)
      }),
    )
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    await t.run(async (ctx) => {
      const source = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lpsc'))
        .unique())!
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        allowanceMicros: 5_000_000,
        chargedMicros: 0,
        enabled: true,
        expiresAt: Date.now() + 86_400_000,
        updatedAt: 0,
      })
      await ctx.db.insert('sourceDocuments', {
        sourceId: source._id,
        url: 'https://lpsc.louisiana.gov/docs/agenda/Nov_18_2026_AgendaRevised.pdf',
        title: 'Agenda',
        contentHash: 'old',
        extractedText: 'old',
        extractedTextTruncated: false,
        fetchedAt: 0,
        status: 'no_receipts',
      })
    })

    const summary = await t.action(internal.sources.run.runSource, {
      slug: 'lpsc',
    })
    expect(summary.status).toBe('succeeded')
    expect(scraped).toEqual([
      'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf',
    ])
    const { run, source } = await t.run(async (ctx) => ({
      run: (await ctx.db.query('ingestionRuns').first())!,
      source: (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lpsc'))
        .unique())!,
    }))
    expect(run).toMatchObject({ status: 'succeeded', docsFound: 1 })
    expect(source.status).toBe('active')
    expect(source.lastSuccessAt).toBeTypeOf('number')
  })

  test('an empty allowance stops the run before any fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const summary = await t.action(internal.sources.run.runSource, {
      slug: 'cpra',
    })
    expect(summary).toMatchObject({
      status: 'failed',
      problems: ['The sources AI allowance is off.'],
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('owner functions', () => {
  test('runNow and health reject a signed-in user who is not the owner', async () => {
    vi.stubEnv('ADMIN_EMAIL', 'owner@example.com')
    const t = convexTest(schema, modules)
    const userId = await t.run(
      async (ctx) =>
        await ctx.db.insert('users', {
          googleAccountId: 'g-1',
          email: 'someone@example.com',
          emailVerified: true,
          createdAt: 0,
          updatedAt: 0,
          lastSignedInAt: 0,
        }),
    )
    const user = t.withIdentity({ subject: userId })
    await expect(
      user.mutation(api.sources.store.runNow, { slug: 'lpsc' }),
    ).rejects.toThrow(/Owner access/)
    await expect(user.query(api.sources.store.health, {})).rejects.toThrow(
      /Owner access/,
    )
    vi.unstubAllEnvs()
  })
})
