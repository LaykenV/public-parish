import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../sources/adapters'
import { SOURCES } from '../sources/registry'
import { sources as capital } from './coverage/capital'
import { sources as north } from './coverage/north'
import { sources as river } from './coverage/river'
import { cityArchive } from './coverage/riverMeetings'
import type { ExtraSource } from './coverage/types'
import { sources as west } from './coverage/west'
import { discoverListing } from './discovery'
import { selectForBackfill, toDiscovery } from './policy'

function htmlSource(
  slug: string,
  rootUrl: string,
  listings: [string, RegExp][],
  otherHosts: string[] = [],
): ExtraSource {
  return {
    slug,
    name: slug,
    jurisdictionSlug: 'louisiana',
    category: 'parish',
    rootUrl,
    allowedHosts: [new URL(rootUrl).hostname, ...otherHosts],
    cadenceHours: 24,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: listings.map(([label, match]) => ({
      kind: 'html',
      label,
      url: rootUrl,
      match,
      linkLimit: 20,
    })),
  }
}

const HTML_FALLBACKS: Array<[string, string, [string, RegExp][], string[]?]> = [
  ['orleans-yacht-harbor', 'https://www.myhmc.com/board-meetings/', [['Agendas', /\/wp-content\/uploads\/(?![^ ]*Jefferson-Parish)[^ ]*Agenda[^ ]*\.pdf /i]]],
  ['orleans-downtown', 'https://downtownnola.com/meetings/', [['Agendas', /\/wp-content\/uploads\/[^ ]*Agenda[^ ]*\.pdf /i]]],
  ['lafayette-carencro', 'https://carencro.org/council-meetings/', [['Agendas', /\/wp-content\/uploads\/\S+\.pdf .*Agenda/i]]],
  ['orleans-french-market', 'https://www.frenchmarket.org/public-notices/', [['Meetings', /\/wp-content\/uploads\/[^ ]*(?:BOD|Board)-(?:Agenda|Minutes)[^ ]*\.pdf /i]]],
  ['orleans-quarter-management', 'https://www.fqmd.org/meetings/', [['Agendas', /\/wp-content\/uploads\/[^ ]*Board[^ ]*Agenda[^ ]*\.pdf /i], ['Minutes', /\/wp-content\/uploads\/[^ ]*Board[^ ]*Minutes[^ ]*\.pdf /i]]],
  ['orleans-algiers', 'https://algiersdevelopment.com/public-notices/', [['Notices', /\/wp-content\/uploads\/[^ ]+\.pdf .*(?:Agenda|Minutes|Notice)/i]]],
  ['ebr-downtown', 'https://downtownbatonrouge.org/meetings', [['Meetings', /\/production\/userphotos\/\S+\.pdf (?:Minutes|Agenda) /i]], ['br-ddd.files.svdcdn.com']],
  ['tangipahoa-sewer-1', 'https://www.tpsd1.com/meetings', [['Agendas', /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Agenda/i], ['Minutes', /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Minutes/i]], ['cdn.prod.website-files.com']],
  ['capital-region-tpc', 'https://crpcla.org/meetings', [['Meetings', /\/s\/(?=\S*TPC)(?=\S*(?:agenda|minutes))\S+\.pdf /i]]],
  ['ouachita-workforce', 'https://www.oppj.org/workforce/', [['Minutes', /\/(?:FB|LWDB81%20Full%20Board)%20Meeting%20Minutes[^ ]+\.pdf[^ ]* Minutes/i]]],
]

// Inline fallbacks for portal formats pruned from coverage/ so row-date
// safeguards stay exercised against discovery.ts and listingDatesRows.ts.
const FALLBACK_SOURCES: ExtraSource[] = [
  ...HTML_FALLBACKS.map(([s, u, l, h]) => htmlSource(s, u, l, h)),
  {
    ...htmlSource('orleans-planning-advisory', 'https://nola.gov/next/city-planning/meetings/', []),
    discover: cityArchive(/\/City-Planning\/Meetings\/[^ ]+\/Planning-Advisory-Committee\/[^ ]+\.pdf\/?/i),
  },
  {
    ...htmlSource('orleans-design-advisory', 'https://nola.gov/next/city-planning/meetings/', []),
    discover: cityArchive(/\/City-Planning\/Meetings\/[^ ]+\/Design-Advisory-Committee\/[^ ]+\.pdf\/?/i),
  },
  {
    ...htmlSource('vermilion-erath', 'https://townoferath.com/home/government/agendas-custom/', []),
    discover: async (source) => {
      const docs = []
      for (const kind of ['agenda', 'minutes'] as const) {
        const url =
          kind === 'agenda'
            ? source.rootUrl
            : new URL('../meeting-minutes-custom/', source.rootUrl).href
        const html = await (await fetch(url)).text()
        for (const card of html.split(/<div\b[^>]*class="list-box"[^>]*>/i).slice(1)) {
          const title = (/<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(card)?.[1] ?? '')
            .replace(/&#8211;/g, '-')
            .trim()
          const file = documentLinks(card, url, /\/wp-content\/uploads\/\d{4}\/\d{2}\/\S+\.pdf Download/i, source.allowedHosts).at(0)
          if (file) {
            const publishedDate = extractPublishedDate('', title)
            docs.push({ ...file, title, recordKind: kind, publishedDate, ...(publishedDate ? {} : { dateConflict: true as const }) })
          }
        }
      }
      return docs
    },
  },
  {
    ...htmlSource('calcasieu-tourism', 'https://www.visitlakecharles.org/about-us/board-of-directors/', [], ['assets.simpleviewinc.com']),
    discover: async (source) =>
      documentLinks(
        await (await fetch(source.rootUrl)).text(),
        source.rootUrl,
        /\/clients\/lakecharles\/\S*(?:Agenda|Minutes)\S*\.pdf /i,
        source.allowedHosts,
      ),
  },
]

function configuration(slug: string) {
  const source = [
    ...capital,
    ...west,
    ...river,
    ...north,
    ...SOURCES,
    ...FALLBACK_SOURCES,
  ].find((s) => s.slug === slug)
  if (!source) throw new Error('Missing fixture source ' + slug)
  return source
}

const asOf = '2026-12-17'

afterEach(() => vi.unstubAllGlobals())

function page(html: string) {
  const request = vi.fn(async () => new Response(html))
  vi.stubGlobal('fetch', request)
  return request
}

async function days(slug: string, html: string, index = 0) {
  const request = page(html)
  const { documents, incomplete } = await discoverListing(
    configuration(slug),
    index,
    asOf,
  )
  expect(request).toHaveBeenCalledTimes(1)
  expect(incomplete).toBe(false)
  return documents.map((d) => d.meetingDay)
}

describe('meeting evidence on the same portal row', () => {
  test('Baker uses the second label for the exact same URL, preserves the first title and honors host, ID and order', async () => {
    const source = configuration('baker-school-board')
    const listing = source.listings[0]
    if (listing.kind !== 'html') throw new Error('Expected Baker HTML')
    const desc = {
      ...listing,
      order: 'desc' as const,
      match: /\/uploads\/application\/files\/[^ ]+\.pdf(?:\?id=\d+)? /i,
    }
    const request = page(
      '<base href="https://other.example/"><base href="/uploads/application/files/">' +
        '<a href="board-agenda-2024-3-12.pdf#p2">Download File</a>' +
        '<a href="board-agenda-2024-3-12.pdf">Board Agenda - 03DEC2024</a>' +
        '<a href="opaque.pdf?id=1">Download File</a>' +
        '<a href="opaque.pdf?id=2">Board Agenda - 01DEC2026</a>' +
        '<a href="https://other.example/uploads/application/files/agenda-12-02-26.pdf">Agenda</a>' +
        '<a href="https://www.bakerschools.org:444/uploads/application/files/agenda-12-02-26.pdf">Agenda</a>' +
        '<template><a href="opaque.pdf?id=1">Board Agenda - 10DEC2026</a></template>',
    )
    const before = await listDocuments(
      source,
      desc,
      new Date(asOf),
      undefined,
      true,
    )
    const { documents, incomplete } = await discoverListing(
      { ...source, listings: [desc] },
      0,
      asOf,
    )
    expect(request).toHaveBeenCalledTimes(2)
    expect(incomplete).toBe(false)
    expect(documents.map((d) => d.meetingDay)).toEqual([
      '2026-12-01',
      undefined,
      '2024-12-03',
    ])
    expect(documents.map(({ meetingDay: _, ...doc }) => doc)).toEqual(
      before.map((row) => toDiscovery(source, row)),
    )
    expect(documents[2].title).toBe(
      'Download File (board-agenda-2024-3-12.pdf)',
    )
    expect(documents[0].publishedDate).toBeUndefined()
    expect(selectForBackfill(documents[0], asOf)).toBe('current')
    expect(selectForBackfill(documents[1], asOf)).toBe('undated')
  })

  const yachtRow = (m: string, f: string) => `<tr><td>${m}</td><td><a href="/wp-content/uploads/${f}.pdf">Agenda</a></td></tr>`
  const brSec = (y: string, l: string) => `<div class="rptr_item-accordion"><h2>${y}</h2><a href="https://br-ddd.files.svdcdn.com/production/userphotos/${l}.pdf">Minutes October 13</a></div>`
  const sewerCard = (h: string, t: string, f: string) => `<div class="blog-card-large"><h5 class="blog-heading">Board Meeting-${h}</h5><div class="heading-extra-small">${t} 5:00 PM</div><a href="https://cdn.prod.website-files.com/62c8815c52f7f3e486feb744/${f}.pdf">Download Meeting Minutes</a></div>`

  test.each<[string, string, string, (string | undefined)[], number?]>([
    [
      'two different meeting labels for one Baker download cannot establish a day',
      'baker-school-board',
      '<a href="/uploads/application/files/scan1515.pdf">Download File</a><a href="/uploads/application/files/scan1515.pdf">Board Agenda - 01DEC2026</a><a href="/uploads/application/files/scan1515.pdf">Board Agenda - 03DEC2026</a>',
      [undefined],
    ],
    [
      'preserves the yacht harbor filter and never invents a day for a monthly row',
      'orleans-yacht-harbor',
      '<div class="panel-default"><span class="fusion-toggle-heading">2024</span><table>' +
        yachtRow('May', 'May-14th-QOL-Agenda') +
        yachtRow('May', 'May-2024-Agenda') +
        yachtRow('May', 'Jefferson-Parish-Agenda-May-14-2024') +
        yachtRow('December', 'MYHMC-Regular-Board-Meeting-Agenda-November-12th-2024-1') +
        '</table></div><table>' +
        yachtRow('May', 'May-15th-QOL-Agenda') +
        '</table>',
      ['2024-05-14', undefined, undefined, undefined],
    ],
    [
      'uses only the line and year containing a Carencro link',
      'lafayette-carencro',
      '<ul><li><span class="accordion-title-wrap">2026 Meetings</span><p>December 16 – <a href="/wp-content/uploads/2026/12/SKM_C360i26121410500.pdf">Agenda</a><br><a href="/wp-content/uploads/2026/12/scan2.pdf">Agenda</a><br>October 9 – <a href="/wp-content/uploads/2026/10/October-12-2026-Council-Briefing.pdf">Agenda</a></p></li></ul>',
      ['2026-12-16', undefined, undefined],
    ],
    [
      'French Market reads a nested list heading and ignores the month of upload',
      'orleans-french-market',
      '<ul><li><strong>Tuesday, October 13, 2026</strong><ul><li><a href="/wp-content/uploads/2026/10/Board-Agenda-October-2026-2.pdf">Agenda</a></li><li><a href="/wp-content/uploads/2026/12/D1-Board-Minutes-October-2026.pdf">Minutes</a></li></ul></li><li><a href="/wp-content/uploads/2026/10/Board-Agenda.pdf">Agenda</a></li></ul>',
      ['2026-10-13', '2026-10-13', undefined],
    ],
    [
      'French Quarter reads past an agenda on the same line but stops at line and block boundaries',
      'orleans-quarter-management',
      '<p>September 28, 2026: <a href="/wp-content/uploads/2026/09/Board-Agenda.pdf">Agenda</a> | <a href="/wp-content/uploads/2026/09/2026.9_Board-Minutes.pdf">Minutes</a><br><a href="/wp-content/uploads/2026/09/Board-Minutes-B.pdf">Minutes</a></p><div><p>October 5, 2026</p><a href="/wp-content/uploads/2026/10/Board-Minutes-C.pdf">Minutes</a></div>',
      ['2026-09-28', undefined, undefined],
      1,
    ],
    [
      'Algiers checks the year printed above the links, even when a minute filename has a year',
      'orleans-algiers',
      '<div class="x-col"><span class="x-text-content-text-primary">March 2025</span><a href="/wp-content/uploads/2025/03/Announcement.pdf">March 21st Notice</a><a href="/wp-content/uploads/2026/03/MAR_21_2026_ADD_-Board_Minutes.pdf">March 21st Minutes</a></div>',
      ['2025-03-21', undefined],
    ],
    [
      'reads the year within the correct Baton Rouge accordion section',
      'ebr-downtown',
      brSec('2026', 'Minutes-October-13') + brSec('2025', 'Minutes-Oct13'),
      ['2026-10-13', '2025-10-13'],
    ],
    [
      'the sewer district title and meeting time must agree',
      'tangipahoa-sewer-1',
      sewerCard('Tuesday December 15, 2026', 'December 15, 2026', 'December 2026 Minutes') +
        sewerCard('Monday August 17, 2026', 'August 5, 2026', 'August 2026 Minutes') +
        sewerCard('January 20, 2026', 'January 20, 2026', 'December 2025 Minutes'),
      ['2026-12-15', undefined, undefined],
      1,
    ],
    [
      'applies the Capital Region event date only to its agenda',
      'capital-region-tpc',
      '<article class="eventlist-event"><h1 class="eventlist-title">TPC Meeting</h1><time class="event-date">Monday, November 16, 2026</time><a href="/s/1Agenda_TPC_Nov2026.pdf">Agenda</a><a href="/s/Minutes_TPC_08-20-2026.pdf">Minutes</a><a href="/s/3-Minutes_TPC-082026.pdf">Minutes</a><a href="/s/Minutes_TPC-092926.pdf">Minutes</a><a href="/s/TPC_Minutes.pdf">Minutes</a><a href="/s/TAC_Agenda.pdf">Agenda</a></article><article class="eventlist-event"><h1 class="eventlist-title">TPC Meeting</h1><time class="event-date" datetime="2026-08-20">Thursday, August 20, 2026</time></article><article class="eventlist-event"><h1 class="eventlist-title">TAC Meeting</h1><time class="event-date" datetime="2026-09-29">Tuesday, September 29, 2026</time></article>',
      ['2026-11-16', '2026-08-20', '2026-08-20', undefined, undefined],
    ],
    [
      'the workforce date comes from its own meeting row and ignores the query stamp',
      'ouachita-workforce',
      '<base href="https://www.oppj.org/"><table><tr><td><span class="agenda-date">06/29/2026</span></td><td><a href="FB Meeting Minutes 062926 (draft).pdf?t=202608261808060">Minutes</a></td></tr><tr><td><span class="agenda-date">02/10/2026</span></td><td><a href="FB Meeting Minutes 021226.pdf">Minutes</a></td></tr></table>',
      ['2026-06-29', undefined],
    ],
  ])('%s', async (_name, slug, html, expected, index = 0) => {
    expect(await days(slug, html, index)).toEqual(expected)
  })

  test('requires the official rescheduling heading and keeps other Downtown disagreements open', async () => {
    const article = (heading: string, filename: string) =>
      `<article><h3>${heading}</h3><a href="/wp-content/uploads/2026/12/${filename}.pdf">Agenda</a></article>`
    const moved = '1.DDD-Board-Agenda-December-1-2026'
    expect(
      await days(
        'orleans-downtown',
        article('December 9, 2026', moved) +
          article('December 9, 2026', 'Committee-Agenda-December-1-2026') +
          article('December 10, 2026', 'Committee-Agenda') +
          '<article><a href="/wp-content/uploads/2026/12/Agenda.pdf">Agenda</a></article>',
      ),
    ).toEqual(['2026-12-09', undefined, '2026-12-10', undefined])
    expect(await days('orleans-downtown', article('December 11, 2026', moved))).toEqual([undefined])
  })
})

describe('existing discovery safeguards', () => {
  test('Erath requires independent dates for a pair of monthly headings and leaves a lone or contradictory file open', async () => {
    const card = (title: string, name: string) =>
      '<div class="list-box"><h3>' +
      title +
      '</h3><a href="/wp-content/uploads/2026/12/' +
      name +
      '.pdf">Download</a></div>'
    const agendas =
      card('Agenda – June 2021', 'AGENDAJUNE142021') +
      card('Agenda – January 2021', 'Agenda-2020-01-13') +
      card('Agenda –May, 26 2026', 'Agendamay26specialmeeting') +
      card('Agenda – May 2021', 'AGENDAMAY102021')
    const minutes =
      card('Minutes June 2021', 'June142021mins') +
      card('Minutes January 2020', 'Minutes-2020-01-13') +
      card('Minutes June12, 2023', 'June122023mins') +
      card('Minutes May 2021', 'May112021mins')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(url.endsWith('/agendas-custom/') ? agendas : minutes),
      ),
    )
    const out = await discoverListing(configuration('vermilion-erath'), 0, asOf)
    expect(out.documents.map((d) => d.meetingDay)).toEqual([
      '2021-06-14',
      undefined,
      '2026-05-26',
      undefined,
      '2021-06-14',
      undefined,
      '2023-06-12',
      undefined,
    ])
    expect(
      out.documents.every(
        (d) => !d.publishedDate && !d.postedDay && !d.revisedDay,
      ),
    ).toBe(true)
  })

  test('does not assign the approval agenda date to minutes classified after the city loader runs', async () => {
    const source = configuration('orleans-planning-advisory')
    const url = '/getattachment/NEXT/City-Planning/Meetings/Current-Year/2026/'
    page(
      '<a href="' +
        url +
        'November/Planning-Advisory-Committee/11-11-2026-2-00-00-PM/2-10-7-26-Minutes.pdf/">Item 1. Adoption of Minutes for 10.7.26</a>' +
        '<a href="' +
        url +
        'December/Planning-Advisory-Committee/12-9-2026-2-00-00-PM/2-Item-1-11-11-26-Minutes.pdf/">Item 1. Adoption of the minutes from the 11/11/26 PAC meeting</a>',
    )
    const result = await discoverListing(source, 0, asOf)
    expect(result.documents[0]).toMatchObject({
      recordKind: 'minutes',
      meetingDay: '2026-10-07',
      publishedDate: '2026-11-11',
    })
    expect(result.documents[1].meetingDay).toBeUndefined()
    expect(result.incomplete).toBe(true)
  })

  test('uses the meeting on the Design Advisory Committee minutes, not the later draft stamp', async () => {
    const link =
      '/getattachment/NEXT/City-Planning/Meetings/Current-Year/2026/August/Design-Advisory-Committee/8-19-2026-12-00-00-PM/July-15-2026-Meeting-Minutes_Draft-7-17-2026.pdf/'
    expect(
      await days(
        'orleans-design-advisory',
        '<a href="' + link + '">Draft Minutes 7.15.26</a>',
      ),
    ).toEqual(['2026-07-15'])
  })

  test('adds Lake Charles calendar evidence only to returned URLs, without changing the regional sort or posting hints', async () => {
    const base =
      'https://assets.simpleviewinc.com/simpleview/image/upload/v1/clients/lakecharles/'
    const link = (file: string, title: string) =>
      '<a href="' + base + file + '.pdf">' + title + '</a>'
    const agendas =
      link('February_2026_Agenda', 'Agenda') +
      link('02_2026_VLC_Board_Meeting_Minutes', 'Minutes')
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response(agendas))
      .mockResolvedValueOnce(
        new Response(
          '<ul><li>February 26, 2026: ' +
            agendas +
            link('other_Agenda', 'Agenda') +
            '</li></ul>',
        ),
      )
    vi.stubGlobal('fetch', request)
    const { documents, incomplete } = await discoverListing(
      configuration('calcasieu-tourism'),
      0,
      asOf,
    )
    expect(incomplete).toBe(false)
    expect(
      documents.map((d) => [d.recordKind, d.meetingDay, d.publishedDate]),
    ).toEqual([
      ['agenda', '2026-02-26', undefined],
      ['minutes', '2026-02-26', undefined],
    ])
  })

  test('keeps the selected files and reports an incomplete listing when the supplemental calendar fails', async () => {
    const config = configuration('calcasieu-tourism')
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          '<a href="https://assets.simpleviewinc.com/clients/lakecharles/February_2026_Agenda.pdf">Agenda</a>',
        ),
      )
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
    vi.stubGlobal('fetch', request)
    const out = await discoverListing(config, 0, asOf)
    expect(out.incomplete).toBe(true)
    expect(out.documents).toHaveLength(1)
    expect(out.documents[0].meetingDay).toBeUndefined()
  })

  test('leaves loader metadata, prior dates, conflicting rows and distinct versions intact', async () => {
    const base = configuration('vermilion-erath')
    const url = base.rootUrl + 'Nov92026mins.pdf'
    const row = {
      url,
      title: 'Minutes',
      recordKind: 'minutes' as const,
      officialId: 'board:revision:2',
      publishedDate: '2026-12-01',
      postedDay: '2026-12-02',
      revisedDay: '2026-12-03',
    }
    const source: ExtraSource = {
      ...base,
      listings: [],
      discover: async () => [
        row,
        {
          ...row,
          url: url + '?rev=3',
          officialId: 'board:revision:3',
          meetingDay: '2026-11-10',
        },
        { ...row, url: url + '?rev=4', dateConflict: true },
      ],
    }
    const { documents } = await discoverListing(source, 0, asOf)
    expect(documents).toHaveLength(3)
    expect(documents[0]).toEqual({ ...row, meetingDay: '2026-11-09' })
    expect(documents[1].meetingDay).toBe('2026-11-10')
    expect(documents[2]).toMatchObject({
      postedDay: row.postedDay,
      revisedDay: row.revisedDay,
    })
    expect(documents[2].meetingDay).toBeUndefined()
    expect(documents[2].publishedDate).toBeUndefined()
    expect(row).not.toHaveProperty('meetingDay')
  })

  test('stops on partial responses, blocked pages and redirects outside the source', async () => {
    const source = configuration('baker-school-board')
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('part', { status: 206 }))
      .mockResolvedValueOnce(
        new Response('<title>Additional Verification Required</title>'),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://other.example/board' },
        }),
      )
    vi.stubGlobal('fetch', request)
    await expect(discoverListing(source, 0, asOf)).rejects.toThrow(/206/)
    await expect(discoverListing(source, 0, asOf)).rejects.toThrow(
      /access check|bot check/,
    )
    await expect(discoverListing(source, 0, asOf)).rejects.toThrow(
      /allowed hosts/,
    )
    expect(request).toHaveBeenCalledTimes(3)
  })
})
