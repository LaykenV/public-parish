import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOURCES } from '../../sources/registry'
import { hostAllowed } from '../../sources/http'
import { discoverListing } from '../discovery'
import { sources } from './utilityGaps'

const day = '2026-12-17'
const source = (slug: string) => sources.find((s) => s.slug === slug)!
const fixture = (body: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body)),
  )
async function discover(slug: string) {
  const problems: string[] = []
  const result = await discoverListing(source(slug), 0, day, (p) =>
    problems.push(p),
  )
  return { ...result, problems }
}
afterEach(() => vi.unstubAllGlobals())

it('keeps private slugs distinct and limits utility listings to their approved hosts', () => {
  expect(new Set(sources.map((s) => s.slug)).size).toBe(sources.length)
  for (const config of sources) {
    expect(SOURCES.some((s) => s.slug === config.slug)).toBe(false)
    expect(config.firecrawl).toBe('never')
    expect(
      config.discover ? !config.listings.length : config.listings.length === 1,
    ).toBe(true)
    expect(hostAllowed(config.rootUrl, config.allowedHosts)).toBe(true)
    for (const listing of config.listings)
      if (listing.kind === 'html')
        expect(hostAllowed(listing.url, config.allowedHosts)).toBe(true)
  }
})

describe('power and water board files', () => {
  it('stops at the next LEPA heading and ignores unlinked minutes and late upload folders', async () => {
    fixture(
      '<h3><strong>Board Meetings</strong></h3><ul>' +
        '<li>November 19, 2026 <a href="/wp-content/uploads/2026/11/NOTICE-AGENDA-November-19-2026.pdf">Agenda</a> Minutes</li>' +
        '<li>July 16, 2026 <a href="/wp-content/uploads/2026/11/BOD-MINUTES-JULY-16-2026-1.pdf">Minutes</a></li>' +
        '</ul><h3>Operating Committee</h3><li>December 17, 2026 <a href="/wp-content/uploads/2026/12/Operating.pdf">Agenda</a></li>',
    )
    const board = await discover('lafayette-lepa')
    expect(board.incomplete).toBe(false)
    expect(
      board.documents.map((d) => [d.meetingDay, d.recordKind, d.postedDay]),
    ).toEqual([
      ['2026-11-19', 'agenda', undefined],
      ['2026-07-16', 'minutes', undefined],
    ])
    const operating = await discover('lafayette-lepa-operating')
    expect(operating.documents.map((d) => d.meetingDay)).toEqual(['2026-12-17'])
    await expect(discover('lafayette-lepa-participants')).rejects.toThrow(
      'Missing LEPA section',
    )
  })
  it('holds conflicting meeting days and discards an agenda mislabeled as minutes', async () => {
    fixture(
      '<h3>LEPA 1 Participants Committee</h3><li>September 9, 2026 ' +
        '<a href="/wp-content/uploads/2026/11/AGENDA-September-9-2026-2.pdf">Minutes</a>' +
        '<a href="/wp-content/uploads/2026/11/AGENDA-September-8-2026.pdf">Agenda</a>' +
        '<a href="https://lepa.com.example.com/wp-content/uploads/2026/11/fake.pdf">Agenda</a></li>',
    )
    const result = await discover('lafayette-lepa-participants')
    expect(result.documents).toHaveLength(1)
    expect(result.documents[0].recordKind).toBe('agenda')
    expect(result.documents[0].meetingDay).toBeUndefined()
    expect(result.documents[0].publishedDate).toBeUndefined()
    expect(result.problems).toHaveLength(2)
  })
  it('keeps the posted day in the correct utility row', async () => {
    fixture(
      '<li data-client-id="531"><a href="/documents/531/December_7__2026_Agenda.pdf"><span>Agenda December 7, 2026</span></a>' +
        '<small>Posted 12:53 pm, December 4, 2026</small></li>' +
        '<li data-client-id="1"><a href="/documents/531/Other.pdf">Agenda December 8, 2026</a></li>' +
        '<li data-client-id="531"><a href="/documents/99/not-ours.pdf">Agenda October 6, 2026</a></li>',
    )
    const { documents } = await discover('tangipahoa-water-agendas')
    expect(documents).toHaveLength(1)
    expect(documents[0]).toMatchObject({
      meetingDay: '2026-12-07',
      postedDay: '2026-12-04',
      recordKind: 'agenda',
    })
  })
  it('separates public filings from other bodies and preserves both port revisions', async () => {
    const row = (name: string, file: string, posted: string) =>
      '<tr><td>' +
      name +
      '</td><td>' +
      posted +
      '</td><td><a href="/media/' +
      file +
      '">Notice</a></td></tr>'
    const port = 'South Tangipahoa Parish Port Commission'
    const file = '/agenda-public-hearing-regular-mtg-12-16-26.docx'
    fixture(
      '<table>' +
        row(
          'Tangipahoa Water District',
          'w/december-7-2026-agenda.pdf',
          '12/4/26 12:53 PM',
        ) +
        row('North Tangipahoa Water District', 'x/fake-agenda.pdf', '12/4/26') +
        row(port, 'older' + file, '12/11/2026') +
        row(port, 'newer' + file, '12/15/2026') +
        '</table>',
    )
    const water = await discover('tangipahoa-water-notices')
    expect(water.documents).toHaveLength(1)
    expect(water.documents[0]).toMatchObject({
      meetingDay: '2026-12-07',
      postedDay: '2026-12-04',
    })
    const result = await discover('port-manchac-notices')
    expect(result.documents.map((d) => [d.meetingDay, d.postedDay])).toEqual([
      ['2026-12-16', '2026-12-15'],
      ['2026-12-16', '2026-12-11'],
    ])
    expect(result.problems[0]).toMatch(/manual reading/)
  })
  it('retains an undated rate schedule only if the service units and dollar amounts are present', async () => {
    fixture(
      '<h2>Water Rates for Single Users</h2><p>First 2,000 gallons $16.50</p><footer>December 17, 2026</footer>',
    )
    const [doc] = (await discover('livingston-ward-two-water-rates')).documents
    expect(doc.recordKind).toBe('other')
    expect(doc.meetingDay).toBeUndefined()
    expect(doc.publishedDate).toBeUndefined()
    fixture('<h2>Water Rates for Single Users</h2><p>Call the office</p>')
    await expect(discover('livingston-ward-two-water-rates')).rejects.toThrow(
      'Missing service rates',
    )
  })
})

describe('drainage and ports', () => {
  it('checks public calendar status, path, date window and the unreliable minutes column', async () => {
    const path = '/Management/MeetingDocuments/'
    const name = 'fdce651a-4cc0-4177-be7f-2df3315a7af8.pdf'
    const row = {
      isActive: true,
      isDeleted: false,
      date: '2026-12-07T06:00:00',
      agendasFilePath: path + 'Agendas/' + name,
      minutesFilePath: path + 'Minutes/' + name,
    }
    fixture(
      JSON.stringify([
        row,
        {
          ...row,
          date: '2027-01-04T00:00:00',
          agendasFilePath: null,
          minutesFilePath: null,
        },
        { ...row, isActive: false },
        { ...row, isDeleted: true },
        { ...row, date: '2026-08-01' },
        {
          ...row,
          date: '2026-11-18',
          agendasFilePath: path + 'Minutes/' + name,
          minutesFilePath: '//other.org/f.pdf',
        },
      ]),
    )
    const { documents, problems } = await discover('livingston-drainage-2')
    expect(documents).toHaveLength(2)
    expect(documents.find((d) => d.recordKind === 'agenda')).toMatchObject({
      meetingDay: '2026-12-07',
      url: 'https://lpgdd2.primtek.net/api/Attachments/' + row.agendasFilePath,
    })
    const review = documents.find((d) => d.recordKind === 'other')!
    expect(review.meetingDay).toBeUndefined()
    expect(review.publishedDate).toBeUndefined()
    expect(problems).toHaveLength(4)
    expect(problems.join(' ')).toContain('2027-01-04')
  })
  it('filters state filings by board, feed, and regular board title', async () => {
    const folder = '/Files/Entity/8DA75A6C-881C-45D9-91FB-D5B461647FAD/'
    const id = 'F621D931-DD6C-4928-96EA-EC2B26837F50'
    const row = (file: string, name: string) => ({
      date: '2026-11-17',
      fname: name,
      fpath: file,
    })
    const fetch = vi.fn(async (url: string, opts: RequestInit) => {
      expect(opts.body).toBe('id=107')
      const rows = url.endsWith('Minutes_JSON')
        ? [
            row(
              folder + 'Minutes/' + id + '.pdf',
              '6 Minutes of RBM 11-17-26.pdf',
            ),
            row(
              folder + 'Minutes/' + id.replace('F621', 'F622') + '.pdf',
              'Administration Minutes.pdf',
            ),
            row(
              '/Files/Entity/other/Minutes/' + id + '.pdf',
              'Minutes of RBM.pdf',
            ),
          ]
        : [
            row(
              folder + 'Notice/' + id + '.pdf',
              'SLFPA-W Regular Board Meeting Agenda 11-17-26.pdf',
            ),
          ]
      return new Response(JSON.stringify(JSON.stringify(rows)))
    })
    vi.stubGlobal('fetch', fetch)
    const { documents, incomplete } = await discover('orleans-flood-west-state')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(documents.map((d) => d.recordKind)).toEqual(['agenda', 'minutes'])
    expect(incomplete).toBe(true)
  })
  it('separates port committees from board minutes and reports an unlinked date', async () => {
    fixture(
      '<h2>2026 Committee Meetings</h2><h3>Click dates below for agenda.</h3>' +
        '<p><a href="/s/Finance-REVISED.pdf">November 12, 2026</a><br>December 10, 2026</p>' +
        '<h2>2026 Board Meetings</h2><p><a href="/s/Minutes.pdf">November 19, 2026</a></p>',
    )
    const result = await discover('greater-baton-rouge-port-committees')
    expect(result.documents.map((d) => d.meetingDay)).toEqual(['2026-11-12'])
    expect(result.problems.join(' ')).toContain('2026-12-10')
  })
  it('leaves month-only hearing and board minutes undated', async () => {
    fixture(
      ['', ' Budget Public Hearing']
        .map(
          (s) =>
            '<a href="/wp-content/uploads/2026/05/Board.Minutes.03.2026' +
            s.replaceAll(' ', '.') +
            '.pdf">Board Minutes March 2026' +
            s +
            '</a>',
        )
        .join(''),
    )
    const { documents } = await discover('ascension-pontchartrain-levee')
    expect(documents).toHaveLength(2)
    for (const doc of documents) {
      expect(doc.meetingDay).toBeUndefined()
      expect(doc.recordKind).toBe('minutes')
    }
  })
})
