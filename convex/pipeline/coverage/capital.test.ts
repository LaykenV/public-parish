import { afterEach, expect, test, vi } from 'vitest'
import {
  createCoverageHarness,
  expectValidCoverageSources,
  stubFetch,
  TEST_DAY as checkDay,
} from '../../../evals/coverageTestHelpers'
import { authority } from '../policy'
import { sources } from './capital'

const { source, list } = createCoverageHarness(sources, checkDay)
const respond = stubFetch
afterEach(() => vi.unstubAllGlobals())

test('keeps capital sources in the four parishes and on approved hosts', () => {
  expectValidCoverageSources(sources, [
    'ascension-parish',
    'east-baton-rouge-parish',
    'livingston-parish',
    'tangipahoa-parish',
  ])
})

test('scopes CivicClerk packet filters cleanly', () => {
  const packets = source('ascension-council-packets').listings[0]
  if (packets.kind !== 'civicclerk_json') throw Error('Expected CivicClerk')
  expect(packets.fileTypeFilter?.test('Agenda Packet')).toBe(true)
  expect(packets.fileTypeFilter?.test('Agenda')).toBe(false)
  expect(packets.fileTypeFilter?.test('Minutes')).toBe(false)
})

test('keeps district finances separate from calendars and requests', async () => {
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

test('keeps Baker council posts bounded and matches only agenda/minutes PDFs', async () => {
  const root = 'https://cityofbakerla.com'
  const agendaPdf = '/wp-content/uploads/2026/11/Council-Agenda-11-24-2026.pdf'
  const minutesPdf =
    '/wp-content/uploads/2026/11/Council-Minutes-11-10-2026.pdf'
  const mock = respond((url) => {
    if (url.includes('/cat_doc/agenda/'))
      return [24, 12, 10, 9, 8]
        .map(
          (d) =>
            `<a href="/ova_doc/nov-${d}-2026/">November ${d}, 2026 Agenda</a>`,
        )
        .join('')
    if (url.includes('/cat_doc/minutes/'))
      return '<a href="/ova_doc/min-10-2026/">November 10, 2026 Minutes</a>'
    if (url.includes('nov-24'))
      return `<a href="${agendaPdf}">Agenda</a><a href="/wp-content/uploads/2026/02/Scheduled-Council-Meetings-2027.pdf">Calendar</a>`
    if (url.includes('min-10')) return `<a href="${minutesPdf}">Minutes</a>`
    return '<p>No attachments</p>'
  })
  const { documents } = await list('baker-council')
  expect(mock).toHaveBeenCalledTimes(7)
  expect(documents.map((d) => [d.recordKind, d.url])).toEqual([
    ['agenda', root + agendaPdf],
    ['minutes', root + minutesPdf],
  ])
})

test('retains 2026 EBR planning results when the default page starts in 2027', async () => {
  const mock = respond((url) =>
    url.includes('year=2027')
      ? `<span id="section12"><button onclick="changeYear(2026, 12, 'a1')">2026</button>
        <table id="table12"><caption>List of Agendas</caption><tbody>
        <tr><td><h3 id="_01252027-2508"></h3><a href="/AgendaCenter/ViewFile/Agenda/_01252027-2508">Preliminary Planning Commission Agenda</a></td>
        <td class="minutes"></td></tr></tbody></table></span>`
      : '<a href="/AgendaCenter/ViewFile/Agenda/_12142026-2473">Planning Commission Agenda with results</a>',
  )
  const result = await list('ebr-planning')
  expect(result.incomplete).toBe(false)
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({
    officialId: 'civic:2473',
    recordKind: 'agenda',
    meetingDay: '2026-12-14',
  })
  expect(mock.mock.calls.map(([url]) => url.split('?')[1])).toEqual([
    'year=2026&catID=12',
    'year=2027&catID=12',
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

test('rejects a foreign school Simbli calendar and keeps calendar rows undated', async () => {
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

test('uses the redirected Ascension school filename and bounds blocked fallback', async () => {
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

  const blocked = respond(() => new Response('', { status: 403 }))
  const fallback = await list('ascension-school-board')
  expect(fallback.incomplete).toBe(true)
  expect(fallback.documents).toHaveLength(3)
  expect(
    (await list('ascension-school-board', 0, '2027-04-01')).documents,
  ).toEqual([])
  expect(blocked).toHaveBeenCalledTimes(4)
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

test('reads Hammond council posts and never dates earlier minutes by the later filename', async () => {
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

test('bounds nested Central folders and rejects client challenges and off-host redirects', async () => {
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

  respond(() => '<title>Client Challenge</title>')
  await expect(list('central-council')).rejects.toThrow(/blocked/)
  const redirectMock = respond(
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://third-party.invalid/page' },
      }),
  )
  await expect(list('denham-springs-council')).rejects.toThrow(/outside/)
  expect(redirectMock).toHaveBeenCalledTimes(1)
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

test('filters Zachary council links, sorts Walker months within newest year, and matches Hammond planning', async () => {
  const cdn = 'https://cdn.prod.website-files.com/6733b3b5f23ee9b5362a8864/'
  respond((url) => {
    if (url.includes('walker.la.us'))
      return '<a href="/sites/default/files/january-2026.pdf">January</a><a href="/sites/default/files/november-2026.pdf">November</a><a href="/sites/default/files/october-2023.pdf">October</a>'
    if (url.includes('hammond.org'))
      return '<a href="/wp-content/uploads/2026/11/December-2026-Final-Agenda.pdf">Planning and Zoning Meeting – December 10, 2026</a><a href="/wp-content/uploads/2026/11/October-2026-w-signatures.pdf">Approved October 2026 Minutes</a>'
    return `<a href="${cdn}aaa.pdf">11-10-26 Minutes for AEDD Meeting</a><a href="${cdn}bbb.pdf">12-08-26 Agenda for City Council Meeting</a>`
  })
  expect(
    (await list('zachary-council')).documents.map((d) => d.meetingDay),
  ).toEqual(['2026-12-08'])
  expect((await list('walker-council')).documents[0].url).toMatch(
    /november-2026/,
  )
  expect(
    (await list('hammond-planning')).documents.map((d) => d.publishedDate),
  ).toEqual(['2026-12-10'])
  expect(
    (await list('hammond-planning', 1)).documents.map((d) => d.recordKind),
  ).toEqual(['minutes'])
})

test.each(['agenda', 'minutes'])(
  'checks embedded Drive %s IDs against every first-page PDF',
  async (kind) => {
    const id = (i: number) => 'public_document_identifier_' + i
    const label = (i: number) =>
      i === 50 ? '12-14-26.pdf' : '1-2-25 Copy ' + i + '.pdf'
    const first = Array.from(
      { length: 50 },
      (_, i) =>
        `<tr data-id="${id(i)}"><td aria-label="${label(i)} PDF Shared"></td></tr>`,
    ).join('')
    const embedded = Array.from(
      { length: 51 },
      (_, i) =>
        `<div class="flip-entry" id="entry-${id(i)}"><a href="https://drive.google.com/file/d/${id(i)}/view?usp=drive_web"><img src="https://drive-thirdparty.googleusercontent.com/16/type/application/pdf"><div class="flip-entry-title">${label(i)}</div></a></div>`,
    ).join('')
    const page =
      '<title>Council Meeting ' +
      (kind === 'agenda' ? 'Agendas' : 'Minutes') +
      '</title>' +
      embedded +
      '</body></html>'
    const slug =
      kind === 'agenda' ? 'ponchatoula-agendas' : 'ponchatoula-minutes'
    for (const body of [
      page,
      page.replaceAll(id(49), id(88)),
      page.replace('application/pdf', 'text/plain'),
      page.slice(0, -6),
    ]) {
      respond((url) => (url.includes('embeddedfolderview') ? body : first))
      const result = await list(slug)
      expect(result.incomplete).toBe(body !== page)
      expect(result.documents).toHaveLength(body === page ? 51 : 50)
      if (body === page)
        expect(result.documents[0]).toMatchObject({
          meetingDay: '2026-12-14',
          recordKind: kind,
        })
    }
  },
)
