import { afterEach, expect, test, vi } from 'vitest'
import {
  createCoverageHarness,
  expectValidCoverageSources,
  stubFetch,
  TEST_DAY as asOf,
} from '../../../evals/coverageTestHelpers'
import { hostAllowed } from '../../sources/http'
import { sources } from './north'

const { source: config, list: discover } = createCoverageHarness(sources, asOf)
const replies = (
  handler: (url: string, init: RequestInit) => string | Response,
) => stubFetch(handler, { 'Content-Type': 'text/html' })
const anchor = (href: string, label: string) => `<a href="${href}">${label}</a>`
const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } })
afterEach(() => vi.unstubAllGlobals())

test('covers only Bossier, Ouachita, and Rapides without duplicating slugs', () => {
  const slugs = expectValidCoverageSources(sources, [
    'bossier-parish',
    'ouachita-parish',
    'rapides-parish',
  ])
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

test('keeps an unavailable district index incomplete even when recovery PDFs work', async () => {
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
  expect(rapides.documents).toHaveLength(10)
  expect(rapides.documents.every((d) => d.recordKind === 'other')).toBe(true)
})

test('resolves versioned Finalsite PDFs and rejects wrong tenants or off-host redirects', async () => {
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

test('only resolves Rapides finance redirects belonging to rpsbus', async () => {
  const cdn = 'https://resources.finalsite.net/images/v987/'
  const file = cdn + 'rpsbus/files/OperatingBudget.pdf'
  replies((url) => {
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
  const financial = await discover('rapides-school-board')
  expect(financial.incomplete).toBe(true)
  expect(financial.documents[0].url).toBe(file)
  expect(
    financial.documents.every(
      (d) => d.url.includes('/rpsbus/') && !d.url.includes('web_phs'),
    ),
  ).toBe(true)
})

test('Monroe City school minutes include special calls without unrelated Wix links', async () => {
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

test('keeps Monroe City filing day, meeting day and amended notice separate', async () => {
  const row = (name: string, day: string, file: string) =>
    `<tr><td>${name}</td><td>${day}</td><td>${anchor(`/media/123/${file}.pdf`, 'Notice')}</td></tr>`
  replies(
    () =>
      row('City of Monroe', '12/3/26', 'notice-with-agenda12082026') +
      row('City of West Monroe', '12/6/26', 'notice-with-agenda12082026mtg') +
      row('City of Monroe', '12/7/26', 'notice-with-amended-agenda12082026mtg'),
  )
  const result = await discover('ouachita-monroe')
  expect(result.documents.map((d) => [d.meetingDay, d.postedDay])).toEqual([
    ['2026-12-08', '2026-12-07'],
    ['2026-12-08', '2026-12-03'],
  ])
})

test('uses the West Monroe planning meeting date while retaining its CivicPlus number', async () => {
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

test('validates the Pineville tenant and uses the date in its own meeting row', async () => {
  const library =
    'https://library.municode.com/la/pineville/munidocs/munidocs?nodeId='
  const nodeId = '9bd40b3d3df33'
  const download =
    'https://mcclibraryfunctions.azurewebsites.us/api/munidocDownload/31105/'
  const row = (day: string, links: string) =>
    `<tr><td>${day}</td><td>${links}</td></tr>`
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

test('uses Rapides committee row dates and retains December when the new archive fails', async () => {
  const row = (day: string, file: string) =>
    `<tr><td>${day}</td><td>${anchor(`/wp-content/uploads/2026/11/${file}.pdf`, 'Committee Agenda')}</td></tr>`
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

test('bounds port detail requests and files, retains working siblings and rejects oversized listings', async () => {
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

  replies(
    () =>
      new Response('placeholder', {
        headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
      }),
  )
  await expect(discover('rapides-port')).rejects.toThrow('download limit')
})

test('scopes migrated and legacy DOA board files, bounds horizon, and limits to 8 per kind', async () => {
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

  replies((url) =>
    url.endsWith('/Minutes_JSON')
      ? new Response('malformed')
      : Response.json(
          Array.from({ length: 20 }, (_, i) => ({
            date: '2026-12-01',
            uri: `https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/MeetingNotices/112_meeting-${i}.pdf`,
          })),
        ),
  )
  const bounded = await discover('ouachita-port')
  expect(bounded.documents).toHaveLength(8)
  expect(bounded.incomplete).toBe(true)
})

test('requires the district page layout and matching tenant when a school page is unavailable', async () => {
  const root = config('ouachita-school-minutes').rootUrl
  const url =
    'https://resources.finalsite.net/images/v123/opsbnet/board/Minutes12082026.pdf'
  for (const layout of ['37832', '37833']) {
    replies((path) => {
      if (path === root) return new Response('', { status: 403 })
      if (path.endsWith('/fs/elements/37832?element_id=37832&page_id=6632'))
        return (
          `<div class="fsPageLayout fsLayout" id="fsEl_${layout}">` +
          anchor('/fs/resource-manager/view/aa', 'December 8, 2026') +
          '</div>'
        )
      if (path.endsWith('/aa')) return redirect(url)
      return new Response('pdf content')
    })
    const result = await discover('ouachita-school-minutes')
    expect(result.incomplete).toBe(layout !== '37832')
    expect(
      result.documents.some(
        (d) => d.url === url && d.meetingDay === '2026-12-08',
      ),
    ).toBe(layout === '37832')
  }
})
