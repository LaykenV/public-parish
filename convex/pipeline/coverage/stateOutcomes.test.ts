import { afterEach, expect, test, vi } from 'vitest'
import {
  stubFetchSequence as replies,
  TEST_DAY as day,
} from '../../../evals/coverageTestHelpers'
import { sourceConfig } from '../../sources/registry'
import { discoverListing } from '../discovery'
import { officialKey, selectForBackfill } from '../policy'
import { bodies, sources } from './stateOutcomes'

const [sbc] = sources
const files = 'https://example.usrfiles.com/ugd/'
const packet = '<a href="' + files + 'book.pdf">Packet</a>'

afterEach(() => {
  vi.unstubAllGlobals()
})

test('keeps the existing packets and commission calendar under one statewide body', () => {
  expect(bodies.map((b) => [b.parish, b.sourceSlugs])).toEqual([
    ['louisiana', ['state-bond-commission', 'state-bond-commission-outcomes']],
  ])
  expect(sources).toHaveLength(1)
  expect(sourceConfig(sbc.slug)).toBeNull()
  expect(sbc).toMatchObject({
    jurisdictionSlug: 'louisiana',
    listings: [],
    firecrawl: 'never',
    cadenceHours: 6,
  })
})

function table(...rows: string[]) {
  return (
    '<table><tr><th>Meeting Date</th><th>Applications Due</th><th>10 Day Deadline</th><th>Election Date</th><th>1 Week Prior</th><th>24 Hours Prior</th><th>Post Meeting</th><th>LOC Certificates of Approval</th></tr>' +
    rows.join('') +
    '</table>'
  )
}

function row(
  date: string,
  post = '',
  certs = '',
  preliminary = '',
  posted = '',
) {
  const cells = [
    date,
    '11/01/2026',
    '11/17/2026',
    '04/17/2027',
    preliminary,
    posted,
    post,
    certs,
  ]
  return (
    '<tr>' +
    cells.map((c) => '<td><div>' + c + '</div></td>').join('') +
    '</tr>'
  )
}

function pdf(name: string, label: string) {
  return (
    '<a href="' + files + name + '.pdf#page=1"><span>' + label + '</span></a>'
  )
}

const earlier = row('07/07/2026', pdf('first', 'Minutes'))

test('reads nested meeting rows and skips the separate packet, video, deadlines and footer', async () => {
  const record = row(
    '12/09/2026',
    pdf('book', 'Final') +
      pdf('sap', '(*SAP)') +
      pdf('minutes', 'Minutes') +
      '<a href="https://senate.la.gov/video">➲</a>',
    pdf('loc', 'LOC 2') + pdf('res', 'RES1'),
    pdf('pre', 'Preliminary'),
    pdf('notice', 'Posted'),
  )
  const mock = replies(table(earlier, record) + pdf('other', 'Minutes'), packet)
  const result = await discoverListing(sbc, 0, day)
  expect(result.incomplete).toBe(false)
  expect(mock.mock.calls.map(([url]) => url)).toEqual([
    sbc.rootUrl,
    sourceConfig('state-bond-commission')!.rootUrl,
  ])
  const docs = result.documents.filter((d) => d.meetingDay === '2026-12-09')
  expect(docs.map((d) => d.recordKind)).toEqual([
    'agenda',
    'agenda',
    'agenda',
    'minutes',
    'other',
    'other',
  ])
  expect(docs.map((d) => d.url)).toEqual(
    ['pre', 'notice', 'sap', 'minutes', 'loc', 'res'].map(
      (name) => files + name + '.pdf',
    ),
  )
  expect(docs.at(-1)?.title).toContain('rescission')
  expect(docs.every((d) => !d.postedDay && !d.revisedDay)).toBe(true)
  expect(
    new Set(docs.map((d) => officialKey(d, 'state-bond-commission'))).size,
  ).toBe(6)
  expect(result.documents).toHaveLength(7)
})

test('retains the printed calendar once, advances through the year boundary and picks up a posted notice', async () => {
  const posted = pdf('same', 'Posted')
  const december = row(
    '12/09/2026',
    pdf('same', '(*SAP)') + pdf('minutes', 'Minutes'),
    '',
    '',
    posted,
  )
  const january = row('01/15/2027')
  const future = table(
    row('01/15/2027', '', '', pdf('new', 'Preliminary')),
    row('01/22/2027', pdf('stop', 'Cancellation Notice')),
    row('02/25/2027'),
  )
  const page = table(earlier, december, january) + future
  replies(page, packet, page, packet)
  const first = await discoverListing(sbc, 0, day)
  expect(first.incomplete).toBe(false)
  expect(
    first.documents.filter((d) => d.url === files + 'same.pdf'),
  ).toHaveLength(1)
  const upcoming = first.documents.filter(
    (d) => selectForBackfill(d, day) === 'upcoming',
  )
  expect(upcoming).toContainEqual(
    expect.objectContaining({
      meetingDay: '2027-01-15',
      url: sbc.rootUrl,
      recordKind: 'other',
    }),
  )
  expect(upcoming).toContainEqual(
    expect.objectContaining({
      meetingDay: '2027-01-15',
      url: files + 'new.pdf',
      recordKind: 'agenda',
    }),
  )
  const second = await discoverListing(sbc, 0, '2027-01-16')
  expect(second.documents.filter((d) => d.url === sbc.rootUrl)).toMatchObject([
    { meetingDay: '2027-02-25' },
  ])
})

test('checks the prior calendar at rollover and keeps only months in range from it', async () => {
  const mock = replies(
    table(row('01/20/2027')),
    packet,
    table(
      earlier,
      row('08/20/2026', pdf('august', 'Minutes')),
      row('12/10/2026', pdf('dec', 'Minutes')),
    ),
  )
  const result = await discoverListing(sbc, 0, '2027-01-02')
  expect(mock.mock.calls[2][0]).toBe(
    'https://www.treasury.la.gov/bond-commission-meetings-archive',
  )
  expect(result.documents.map((d) => d.meetingDay)).toEqual([
    '2026-12-10',
    '2026-08-20',
    '2027-01-20',
  ])
})

test('rejects untrusted or unknown links, flags impossible and conflicting meeting dates, and retains the uncontested record', async () => {
  const same = pdf('same', 'Minutes')
  replies(
    table(
      earlier,
      row('11/31/2026', pdf('bad', 'Minutes')),
      row('10/16/2026', same),
      row(
        '11/19/2026',
        same +
          pdf('new', 'Supplement') +
          '<a href="https://bad.usrfiles.com.example.org/ugd/foo.pdf">Minutes</a>',
      ),
    ),
    packet,
  )
  const result = await discoverListing(sbc, 0, day)
  expect(result.incomplete).toBe(true)
  expect(result.documents).toHaveLength(2)
  const conflict = result.documents.find((d) => d.url === files + 'same.pdf')
  expect(conflict).toBeDefined()
  expect(conflict).not.toHaveProperty('meetingDay')
  expect(conflict).not.toHaveProperty('publishedDate')
})

test('holds agendas when the packet check fails and keeps independently listed minutes', async () => {
  const mock = replies(
    table(row('12/09/2026', pdf('dec', 'Minutes') + pdf('a', 'Final'))),
    new Response(null, { status: 429 }),
  )
  const result = await discoverListing(sbc, 0, day)
  expect(mock).toHaveBeenCalledTimes(2)
  expect(result.incomplete).toBe(true)
  expect(result.documents).toMatchObject([
    { url: files + 'dec.pdf', recordKind: 'minutes' },
  ])
})

test('refuses a blocked, partial or oversized listing and redirects outside the index host', async () => {
  const mock = replies(
    'Additional Verification Required',
    new Response('', { status: 206 }),
    new Response('', {
      headers: { 'Content-Length': String(3 * 1024 * 1024 + 1) },
    }),
    new Response(null, {
      status: 302,
      headers: { Location: files + 'other.pdf' },
    }),
  )
  for (const reason of [
    'access check',
    '206',
    'download limit',
    'allowed hosts',
  ]) {
    await expect(discoverListing(sbc, 0, day)).rejects.toThrow(reason)
  }
  expect(mock).toHaveBeenCalledTimes(4)
})
