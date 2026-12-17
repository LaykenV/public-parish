import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import {
  documentLinks,
  extractPublishedDate,
  hostAllowed,
  listDocuments,
  parseCivicClerkEvents,
  parseDiligentMeetingDocuments,
  parseLegistarEvents,
  probeSourceListings,
} from './adapters'
import { hasGarbledEncoding } from './pdfText'
import {
  isBossierAdminDocument,
  sourceNameForDocument,
  SOURCES,
} from './registry'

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

  test('bossier-city targets City-Council-7 and relabels legacy Administrative Council records', () => {
    const bossier = config('bossier-city')
    const listing = bossier.listings[0]
    if (listing.kind !== 'html') throw new Error('expected html')
    expect(listing.url).toBe(
      'https://www.bossiercity.org/AgendaCenter/City-Council-7',
    )
    const found = documentLinks(
      `<a href="/AgendaCenter/ViewFile/Minutes/_12012026-825"></a>
       <a href="/AgendaCenter/ViewFile/Agenda/_12012026-825">Agenda</a>`,
      listing.url,
      listing.match,
      bossier.allowedHosts,
    )
    expect(found).toEqual([
      {
        url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
        title: '_12012026-825',
        publishedDate: '2026-12-01',
      },
    ])

    const adminDoc = {
      url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-824',
      title: '_12012026-824',
      extractedText:
        '[[Page 1]] PROCEEDINGS OF THE ADMINISTRATIVE COUNCIL OF BOSSIER CITY STATE OF LOUISIANA',
    }
    const councilDoc = {
      url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
      title: '_12012026-825',
      extractedText:
        '[[Page 1]] PROCEEDINGS OF THE CITY COUNCIL OF BOSSIER CITY STATE OF LOUISIANA',
    }
    expect(isBossierAdminDocument(adminDoc)).toBe(true)
    expect(isBossierAdminDocument(councilDoc)).toBe(false)
    expect(
      sourceNameForDocument(
        { slug: 'bossier-city', name: 'Bossier City Council' },
        adminDoc,
      ),
    ).toBe('Bossier City Administrative Council')
    expect(
      sourceNameForDocument(
        { slug: 'bossier-city', name: 'Bossier City Council' },
        councilDoc,
      ),
    ).toBe('Bossier City Council')
  })

  test('lafayetteOnBase reports connect timeouts clearly without retrying, retries fast 503, and preserves partial dates', async () => {
    const lafayette = config('lafayette-parish')
    const onbase = lafayette.listings[0]
    if (onbase.kind !== 'lafayette_onbase') throw new Error('expected onbase')

    // 1. Connect timeout throws clear diagnostic without double-hanging.
    const timeoutFetch = vi.fn(async () => {
      const err = new TypeError('fetch failed')
      ;(err as { cause?: unknown }).cause = { code: 'UND_ERR_CONNECT_TIMEOUT' }
      throw err
    })
    vi.stubGlobal('fetch', timeoutFetch)
    await expect(
      listDocuments(lafayette, onbase, new Date('2026-12-11T12:00:00Z')),
    ).rejects.toThrow(
      /Lafayette OnBase \(apps\.lafayettela\.gov\/obcouncil\) timed out/,
    )
    expect(timeoutFetch).toHaveBeenCalledTimes(1)

    // 2. Fast HTTP 503 retries once and recovers; if 2nd meeting date fails,
    //    items from 1st meeting date are still returned.
    let keywordAttempts = 0
    let searchCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith('/Keywords')) {
          keywordAttempts += 1
          if (keywordAttempts === 1) {
            return new Response('Service Unavailable', { status: 503 })
          }
          return Response.json({
            Data: [{ Dataset: ['12/01/2026', '11/17/2026'] }],
          })
        }
        if (url.endsWith('/CustomQuery/KeywordSearch')) {
          searchCalls += 1
          if (searchCalls === 1) {
            return Response.json({
              Data: [{ ID: 2581071, Name: 'CO-072-2026 Grid grant ordinance' }],
            })
          }
          const err = new TypeError('fetch failed')
          ;(err as { cause?: unknown }).cause = {
            code: 'UND_ERR_CONNECT_TIMEOUT',
          }
          throw err
        }
        throw new Error(`Unexpected fetch ${url}`)
      }),
    )
    const probe = await probeSourceListings(
      { ...lafayette, listings: [onbase] },
      new Date('2026-12-11T12:00:00Z'),
    )
    expect(probe.failures).toBe(1)
    expect(probe.listings[0].error).toContain('11/17/2026')
    const recovered = probe.sampleDocs
    expect(keywordAttempts).toBe(2)
    expect(recovered).toEqual([
      {
        url: 'https://apps.lafayettela.gov/obcouncil/api/Document/2581071/',
        title: 'CO-072-2026 Grid grant ordinance',
        publishedDate: '2026-12-01',
      },
    ])
    vi.unstubAllGlobals()
  })

  test('zero-cost probe flags empty listings even when a sibling listing succeeds', async () => {
    const lafayette = config('lafayette-parish')
    const probed = await probeSourceListings(
      lafayette,
      new Date('2026-12-11T12:00:00Z'),
      async (_source, listing) => {
        if (listing.kind === 'lafayette_onbase') return []
        return [
          {
            url: 'https://www.lafayettela.gov/media/a1ddp2ge/budget.pdf',
            title: 'Budget',
          },
        ]
      },
    )
    expect(probed.failures).toBe(1)
    expect(probed.listings[0]).toMatchObject({
      kind: 'lafayette_onbase',
      error: 'empty listing (0 documents matched)',
    })
    expect(probed.sampleDocs).toHaveLength(1)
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

  test('a failed council listing remains visible until a clean run, even with a working budget page', async () => {
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const slug = 'lafayette-parish'
    const url = 'https://www.lafayettela.gov/media/a1ddp2ge/budget.pdf'
    await t.run(async (ctx) => {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', slug))
        .unique()
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        allowanceMicros: 5_000_000,
        chargedMicros: 0,
        enabled: true,
        expiresAt: Date.now() + 86_400_000,
        updatedAt: 0,
      })
      for (const link of [
        url,
        'https://apps.lafayettela.gov/obcouncil/api/Document/123/',
      ]) {
        await ctx.db.insert('sourceDocuments', {
          sourceId: source!._id,
          url: link,
          title: 'Known document',
          contentHash: link,
          extractedText: 'text',
          extractedTextTruncated: false,
          fetchedAt: 1,
          status: 'no_receipts',
        })
      }
    })
    let online = false
    vi.stubGlobal('fetch', async (input: string) => {
      if (input.includes('/budget/'))
        return new Response(`<a href="${url}">Budget</a>`)
      if (!online) throw new DOMException('Aborted', 'AbortError')
      return input.endsWith('/Keywords')
        ? Response.json({ Data: [{ Dataset: ['01/01/2020'] }] })
        : Response.json({ Data: [{ ID: 123, Name: 'CO-001-2020 Ordinance' }] })
    })
    const source = () =>
      t.run((ctx) =>
        ctx.db
          .query('sources')
          .withIndex('by_slug', (q) => q.eq('slug', slug))
          .unique(),
      )
    const partial = await t.action(internal.sources.run.runSource, { slug })
    expect(partial.scheduledFetches).toBe(0)
    expect((await source())?.lastError).toContain('Council meeting items')
    online = true
    const recovered = await t.action(internal.sources.run.runSource, { slug })
    expect(recovered.problems).toEqual([])
    expect((await source())?.lastError).toBeUndefined()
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
  test('legacy Bossier Administrative Council docs are never presented as Bossier City Council in receipts, extraction, or Ask', async () => {
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const { adminDocId, councilDocId } = await t.run(async (ctx) => {
      const source = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'bossier-city'))
        .unique())!
      const adminDoc = await ctx.db.insert('sourceDocuments', {
        sourceId: source._id,
        url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-824',
        title: '_12012026-824',
        contentHash: 'admin-hash',
        extractedText:
          '[[Page 1]] PROCEEDINGS OF THE ADMINISTRATIVE COUNCIL OF BOSSIER CITY STATE OF LOUISIANA. Special permit discussion for administrative review.',
        extractedTextTruncated: false,
        fetchedAt: 1,
        status: 'no_receipts',
      })
      const councilDoc = await ctx.db.insert('sourceDocuments', {
        sourceId: source._id,
        url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
        title: '_12012026-825',
        contentHash: 'council-hash',
        extractedText:
          '[[Page 1]] PROCEEDINGS OF THE CITY COUNCIL OF BOSSIER CITY STATE OF LOUISIANA. Adopted $2,500,000 drainage contract.',
        extractedTextTruncated: false,
        fetchedAt: 2,
        status: 'extracted',
      })
      const baseReceipt = {
        sourceId: source._id,
        jurisdictionSlug: 'bossier-parish' as const,
        category: 'contracts_spending' as const,
        tldrBullets: ['One.'],
        moneyImpact: { summary: 'Money.' },
        status: 'approved' as const,
        nextDeadline: {},
        citizenHeatScore: 60,
        heatSignals: ['contract_over_100k' as const],
        heatReason: 'r',
        heatModelScore: 60,
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-824',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        reviewState: 'verified' as const,
        extractionModel: 'google/gemini-4-hydrogen',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt: 10,
        searchText: 'bossier',
      }
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'bossier-admin-item',
        documentId: adminDoc,
        headline: 'Admin item',
      })
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'bossier-council-item',
        documentId: councilDoc,
        headline: 'Council item',
      })
      return { adminDocId: adminDoc, councilDocId: councilDoc }
    })

    const adminReceipt = await t.query(api.receipts.public.bySlug, {
      slug: 'bossier-admin-item',
    })
    const councilReceipt = await t.query(api.receipts.public.bySlug, {
      slug: 'bossier-council-item',
    })
    expect(adminReceipt?.sourceName).toBe('Bossier City Administrative Council')
    expect(councilReceipt?.sourceName).toBe('Bossier City Council')

    const loadedAdmin = await t.query(internal.receipts.store.loadDocument, {
      documentId: adminDocId,
    })
    const loadedCouncil = await t.query(internal.receipts.store.loadDocument, {
      documentId: councilDocId,
    })
    expect(loadedAdmin?.sourceName).toBe('Bossier City Administrative Council')
    expect(loadedCouncil?.sourceName).toBe('Bossier City Council')

    const retrieved = await t.query(internal.ask.retrieve, {
      question: 'What happened with the special permit administrative review?',
      jurisdictionSlug: 'bossier-parish',
    })
    expect(retrieved.archivedDocs[0]?.sourceName).toBe(
      'Bossier City Administrative Council',
    )
  })

  test('public checks show only coverage facts for the selected place', async ({
    onTestFinished,
  }) => {
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const t = convexTest(schema, modules)
    const args = { place: 'lafayette-parish' } as const
    const unseeded = await t.query(api.sources.store.publicChecks, args)
    expect(unseeded).toContainEqual({
      slug: 'lafayette-parish',
      scheduled: false,
      partial: false,
      failed: false,
    })
    await t.mutation(internal.sources.store.seed, {})
    const sourceId = await t.run(async (ctx) => {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique()
      if (!source) throw new Error('Missing test source')
      await ctx.db.patch('sources', source._id, {
        lastSuccessAt: 2000,
        lastError: 'private diagnostic',
      })
      await ctx.db.insert('ingestionRuns', {
        sourceId: source._id,
        startedAt: 1000,
        finishedAt: 2000,
        docsFound: 1,
        failedExtractions: 1,
        receiptsCreated: 0,
        status: 'succeeded',
      })
      return source._id
    })
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'true')
    const retry = await t.mutation(internal.sources.store.startRun, {
      slug: 'lafayette-parish',
    })
    if (!retry) throw new Error('Expected a retry')
    const row = {
      slug: 'lafayette-parish',
      lastSuccessAt: 2000,
      scheduled: true,
      partial: true,
      failed: false,
    }
    const checks = await t.query(api.sources.store.publicChecks, args)
    expect(checks.find((item) => item.slug === row.slug)).toEqual(row)
    expect(checks.every((item) => item.slug.startsWith('lafayette-'))).toBe(
      true,
    )
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'false')
    const stopped = await t.query(api.sources.store.publicChecks, args)
    expect(stopped.find((item) => item.slug === row.slug)).toEqual({
      ...row,
      scheduled: false,
    })
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'true')
    await t.run((ctx) =>
      ctx.db.patch('sources', sourceId, { status: 'paused' }),
    )
    await t.mutation(internal.sources.store.finishRun, {
      runId: retry.runId,
      status: 'failed',
      error: 'private failure',
    })
    const paused = await t.query(api.sources.store.publicChecks, args)
    expect(paused.find((item) => item.slug === row.slug)).toEqual({
      ...row,
      scheduled: false,
      partial: false,
      failed: true,
    })
  })

  test('health surfaces partial listing/fetch errors and failed stored documents separately from flagged drafts even when source is active', async () => {
    vi.stubEnv('ADMIN_EMAIL', 'owner@example.com')
    const t = convexTest(schema, modules)
    await t.mutation(internal.sources.store.seed, {})
    const ownerUserId = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        googleAccountId: 'g-owner',
        email: 'owner@example.com',
        emailVerified: true,
        createdAt: 0,
        updatedAt: 0,
        lastSignedInAt: 0,
      })
      const lafayette = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique())!
      const lafRunId = await ctx.db.insert('ingestionRuns', {
        sourceId: lafayette._id,
        startedAt: 1000,
        finishedAt: 2000,
        docsFound: 1,
        failedFetches: 1,
        receiptsCreated: 1,
        receiptCounts: { verified: 0, flagged: 1, pending: 0 },
        status: 'succeeded',
        error: 'Council meeting items: Lafayette OnBase timed out after 15s.',
      })
      await ctx.db.patch('sources', lafayette._id, {
        status: 'active',
        lastSuccessAt: 2000,
        lastError:
          'Council meeting items: Lafayette OnBase timed out after 15s.',
      })

      // Active source whose latest run succeeded cleanly with NO lastError,
      // yet still has 2 budget-blocked stored documents in status='failed' and
      // 1 flagged receipt draft (which must NOT inflate failedDocuments).
      const ebr = (await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'ebr-school-board'))
        .unique())!
      await ctx.db.insert('ingestionRuns', {
        sourceId: ebr._id,
        startedAt: 5000,
        finishedAt: 6000,
        docsFound: 0,
        failedFetches: 0,
        receiptsCreated: 0,
        status: 'succeeded',
      })
      await ctx.db.patch('sources', ebr._id, {
        status: 'active',
        lastSuccessAt: 6000,
      })
      await ctx.db.insert('sourceDocuments', {
        sourceId: ebr._id,
        url: 'https://ebr-schools.community.diligentoneplatform.com/document/1',
        title: 'Nov Minutes',
        contentHash: 'h1',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 3000,
        status: 'failed',
        statusDetail: 'Extraction budget_exceeded: sources allowance depleted',
      })
      await ctx.db.insert('sourceDocuments', {
        sourceId: ebr._id,
        url: 'https://ebr-schools.community.diligentoneplatform.com/document/2',
        title: 'Dec Minutes',
        contentHash: 'h2',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 4000,
        status: 'failed',
        statusDetail: 'Extraction budget_exceeded: sources allowance depleted',
      })
      const okDocId = await ctx.db.insert('sourceDocuments', {
        sourceId: ebr._id,
        url: 'https://ebr-schools.community.diligentoneplatform.com/document/3',
        title: 'Oct Minutes',
        contentHash: 'h3',
        extractedText: 'text',
        extractedTextTruncated: false,
        fetchedAt: 2500,
        status: 'extracted',
      })
      await ctx.db.insert('receipts', {
        slug: 'flagged-draft-not-failed-doc',
        sourceId: ebr._id,
        documentId: okDocId,
        jurisdictionSlug: 'east-baton-rouge-parish',
        category: 'contracts_spending',
        headline: 'Flagged draft',
        tldrBullets: ['One.'],
        moneyImpact: { summary: 'Money.' },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: 55,
        heatSignals: ['contract_over_100k'],
        heatReason: 'r',
        heatModelScore: 55,
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Page 1',
            url: 'https://ebr-schools.community.diligentoneplatform.com/document/3',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed',
        reviewState: 'flagged',
        extractionModel: 'google/gemini-4-hydrogen',
        promptVersions: { extraction: 'x', review: 'y' },
        searchText: 'flagged',
      })
      return { userId, lafRunId }
    })

    // Also verify recordDocumentResult tracks extraction failures cleanly.
    await t.mutation(internal.sources.store.recordDocumentResult, {
      runId: ownerUserId.lafRunId,
      reviewStates: [],
      documentFailed: true,
    })

    const owner = t.withIdentity({ subject: ownerUserId.userId })
    const health = await owner.query(api.sources.owner.health, {})
    const lafRow = health.find((row) => row.slug === 'lafayette-parish')!
    expect(lafRow.status).toBe('active')
    expect(lafRow.lastRun?.hasPartialFailure).toBe(true)
    expect(lafRow.lastRun?.failedFetches).toBe(1)
    expect(lafRow.lastRun?.failedExtractions).toBe(1)
    expect(lafRow.lastRun?.error).toContain('Lafayette OnBase timed out')

    const ebrRow = health.find((row) => row.slug === 'ebr-school-board')!
    expect(ebrRow.status).toBe('active')
    expect(ebrRow.lastRun?.hasPartialFailure).toBe(false)
    // Both failed stored docs surfaced even though source is active and latest
    // run succeeded cleanly; the flagged receipt draft is NOT counted here.
    expect(ebrRow.failedDocuments).toEqual({
      count: 2,
      latestTitle: 'Dec Minutes',
      latestDetail: 'Check the sources AI allowance before retrying.',
      latestFetchedAt: 4000,
      scanCapped: false,
    })
    vi.unstubAllEnvs()
  })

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
