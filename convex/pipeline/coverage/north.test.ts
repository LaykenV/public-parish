import { afterEach, expect, test, vi } from 'vitest'
import { SOURCES } from '../../sources/registry'
import { hostAllowed } from '../../sources/http'
import { discoverListing } from '../discovery'
import { sources } from './north'

const asOf = '2026-12-17'
function config(slug: string) {
  const source = sources.find((s) => s.slug === slug)
  if (!source) throw new Error(slug)
  return source
}
function discover(slug: string, index = 0) {
  return discoverListing(config(slug), index, asOf)
}
function replies(
  handler: (url: string, init: RequestInit) => string | Response,
) {
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const answer = handler(url, init)
    return typeof answer === 'string'
      ? new Response(answer, { headers: { 'Content-Type': 'text/html' } })
      : answer
  })
  vi.stubGlobal('fetch', mock)
  return mock
}
const anchor = (href: string, label: string) =>
  '<a href="' + href + '">' + label + '</a>'
const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } })
afterEach(() => vi.unstubAllGlobals())

test('references every new source and the live sources without duplicating a slug', () => {
  const parishes = ['bossier-parish', 'ouachita-parish', 'rapides-parish']
  const slugs = new Set(SOURCES.map((s) => s.slug))
  for (const s of sources) {
    expect(slugs.has(s.slug), s.slug).toBe(false)
    slugs.add(s.slug)
    expect(parishes).toContain(s.jurisdictionSlug)
    expect(s.firecrawl).toBe('never')
    expect(s.allowedHosts.some((host) => host.includes('*'))).toBe(false)
    expect(hostAllowed(s.rootUrl, s.allowedHosts)).toBe(true)
    expect(s.listings.length === 0).toBe(Boolean(s.discover))
    for (const list of s.listings)
      if (list.kind === 'html')
        expect(hostAllowed(list.url, s.allowedHosts)).toBe(true)
  }
  for (const school of [
    'bossier-school-board',
    'ouachita-school-board',
    'monroe-city-school-board',
    'rapides-school-board',
  ])
    expect(slugs.has(school), school).toBe(true)
})

test('separates Bossier City agenda PDFs, HTML duplicates, recordings and live minutes', async () => {
  const path = '/AgendaCenter/ViewFile/'
  replies(
    () =>
      anchor(path + 'Agenda/_12152026-826', 'City Council') +
      anchor(path + 'Agenda/_12152026-826?html=true', 'City Council') +
      anchor(path + 'Minutes/_12152026-826', 'Minutes') +
      anchor(path + 'Agenda/_06022026-777', 'Council Audio'),
  )
  const result = await discover('bossier-city-agendas')
  expect(result.documents).toHaveLength(1)
  expect(result.documents[0]).toMatchObject({
    recordKind: 'agenda',
    meetingDay: '2026-12-15',
    officialId: 'civic:826',
  })
})

test('an administrative recording stays excluded when its download menu calls it Agenda', async () => {
  const path = '/AgendaCenter/ViewFile/Agenda/_06252026-'
  replies(
    () =>
      anchor(path + '789', 'Agenda') +
      anchor(path + '808', 'Audio file from the Administrative Court Meeting') +
      anchor(path + '808', 'Agenda') +
      anchor('/AgendaCenter/PreviousVersions/_06252026-808', 'Versions') +
      anchor('/AgendaCenter/PreviousVersions/_06252026-789', 'Versions'),
  )
  const { documents } = await discover('bossier-administrative')
  expect(documents.map((d) => d.officialId)).toEqual([
    'civic:789',
    'civic:history:789',
  ])
})

test('keeps parish committee, water and jury agenda files on their own listings', async () => {
  const prefix =
    '/docs/default-source/police-jury/meeting-documents/meeting-agendas/12-16-2026-'
  const names = [
    'policy-and-procedures-committee-notice',
    'road-subdivision-regulations-committee-notice',
    'bppj-agenda-packet',
    'bppj-regular-meeting-agenda',
    'finance-committee-agenda',
    'cwsd-1-notice',
    'cwsd-2-notice',
  ]
  replies(() =>
    names.map((name) => anchor(prefix + name + '.pdf', 'Meeting')).join(''),
  )
  for (const [slug, index, expected] of [
    ['policy', 0, 0],
    ['roads', 0, 1],
    ['jury-packets', 0, 2],
    ['jury-packets', 1, 3],
    ['water-1', 0, 5],
    ['water-2', 0, 6],
  ] as const) {
    const { documents } = await discover('bossier-' + slug, index)
    expect(
      documents.map((d) => d.url),
      slug,
    ).toEqual([
      'https://www.bossierparishla.gov' + prefix + names[expected] + '.pdf',
    ])
  }
})

test('keeps an unavailable district index incomplete even when the last PDF links still work', async () => {
  replies(() => '<title>Client Challenge</title>')
  for (const slug of [
    'ouachita-school-board',
    'ouachita-school-minutes',
    'rapides-school-board',
    'bossier-school-finances',
  ]) {
    const result = await discover(slug)
    expect(result.incomplete).toBe(true)
    expect(result.documents.length).toBeGreaterThanOrEqual(2)
    expect(
      result.documents.every((d) =>
        hostAllowed(d.url, config(slug).allowedHosts),
      ),
    ).toBe(true)
  }
  const rapides = await discover('rapides-school-board')
  expect(rapides.documents.every((d) => d.recordKind === 'other')).toBe(true)
})

test('resolves versioned Ouachita minutes, skips broken links and rejects other tenants', async () => {
  const base = 'https://resources.finalsite.net/images/v123/'
  const root = config('ouachita-school-minutes').rootUrl
  const live = base + 'opsbnet/board/December.pdf'
  replies((url) => {
    if (url === root)
      return ['aa', 'bb', 'cc']
        .map((id) =>
          anchor('/fs/resource-manager/view/' + id, 'December 8, 2026'),
        )
        .join('')
    if (url.endsWith('/aa')) return redirect('https://outside.invalid/file.pdf')
    if (url.endsWith('/bb')) return redirect(base + 'rpsbus/x/Report.pdf')
    if (url.endsWith('/cc')) return redirect(live)
    return new Response('pdf content')
  })
  const result = await discover('ouachita-school-minutes')
  expect(result.incomplete).toBe(true)
  expect(result.documents[0]).toMatchObject({
    url: live,
    meetingDay: '2026-12-08',
    recordKind: 'minutes',
  })
  expect(result.documents.some((row) => row.url.includes('rpsbus'))).toBe(false)
})

test('Rapides keeps board finance, District 11 oversight and District 52 project records separate', async () => {
  replies(() => new Response(null, { status: 403 }))
  const fiscal = await discover('rapides-school-board')
  const oversight = await discover('rapides-school-bonds-11')
  const projects = await discover('rapides-school-bonds-52')
  expect(
    [fiscal, oversight, projects].map((result) => result.documents.length),
  ).toEqual([10, 1, 8])
  for (const listing of [fiscal, oversight, projects]) {
    expect(listing.incomplete).toBe(true)
    expect(listing.documents.every((d) => d.recordKind === 'other')).toBe(true)
  }
  expect(oversight.documents[0].meetingDay).toBe('2025-03-20')
  expect(projects.documents.every((d) => !d.meetingDay)).toBe(true)
  expect(fiscal.documents.every((d) => !d.meetingDay)).toBe(true)
})

test('only resolves district project links and finance redirects belonging to the listed school board', async () => {
  const viewer = 'https://drive.google.com/file/d/'
  const id = '1NewDistrict11ProjectFileIdentifier'
  const cdn = 'https://resources.finalsite.net/images/v987/'
  const file = cdn + 'rpsbus/files/OperatingBudget.pdf'
  replies((url) => {
    if (url.endsWith('district-11-bond'))
      return (
        anchor(viewer + id + '/view', 'DISTRICT 11 PROJECT OVERVIEW') +
        anchor(viewer + id + 'other/view', 'DISTRICT 52 PROJECT OVERVIEW')
      )
    if (url.endsWith('/finance'))
      return (
        anchor(
          '/fs/resource-manager/view/aa',
          '2026-2027 operating budget pdf',
        ) +
        anchor(
          '/fs/resource-manager/view/bb',
          '2026-2027 operating budget pdf',
        ) +
        anchor(cdn + 'rpsbus/files/web_phsbuilding.pdf', 'School building')
      )
    if (url.endsWith('/aa')) return redirect(file)
    if (url.endsWith('/bb')) return redirect(cdn + 'opsbnet/files/Budget.pdf')
    return new Response('public PDF')
  })
  const drive = await discover('rapides-school-bonds-11')
  expect(drive.incomplete).toBe(false)
  expect(drive.documents).toHaveLength(2)
  expect(drive.documents[0].url).toBe(
    'https://drive.usercontent.google.com/download?id=' +
      id +
      '&export=download',
  )
  const financial = await discover('rapides-school-board')
  expect(financial.incomplete).toBe(true)
  expect(financial.documents[0].url).toBe(file)
  expect(
    financial.documents.every(
      (d) => d.url.includes('/rpsbus/') && !d.url.includes('web_phs'),
    ),
  ).toBe(true)
})

test('Monroe City school minutes include the special calls without collecting unrelated Wix links', async () => {
  const file = '/_files/ugd/c49263_'
  replies(
    () =>
      anchor(file + 'aa.pdf', 'Special Called Meeting on January 14, 2025') +
      anchor(file + 'bb.pdf', 'April 11. 2023') +
      anchor(file + 'cc.pdf', 'District map') +
      anchor('/_files/ugd/abcd12_aa.pdf', 'October 6, 2026'),
  )
  const result = await discover('monroe-city-school-board')
  expect(result.incomplete).toBe(false)
  expect(result.documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['minutes', '2025-01-14'],
    ['minutes', '2023-04-11'],
  ])
})

test('keeps the Monroe City filing day, meeting day and amended notice separate', async () => {
  const row = (name: string, day: string, file: string) =>
    '<tr><td>' +
    name +
    '</td><td>' +
    day +
    '</td><td>' +
    anchor('/media/123/' + file + '.pdf', 'Notice') +
    '</td></tr>'
  replies(
    () =>
      row('City of Monroe', '12/3/26', 'notice-with-agenda12082026') +
      row('City of West Monroe', '12/6/26', 'notice-with-agenda12082026mtg') +
      row(
        'City of Monroe',
        '12/7/26',
        'notice-with-amended-agenda12082026mtg',
      ) +
      row('Town of Haughton', '11/14/26', 'workshop-11-16-26'),
  )
  const result = await discover('ouachita-monroe')
  expect(result.documents.map((d) => [d.meetingDay, d.postedDay])).toEqual([
    ['2026-12-08', '2026-12-07'],
    ['2026-12-08', '2026-12-03'],
  ])
  expect(
    (await discover('bossier-haughton-workshops')).documents[0],
  ).toMatchObject({ meetingDay: '2026-11-16', postedDay: '2026-11-14' })
})

test('uses the West Monroe planning meeting date while retaining its actual CivicPlus number', async () => {
  replies(
    () =>
      anchor(
        '/AgendaCenter/ViewFile/Agenda/_11242026-400',
        'Planning Commission Meeting 11/16/2026',
      ) +
      anchor('/AgendaCenter/ViewFile/Minutes/_11242026-400', 'Minutes') +
      anchor(
        '/AgendaCenter/ViewFile/Agenda/_12212026-403',
        'Planning Commission Meeting 12/21/2026',
      ),
  )
  const { documents } = await discover('ouachita-west-monroe-planning')
  expect(documents.map((d) => [d.officialId, d.meetingDay])).toEqual([
    ['civic:400', '2026-11-16'],
    ['civic:400', '2026-11-16'],
    ['civic:403', '2026-12-21'],
  ])
})

test('follows only the last two pages of each Richwood widget', async () => {
  const root = config('ouachita-richwood').rootUrl
  const pager = (id: string) =>
    [2, 3, 4]
      .map((n) => anchor('?e-page-' + id + '=' + n, 'Page ' + n))
      .join('')
  replies((url) => {
    const page = new URL(url).search
    const pdf = (id: string) =>
      anchor(
        '/wp-content/uploads/' + id + page.slice(-1) + '.pdf',
        'November 19, 2026',
      )
    return (
      '<h1>Agendas</h1>' +
      (page.includes('aa') ? pdf('a') : pager('aa')) +
      '<h1>Minutes</h1>' +
      (page.includes('bb') ? pdf('m') : pager('bb')) +
      anchor('https://outside.invalid/file.pdf', 'May 5, 2026')
    )
  })
  const { documents } = await discover('ouachita-richwood')
  expect(documents.map((d) => [d.recordKind, d.url.slice(-6)])).toEqual([
    ['agenda', 'a4.pdf'],
    ['agenda', 'a3.pdf'],
    ['minutes', 'm4.pdf'],
    ['minutes', 'm3.pdf'],
  ])
  expect(
    documents.every(
      (d) =>
        d.url.startsWith(new URL(root).origin) && d.meetingDay === '2026-11-19',
    ),
  ).toBe(true)
})

test('Richwood follows the heading when the widgets switch order and flags duplicate headings', async () => {
  const minutes =
    '<h1>Minutes</h1>' +
    anchor('/wp-content/uploads/a.pdf', 'November 19, 2026')
  const agenda =
    '<h1>Agendas</h1>' +
    anchor('/wp-content/uploads/b.pdf', 'November 19, 2026')
  let html = minutes + agenda
  replies(() => html)
  const { documents } = await discover('ouachita-richwood')
  expect(documents.map((d) => [d.recordKind, d.url.slice(-5)])).toEqual([
    ['agenda', 'b.pdf'],
    ['minutes', 'a.pdf'],
  ])
  html = minutes + minutes
  expect(await discover('ouachita-richwood')).toEqual({
    documents: [],
    incomplete: true,
  })
})

test('leaves the conflicting Plain Dealing December date open and keeps July and November meeting days', async () => {
  const file = (name: string, label: string) =>
    anchor('/documents/396/' + name + '.pdf', label)
  replies((url) =>
    url.endsWith('/agendas')
      ? file(
          'Scan12-04-2026-111022__1_',
          'Revised Agenda - December 04, 2026',
        ) +
        file('November_10_2026_Agena', 'Agenda - November 10, 2026') +
        file('Scan07-13-2026-085942-1-2', 'Revised Agenda - July 14, 2026')
      : file('Scan12-14-2026-090822__1_', 'Minutes-December 9, 2026') +
        file('20261117_November_10_2026_minutes', 'Minutes-November 10, 2026') +
        file(
          '20260717_July_14__2026_min_changes_by_DCD',
          'Minutes (Updated) - July 17, 2026',
        ),
  )
  const { documents, incomplete } = await discover('bossier-plain-dealing')
  expect(incomplete).toBe(true)
  expect(documents.map((doc) => doc.meetingDay)).toEqual([
    undefined,
    '2026-11-10',
    '2026-07-14',
    undefined,
    '2026-11-10',
    '2026-07-14',
  ])
  expect(documents[0].publishedDate).toBeUndefined()
  expect(documents[3].publishedDate).toBeUndefined()
  expect(documents[5].recordKind).toBe('minutes')
})

test('does not use the fabricated day from Woodworth’s month label', async () => {
  replies(() =>
    anchor('/agendadecember26/', 'Town Meeting Agenda - December 26, 2026'),
  )
  const { documents } = await discover('rapides-woodworth')
  expect(documents[0].title).toMatch(/December 2026$/)
  expect(documents[0].meetingDay).toBeUndefined()
  expect(documents[0].publishedDate).toBeUndefined()
})

const library =
  'https://library.municode.com/la/pineville/munidocs/munidocs?nodeId='
const nodeId = '9bd40b3d3df33'
const download =
  'https://mcclibraryfunctions.azurewebsites.us/api/munidocDownload/31105/'
test('validates the Pineville tenant and uses the date in its own meeting row', async () => {
  const row = (day: string, links: string) =>
    '<tr><td>' + day + '</td><td>' + links + '</td></tr>'
  replies(
    () =>
      row(
        'December 8, 2026',
        anchor(library + nodeId, 'Agenda') +
          anchor(library + '9bf6d6c95f2db', 'Minutes'),
      ) +
      row(
        'December 11, 2026',
        anchor(library.replace('pineville', 'other') + nodeId, 'Agenda'),
      ) +
      row('missing date', anchor(library + nodeId, 'Minutes')) +
      row(
        'December 11, 2026',
        anchor(library + nodeId + '&other=2', 'Minutes'),
      ),
  )
  const result = await discover('rapides-pineville')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toMatchObject([
    {
      url: download + nodeId + '/pdf',
      meetingDay: '2026-12-08',
      recordKind: 'agenda',
    },
    {
      url: download + '9bf6d6c95f2db/pdf',
      meetingDay: '2026-12-08',
      recordKind: 'minutes',
    },
  ])
})

test('allows only verified Pineville viewer redirects for notices', async () => {
  const root = config('rapides-pineville-notices').rootUrl
  const mock = replies((url) => {
    if (url === root)
      return [1, 2, 3]
        .map((i) =>
          anchor(root + '?view=item&amp;id=' + i, 'Public Notice ' + i),
        )
        .join('')
    if (url.endsWith('=1')) return redirect(library + nodeId)
    if (url.endsWith('=2')) return redirect('https://outside.invalid/redirect')
    if (url.endsWith('=3')) return redirect(library + 'invalid')
    return new Response('viewer')
  })
  const { documents, incomplete } = await discover('rapides-pineville-notices')
  expect(incomplete).toBe(true)
  expect(documents.map((d) => d.url)).toEqual([download + nodeId + '/pdf'])
  expect(mock.mock.calls.some(([url]) => url.includes('outside.invalid'))).toBe(
    false,
  )
})

test('uses Rapides committee row dates and retains December when the new archive fails', async () => {
  const row = (day: string, file: string) =>
    '<tr><td>' +
    day +
    '</td><td>' +
    anchor('/wp-content/uploads/2026/11/' + file + '.pdf', 'Committee Agenda') +
    '</td></tr>'
  const mock = replies((url) =>
    url.includes('/2027-')
      ? new Response('not ready', { status: 404 })
      : row('December 1, 2026', 'committee') +
        row('December 1, 2025', 'stale') +
        row('TBD', 'next'),
  )
  const { documents, incomplete } = await discover('rapides-jury-committees')
  expect(incomplete).toBe(true)
  expect(mock).toHaveBeenCalledTimes(2)
  expect(documents).toMatchObject([
    { meetingDay: '2026-12-01', recordKind: 'agenda' },
  ])
})

test('bounds port detail requests and files, retains working siblings and excludes external links', async () => {
  const root = config('rapides-port').rootUrl
  const mock = replies((url) => {
    if (url === root)
      return ['december', 'november', 'october', 'september', 'august']
        .map((m) => anchor('/' + m + '-2026-meeting/', m))
        .join('')
    if (url.includes('november')) return new Response('', { status: 503 })
    if (url.includes('october')) return '<title>Just a moment...</title>'
    if (url.includes('september'))
      return (
        anchor('/wp-content/uploads/sep.pdf', 'Notice') +
        anchor('https://outside.invalid/uploads/bad.pdf', 'Notice')
      )
    return Array.from({ length: 14 }, (_, i) =>
      anchor('/wp-content/uploads/dec' + i + '.pdf', 'Agenda'),
    ).join('')
  })
  const result = await discover('rapides-port')
  expect(result.incomplete).toBe(true)
  expect(mock).toHaveBeenCalledTimes(5)
  expect(result.documents).toHaveLength(13)
  expect(result.documents.at(-1)?.url).toBe(
    'https://clrport.com/wp-content/uploads/sep.pdf',
  )
})

test('scopes migrated and legacy state files, bounds the horizon and flags a mislabeled agenda', async () => {
  const folder = '/Files/Entity/654CFA31-63F4-4BA9-B43A-14023D952CF8/'
  const file = 'DA886899-F47A-4728-BB71-039F0AB99561.docx'
  const legacy =
    'https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/MeetingMinutes/'
  const mock = replies((url) => {
    if (url.endsWith('/Notices_JSON'))
      return Response.json(
        JSON.stringify([
          { date: '2027-06-09', fpath: folder + 'Notice/' + file },
          { date: '2026-12-09', fpath: folder + 'Notice/' + file },
          { date: '2026-12-08', fpath: folder + 'Minutes/' + file },
          {
            date: '2026-12-07',
            fpath: 'https://outside.invalid' + folder + 'Notice/' + file,
          },
          { date: '2026-12-06', fpath: null },
          { date: '2026-11-31', fpath: folder + 'Notice/' + file },
        ]),
      )
    return Response.json([
      { date: '2026-11-11', fpath: folder + 'Minutes/' + file },
      { date: '2026-10-05', uri: legacy + '112_Meeting October.docx' },
      { date: '2026-09-01', uri: legacy + '111_OtherDistrict.pdf' },
      {
        date: '2026-05-13',
        uri: legacy + '112_GOPC_Agenda.docx',
        fname: 'GOPC_Agenda.docx',
      },
    ])
  })
  const result = await discover('ouachita-port')
  expect(mock).toHaveBeenCalledTimes(2)
  for (const [, init] of mock.mock.calls)
    expect(init).toMatchObject({
      method: 'POST',
      body: 'id=67',
      redirect: 'manual',
    })
  expect(result.incomplete).toBe(true)
  expect(result.documents.map((d) => [d.meetingDay, d.recordKind])).toEqual([
    ['2026-12-09', 'agenda'],
    ['2026-11-11', 'minutes'],
    ['2026-10-05', 'minutes'],
    ['2026-05-13', 'agenda'],
  ])
})

test('limits the state feed to eight files per kind and keeps notices when the minutes API fails', async () => {
  replies((url) =>
    url.endsWith('/Minutes_JSON')
      ? new Response('malformed')
      : Response.json(
          Array.from({ length: 20 }, (_, i) => ({
            date: '2026-12-01',
            uri:
              'https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/MeetingNotices/112_meeting-' +
              i +
              '.pdf',
          })),
        ),
  )
  const { documents, incomplete } = await discover('ouachita-port')
  expect(documents).toHaveLength(8)
  expect(incomplete).toBe(true)
})

test('uses the annual headings to distinguish levee minutes from identically named agendas', async () => {
  const section = (heading: string, id: string) =>
    '<h2>' +
    heading +
    '</h2>' +
    anchor('/_files/ugd/2acf2e_' + id + '.pdf', 'December')
  replies(
    () =>
      section('2026 Agendas', 'ab') +
      section('2026 Minutes', 'cd') +
      section('2020 Agendas', 'ef'),
  )
  const { documents, incomplete } = await discover('rapides-red-river-levee')
  expect(incomplete).toBe(false)
  expect(documents.map((d) => d.recordKind)).toEqual(['agenda', 'minutes'])
})

test('finds both communications district indexes and upgrades older HTTP links to HTTPS', async () => {
  const base = 'http://bossiercommunications.org/'
  const root = config('bossier-communications').rootUrl
  const mock = replies((url) => {
    if (url === root)
      return (
        anchor(base + '?page_id=111', '2026 BOARD MEETING MINUTES') +
        anchor(base + '?page_id=222', '2026 MEETING AGENDAS') +
        anchor(base + '?page_id=333', '2022 MEETING AGENDAS')
      )
    const type = url.includes('222') ? 'Agendas' : 'Minutes'
    return anchor(base + type + '/2026/November.pdf', 'November')
  })
  const { documents, incomplete } = await discover('bossier-communications')
  expect(incomplete).toBe(false)
  expect(mock).toHaveBeenCalledTimes(3)
  expect(documents.map((d) => d.recordKind)).toEqual(['agenda', 'minutes'])
  expect(
    documents.every((d) =>
      d.url.startsWith('https://bossiercommunications.org/'),
    ),
  ).toBe(true)
})

test('rejects an oversized listing before parsing its links', async () => {
  replies(
    () =>
      new Response('placeholder', {
        headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
      }),
  )
  await expect(discover('rapides-port')).rejects.toThrow('download limit')
})

test('keeps Shreveport searches within named shared agencies and extracts the matching appointment only', async () => {
  const origin = 'https://shreveportla.primegov.com'
  const attachment =
    '/api/compilemeetingattachmenthistory/historyattachment/?historyId=c74152bf-79f7-4d4b-bd92-db9cbd1dd1e8'
  const visit = 'https://www.shreveportla.gov/DocumentCenter/View/29571/Edwards'
  const entry = (id: number, title: string) => ({
    id,
    meetingId: 12,
    meetingTitle: 'January 13, 2026 City Council Meeting',
    meetingDate: '2026-01-13T15:00:00',
    info: 'Item',
    systemItemIsRestricted: false,
    title,
    documentList: [
      { id: 345, meetingId: 12, publishStatus: 1, templateName: 'HTML Agenda' },
    ],
  })
  const port = 'Caddo-Bossier Parishes Port Commission'
  const tourism = 'Visit Shreveport Bossier Board'
  const mock = replies((url) => {
    if (url === origin + '/api/v2/PublicPortal/search')
      return Response.json([
        entry(1, port),
        entry(2, tourism),
        entry(3, 'Business address in Bossier City'),
        { ...entry(4, port), systemItemIsRestricted: true },
        { ...entry(5, port), meetingTitle: 'Administrative Conference' },
      ])
    return (
      '<h3>' +
      port +
      '</h3><div id="agenda_item_area_1">' +
      anchor(attachment, 'House Bill 170') +
      '</div>' +
      '<h3>Library ' +
      anchor(visit.replace('29571', '29572'), 'other') +
      '<br>' +
      tourism +
      ' ' +
      anchor(visit, 'confirmation') +
      '<br>Another agency</h3>' +
      '<div id="agenda_item_area_2"></div>'
    )
  })
  const { documents, incomplete } = await discover('bossier-shreveport')
  expect(mock).toHaveBeenCalledTimes(2)
  expect(mock.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    body: expect.stringContaining('ItemTitle=Bossier'),
  })
  expect(mock.mock.calls[1][0]).toBe(
    origin + '/Portal/Meeting?compiledMeetingDocumentFileId=345',
  )
  expect(incomplete).toBe(false)
  expect(documents.map((d) => d.url)).toEqual([origin + attachment, visit])
  expect(documents.every((d) => d.recordKind === 'other')).toBe(true)
})

test('rejects unseen or ambiguous Shreveport attachments and unrelated meeting IDs', async () => {
  const result = {
    id: 1,
    meetingId: 9,
    title: 'Caddo-Bossier Parishes Port Commission',
    meetingTitle: 'City Council Meeting',
    meetingDate: '2026-04-14',
    systemItemIsRestricted: false,
    info: 'Item',
    documentList: [
      { id: 10, meetingId: 8, publishStatus: 1, templateName: 'HTML Agenda' },
    ],
  }
  const mock = replies(() => Response.json([result]))
  const check = await discover('bossier-shreveport')
  expect(check.incomplete).toBe(true)
  expect(check.documents).toEqual([])
  expect(mock).toHaveBeenCalledTimes(1)
})

test('limits retries when several Shreveport items share one missing agenda', async () => {
  const rows = Array.from({ length: 41 }, (_, i) => ({
    id: i + 1,
    meetingId: 9,
    title: 'Caddo-Bossier Parishes Port Commission',
    meetingTitle: 'City Council Meeting',
    meetingDate: '2026-04-14',
    systemItemIsRestricted: false,
    info: 'Item',
    documentList: [
      { id: 10, meetingId: 9, publishStatus: 1, templateName: 'HTML Agenda' },
    ],
  }))
  const request = replies((url) =>
    url.endsWith('/search')
      ? Response.json(rows)
      : new Response(null, { status: 404 }),
  )
  const problems: string[] = []
  const check = await discoverListing(
    config('bossier-shreveport'),
    0,
    asOf,
    (reason) => problems.push(reason),
  )
  expect(check).toEqual({ documents: [], incomplete: true })
  expect(problems).toContain('More than 40 Bossier council search results.')
  expect(request).toHaveBeenCalledTimes(2)
})

test('resolves only the sheriff’s public document links and flags missing channels', async () => {
  const id = '1O5e3efPwo_IYQsvevhxiyq963DWPVBKq'
  const viewer = 'https://drive.google.com/file/d/' + id + '/view?usp=sharing'
  replies(
    () =>
      anchor(viewer, 'Public Hearing Meeting') +
      anchor(viewer.replace(id, id + 'a'), 'Directions') +
      anchor('https://outside.invalid/' + id, 'Tax Millage'),
  )
  const { documents, incomplete } = await discover('ouachita-sheriff')
  expect(incomplete).toBe(true)
  expect(documents.map((d) => d.url)).toEqual([
    'https://drive.usercontent.google.com/download?id=' +
      id +
      '&export=download',
  ])
  expect(documents[0].publishedDate).toBeUndefined()
})

test('separates short Rapides 911 links by heading and same-day regular or special session', async () => {
  replies(
    () =>
      '<h4>Meeting nOTICES</h4>' +
      anchor('/rpcd-august-2026-notice/', 'August 2026') +
      '<h4>Meeting Agendas</h4>' +
      anchor('/june-2026-agenda/', 'June 10, 2026') +
      anchor(
        '/wp-content/uploads/2026/06/special.pdf',
        'June 16, 2026 - Special Session',
      ) +
      '<h4>Meeting Minutes</h4>' +
      anchor('/6-16-2026-special-session/', 'June 16,2026 - Special Session') +
      '<h4>Archives</h4>' +
      anchor('/2025-board-meetings/', 'January 2025'),
  )
  const { documents, incomplete } = await discover('rapides-communications')
  expect(incomplete).toBe(false)
  expect(documents.map((d) => [d.recordKind, d.meetingDay])).toEqual([
    ['agenda', undefined],
    ['agenda', '2026-06-16'],
    ['agenda', '2026-06-10'],
    ['minutes', '2026-06-16'],
  ])
})

test('keeps a state Word agenda ahead of Richwood’s local archive as its own filing', async () => {
  replies(
    () =>
      '<tr><td>Town of Richwood</td><td>12/15/2026 8:39 AM</td><td>' +
      anchor('/media/04lewka4/december-17-2026.doc', 'Notice') +
      '</td></tr>',
  )
  const { documents } = await discover('ouachita-richwood-notices')
  expect(documents).toMatchObject([
    { recordKind: 'agenda', postedDay: '2026-12-15', meetingDay: '2026-12-17' },
  ])
})

test('a blocked Cleco page keeps two official rate files with incomplete discovery', async () => {
  replies(() => new Response('Access blocked', { status: 403 }))
  const result = await discover('rapides-cleco')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(2)
  expect(
    result.documents.every(
      (d) =>
        d.url.startsWith('https://www.cleco.com/docs/') &&
        d.recordKind === 'other',
    ),
  ).toBe(true)
})

test('separates the assessor’s notice dates from the meetings recorded in signed minutes', async () => {
  replies(() => new Response('Forbidden', { status: 403 }))
  const result = await discover('bossier-assessor-district')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(4)
  for (const [postedDay, meetingDay] of [
    ['2026-12-14', '2026-12-15'],
    ['2026-08-14', '2026-08-17'],
  ]) {
    const pair = result.documents.filter((doc) => doc.meetingDay === meetingDay)
    expect(pair.find((doc) => doc.recordKind === 'agenda')?.postedDay).toBe(
      postedDay,
    )
    expect(pair.find((doc) => doc.recordKind === 'minutes')).toBeDefined()
  }
})

test('rechecks the assessor index without treating an unfamiliar notice as a meeting', async () => {
  const uploads = '/wp-content/uploads/'
  replies(
    () =>
      anchor(uploads + 'Notice.pdf', 'January 6, 2027 Notice') +
      anchor(uploads + 'scan-2027-01-09.pdf', 'January 8, 2027 Minutes') +
      anchor(
        uploads + 'doc00015120261215100728.pdf',
        'December 15, 2026 Minutes',
      ) +
      anchor(uploads + 'Fraud.pdf', 'July 2014 Fraud Notice') +
      anchor('https://example.com/other.pdf', 'January 8, 2027 Minutes'),
  )
  const result = await discover('bossier-assessor-district')
  expect(result.incomplete).toBe(false)
  expect(result.documents).toHaveLength(6)
  expect(
    result.documents.find((doc) => doc.url.endsWith('/Notice.pdf')),
  ).toMatchObject({
    recordKind: 'other',
    publishedDate: '2027-01-06',
  })
  expect(
    result.documents.find((doc) => doc.url.endsWith('/Notice.pdf'))?.meetingDay,
  ).toBeUndefined()
  expect(
    result.documents.find((doc) => doc.url.endsWith('/scan-2027-01-09.pdf')),
  ).toMatchObject({
    recordKind: 'minutes',
    publishedDate: '2027-01-08',
    meetingDay: '2027-01-08',
  })
})

test('reports when a protected index exceeds the discovery limit', async () => {
  replies(() =>
    Array.from({ length: 13 }, (_, i) =>
      anchor(
        '/wp-content/uploads/notice-' + i + '.pdf',
        'March ' + (i + 1) + ', 2027 Notice',
      ),
    ).join(''),
  )
  const result = await discover('bossier-assessor-district')
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(12 + 4)
})
