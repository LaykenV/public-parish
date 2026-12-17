// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { configuration } from '../catalog'
import { discoverListing } from '../discovery'
import { authority, officialKey } from '../policy'
import { listDocuments } from '../../sources/adapters'
import { combinedMeetingDay, councilItemBody } from './councilAgenda'

const day = '2026-12-17'
afterEach(() => vi.unstubAllGlobals())
const serve = (text: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(text)),
  )

test('archives an explicitly linked cancellation and keeps the scheduled agenda as separate evidence for the same body', async () => {
  const source = configuration('plaquemines-hearings')
  const name = '_11172026-698'
  const markup =
    '<table><tr><td><h3 id="' +
    name +
    '">Nov 17, 2026</h3><a href="/AgendaCenter/ViewFile/Agenda/' +
    name +
    '">CANCELED Special Council Meeting Notice and Agenda</a></td><td><a href="/AgendaCenter/PreviousVersions/' +
    name +
    '">Previous Versions</a></td></tr></table>'
  serve(
    markup +
      '<a href="/AgendaCenter/PreviousVersions/_11182026-699">Other hearing</a><a href="/AgendaCenter/PreviousVersions/_11172026-698?file=1">Query</a>',
  )
  const { documents } = await discoverListing(source, 0, day)
  expect(documents).toHaveLength(2)
  const history = documents.find((d) => d.recordKind === 'other')!
  const agenda = documents.find((d) => d.recordKind === 'agenda')!
  expect(history).toMatchObject({
    meetingDay: '2026-11-17',
    officialId: 'civic:history:698',
  })
  expect(history.postedDay).toBeUndefined()
  const body = authority(source.slug, source.slug + ':0', history)
  expect(body).toEqual('plaquemines-parish')
  expect(officialKey(history, body)).not.toBe(officialKey(agenda, body))
  const live = await listDocuments(source, source.listings[0], new Date(day))
  expect(live.some((d) => d.url.includes('PreviousVersions'))).toBe(false)
})
test('a revision page on a different table row cannot attach to a matching ID elsewhere', async () => {
  serve(
    '<table><tr><td><a href="/AgendaCenter/ViewFile/Agenda/_11172026-698">CANCELED Special Council Meeting</a></td></tr><tr><td><h3 id="_11182026-699">Other day</h3><a href="/AgendaCenter/PreviousVersions/_11172026-698">Previous versions</a></td></tr></table>',
  )
  const result = await discoverListing(
    configuration('plaquemines-hearings'),
    0,
    day,
  )
  expect(result.documents).toHaveLength(1)
  expect(result.incomplete).toBe(true)
})
test('uses the current linked Lafayette document ID without admitting unrelated files, hosts or a guessed meeting date', async () => {
  serve(
    '<a href="http://apps.lafayettela.gov/OBCouncil/ViewDocument.aspx?docID=12345">Council Agenda (Upcoming)</a><a href="https://offsite.invalid/OBCouncil/ViewDocument.aspx?docID=900">Council Agenda (Upcoming)</a><a href="https://apps.lafayettela.gov/OBCouncil/ViewDocument.aspx?docID=77">Other information</a>',
  )
  const result = await discoverListing(
    configuration('lafayette-upcoming'),
    0,
    day,
  )
  expect(result.documents).toEqual([
    {
      url: 'https://apps.lafayettela.gov/OBCouncil/api/Document/12345/',
      title: 'Upcoming combined council agenda',
      recordKind: 'agenda',
      officialId: 'onbase:upcoming:12345',
    },
  ])
  expect(result.incomplete).toBe(false)
})
test('two matching printed headings can establish the day. An unrelated date, heading conflict or invalid weekday cannot', () => {
  const pages = ['PARISH', 'CITY'].map((office, i) => ({
    text:
      'REGULAR MEETING\nLAFAYETTE ' +
      office +
      ' COUNCIL\nCity-Parish Auditorium\nTUESDAY, DECEMBER 22' +
      (i ? '' : ',') +
      ' 2026 4:30 p.m.\nAGENDA\nPayment due January 1, 2027',
  }))
  expect(combinedMeetingDay(pages)).toBe('2026-12-22')
  expect(combinedMeetingDay(pages.slice(1))).toBeUndefined()
  expect(
    combinedMeetingDay([pages[0], { text: pages[1].text.replace('22', '29') }]),
  ).toBeUndefined()
  expect(
    combinedMeetingDay(
      pages.map((p) => ({ text: p.text.replace('TUESDAY', 'THURSDAY') })),
    ),
  ).toBeUndefined()
})
test('only printed measure codes can place an item with the city, the parish or both', () => {
  const place = (text: string) =>
    councilItemBody('lafayette-upcoming', 'unassigned', '[[Page 1]]\n' + text)
  expect(place('4. PR-012-2026 ...')).toBe('lafayette-parish-council')
  expect(place('6. JO-059-2026 ...')).toBe('lafayette-joint')
  expect(place('16. CO-119-2026 ...')).toBe('lafayette-city')
  expect(place('4. PR-012-2026 ...\n5. JO-059-2026 ...')).toBe('unassigned')
  expect(place('Previously amended under PR-012-2026.')).toBe('unassigned')
})
