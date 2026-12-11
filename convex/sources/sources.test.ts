import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import {
  documentLinks,
  extractPublishedDate,
  hostAllowed,
  parseCivicClerkEvents,
  parseDiligentMeetingDocuments,
  parseLegistarEvents,
} from './adapters'
import { hasGarbledEncoding } from './pdfText'
import { SOURCES } from './registry'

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

// Minimal valid born-digital PDF with multi-line text inside the page box so
// pdf.js / unpdf extracts all lines directly without touching Firecrawl.
function minimalBornDigitalPdf(lines: string[]): Uint8Array {
  const ops = ['BT', '/F1 10 Tf', '40 740 Td', '14 TL']
  for (const line of lines) {
    const safe = line.replace(/[()\\]/g, '')
    ops.push(`(${safe}) Tj T*`)
  }
  ops.push('ET')
  const stream = ops.join('\n')
  const parts: string[] = ['%PDF-1.4\n']
  const offsets: number[] = [0]
  const addObj = (content: string) => {
    offsets.push(parts.join('').length)
    parts.push(`${offsets.length - 1} 0 obj\n${content}\nendobj\n`)
  }
  addObj('<< /Type /Catalog /Pages 2 0 R >>')
  addObj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  addObj(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  )
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  const xrefPos = parts.join('').length
  parts.push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`)
  for (let i = 1; i < offsets.length; i += 1) {
    parts.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }
  parts.push(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`,
  )
  return new TextEncoder().encode(parts.join(''))
}

describe('hostAllowed', () => {
  test('enforces exact hosts and strict subdomain wildcards', () => {
    expect(
      hostAllowed(
        'https://a2512024.usrfiles.com/ugd/packet.pdf',
        ['www.treasury.la.gov', '*.usrfiles.com'],
      ),
    ).toBe(true)
    expect(
      hostAllowed('https://usrfiles.com/ugd/packet.pdf', ['*.usrfiles.com']),
    ).toBe(false)
    expect(
      hostAllowed('https://evilusrfiles.com/ugd/packet.pdf', ['*.usrfiles.com']),
    ).toBe(false)
    expect(
      hostAllowed('javascript:alert(1)', ['www.treasury.la.gov']),
    ).toBe(false)
  })
})

describe('extractPublishedDate', () => {
  test('extracts CivicPlus, ISO, US dashed, and named dates cleanly', () => {
    expect(
      extractPublishedDate(
        'https://www.brla.gov/AgendaCenter/ViewFile/Agenda/_12092026-2506',
        'Agenda',
      ),
    ).toBe('2026-12-09')
    expect(
      extractPublishedDate(
        'https://coastal.la.gov/wp-content/uploads/2026/11/CPRA-Agenda_11-18-2026.pdf',
        'View the Agenda',
      ),
    ).toBe('2026-11-18')
    expect(
      extractPublishedDate(
        'https://www.vppj.org/PDFforms/Agendas/PJ%20Agenda%2011-18-26.pdf',
        'Agenda',
      ),
    ).toBe('2026-11-18')
    expect(
      extractPublishedDate(
        'https://example.gov/doc.pdf',
        'FINAL AGENDA STATE BOND COMMISSION December 10, 2026',
      ),
    ).toBe('2026-12-10')
    expect(
      extractPublishedDate(
        'https://example.gov/doc.pdf',
        'Meeting on 11/15/2026 regarding parish budget',
      ),
    ).toBe('2026-11-15')
    // Impossible calendar days are rejected.
    expect(
      extractPublishedDate('https://example.gov/doc.pdf', '2026-02-31'),
    ).toBeUndefined()
    expect(extractPublishedDate('https://example.gov/doc.pdf', 'Packet')).toBeUndefined()
  })
})

describe('hasGarbledEncoding', () => {
  test('flags broken ToUnicode CMap font garble while passing normal English and bullet glyphs', () => {
    const clean =
      'Louisiana Public Service Commission approves Entergy utility rate filing for $42,500,000 — including residential credits and 5.2% cap.'
    const bullets =
      '\uF0B7 Item 1: Approve $1,200,000 road contract. \u2610 Pending vote. \uF0B7 Item 2: Drainage repair across East Baton Rouge Parish with full public hearing.'
    const garbled =
      'Lafayette Consolidated Government 2026 - 2027 Adopted Budget : Áǝƺ !ȒȇɀȒǼǣƳƏɎƺƳ JȒɮƺȸȇȅƺȇɎ Ȓǔ Ɏǝƺ !ǣɎɵ Ȓǔ nƏǔƏɵƺɎɎƺ ƏȇƳ Ɏǝƺ ¨Əȸǣɀǝ Ȓǔ nƏǔƏɵƺɎɎƺ'
    expect(hasGarbledEncoding(clean)).toBe(false)
    expect(hasGarbledEncoding(bullets)).toBe(false)
    expect(hasGarbledEncoding(garbled)).toBe(true)
  })
})

describe('listing filters & platform adapters', () => {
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
    expect(found[0].publishedDate).toBe('2026-12-09')
  })

  test('parseLegistarEvents filters by body, allowedHosts, and captures agenda + minutes', () => {
    const orleans = config('orleans-parish')
    const listing = orleans.listings[0]
    if (listing.kind !== 'legistar_json') throw new Error('expected legistar')
    const found = parseLegistarEvents(
      [
        {
          EventBodyName: 'City Council',
          EventDate: '2026-12-01T00:00:00',
          EventAgendaLastPublishedUTC: '2026-11-25T16:00:00',
          EventMinutesLastPublishedUTC: '2026-12-03T18:00:00',
          EventAgendaFile:
            'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_A.pdf',
          EventMinutesFile:
            'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M.pdf',
        },
        {
          EventBodyName: 'Criminal Justice Committee',
          EventDate: '2026-12-02T00:00:00',
          EventAgendaFile:
            'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1052_A.pdf',
        },
        {
          EventBodyName: 'Utility Committee',
          EventDate: '2026-12-04T00:00:00',
          EventAgendaFile: 'https://evil.example.com/1053_A.pdf',
        },
      ],
      orleans.allowedHosts,
      {
        bodyFilter: listing.bodyFilter,
        includeMinutes: listing.includeMinutes,
      },
    )
    expect(found).toEqual([
      {
        url: 'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_A.pdf',
        title: 'City Council Agenda (2026-12-01)',
        publishedDate: '2026-11-25',
      },
      {
        url: 'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M.pdf',
        title: 'City Council Minutes (2026-12-01)',
        publishedDate: '2026-12-03',
      },
    ])
  })

  test('parseCivicClerkEvents builds fileId PDF URLs and filters event/file types', () => {
    const ascension = config('ascension-parish')
    const listing = ascension.listings[0]
    if (listing.kind !== 'civicclerk_json') throw new Error('expected civicclerk')
    const found = parseCivicClerkEvents(
      [
        {
          eventName: 'Regular Council Meeting',
          startDateTime: '2026-12-10T18:00:00Z',
          publishedFiles: [
            {
              fileId: 10276,
              type: 'Agenda',
              name: 'Regular Council Agenda',
              publishOn: '2026-12-09T10:55:14Z',
            },
            {
              fileId: 10285,
              type: 'Agenda Packet',
              name: 'Regular Council Packet',
              publishOn: '2026-12-10T15:44:32Z',
            },
          ],
        },
        {
          eventName: 'Recreation Committee Meeting',
          startDateTime: '2026-12-16T17:30:00Z',
          publishedFiles: [{ fileId: 10279, type: 'Agenda', name: 'Rec Agenda' }],
        },
      ],
      listing.tenant,
      ascension.allowedHosts,
      {
        eventFilter: listing.eventFilter,
        fileTypeFilter: listing.fileTypeFilter,
      },
    )
    expect(found).toEqual([
      {
        url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10276,plainText=false)',
        title: 'Regular Council Agenda (2026-12-10)',
        publishedDate: '2026-12-09',
      },
    ])
  })

  test('parseDiligentMeetingDocuments filters PDFs and keeps newest revision per name', () => {
    const bossier = config('bossier-school-board')
    const listing = bossier.listings[0]
    if (listing.kind !== 'diligent_json') throw new Error('expected diligent_json')
    const found = parseDiligentMeetingDocuments(
      {
        Id: 568,
        Name: 'Bossier Parish School Board - Dec 10 2026',
        MeetingDate: '2026-12-10',
      },
      [
        { Id: 16610, Name: 'Bossier Parish School Board - Dec 10 2026 - Agenda - Html' },
        { Id: 16611, Name: 'Bossier Parish School Board - Dec 10 2026 - Agenda - Pdf' },
        { Id: 16612, Name: 'Bossier Parish School Board - Dec 10 2026 - Agenda - Pdf' },
        { Id: 16638, Name: 'Bossier Parish School Board - Dec 10 2026 - Minutes - Pdf' },
      ],
      listing.tenant,
      bossier.allowedHosts,
      { documentFilter: listing.documentFilter },
    )
    expect(found).toEqual([
      {
        url: 'https://bossierschools.community.diligentoneplatform.com/document/16612',
        title: 'Bossier Parish School Board - Dec 10 2026 - Agenda',
        publishedDate: '2026-12-10',
      },
      {
        url: 'https://bossierschools.community.diligentoneplatform.com/document/16638',
        title: 'Bossier Parish School Board - Dec 10 2026 - Minutes',
        publishedDate: '2026-12-10',
      },
    ])
  })

  test('documentLinks honors allowed <base href> and rejects off-host <base href>', () => {
    const oppjHtml = `
      <base href="https://www.oppj.org/" />
      <a href="12.7.2026 agenda.pdf?t=20261204">Agenda</a>`
    const found = documentLinks(
      oppjHtml,
      'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php',
      /agenda\.pdf/i,
      ['www.oppj.org'],
    )
    expect(found).toEqual([
      {
        url: 'https://www.oppj.org/12.7.2026%20agenda.pdf?t=20261204',
        title: 'Agenda (12.7.2026 agenda.pdf)',
        publishedDate: '2026-12-07',
      },
    ])

    const evilBaseHtml = `
      <base href="https://evil.example.com/" />
      <a href="agenda.pdf">Agenda</a>`
    const safe = documentLinks(
      evilBaseHtml,
      'https://www.oppj.org/meetings/index.html',
      /agenda\.pdf/i,
      ['www.oppj.org'],
    )
    expect(safe[0]?.url).toBe('https://www.oppj.org/meetings/agenda.pdf')
  })

  test('extractPublishedDate parses compact YYYYMMDD and dotted M.D.YYYY dates', () => {
    expect(
      extractPublishedDate(
        'https://webwstprodstussc1.blob.core.windows.net/swbno-documents/SWBNO%20Board_Agenda_20261118_0900.pdf',
        'Agenda',
      ),
    ).toBe('2026-11-18')
    expect(
      extractPublishedDate('https://www.oppj.org/12.7.2026%20agenda.pdf', 'Agenda'),
    ).toBe('2026-12-07')
  })
})

describe('due sources', () => {
  test('dueSources skips paused sources and recent runs, ordering stalest first', async () => {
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
      // Give cpra a recent lastSuccessAt so never-run sources sort before it.
      await ctx.db.patch('sources', (await bySlug('cpra'))._id, {
        lastSuccessAt: now - 72 * 3_600_000,
      })
    })
    const due = await t.query(internal.sources.store.dueSources, { now })
    expect(due).toHaveLength(SOURCES.length - 2)
    expect(due).not.toContain('jlcb')
    expect(due).not.toContain('lpsc')
    expect(due[due.length - 1]).toBe('cpra')
  })
})

describe('runSource and fetchNode waterfall', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
    vi.stubEnv('FIRECRAWL_API_KEY', 'test-firecrawl-key')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  test('a born-digital PDF parses directly with 0 Firecrawl credits and archives raw PDF', async () => {
    // Even with NO Firecrawl API key, direct PDF extraction succeeds!
    vi.stubEnv('FIRECRAWL_API_KEY', '')
    const pdfBytes = minimalBornDigitalPdf([
      'Louisiana Public Service Commission approves Entergy utility rate filing',
      'for $42 million across parishes in December 2026.',
      'Public hearing notice and docket details for residential electric customers',
      'across Louisiana, including monthly bill credits and fuel adjustment clauses.',
    ])
    const firecrawlCalls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === 'https://lpsc.louisiana.gov/Agenda') {
          return new Response(LPSC_SNIPPET, { status: 200 })
        }
        if (url === 'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf') {
          return new Response(new Blob([pdfBytes.slice()]), {
            status: 200,
            headers: { 'Content-Type': 'application/pdf' },
          })
        }
        if (url.includes('firecrawl')) {
          firecrawlCalls.push(url)
        }
        throw new Error(`Unexpected fetch ${url}`)
      }),
    )

    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const sourceId = await t.run(async (ctx) => {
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
      return source._id
    })

    const summary = await t.action(internal.sources.run.runSource, {
      slug: 'lpsc',
    })
    expect(summary.status).toBe('succeeded')
    expect(summary.scheduledFetches).toBe(1)

    const run = await t.run(
      async (ctx) => (await ctx.db.query('ingestionRuns').first())!,
    )
    // Run the Node fetch action directly to verify direct PDF storage & 0 Firecrawl spend.
    const fetched = await t.action(internal.sources.fetchNode.fetchAndStore, {
      runId: run._id,
      sourceSlug: 'lpsc',
      sourceId,
      url: 'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf',
      title: 'October 22, 2026',
      publishedDate: '2026-10-22',
    })
    expect(fetched.error).toBeUndefined()
    expect(fetched).toMatchObject({
      status: 'stored',
      fetchMethod: 'direct_pdf',
      firecrawlCredits: 0,
    })
    expect(firecrawlCalls).toEqual([])

    const stored = await t.run(
      async (ctx) =>
        (await ctx.db
          .query('sourceDocuments')
          .withIndex('by_sourceId_and_url', (q) =>
            q
              .eq('sourceId', sourceId)
              .eq(
                'url',
                'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf',
              ),
          )
          .unique())!,
    )
    expect(stored.fetchMethod).toBe('direct_pdf')
    expect(stored.firecrawlCredits).toBe(0)
    expect(stored.storageId).toBeDefined()
    expect(stored.extractedText).toContain('[[Page 1]]')
    expect(stored.extractedText).toContain('Entergy utility rate filing')
  })

  test('falls back to Firecrawl when direct fetch is blocked and tracks monthly credits', async () => {
    const scraped: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === 'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf') {
          return new Response('Forbidden', { status: 403 })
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
    const { sourceId, runId } = await t.run(async (ctx) => {
      const source = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lpsc'))
        .unique())!
      const id = await ctx.db.insert('ingestionRuns', {
        sourceId: source._id,
        startedAt: Date.now(),
        docsFound: 0,
        receiptsCreated: 0,
        status: 'running',
      })
      return { sourceId: source._id, runId: id }
    })

    const fetched = await t.action(internal.sources.fetchNode.fetchAndStore, {
      runId,
      sourceSlug: 'lpsc',
      sourceId,
      url: 'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf',
      title: 'October 22, 2026',
    })
    expect(fetched.status).toBe('stored')
    expect(fetched.fetchMethod).toBe('firecrawl')
    expect(fetched.firecrawlCredits).toBe(3)
    expect(scraped).toEqual([
      'https://lpsc.louisiana.gov/docs/minutes/Oct_22_2026_Min.pdf',
    ])

    const usage = await t.run(
      async (ctx) => (await ctx.db.query('firecrawlUsage').first())!,
    )
    expect(usage.creditsCharged).toBe(3)
    expect(usage.callsCount).toBe(1)
  })

  test('enforces FIRECRAWL_MONTHLY_CREDIT_CAP before calling Firecrawl', async () => {
    vi.stubEnv('FIRECRAWL_MONTHLY_CREDIT_CAP', '10')
    const firecrawlSpy = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.includes('firecrawl')) {
          firecrawlSpy()
          throw new Error('Should not have called Firecrawl')
        }
        return new Response('Forbidden', { status: 403 })
      }),
    )

    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const { sourceId, runId } = await t.run(async (ctx) => {
      const source = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lpsc'))
        .unique())!
      const id = await ctx.db.insert('ingestionRuns', {
        sourceId: source._id,
        startedAt: Date.now(),
        docsFound: 0,
        receiptsCreated: 0,
        status: 'running',
      })
      return { sourceId: source._id, runId: id }
    })

    // Extensionless URL (CivicClerk stream) still reserves MAX_PDF_PAGES (20) > cap (10).
    const fetched = await t.action(internal.sources.fetchNode.fetchAndStore, {
      runId,
      sourceSlug: 'ascension-parish',
      sourceId,
      url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10276,plainText=false)',
      title: 'Regular Council Agenda',
    })
    expect(fetched.status).toBe('failed')
    expect(fetched.error).toContain('Monthly Firecrawl credit cap reached')
    expect(firecrawlSpy).not.toHaveBeenCalled()

    // When all fetches fail, the run finalizes as failed, the source is marked
    // failing, and the failed URL is backed off in knownUrls.
    const { run, source, skip } = await t.run(async (ctx) => ({
      run: (await ctx.db.get('ingestionRuns', runId))!,
      source: (await ctx.db.get('sources', sourceId))!,
      skip: await ctx.db
        .query('sourceFetchAttempts')
        .withIndex('by_sourceId_and_url', (q) =>
          q
            .eq('sourceId', sourceId)
            .eq(
              'url',
              'https://ascensionparishla.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=10276,plainText=false)',
            ),
        )
        .unique(),
    }))
    expect(run.status).toBe('failed')
    expect(source.status).toBe('failing')
    expect(skip?.outcome).toBe('failed')
    expect(skip?.retryAfter).toBeGreaterThan(Date.now())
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
  test('runNow, health, and firecrawlUsage reject a signed-in user who is not the owner', async () => {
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
      user.mutation(api.sources.owner.runNow, { slug: 'lpsc' }),
    ).rejects.toThrow(/Owner access/)
    await expect(user.query(api.sources.owner.health, {})).rejects.toThrow(
      /Owner access/,
    )
    await expect(
      user.query(api.sources.owner.firecrawlUsage, { now: Date.now() }),
    ).rejects.toThrow(/Owner access/)
    vi.unstubAllEnvs()
  })
})
