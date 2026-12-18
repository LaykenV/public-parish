import { afterEach, expect, test, vi } from 'vitest'
import {
  stubFetchSequence as pages,
  TEST_DAY,
} from '../../../evals/coverageTestHelpers'
import { configuration } from '../catalog'
import { discoverListing } from '../discovery'

afterEach(() => vi.unstubAllGlobals())

function list(slug: string, index = 0, day = TEST_DAY) {
  return discoverListing(configuration(slug), index, day)
}
const missing = () => new Response('', { status: 404 })
const jury =
  '<table><tr><td>December 1, 2026</td><td><a href="/wp-content/uploads/2026/12/j.pdf">Jury Agenda</a><a href="/wp-content/uploads/2026/12/c.pdf">Committee Agenda</a></td></tr></table>'
const yearLink = (y: number) => `<a href="/${y}-police-jury-meetings/">${y}</a>`
const navigation = yearLink(2026) + yearLink(2025)

test.each(['rapides-parish', 'rapides-jury-committees'])(
  'checks the Rapides year menu on a future 404 for %s',
  async (slug) => {
    const index = slug === 'rapides-parish' ? 1 : 0
    for (const [menu, incomplete] of [
      [navigation, false],
      ['', true],
      [navigation + yearLink(2027), true],
    ] as const) {
      pages(menu + jury, missing(), menu + jury)
      const result = await list(slug, index)
      expect(result.incomplete).toBe(incomplete)
      expect(result.documents).toMatchObject([{ meetingDay: '2026-12-01' }])
    }
    pages(jury + navigation, new Response('', { status: 503 }))
    expect((await list(slug, index)).incomplete).toBe(true)
    pages(missing(), jury + navigation)
    expect((await list(slug, index, '2027-01-03')).incomplete).toBe(true)
  },
)

test('JLCB must still designate the checked archive as current', async () => {
  const meeting = '<a href="/Docs/2026/a.pdf">12-10-26 Meeting File</a>'
  for (const y of [2026, 2027]) {
    pages(
      meeting,
      missing(),
      `<a href="default_Archives${y}.aspx">Current Meetings &amp; Documents</a>`,
    )
    expect((await list('jlcb')).incomplete).toBe(y !== 2026)
  }
})

test('a repeated coastal archive needs a separate upcoming calendar and all newly linked files', async () => {
  const event = (day: string, file: string) =>
    `<div class="result-content"><h4>Coastal Protection and Restoration Authority Board Meeting</h4><div class="date">${day}</div>${file}</div><!-- /result-content-->`
  const old = event(
    'November 18, 2026',
    '<a href="/wp-content/uploads/2026/CPRA-Agenda.pdf">Agenda</a>',
  )
  const upcoming =
    '<li class="calendarTop currentPage"></li><a href="/calendar/?y=2026">2026 Archive</a>'
  const next =
    upcoming +
    event(
      'Jan 13, 2027',
      '<a href="/wp-content/uploads/2027/CPRA-Agenda.pdf">Agenda</a>',
    )
  pages(old, old, old)
  expect((await list('cpra')).incomplete).toBe(true)
  pages(old, old, upcoming + event('Jan 13, 2027', ''))
  expect((await list('cpra')).incomplete).toBe(false)
  pages(old, old, next, next)
  const result = await list('cpra')
  expect(result.incomplete).toBe(false)
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    '2026-11-18',
    '2027-01-13',
  ])
})

test('distinguishes a blank future water archive from a blocked or unrecognized file', async () => {
  const current =
    '<a href="/wp-content/uploads/2026/12/a.pdf">December 15, 2026 Agenda</a>'
  for (const content of ['', 'No access', '<a href="/new.pdf">Agenda</a>']) {
    const future = `<h1>Reports in Agenda and Minutes 2027</h1><article><div data-elementor-type="wp-page">${content}</div></article>`
    pages(current, future, future)
    expect((await list('livingston-ward-two-water')).incomplete).toBe(!!content)
  }
})

test('port budget uses the hearing date, keeps the proposal undated and checks the sitemap', async () => {
  const archive =
    '<a href="/hubfs/2027%20Budget.pdf">2027 Proposed Budget</a><a href="/hubfs/2027%20Proposed%20PORT%20Hearings.pdf?hsLang=en">11.17.26 Port Budget Hearings</a>'
  const entry = (suffix: string) =>
    `<loc>https://www.louisianagatewayport.com/public-agendas${suffix}</loc>`
  for (const extra of ['', entry('-2027')]) {
    pages(
      archive,
      missing(),
      '<urlset>' + entry('') + entry('-2026') + extra + '</urlset>',
    )
    const result = await list('plaquemines-port-budget')
    expect(result.incomplete).toBe(!!extra)
    expect(result.documents.map((d) => d.meetingDay)).toEqual([
      undefined,
      '2026-11-17',
    ])
    expect(result.documents.every((d) => !d.postedDay)).toBe(true)
  }
})

test('requires the right Metro category and an intact empty table', async () => {
  const current =
    '<a href="/AgendaCenter/ViewFile/Agenda/_12152026-2502">Metropolitan Council Public Notice</a>'
  for (const id of ['3', '12']) {
    const future = `<span id="section${id}"><button onclick="changeYear(2026, ${id}, 'a0')">2026</button><table id="table${id}"><caption>List of Agendas</caption><tbody><!-- empty --></tbody></table></span>`
    pages(current, future, future)
    expect((await list('ebr-metro')).incomplete).toBe(id !== '3')
  }
})
