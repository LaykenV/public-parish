import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createCoverageHarness,
  expectValidCoverageSources,
  stubFetchBody as fixture,
  TEST_DAY as day,
} from '../../../evals/coverageTestHelpers'
import { discoverListing } from '../discovery'
import { sources } from './utilityGaps'

const { source } = createCoverageHarness(sources, day)
async function discover(slug: string) {
  const problems: string[] = []
  const result = await discoverListing(source(slug), 0, day, (p) =>
    problems.push(p),
  )
  return { ...result, problems }
}
afterEach(() => vi.unstubAllGlobals())

it('keeps utility slugs distinct and limits listings to approved hosts', () => {
  expectValidCoverageSources(sources)
  for (const config of sources) expect(config.listings).toEqual([])
})

describe('active utility and port scrapers', () => {
  it('stops at the next LEPA heading, ignores unlinked minutes, and flags conflicts', async () => {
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

    fixture(
      '<h3>Board Meetings</h3><li>September 9, 2026 ' +
        '<a href="/wp-content/uploads/2026/11/AGENDA-September-9-2026-2.pdf">Minutes</a>' +
        '<a href="/wp-content/uploads/2026/11/AGENDA-September-8-2026.pdf">Agenda</a>' +
        '<a href="https://lepa.com.example.com/wp-content/uploads/2026/11/fake.pdf">Agenda</a></li>',
    )
    const conflict = await discover('lafayette-lepa')
    expect(conflict.documents).toHaveLength(1)
    expect(conflict.documents[0].recordKind).toBe('agenda')
    expect(conflict.documents[0].meetingDay).toBeUndefined()
    expect(conflict.problems).toHaveLength(2)
  })

  it('keeps the posted day in the correct Tangipahoa Water row', async () => {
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

  it('preserves DOCX port revisions for the packet reader and flags legacy DOC files', async () => {
    const row = (name: string, file: string, posted: string) =>
      `<tr><td>${name}</td><td>${posted}</td><td><a href="/media/${file}">Notice</a></td></tr>`
    const port = 'South Tangipahoa Parish Port Commission'
    const file = '/agenda-public-hearing-regular-mtg-12-16-26.docx'
    fixture(
      '<table>' +
        row('Other Port', 'x/agenda-12-16-26.pdf', '12/11/2026') +
        row(port, 'older' + file, '12/11/2026') +
        row(port, 'newer' + file, '12/15/2026') +
        '</table>',
    )
    const result = await discover('port-manchac-notices')
    expect(result.documents.map((d) => [d.meetingDay, d.postedDay])).toEqual([
      ['2026-12-16', '2026-12-15'],
      ['2026-12-16', '2026-12-11'],
    ])
    expect(result.incomplete).toBe(false)
    fixture(
      '<table>' +
        row(port, 'older' + file.slice(0, -1), '12/11/2026') +
        '</table>',
    )
    const legacy = await discover('port-manchac-notices')
    expect(legacy.incomplete).toBe(true)
    expect(legacy.problems[0]).toMatch(/manual reading/)
  })

  it('retains SWBNO rates only when units and dollar amounts are present', async () => {
    fixture(
      '<h2>Water Quantity Rates</h2><p>First 3,000 gallons $16.50</p><footer>December 17, 2026</footer>',
    )
    const [doc] = (await discover('orleans-swbno-rates')).documents
    expect(doc.recordKind).toBe('other')
    expect(doc.meetingDay).toBeUndefined()
    expect(doc.publishedDate).toBeUndefined()
    fixture('<h2>Water Quantity Rates</h2><p>Call the office</p>')
    await expect(discover('orleans-swbno-rates')).rejects.toThrow(
      'Missing service rates',
    )
  })
})
