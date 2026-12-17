import { afterEach, expect, test, vi } from 'vitest'

import { hostAllowed } from '../../sources/http'
import { SOURCES } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { authority } from '../policy'
import { sources } from './capital'

const checkDay = '2026-12-17'
function source(slug: string) {
  const config = sources.find((s) => s.slug === slug)
  if (!config) throw new Error('Missing test source ' + slug)
  return config
}
function list(slug: string, index = 0, asOf = checkDay) {
  return discoverListing(source(slug), index, asOf)
}
function respond(
  handler: (url: string, init: RequestInit) => string | Response,
) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const result = handler(url, init)
    return typeof result === 'string' ? new Response(result) : result
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

test('keeps all new listings private, in the four parishes and on approved hosts', () => {
  const parishes = new Set([
    'ascension-parish',
    'east-baton-rouge-parish',
    'livingston-parish',
    'tangipahoa-parish',
  ])
  const slugs = [...SOURCES, ...sources].map((s) => s.slug)
  expect(new Set(slugs).size).toBe(slugs.length)
  for (const config of sources) {
    expect(parishes.has(config.jurisdictionSlug)).toBe(true)
    expect(config.firecrawl).toBe('never')
    expect(!!config.discover).toBe(!config.listings.length)
    expect(hostAllowed(config.rootUrl, config.allowedHosts)).toBe(true)
    expect(config.allowedHosts.every((h) => !h.includes('*'))).toBe(true)
    for (const item of config.listings) {
      if (item.kind === 'html')
        expect(hostAllowed(item.url, config.allowedHosts)).toBe(true)
    }
  }
})

test('adds the rural fire board separately from both finance committees', () => {
  const listing = source('tangipahoa-rural-fire-2').listings[0]
  if (listing.kind !== 'civicclerk_json') throw Error('Expected CivicClerk')
  expect(
    listing.eventFilter?.test('2026-12-09 TP Rural Fire No. 2 *SPECIAL*'),
  ).toBe(true)
  expect(
    listing.eventFilter?.test('2026-11-23 TPRFP #2 Finance Committee'),
  ).toBe(false)
  expect(listing.eventFilter?.test('2026-12-14 TPC Finance Committee')).toBe(
    false,
  )
  const packets = source('ascension-council-packets').listings[0]
  if (packets.kind !== 'civicclerk_json') throw Error('Expected CivicClerk')
  expect(packets.fileTypeFilter?.test('Agenda Packet')).toBe(true)
  expect(packets.fileTypeFilter?.test('Agenda')).toBe(false)
  expect(packets.fileTypeFilter?.test('Minutes')).toBe(false)
})

test('keeps district finances separate from calendars, requests and oversized budget books', async () => {
  const upload = '/wp-content/uploads/2026/05/'
  const finance = '/uploads/files/Departments-and-Services/Finance/'
  const business = '/Departments/Operations/Business/'
  const samples = [
    ['ebr-school-finances', upload + 'Revised-Budget-Book-2025-2026.pdf'],
    [
      'baker-school-finances',
      finance +
        'cityofbakerschoolboard2022-2023auditreport.pdf?v=1717081224277',
    ],
    [
      'zachary-school-finances',
      '/Documents' + business + 'GeneralFundBudget26_27Adopted6_23_26.pdf',
    ],
  ]
  const links = [
    ...samples.map(([, path]) => path),
    upload + 'FY27-General-Fund-Budget-Booklet-for-Submission.pdf',
    finance + 'doc091026-09102026135105-002.pdf',
    '/Forms' + business + 'PurchasingRequest_2026.pdf',
  ]
  respond(() => links.map((path) => `<a href="${path}">Download</a>`).join(''))
  for (const [slug, path] of samples) {
    const { documents } = await list(slug)
    expect(documents.map((doc) => doc.url)).toEqual([
      new URL(path, source(slug).rootUrl).href,
    ])
  }
})

test('keeps Baker planning posts separate from site-wide council links and bounds the archive', async () => {
  const root = 'https://cityofbakerla.com'
  const calendar =
    '/wp-content/uploads/2026/02/Scheduled-Council-Meetings-2027.pdf'
  const pdf =
    '/wp-content/uploads/2026/11/Planning-and-Zoning-Commission-Agenda-11-26-2026.pdf'
  const mock = respond((url) =>
    url.includes('/cat_doc/')
      ? [26, 12, 10, 9, 8]
          .map(
            (day) =>
              `<a href="/ova_doc/nov-${day}-2026/">November ${day}, 2026 Agenda</a>`,
          )
          .join('')
      : `<a href="${pdf}">download</a>
        <a href="${calendar}">Council</a>
        <a href="/wp-content/uploads/2026/11/Council-Agenda-11-24-2026.pdf">Agenda</a>`,
  )
  const { documents } = await list('baker-planning')
  expect(mock).toHaveBeenCalledTimes(5)
  expect(documents.map((doc) => doc.url)).toEqual([root + pdf])
  expect(documents[0].recordKind).toBe('agenda')
})

test('checks the sheriff’s public indexes without assigning the upload day to a meeting', async () => {
  const base = 'https://www.ebrso.org/wp-content/uploads/2026/05/'
  const minutes = base + 'MINUTES-Millage-Adoption-2026-Tax-Roll.pdf'
  const notice = base + 'Public-Notice-5-18-2026.pdf'
  const mock = respond((url) => {
    const files =
      new URL(url).searchParams.get('search') === 'minutes'
        ? [minutes, minutes + '?temp=1', base + 'Minutes-Staff.pdf']
        : [
            notice,
            'https://elsewhere.example/Public-Notice.pdf',
            base + 'other.pdf',
          ]
    return JSON.stringify(
      files.map((source_url) => ({
        source_url,
        date: '2026-06-01T12:00:00',
      })),
    )
  })
  const { documents } = await list('ebr-sheriff')
  expect(mock).toHaveBeenCalledTimes(2)
  expect(documents.map((doc) => doc.url)).toEqual([minutes, notice])
  expect(documents[0].recordKind).toBe('minutes')
  expect(documents.every((doc) => !doc.meetingDay && !doc.publishedDate)).toBe(
    true,
  )
})

test('flags a missing sheriff index while keeping the other public records', async () => {
  const link =
    'https://www.ebrso.org/wp-content/uploads/2026/10/EBRSO_JAG26_Public-Notice.pdf'
  respond((url) =>
    url.includes('search=minutes')
      ? new Response('Unavailable', { status: 403 })
      : JSON.stringify([{ source_url: link }]),
  )
  const { documents, incomplete } = await list('ebr-sheriff')
  expect(incomplete).toBe(true)
  expect(documents.map((doc) => doc.url)).toEqual([link])
})

test('matches bid opening sheets to their own projects without inferring an award or meeting date', async () => {
  const row = (project: string, href?: string) =>
    `<div class='divTableHead'>Date:</div><div class='divTableCell'>December 15, 2026</div>
    <div class='divTableHead'>Description:</div><div class='divTableCell'>${project}</div>
    ${href ? `<a href="${href}">View Bid Results as Read</a>` : ''}`
  respond((url) =>
    url.endsWith('/bids.asp')
      ? row('Wastewater plant doors')
      : row('No tabulation') +
        row(
          'Library windows, pre-bid visit May 5, 2026',
          'loadbidresults.asp?GetBid=19348',
        ) +
        row(
          'Road resurfacing',
          'https://example.com/dept/purchase/loadbidresults.asp?GetBid=9',
        ),
  )
  const { documents, incomplete } = await list('ebr-purchasing')
  expect(incomplete).toBe(true)
  expect(documents).toHaveLength(2)
  expect(documents[0].url).toBe(source('ebr-purchasing').rootUrl)
  expect(documents[1]).toMatchObject({
    url: 'https://city.brla.gov/dept/purchase/loadbidresults.asp?GetBid=19348',
    title: 'Bid tabulation as read, Library windows, pre-bid visit May 5, 2026',
    recordKind: 'other',
  })
  expect(documents[1].meetingDay).toBeUndefined()
  expect(documents[1].publishedDate).toBeUndefined()
})

test('distinguishes PARDS agenda and minutes even with opaque scanner filenames', async () => {
  const base = '/wp-content/uploads/2026/12/'
  respond(
    () =>
      `<h5>Meeting Minutes</h5><ul><li><a href="${base}2360_001.pdf">October 2026</a></li></ul>
    <h5 class="heading">Agendas</h5>
    <a href="${base}2340_001.pdf">December 2026</a>
    <a href="${base}2277_001.pdf">Budget &amp; Finance Committee Meeting October 2026</a>
    <h4>Other downloads</h4><a href="${base}map.pdf">Map</a>`,
  )
  const { documents } = await list('livingston-recreation-3')
  expect(documents.map((doc) => doc.recordKind)).toEqual([
    'agenda',
    'minutes',
    'agenda',
  ])
  expect(documents[0].title).toContain('December 2026')
  expect(documents[2].title).toContain('Finance Committee')
  expect(documents.every((doc) => !doc.meetingDay)).toBe(true)
})

test('retains 2026 results when the default planning page starts in 2027', async () => {
  const mock = respond((url) =>
    url.includes('year=2027')
      ? '<a href="/AgendaCenter/ViewFile/Agenda/_01252027-2508">Preliminary Planning Commission Agenda</a>'
      : '<a href="/AgendaCenter/ViewFile/Agenda/_12142026-2473">Planning Commission Agenda with results</a>',
  )
  const result = await list('ebr-planning')
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({
    officialId: 'civic:2473',
    recordKind: 'agenda',
    meetingDay: '2026-12-14',
  })
  expect(mock.mock.calls.map(([url]) => url.split('?')[1])).toEqual([
    'year=2026&catID=12',
    'year=2027&catID=12',
  ])
  expect(
    authority(
      'east-baton-rouge-parish',
      'east-baton-rouge-parish:1',
      result.documents[0],
    ),
  ).toBe('ebr-planning')
})

test('pairs the preservation minutes with the correct date and leaves the agenda post date off them', async () => {
  respond(
    () => `<table><tr><td><h3 id="_11042026-2472">Nov 4, 2026 Posted October 29, 2026</h3>
    <a href="/AgendaCenter/ViewFile/Agenda/_11042026-2472">Historic Preservation Commission Agenda with results</a></td>
    <td><a href="/AgendaCenter/ViewFile/Minutes/_11042026-2472"><img></a></td></tr></table>`,
  )
  const { documents } = await list('ebr-hpc', 1)
  expect(documents).toHaveLength(1)
  expect(documents[0]).toMatchObject({
    recordKind: 'minutes',
    meetingDay: '2026-11-04',
    officialId: 'civic:2472',
  })
  expect(documents[0].postedDay).toBeUndefined()
})

test('filters Denham Springs by exact authority and file type, including late minutes', async () => {
  const agenda =
    '/Documents/Meetings/Agendas/2026/20261208_Agenda_CityCouncil.pdf'
  const minutes =
    '/Documents/Meetings/Minutes/2026/20261208_Minutes_City_Council.pdf'
  const calendar = [
    { Type: 'City Council', AgendaFilePath: agenda, FilePath: minutes },
    {
      Type: 'Sewer District',
      AgendaFilePath:
        '/Documents/Meetings/Agendas/2026/20260811_Agenda_SewerDistrict.pdf',
    },
    { Type: 'City Council', FilePath: null, AgendaFilePath: null },
    {
      Type: 'City Council',
      FilePath:
        '/Documents/Meetings/Minutes/2024/20240813_Minutes_CityCouncil.doc',
    },
    { Type: 'City Council', FilePath: 'https://unlisted.invalid/record.pdf' },
    { Type: 'City Council', FilePath: agenda },
    {
      Type: 'City Council',
      FilePath: '/Documents/Meetings/Minutes/2026/20260231_wrong.pdf',
    },
  ]
  respond(
    () =>
      '<script>let monthlyMinutes = ' + JSON.stringify(calendar) + ';</script>',
  )
  const result = await list('denham-springs-council')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-08'],
    ['minutes', '2026-12-08'],
  ])
  expect(
    (await list('denham-springs-sewer')).documents.map((d) => d.meetingDay),
  ).toEqual(['2026-08-11'])
})

test('does not treat a foreign school, calendar row or unsupported attachment as a meeting record', async () => {
  respond(
    () => `<span id="ContentPlaceHolder1_MeetingGrid_sptxt_0_0" title="12/17/2026 - 05:00 PM">Special Board Meeting</span>
    <a onclick='ViewMeeting("36031128","6579","1","0","P",event);'>Board</a>`,
  )
  const { documents } = await list('livingston-school-board')
  expect(documents).toHaveLength(1)
  expect(documents[0]).toMatchObject({
    url: source('livingston-school-board').rootUrl,
    recordKind: 'other',
  })
  expect(documents[0].meetingDay).toBeUndefined()
  await expect(list('central-community-school-board')).rejects.toThrow(
    /calendar/,
  )
})

test('uses the redirected school filename when the regular meeting caption links to policy minutes', async () => {
  const id = '5d7d3863-6517-451f-ae19-3cb869a87e2f'
  const finalUrl =
    'https://resources.finalsite.net/images/v1796075401/apsborg/file/MinutesPolicy11-17-2026.pdf'
  const mock = respond((url, init) => {
    if (init.method === 'HEAD')
      return url === finalUrl
        ? new Response(null)
        : new Response(null, { status: 302, headers: { Location: finalUrl } })
    return `<a data-file-name="MinutesPolicy11-17-2026.pdf" href="/fs/resource-manager/view/${id}">Regular Meeting Minutes</a>
      <a data-file-name="MinutesPolicy11-17-2026.pdf" href="/fs/resource-manager/view/${id}">Policy Committee</a>
      <a data-file-name="4BCBHMinutesofSchoolBoardMeetings-Final.pdf" href="/fs/resource-manager/view/00000000-0000-0000-0000-000000000000">School Board policy</a>`
  })
  const { documents, incomplete } = await list('ascension-school-board')
  expect(incomplete).toBe(false)
  expect(documents).toHaveLength(1)
  expect(documents[0]).toMatchObject({
    url: finalUrl,
    meetingDay: '2026-11-17',
    recordKind: 'minutes',
  })
  expect(documents[0].title).not.toMatch(/Regular Meeting/)
  expect(mock).toHaveBeenCalledTimes(3)
})

test('keeps blocked discovery incomplete and does not recycle the December packet in a later year', async () => {
  const mock = respond(() => new Response('', { status: 403 }))
  const result = await list('ascension-school-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => new URL(d.url).hostname)).toEqual(
    Array(3).fill('resources.finalsite.net'),
  )
  expect(
    (await list('ascension-school-board', 0, '2027-04-01')).documents,
  ).toEqual([])
  expect(mock).toHaveBeenCalledTimes(4)
})

test('follows public Drive PDF rows only and reports a folder at the first-page limit', async () => {
  const table = Array.from({ length: 50 }, (_, i) => {
    const id = 'public_document_identifier_' + i
    const label =
      i === 0
        ? '8-10-26.pdf PDF Shared'
        : i === 1
          ? '11-9-26.pdf PDF Shared'
          : 'Meeting notice.docx Word Shared'
    return `<tr data-id="${id}"><td aria-label="${label}"></td></tr>`
  }).join('')
  respond(() => table)
  const result = await list('ponchatoula-minutes')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    '2026-11-09',
    '2026-08-10',
  ])
  expect(result.documents.every((d) => d.recordKind === 'minutes')).toBe(true)
  expect((await list('central-school-budget')).documents).toEqual([])
})

test('separates the visitor bureau from its committees and the public benefit corporation', async () => {
  const base = 'https://visit-baton-rouge.s3.amazonaws.com/images/'
  const file = (name: string) =>
    '<a href="' + base + name + '.pdf?v=3">December 10, 2026</a>'
  const board = (name: string) => file('files/Board-Meeting-Files/' + name)
  respond(() =>
    [
      '<h2>Board Meeting Notices And Agendas:</h2>',
      board('2026-board-agenda'),
      '<h2>Board Meeting Minutes:</h2>',
      board('recent-board-minutes'),
      '<h2>2027 Visit Baton Rouge Budget Adoption Notice:</h2>',
      board('hearing'),
      '<h2>2027 Budget Act Notice – VBR-232 Lafayette, Inc.</h2>',
      board('pbc-budget'),
      '<h2>Vbr-232 Lafayette, Inc. Meeting Minutes:</h2>',
      file('files/Minutes-10.22.26'),
      '<h2>Finance Committee Meeting Minutes:</h2>',
      board('committee'),
      '<h2>Personnel Committee Meeting Minutes:</h2>',
      board('personnel'),
      '<h2>Raising Cane&#039;s River Center Selection Committee Meeting Notices And Agendas:</h2>',
      board('selection'),
      '<h2>Raising Cane’s River Center Management RFP</h2>',
      file('River-Center-RFP-Files/Plans'),
    ].join(''),
  )
  const root = await list('visit-br-board')
  expect(root.documents.map((d) => d.recordKind)).toEqual([
    'agenda',
    'minutes',
    'other',
  ])
  expect(root.documents.every((d) => d.meetingDay === '2026-12-10')).toBe(true)
  const civic = await list('visit-br-lafayette')
  expect(civic.documents.map((d) => d.recordKind)).toEqual(['other', 'minutes'])
  expect(civic.documents[1].url).toContain('/files/Minutes-')
  for (const [slug, fileName] of [
    ['finance', 'committee'],
    ['personnel', 'personnel'],
    ['selection', 'selection'],
    ['procurement', 'Plans'],
  ]) {
    const { documents } = await list('visit-br-' + slug)
    expect(documents).toHaveLength(1)
    expect(documents[0].url.endsWith('/' + fileName + '.pdf?v=3')).toBe(true)
  }
})

test('leaves the Lane executive committee agenda undated under a mismatched minutes link', async () => {
  respond(() =>
    [
      '<a href="/hubfs/Board%20of%20Commissioners/12-07-2026%20Updated%20Board%20Meeting%20Agenda.pdf">Updated Meeting Agenda - 12-7-2026</a>',
      '<a href="/hubfs/Board%20of%20Commissioners/Executive%20Committee%20of%20the%20Board%20Meeting%20Agenda-%20May%2013%202026.pdf">June 29, 2026</a>',
      '<a href="/hubfs/Board%20of%20Commissioners/11-16-2026%20Board%20of%20Commissioners%20Meeting%20Minutes.pdf">November 16, 2026</a>',
      '<a href="/hubfs/Patient%20Handbook.pdf">Handbook</a>',
    ].join(''),
  )
  const result = await list('lane-regional')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-07'],
    ['minutes', '2026-11-16'],
    ['agenda', undefined],
  ])
  expect(result.documents[2].publishedDate).toBeUndefined()
})

test('uses the Livingston tourism public list, excludes Word files and keeps both meetings', async () => {
  const mock = respond(() =>
    JSON.stringify({
      monthlyMinutes: [
        [
          {
            Date: 'Tue. Nov. 17, 2026',
            AgendaFilePath:
              '/Documents/MonthlyMinutesAgendas/Agenda November.docx',
          },
          {
            Date: 'Tue. Oct. 20, 2026',
            FilePath:
              '/Documents/MonthlyMinutes//Approved Minutes October 20, 2026_a.pdf',
          },
          {
            Date: 'Tue. Oct. 20, 2026',
            FilePath:
              '/Documents/MonthlyMinutes//Approved Minutes Public Budget Meeting October 20, 2026_b.pdf',
          },
          {
            Date: 'Tue. Aug. 25, 2026',
            AgendaFilePath:
              '/Documents/MonthlyMinutesAgendas/Meeting Agenda.pdf',
          },
          {
            Date: 'Tue. Mar. 17, 2026',
            FilePath:
              '/Documents/MonthlyMinutes//Approved March Minutes 2025_c.pdf',
          },
          {
            Date: 'Tue. Oct. 20, 2026',
            FilePath: 'https://outside.invalid/minutes.pdf',
          },
        ],
      ],
    }),
  )
  const result = await list('livingston-tourism')
  expect(mock.mock.calls.map(([url]) => url)).toEqual([
    'https://livingstontourism.com/MonthlyMinutes/GetAllMonthlyMinutes',
  ])
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['minutes', '2026-10-20'],
    ['agenda', '2026-08-25'],
    ['minutes', undefined],
    ['minutes', undefined],
  ])
  expect(result.documents[2].url).toContain('Budget%20Meeting')
  expect(result.documents[2].publishedDate).toBeUndefined()
})

test('keeps the recreation district apart from the city and holds changed dates', async () => {
  const files = '/RecDeskPortal/Portals/1161/'
  respond(() =>
    [
      '<a href="' + files + '01.15.2026%20Agenda.pdf">1.20.2026 - Agenda</a>',
      '<a href="' +
        files +
        'Meeting%20Cancellation%20Notice.pdf">2.19.2026 Meeting Cancelled</a>',
      '<a href="' +
        files +
        '02.19.2026%20Agenda.pdf">2.19.2026 Agenda Rescheduled to 2.26.2026</a>',
      '<a href="' +
        files +
        'Regular%20Meeting%208.20.2026.pdf">08.20.2026 Regular Meeting Minutes</a>',
      '<a href="' + files + '9.17.2026%20Agenda.pdf">09.17.2026 Agenda</a>',
      '<a href="' + files + 'decorum.pdf">Rules of Decorum</a>',
      '<a href="/RecDeskPortal/Portals/999/agenda.pdf">Another board agenda</a>',
    ].join(''),
  )
  const { documents } = await list('ponchatoula-recreation')
  expect(documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-09-17'],
    ['minutes', '2026-08-20'],
    ['other', '2026-02-19'],
    ['agenda', undefined],
    ['other', undefined],
  ])
  expect(documents.slice(-2).every((d) => !d.publishedDate)).toBe(true)
})

test('checks the board calendar against the text in at most five Hood agendas', async () => {
  const origin = 'https://www.hoodmemorial.com/event/'
  const mock = respond((url) => {
    if (url.endsWith('sitemap.xml')) {
      const entry = (location: string, day: number) =>
        '<url><loc>' +
        location +
        '</loc><lastmod>2026-10-0' +
        day +
        'T00:00:00Z</lastmod></url>'
      return (
        entry('https://outside.invalid/event/notice-of-public-meeting-99', 9) +
        entry(origin + 'nursing-award', 8) +
        Array.from({ length: 6 }, (_, i) =>
          entry(origin + 'notice-of-public-meeting-' + i, i + 1),
        ).join('')
      )
    }
    if (url.endsWith('-2')) return new Response('', { status: 404 })
    if (url.endsWith('-1')) return '<p>Board news</p>'
    const day = url.endsWith('-5') ? 'November 3, 2026' : 'October 3, 2026'
    return (
      '<h3 class="event-heading-date">' +
      day +
      '</h3><p>BOARD OF COMMISSIONERS MEETING AGENDA</p><p>Date: Tuesday,October 3, 2026</p>'
    )
  })
  const result = await list('hood-memorial')
  expect(result.incomplete).toBe(true)
  expect(mock).toHaveBeenCalledTimes(6)
  expect(mock.mock.calls.slice(1).map(([url]) => url.slice(-1))).toEqual([
    '5',
    '4',
    '3',
    '2',
    '1',
  ])
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    undefined,
    '2026-10-03',
    '2026-10-03',
  ])
  expect(result.documents[0].publishedDate).toBeUndefined()
})

test('reads the mosquito board day outside the link and recognizes cancellations and approved minutes', async () => {
  const mock = respond((url) =>
    url.endsWith('board-meetings/')
      ? '<li><a href="/wp-content/uploads/2026/09/July-08-2026-approved.pdf">July 08, 2026</a></li>'
      : '<li>November 18, 2026 &#8211; <a href="/wp-content/uploads/2026/11/November-Meeting-Cancelled.pdf">Meeting Canceled</a></li>' +
        '<li>December 15, 2026 &#8211; <a href="/wp-content/uploads/2026/11/Hearing.pdf">Agenda</a></li>' +
        '<li>December 19, 2026 <a href="https://outside.invalid/Portals/0/file.pdf">Agenda</a></li>',
  )
  const result = await list('tangipahoa-mosquito')
  expect(mock).toHaveBeenCalledTimes(2)
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-15'],
    ['minutes', '2026-07-08'],
    ['other', '2026-11-18'],
  ])
})

test('does not infer the tourism board date from a superseded agenda filename', async () => {
  respond(() =>
    [
      '<a href="/Portals/0/Documents/Agendas/Agenda%20October%2021,%202026.pdf">October 2026</a>',
      '<a href="/Portals/0/Documents/Agendas/Agenda%20September%2016,%202026.pdf">September 2026</a>',
      '<a href="/Portals/0/Documents/Minutes/Minutes%2009-23-2026.pdf">September 2026</a>',
      '<a href="/Portals/0/Documents/Minutes/Minutes%2008-19-2026.pdf">August 2026</a>',
    ].join(''),
  )
  const result = await list('tangipahoa-tourism')
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-10-21'],
    ['minutes', '2026-09-23'],
    ['agenda', undefined],
    ['minutes', '2026-08-19'],
  ])
  expect(result.documents[2].publishedDate).toBeUndefined()
})

test('reads Hammond agenda content and never dates earlier minutes by the later filename', async () => {
  const mock = respond((url) =>
    url.includes('/category/')
      ? '<a href="/hammond-city-council-agenda-december-8-2026/">Hammond City Council Agenda December 8, 2026</a>'
      : `<a href="/wp-content/uploads/2022/09/5-3-2022-map.pdf">District map</a>
      <main><a href="/wp-content/uploads/2026/12/12-8-2026minutes.pdf">Approval of Minutes of November 10, 2026 Meeting.</a>
      <a href="/wp-content/uploads/2026/12/12-8-2026intro.pdf">Proposed ordinance</a>
      <a href="/wp-content/uploads/2026/12/12-8-2026mintues.pdf">Approval of Minutes of December 8, 2026 Meeting.</a>
      <a href="https://outside.invalid/wp-content/uploads/2026/12/12-8-2026.pdf">External</a></main>`,
  )
  const { documents, incomplete } = await list('hammond-council')
  expect(incomplete).toBe(true)
  expect(documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-08'],
    ['minutes', '2026-11-10'],
    ['other', '2026-12-08'],
    ['minutes', undefined],
  ])
  expect(documents[3].publishedDate).toBeUndefined()
  expect(mock).toHaveBeenCalledTimes(2)
})

test('bounds nested city folders and only emits files from the correct Central account', async () => {
  const area = '/documents/archives/city-council-minutes-and-agendas/2026/'
  const asset =
    'https://files-backend.assets.thrillshare.com/documents/asset/uploaded_file/3989/Central/7e2c6673-93d4-4691-b66a-b0cbbd3118d3/'
  const mock = respond((url) => {
    if (url === source('central-council').rootUrl)
      return JSON.stringify([
        area + '25460282',
        '/documents/archives/resolutions/2026/25460767',
      ])
    if (url.endsWith('25460282'))
      return JSON.stringify(
        Array.from(
          { length: 6 },
          (_, i) => area + '12.' + (i + 1) + '.2026/' + (33065222 + i),
        ),
      )
    return JSON.stringify([
      asset + '12.6.26-City-Council-Agenda.pdf?disposition=inline',
      asset.replace('/3989/', '/9999/') + 'other-agenda.pdf?disposition=inline',
      asset + 'construction-plan.pdf?disposition=inline',
    ])
  })
  const { documents } = await list('central-council')
  expect(mock).toHaveBeenCalledTimes(6)
  expect(documents).toHaveLength(1)
  expect(documents[0]).toMatchObject({
    recordKind: 'agenda',
    meetingDay: '2026-12-06',
  })
})

test('rejects a 200 client challenge and a redirect outside the exact allowlist', async () => {
  respond(() => '<title>Client Challenge</title>')
  await expect(list('central-budget')).rejects.toThrow(/blocked/)
  const mock = respond(
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://third-party.invalid/page' },
      }),
  )
  await expect(list('denham-springs-council')).rejects.toThrow(/outside/)
  expect(mock).toHaveBeenCalledTimes(1)
})

test('keeps Livingston commission minutes separate and drops temporary links', async () => {
  const base =
    'https://cdn.myocv.com/ocvapps/a128970754/fileGalleries/68829d97e8b4b43fb800e7e4/'
  const entries = [
    {
      title: 'May 7, 2026 | Planning Commission | MINUTES',
      date: { sec: 1 },
      type: 'pdf',
      url: base + 'planning.pdf',
    },
    {
      title: 'May 7, 2026 | Zoning Commission | MINUTES',
      date: { sec: 1 },
      type: 'pdf',
      url: base + 'zoning.pdf',
    },
    {
      title: 'June 4, 2026 | Planning & Zoning Commission | AGENDA',
      date: { sec: 1 },
      type: 'pdf',
      url: base + 'joint.pdf',
    },
    {
      title: 'November 4, 2026 | Planning Commission | MINUTES',
      date: { sec: 1 },
      type: 'pdf',
      url: '$3c',
    },
    {
      title: 'December 2, 2026 | Planning & Zoning Commission | AGENDA',
      date: { sec: 1 },
      type: 'pdf',
      url: base + 'recent.pdf?Expires=1',
    },
  ]
  respond(() => JSON.stringify(JSON.stringify(entries)))
  const planning = await list('livingston-planning')
  expect(planning.incomplete).toBe(true)
  expect(planning.documents.map((d) => d.url)).toEqual([base + 'planning.pdf'])
  expect((await list('livingston-zoning')).documents.map((d) => d.url)).toEqual(
    [base + 'zoning.pdf'],
  )
  expect(
    (await list('livingston-planning-zoning')).documents.map((d) => d.url),
  ).toEqual([base + 'joint.pdf'])
})

test('separates Americana from Zachary and sorts months within the newest Walker year', async () => {
  const cdn = 'https://cdn.prod.website-files.com/6733b3b5f23ee9b5362a8864/'
  respond((url) =>
    url.includes('walker.la.us')
      ? '<a href="/sites/default/files/january-2026.pdf">January</a><a href="/sites/default/files/november-2026.pdf">November</a><a href="/sites/default/files/october-2023.pdf">October</a>'
      : `<a href="${cdn}aaa.pdf">11-10-26 Minutes for AEDD Meeting</a>
     <a href="${cdn}bbb.pdf">12-08-26 Agenda for City Council Meeting</a>`,
  )
  expect(
    (await list('zachary-aedd')).documents.map((d) => d.meetingDay),
  ).toEqual(['2026-11-10'])
  expect(
    (await list('zachary-council')).documents.map((d) => d.meetingDay),
  ).toEqual(['2026-12-08'])
  expect((await list('walker-council')).documents[0].url).toMatch(
    /november-2026/,
  )
})

test('keeps each Amite Basin Drive link with its own meeting and flags unlinked dates', async () => {
  const row = (day: string, links: string) =>
    '<div role="listitem"><h4>' +
    day +
    ' Regular Commission Meeting</h4>' +
    links +
    '</div>'
  const file = (id: string, label: string) =>
    '<a href="https://drive.google.com/file/d/' +
    id +
    '/view?usp=sharing">' +
    label +
    '</a>'
  respond(
    () =>
      row('January 12, 2027', '<button>Agenda</button>') +
      row('November 10,  2026', file('public_0001_meeting_agenda', 'Agenda')) +
      row(
        'October 13, 2026',
        file('public_0002_meeting_minutes', 'Minutes') +
          file('public_0002_meeting_photos', 'Photos'),
      ),
  )
  const result = await list('amite-basin')
  expect(result.incomplete).toBe(true)
  expect(
    result.documents.map((d) => [
      d.meetingDay,
      d.recordKind,
      new URL(d.url).searchParams.get('id'),
    ]),
  ).toEqual([
    ['2026-11-10', 'agenda', 'public_0001_meeting_agenda'],
    ['2026-10-13', 'minutes', 'public_0002_meeting_minutes'],
  ])
})

test('checks the historic district meeting date before following its agenda link', async () => {
  const host = 'https://www.hammondhistoricdistrict.org'
  const cdn = 'https://cdn.prod.website-files.com/6a4eafd934f9431a291dd2a4/'
  const page = (day: string, file: string) =>
    '<h2>Meeting Date</h2></div><div>' +
    day +
    '</div><a href="' +
    cdn +
    file +
    '">View Agenda PDF</a>'
  respond((url) => {
    if (url.endsWith('/commission/meetings'))
      return '<a href="/meeting/october-commission-meeting">October Commission Meeting</a><a href="/meeting/2026-09-16-september-commission-meeting">September</a><a href="/meeting/2026-09-11-work-session">September 11</a>'
    if (url.endsWith('october-commission-meeting'))
      return page('October 21, 2026', 'abc_10-21-26%20Agenda.pdf')
    if (url.endsWith('work-session'))
      return page('September 12, 2026', 'abc_09-12-26%20Agenda.pdf')
    return (
      page('September 16, 2026', 'abc_06-17-26%20Agenda.pdf') +
      '<p>CALL TO ORDER</p>'
    )
  })
  const result = await list('hammond-historic')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.meetingDay, d.url])).toEqual([
    ['2026-10-21', cdn + 'abc_10-21-26%20Agenda.pdf'],
    ['2026-09-16', host + '/meeting/2026-09-16-september-commission-meeting'],
  ])
})

test('uses the explicit approved minutes links in the Hammond planning and airport archives', async () => {
  respond(
    () =>
      '<a href="/wp-content/uploads/2026/11/December-2026-Final-Agenda.pdf">Planning and Zoning Meeting – December 10, 2026</a>' +
      '<a href="/wp-content/uploads/2026/10/October-2026.pdf">Airport Advisory Board Meeting – October 8, 2026</a>' +
      '<a href="/wp-content/uploads/2026/11/October-2026-w-signatures.pdf">Approved October 2026 Minutes</a>' +
      '<a href="/wp-content/uploads/2026/11/Unrelated-Minutes.pdf">Record request</a>',
  )
  expect(
    (await list('hammond-planning')).documents.map((d) => d.publishedDate),
  ).toEqual(['2026-12-10'])
  expect(
    (await list('hammond-airport')).documents.map((d) => d.publishedDate),
  ).toEqual(['2026-10-08'])
  expect(
    (await list('hammond-airport', 1)).documents.map((d) => d.recordKind),
  ).toEqual(['minutes'])
})

test('keeps Downtown Hammond committee files in their own year and holds conflicting names', async () => {
  const agendas = 'public_agenda_year_folder'
  const minutes = 'public_minute_year_folder'
  const root = source('hammond-downtown-board').rootUrl
  const row = (id: string, description: string) =>
    '<tr data-id="' + id + '"><td aria-label="' + description + '"></td></tr>'
  const pdf = (id: string, title: string) =>
    row('public_drive_record_' + id, title + '.pdf PDF Shared')
  const mock = respond((url) => {
    if (url === root)
      return (
        row(agendas, '2026 Shared folder') +
        row('public_old_folder_2021', '2021 Shared folder')
      )
    if (url.endsWith(agendas))
      return (
        pdf('one', '12.16.26 BOD Agenda') +
        pdf('other', '12.16.26 Design Agenda') +
        pdf('retreat', '1.23.25 BOD Retreat Agenda')
      )
    if (url.endsWith(minutes))
      return (
        pdf('two', '12.16.26 BOD Meeting Minutes') +
        pdf('bad', '11.16.26 BOD Agenda')
      )
    return row(minutes, '2026 Shared folder')
  })
  const result = await list('hammond-downtown-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.meetingDay, d.recordKind])).toEqual([
    ['2026-12-16', 'agenda'],
    ['2026-12-16', 'minutes'],
    [undefined, 'agenda'],
  ])
  expect(result.documents[2].publishedDate).toBeUndefined()
  expect(mock).toHaveBeenCalledTimes(4)
})

test('selects the sheriff’s adopted operating and jail budgets from public asset buttons', async () => {
  const cdn =
    'https://ascension-sheriffs.files.svdcdn.com/production/Documents/'
  const button = (url: string) => ({ __typename: 'button_Asset_LinkType', url })
  const buttons = [
    button(cdn + '26-27-Adopted-Budget.pdf?dm=1790261078'),
    button(cdn + '26-27-Adopted-Jail-Maintenance-Budget.pdf?dm=1790261085'),
    button(
      cdn +
        'Adopted-Budgets/2025-Annual-Comprehensive-Financial-Report.pdf?dm=1770327382',
    ),
    button(cdn + '26-27-Adopted-Budget.pdf?dm=1790261078'),
    button(cdn + 'news.pdf'),
    button('https://third-party.invalid/26-27-Adopted-Budget.pdf'),
  ]
  respond(
    () =>
      '<script type="application/json">' +
      JSON.stringify({ body: JSON.stringify(buttons) }) +
      '</script>',
  )
  const result = await list('ascension-sheriff')
  expect(result.incomplete).toBe(false)
  expect(result.documents.map((d) => d.url)).toEqual(
    buttons.slice(0, 3).map((b) => b.url),
  )
})

test('keeps the labeled Prairieville minutes and skips a duplicate called New Document', async () => {
  const base = 'https://ascensionfd3.gov/wp-content/uploads/2026/07/'
  respond(
    () =>
      '<a href="' +
      base +
      'BOC-Min-July-9_-2026-1.pdf">New Document</a>' +
      '<a href="' +
      base +
      'BOC-Min-July-9_-2026.pdf">July 9th, 2026 – BOC Minutes</a>',
  )
  const result = await list('ascension-fire-3', 1)
  expect(result.documents.map((d) => d.url)).toEqual([
    base + 'BOC-Min-July-9_-2026.pdf',
  ])
})
