import { afterEach, expect, test, vi } from 'vitest'
import { hostAllowed } from '../../sources/http'
import { SOURCES } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { sources } from './west'

const day = '2026-12-17'
function config(slug: string) {
  const source = sources.find((s) => s.slug === slug)
  if (!source) throw new Error('Unknown source ' + slug)
  return source
}
function list(slug: string, index = 0, asOf = day) {
  return discoverListing(config(slug), index, asOf)
}
function answer(
  handler: (url: string, init: RequestInit) => string | Response,
) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const response = handler(url, init)
    return typeof response === 'string' ? new Response(response) : response
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

test('uses private, bounded sources with distinct slugs on approved hosts', () => {
  const local = ['lafayette-parish', 'calcasieu-parish', 'vermilion-parish']
  const configs = [...SOURCES, ...sources]
  expect(new Set(configs.map((s) => s.slug)).size).toBe(configs.length)
  for (const s of sources) {
    expect(local).toContain(s.jurisdictionSlug)
    expect(s.firecrawl).toBe('never')
    expect(Boolean(s.discover)).toBe(!s.listings.length)
    expect(hostAllowed(s.rootUrl, s.allowedHosts)).toBe(true)
    expect(s.allowedHosts.every((h) => !h.includes('*'))).toBe(true)
    for (const listing of s.listings) {
      if (listing.kind === 'html')
        expect(hostAllowed(listing.url, s.allowedHosts)).toBe(true)
    }
  }
})

test('keeps board and committee Diligent documents separate and retains both agenda and minutes', async () => {
  const meeting = (Id: number, MeetingTypeName: string) => ({
    Id,
    MeetingTypeName,
    MeetingDate: '2026-11-18T18:00:00',
    Published: true,
  })
  answer((url) => {
    if (url.includes('meetings?'))
      return JSON.stringify([
        meeting(1, 'Vermilion Parish School Board Regular Meeting'),
        meeting(2, 'Vermilion Parish School Board Special Meeting'),
        meeting(3, 'Insurance Committee Meeting'),
        { ...meeting(4, 'Insurance Committee Meeting'), Published: false },
      ])
    const id = Number(/meetings\/(\d+)\/documents/.exec(url)?.[1])
    return JSON.stringify([
      { Id: id * 10, MeetingId: id, Name: 'Meeting - Agenda - Pdf' },
      { Id: id * 10 + 1, MeetingId: id, Name: 'Meeting - Minutes - Pdf' },
      { Id: id * 10 + 2, MeetingId: id, Name: 'Meeting - Minutes - Html' },
    ])
  })
  const regular = await list('vermilion-school-board')
  expect(regular.documents.map((d) => new URL(d.url).pathname).sort()).toEqual([
    '/document/10',
    '/document/11',
    '/document/20',
    '/document/21',
  ])
  const committees = await list('vermilion-school-committees')
  expect(committees.documents.map((d) => d.recordKind).sort()).toEqual([
    'agenda',
    'minutes',
  ])
  expect(committees.documents.every((d) => d.url.includes('/document/3'))).toBe(
    true,
  )
})

const schoolPrefix =
  'https://resources.finalsite.net/images/v1796400490/cpsborg/'
function folder(id: string, term: string, kind: string) {
  return `<button data-collection-name="${term} ${kind}" data-resource-collection-id="${id}"></button>`
}

test('uses the right Finalsite school year and rejects other tenants, blocked folders and mismatched resource collections', async () => {
  const fetch = answer((url) => {
    if (url.endsWith('/boardmeetingagendas'))
      return (
        folder('7', '2027-2028', 'Agendas') +
        folder('22', '2026-2027', 'Agendas')
      )
    if (url.endsWith('/boardmeetingminutes'))
      return folder('24', '2026-2027', 'Minutes')
    if (url.endsWith('resource_collection=24'))
      return '<button data-resource-collection-id="23"></button>'
    if (url.endsWith('resource_collection=22'))
      return `<div data-resource-collection-id="22">
      <a href="${schoolPrefix}1/Agenda.pdf">2026-12-08 Agenda</a>
      <a href="https://resources.finalsite.net/images/v1/other/1/Board.pdf">Wrong school</a>
      <a href="https://outside.invalid/1/Agenda.pdf">Wrong host</a></div>`
    return new Response('Access blocked', { status: 403 })
  })
  const result = await list('calcasieu-school-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({
    meetingDay: '2026-12-08',
    recordKind: 'agenda',
    url: schoolPrefix + '1/Agenda.pdf',
  })
  expect(fetch).toHaveBeenCalledTimes(4)
})

test('bounds the last known Finalsite fallback to the verified school year and surfaces failures', async () => {
  const fetch = answer((url) => {
    if (!url.includes('/fs/elements/')) return new Response('', { status: 403 })
    const id = new URL(url).searchParams.get('resource_collection')
    return `<div data-resource-collection-id="${id}"><a href="${schoolPrefix}x/${id}.pdf">2026-12-08</a></div>`
  })
  const result = await list('calcasieu-school-board')
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => d.recordKind)).toEqual([
    'agenda',
    'minutes',
  ])
  expect(fetch).toHaveBeenCalledTimes(6)
  fetch.mockClear()
  expect(
    (await list('calcasieu-school-board', 0, '2027-07-02')).documents,
  ).toHaveLength(0)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('does not rediscover existing jury clip agendas or mix planning, committees and jury records', async () => {
  const row = (
    name: string,
    view: number,
    n: number,
  ) => `<tr class="listingRow">
    <td>Meeting, ${name}</td><td>12 / 15 / 2026</td>
    <td><a href="AgendaViewer.php?view_id=${view}&amp;clip_id=${n}">Agenda</a>
    <a href="https://d3n9y02raazwpg.cloudfront.net/calcasieuparishla/packet-${n}.pdf">Agenda Packet</a></td></tr>`
  answer(
    () =>
      row('Calcasieu Parish Police Jury', 3, 716) +
      row('Calcasieu Parish Planning and Zoning Board', 2, 717) +
      row('Calcasieu Parish Police Jury Finance Committee', 3, 780),
  )
  const jury = await list('calcasieu-jury-packets')
  expect(jury.documents.map((d) => d.url)).toEqual([
    'https://d3n9y02raazwpg.cloudfront.net/calcasieuparishla/packet-716.pdf',
  ])
  const planning = await list('calcasieu-planning')
  expect(planning.documents).toHaveLength(2)
  expect(
    planning.documents.every(
      (d) => d.url.includes('717') && d.meetingDay === '2026-12-15',
    ),
  ).toBe(true)
})

test('matches the exact public notice authority, reports unsupported Word files and keeps filing dates separate', async () => {
  const row = (
    name: string,
    file: string,
  ) => `<tr><td>${name}</td><td>December 11, 2026</td>
   <td><a href="/media/file/${file}">Notice</a></td></tr>`
  answer(
    () =>
      row('Town of Maurice', 'notice.docx') +
      row('Town of Maurice', 'agenda-11-18-26.pdf') +
      row('Town of Maurice Planning', 'planning.pdf') +
      row('Town of Vinton', 'vinton.pdf'),
  )
  const out = await list('vermilion-maurice')
  expect(out.incomplete).toBe(true)
  expect(out.documents).toHaveLength(1)
  expect(out.documents[0]).toMatchObject({
    url: 'https://www.doa.la.gov/media/file/agenda-11-18-26.pdf',
    publishedDate: '2026-12-11',
  })
  expect(out.documents[0].meetingDay).toBeUndefined()
})

test('binds the new state board folder and the legacy numeric prefix to the same authority', async () => {
  const path = '/Files/Entity/E62FE234-D7A6-4152-B226-247A1D6ECBAA/Notice'
  const old =
    'https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/MeetingMinutes/'
  const fetch = answer((url) => {
    const paths = url.endsWith('Notices_JSON')
      ? [
          path + '/agenda.pdf',
          path + '/../other/notice.pdf',
          '/Files/Entity/wrong/Notice/file.pdf',
        ]
      : [
          old + '134_8.4.26.pdf',
          old + '1340_port.pdf',
          'https://example.com/m.pdf',
        ]
    return JSON.stringify(
      JSON.stringify(paths.map((fpath) => ({ date: '2026-11-03', fpath }))),
    )
  })
  const out = await list('calcasieu-west-port')
  expect(
    fetch.mock.calls.every(
      ([, init]) => init.method === 'POST' && init.body === 'id=88',
    ),
  ).toBe(true)
  expect(out.incomplete).toBe(true)
  expect(out.documents.map((d) => d.recordKind)).toEqual(['agenda', 'minutes'])
  expect(out.documents[1].url).toBe(old + '134_8.4.26.pdf')
})

test('separates dated minutes, undated minutes and the current zoning agenda on a shared calendar', async () => {
  const parent =
    '/default/Detail/2026-12-21-1730-City-Zoning-Commission-Public-Meeting'
  const other = parent.replace('City-Zoning', 'City-Planning')
  const file = (id: string, title: string, root = parent) =>
    `<a href="${root}/00000000-0000-0000-0000-00000000000${id}">${title}</a>`
  const fetch = answer((url) =>
    url.includes('StartDate=')
      ? `<a href="${parent}">Zoning</a><a href="${other}">Planning</a>`
      : file('1', 'Minutes_11_16_2026.pdf') +
        file('2', 'Minutes') +
        file('3', 'Agenda') +
        file('4', 'Agenda', other) +
        file('5', 'Annual schedule'),
  )
  const out = await list('lafayette-city-zoning')
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(out.documents.map((d) => d.meetingDay)).toEqual([
    '2026-11-16',
    undefined,
    '2026-12-21',
  ])
  expect(out.documents[1].publishedDate).toBeUndefined()
  expect(out.documents.map((d) => d.recordKind)).toEqual([
    'minutes',
    'minutes',
    'agenda',
  ])
})
test('stops after six matching calendar events and reports a partial listing', async () => {
  const fetch = answer((url) =>
    url.includes('StartDate=')
      ? Array.from(
          { length: 10 },
          (_, i) =>
            `<a href="/default/Detail/2026-12-${i + 10}-1700-Parish-Planning-Commission">Event</a>`,
        ).join('')
      : '<p>Nothing attached</p>',
  )
  const out = await list('lafayette-parish-planning')
  expect(fetch).toHaveBeenCalledTimes(10)
  expect(out.incomplete).toBe(true)
})

test('keeps Sulphur zoning out of land use and supplements the existing council agenda exactly once', async () => {
  const row = (n: string, title: string, kind = 'Agenda') =>
    `<tr><td><a href="/AgendaCenter/ViewFile/${kind}/_12212026-${n}">${title}</a></td></tr>`
  answer((url) =>
    url.includes('Land-Use')
      ? row('269', 'Agenda')
      : row('267', 'Regular council agenda') +
        row('270', 'Resolutions and Ordinances') +
        row('260', 'Minutes', 'Minutes'),
  )
  const land = await list('calcasieu-sulphur-land')
  expect(land.incomplete).toBe(true)
  expect(land.documents).toHaveLength(0)
  const council = await list('calcasieu-sulphur-minutes')
  expect(council.documents.map((d) => d.recordKind)).toEqual([
    'other',
    'minutes',
  ])
})

test('requires a meeting-specific document label before assigning a one-time event', async () => {
  answer(() =>
    JSON.stringify({
      value: [
        {
          id: 3,
          eventName: 'One Time Event',
          startDateTime: '2026-12-15T17:20:00',
          publishedFiles: [
            {
              fileId: 3,
              type: 'Agenda',
              name: 'Committee Meeting December 15',
            },
            { fileId: 4, type: 'Agenda', name: 'City Council' },
          ],
        },
      ],
    }),
  )
  const out = await list('vermilion-abbeville-special-committee')
  expect(out.documents).toHaveLength(1)
  expect(out.documents[0].url).toContain('fileId=3,')
})

test('follows Westlake public attachments without reusing the council date for prior minutes', async () => {
  const base = 'https://cityofwestlake.civicweb.net/document/'
  answer((url) =>
    url.includes('www.doa.la.gov')
      ? `<tr><td>City of Westlake</td><td>December 11</td>
    <td><a href="${base}9065/Meeting.docx">Notice</a></td></tr>`
      : `<h1>WESTLAKE CITY COUNCIL AGENDA</h1><p>December 14, 2026</p>
    <a href="${base}9081">Minutes November 16, 2026</a>
    <a href="${base}9077">Adopting Ordinance 1100</a>
    <a href="https://example.com/document/1">Water &amp; Gas</a>`,
  )
  const out = await list('calcasieu-westlake-packets')
  expect(out.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-14'],
    ['minutes', '2026-11-16'],
    ['other', '2026-12-14'],
  ])
})

test('keeps jury releases as dated announcements even if their headings mention a proposal', async () => {
  const item = (n: number, name: string) =>
    `<a class="item-title" href="/Home/Components/News/News/${n}/252" aria-label="published on 07/02/2026">${name}</a>`
  answer((url) =>
    url.includes('-arch')
      ? item(6065, 'Police Jury Announces Reduction in Tax Levies')
      : item(6116, 'Police Jurors Hear Presentation of Proposed Budget') +
        item(6115, 'Road closure'),
  )
  const out = await list('calcasieu-jury-releases')
  expect(
    out.documents.map((d) => [d.recordKind, d.postedDay, d.meetingDay]),
  ).toEqual([
    ['other', '2026-07-02', undefined],
    ['other', '2026-07-02', undefined],
  ])
})

test('does not count scripts, off-site links or a server challenge as a valid listing', async () => {
  const fetch = answer(
    () =>
      new Response('', {
        status: 302,
        headers: { Location: 'https://elsewhere.invalid/notices' },
      }),
  )
  await expect(list('calcasieu-vinton')).rejects.toThrow(/outside/)
  expect(fetch).toHaveBeenCalledTimes(1)
  answer(() => new Response('<p>NOTICE OF PUBLIC MEETING</p>', { status: 206 }))
  await expect(list('vermilion-library')).rejects.toThrow(/HTTP 206/)
  answer(() => '<html>Additional Verification Required</html>')
  await expect(list('vermilion-library')).rejects.toThrow(/blocked/)
  answer(() => '<script>NOTICE OF PUBLIC MEETING</script>')
  await expect(list('vermilion-library')).rejects.toThrow(/proceedings/)
})

test('keeps a multi-date LDEQ register undated and rejects search results for another applicant', async () => {
  const row = (
    name: string,
  ) => `<tr><td>${name} - Solid Waste Plant</td><td>AI 148</td><td>PER20200002</td><td>P-0030-R1</td>
    <td>FINAL SOLID WASTE PERMIT RENEWAL</td><td>Solid Waste</td><td>12/12/2025</td><td>-</td><td>-</td><td>11/17/2025</td></tr>`
  answer(() => row('Vermilion Parish Police Jury'))
  const out = await list('vermilion-jury-permits')
  expect(out.documents).toHaveLength(1)
  expect(out.documents[0].url).toBe(config('vermilion-jury-permits').rootUrl)
  expect(out.documents[0].recordKind).toBe('other')
  expect(out.documents[0].meetingDay).toBeUndefined()
  expect(out.documents[0].publishedDate).toBeUndefined()
  answer(() => row('Vermilion Parish Police Jury') + row('Different applicant'))
  await expect(list('vermilion-jury-permits')).rejects.toThrow(
    /mixed applicant/,
  )
})

test('pairs Erath downloads with the heading of their own card and reports missing files', async () => {
  const card = (title: string, filename: string) =>
    `<div class="list-box"><h3>${title}</h3><a href="${filename}">Download</a></div>`
  answer((url) =>
    url.endsWith('/agendas-custom/')
      ? card(
          'Agenda December 14, 2026',
          '/wp-content/uploads/2026/12/AgendaDEC142026.pdf',
        )
      : card(
          'Minutes November 9, 2026',
          '/wp-content/uploads/2026/12/Nov92026mins.pdf',
        ) +
        card('Minutes January 2016', '') +
        card(
          'Minutes December 2014',
          '/wp-content/uploads/2015/01/Minutes-2014-12-08.pdf',
        ),
  )
  const out = await list('vermilion-erath')
  expect(out.incomplete).toBe(true)
  expect(
    out.documents.map((d) => [d.recordKind, d.meetingDay, d.publishedDate]),
  ).toEqual([
    ['agenda', '2026-12-14', '2026-12-14'],
    ['minutes', '2026-11-09', '2026-11-09'],
    ['minutes', undefined, undefined],
  ])
})

test('requires visible prices and units and leaves a utility rate table undated', async () => {
  answer(
    () =>
      '<h2>Residential Water Rates</h2><p>First 2,000 gallons $20.25. January 10, 2026</p>',
  )
  const { documents } = await list('vermilion-water-2-rates')
  expect(documents).toHaveLength(1)
  expect(documents[0].recordKind).toBe('other')
  expect(documents[0].meetingDay).toBeUndefined()
  expect(documents[0].publishedDate).toBeUndefined()
  answer(
    () =>
      '<h2>Residential Water Rates</h2><script>$20.25 per 2,000 gallons</script>',
  )
  await expect(list('vermilion-water-2-rates')).rejects.toThrow(/units/)
  answer(() => '<h2>Residential Water Rates</h2><p>$20.25 per household</p>')
  await expect(list('vermilion-water-2-rates')).rejects.toThrow(/units/)
})

test('classifies date-only board links and keeps contradictory labels out of the meeting calendar', async () => {
  answer(
    () => `<a href="/wp-content/uploads/261216DecBocAdg-1.pdf">December 16, 2026</a>
    <a href="/wp-content/uploads/261120NovBocSpecialMin.pdf">November 20, 2026</a>`,
  )
  const files = await list('vermilion-abbeville-hospital')
  expect(files.incomplete).toBe(false)
  expect(files.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', '2026-12-16'],
    ['minutes', '2026-11-20'],
  ])
  answer(
    () =>
      '<a href="/documents/633/SPECIAL_MEETING_MINTUES_DECEMBER_3_2026.pdf">SPECIAL MEETING DECEMBER 3 2026</a>',
  )
  const special = await list('vermilion-water-2')
  expect(special.documents[0]).toMatchObject({
    recordKind: 'minutes',
    meetingDay: '2026-12-03',
  })
  answer(() => '<a href="/wp-content/uploads/MT-08-17-2026.pdf">8/18/26</a>')
  const westlake = await list('calcasieu-westlake')
  expect(westlake.incomplete).toBe(true)
  expect(westlake.documents[0].meetingDay).toBeUndefined()
  expect(westlake.documents[0].publishedDate).toBeUndefined()
})
