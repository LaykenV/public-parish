import { afterEach, describe, expect, test, vi } from 'vitest'

import { listDocuments } from '../sources/adapters'
import { sourceConfig } from '../sources/registry'
import { configuration } from './catalog'
import { discoverListing } from './discovery'
import { authority, officialKey, selectForBackfill } from './policy'

const asOf = '2026-12-17'
const now = new Date(asOf + 'T12:00:00Z')

function pages(...replies: (string | Response)[]) {
  const request = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = replies.shift()
    if (reply === undefined) throw new Error('Unexpected request')
    return typeof reply === 'string' ? new Response(reply) : reply
  })
  vi.stubGlobal('fetch', request)
  return request
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CivicPlus meeting identity', () => {
  test('keeps both 702 links and excludes the port, cancellations and unlinked minutes', async () => {
    const source = sourceConfig('plaquemines-parish')!
    const html = `<base href="https://offsite.example/">
      <table><tr>
        <td><h3 id="_12102026-702">Dec 10, 2026</h3>
          <a href="/AgendaCenter/ViewFile/Agenda/_12102026-702">12-10-26 Council Meeting Notice and Agenda</a>
        </td>
        <td><a href="/AgendaCenter/ViewFile/Minutes/_12102026-702"
            aria-label="December 10, 2026, 12-10-26 Council Meeting Notice and Agenda. Minutes">
          <img alt="Minutes"></a></td>
        <td><a href="/AgendaCenter/ViewFile/Agenda/_12102026-702#page=1">Agenda</a></td>
      </tr><tr>
        <td><a href="/AgendaCenter/ViewFile/Agenda/_12102026-703">12-10-26 Port Meeting Notice and Agenda</a></td>
        <td><a href="/AgendaCenter/ViewFile/Minutes/_12102026-703" aria-label="Port Meeting Minutes"><img alt="Minutes"></a></td>
      </tr></table>
      <a href="/AgendaCenter/ViewFile/Agenda/_11172026-698">CANCELED Special Council Meeting</a>
      <a href="/AgendaCenter/ViewFile/Minutes/_11172026-698" aria-label="Special Council Meeting Minutes"></a>
      <a href="/AgendaCenter/ViewFile/Agenda/_11162026-697">Special Council Meeting Notice and Agenda</a>
      <a href="https://offsite.example/AgendaCenter/ViewFile/Minutes/_11162026-697">Council Meeting Minutes</a>
      <a href="/AgendaCenter/ViewFile/Minutes/_11162026-696">Minutes</a>
      <a href="/AgendaCenter/ViewFile/Minutes/_12102026-697">Minutes</a>`
    const request = pages(html, html)
    const { documents, incomplete } = await discoverListing(source, 0, asOf)
    expect(incomplete).toBe(false)
    expect(documents.map((d) => d.url)).toEqual([
      source.rootUrl + '/AgendaCenter/ViewFile/Agenda/_12102026-702',
      source.rootUrl + '/AgendaCenter/ViewFile/Minutes/_12102026-702',
      source.rootUrl + '/AgendaCenter/ViewFile/Agenda/_11162026-697',
    ])
    expect(documents.slice(0, 2)).toMatchObject([
      {
        meetingDay: '2026-12-10',
        recordKind: 'agenda',
        officialId: 'civic:702',
      },
      {
        meetingDay: '2026-12-10',
        recordKind: 'minutes',
        officialId: 'civic:702',
      },
    ])
    expect(documents[1].title).toMatch(/Council Meeting.*Minutes/)
    expect(documents[1]).not.toHaveProperty('postedDay')
    const body = authority(source.slug, source.slug + ':0', documents[0])
    expect(officialKey(documents[0], body)).not.toBe(
      officialKey(documents[1], body),
    )
    // The public run still uses the registered text-only filter.
    const live = await listDocuments(source, source.listings[0], now)
    expect(live).toHaveLength(2)
    expect(live[0]).not.toHaveProperty('meetingDay')
    expect(request).toHaveBeenCalledTimes(2)
  })

  test('pairs an icon with an agenda by number even when the minutes come first', async () => {
    pages(`<a href="/AgendaCenter/ViewFile/Minutes/_12102026-702"><img alt="Minutes"></a>
      <a href="/AgendaCenter/ViewFile/Minutes/_12102026-703"><img alt="Minutes"></a>
      <a href="/AgendaCenter/ViewFile/Agenda/_12102026-702">Council Meeting Notice &amp; Agenda</a>
      <a href="/AgendaCenter/ViewFile/Agenda/_12102026-703">Port Meeting Notice &amp; Agenda</a>`)
    const { documents } = await discoverListing(
      sourceConfig('plaquemines-parish')!,
      0,
      asOf,
    )
    expect(documents.map((d) => d.recordKind)).toEqual(['minutes', 'agenda'])
    expect(documents[0].title).toContain('Council Meeting')
    expect(documents.every((d) => d.officialId === 'civic:702')).toBe(true)
  })

  test('keeps Bossier city minutes separate from the administrative council and the agenda posting', async () => {
    pages(`<table><tr><td><h3 id="_12012026-825">Dec 1, 2026 Posted Nov 25, 2026</h3>
      <a href="/AgendaCenter/ViewFile/Agenda/_12012026-825">Agenda City Council Meeting</a></td>
      <td><a aria-label="December 01, 2026, Agenda City Council Meeting. Minutes" href="/AgendaCenter/ViewFile/Minutes/_12012026-825"><img alt="Minutes"></a></td></tr>
      <tr><td><a href="/AgendaCenter/ViewFile/Agenda/_12012026-824">Administrative Council Meeting</a></td>
      <td><a href="/AgendaCenter/ViewFile/Minutes/_12012026-824"></a></td></tr></table>`)
    const { documents } = await discoverListing(
      sourceConfig('bossier-city')!,
      0,
      asOf,
    )
    expect(documents).toMatchObject([
      {
        officialId: 'civic:825',
        recordKind: 'minutes',
        meetingDay: '2026-12-01',
      },
    ])
    expect(documents[0].title).toMatch(/City Council Meeting.*Minutes/)
    expect(documents[0]).not.toHaveProperty('postedDay')
  })

  test('separates agenda postings, amendments and minutes. A mismatched row cannot supply a date', async () => {
    pages(`<table>
      <tr><td><h3 id="_12032026-131"><b>Dec 3, 2026</b> Posted <abbr>Nov</abbr> 30, 2026 4:00 PM</h3>
        <a href="/AgendaCenter/ViewFile/Agenda/_12032026-131">Agenda</a></td>
        <td><a href="/AgendaCenter/ViewFile/Minutes/_12032026-131"><img alt="Minutes"></a></td></tr>
      <tr><td><h3 id="_12032026-132">Dec 3, 2026 Amended Dec 2, 2026</h3>
        <a href="/AgendaCenter/ViewFile/Agenda/_12032026-132">Addendum</a></td>
        <td><a href="/AgendaCenter/ViewFile/Minutes/_12032026-133">Minutes</a></td></tr>
      </table>`)
    const result = await discoverListing(
      sourceConfig('livingston-parish')!,
      0,
      asOf,
    )
    expect(result.incomplete).toBe(true)
    expect(result.documents).toMatchObject([
      {
        recordKind: 'agenda',
        meetingDay: '2026-12-03',
        postedDay: '2026-11-30',
      },
      { recordKind: 'minutes', meetingDay: '2026-12-03' },
      {
        recordKind: 'agenda',
        meetingDay: '2026-12-03',
        revisedDay: '2026-12-02',
      },
    ])
    expect(result.documents[1]).not.toHaveProperty('postedDay')
    expect(result.documents[2]).not.toHaveProperty('postedDay')
  })

  test('does not call the West Monroe listing current on the strength of another board', async () => {
    pages(`<a href="/AgendaCenter/ViewFile/Agenda/_12282026-404">Board of Adjustments</a>
      <a href="/AgendaCenter/ViewFile/Agenda/_09152026-397">Board of Aldermen</a>`)
    const result = await discoverListing(
      sourceConfig('ouachita-west-monroe')!,
      0,
      asOf,
    )
    expect(result.documents).toHaveLength(1)
    expect(result.incomplete).toBe(true)
  })

  test('leaves Sulphur icon minutes to its category-specific listing', async () => {
    pages(`<a href="/AgendaCenter/ViewFile/Agenda/_11092026-260">City Council November Regular Meeting Agenda</a>
      <a href="/AgendaCenter/ViewFile/Minutes/_11092026-260" aria-label="City Council November Regular Meeting Agenda. Minutes"></a>`)
    const result = await discoverListing(
      sourceConfig('calcasieu-sulphur')!,
      0,
      asOf,
    )
    expect(result.documents).toMatchObject([
      { officialId: 'civic:260', recordKind: 'agenda' },
    ])
  })
})

describe('meeting dates and date hints', () => {
  test('uses the Rapides meeting row before a filename, never the upload month or an adjacent row', async () => {
    pages(`<table><tr>
      <td data-title="Meeting Date">Monday, November <span>30</span> , 2026</td>
      <td><a href="/wp-content/uploads/2026/11/November-30-Special-Jury-Agenda.pdf">Special Jury Agenda</a></td>
      <td><a href="/wp-content/uploads/2026/12/November-30-Minutes.pdf">Minutes</a></td></tr>
      <tr><td>July 13, 2026</td><td><a href="/wp-content/uploads/2026/07/July-12-2026-Jury.pdf">Jury Agenda</a></td></tr>
      <tr><td></td><td><a href="/wp-content/uploads/2026/12/December-7-2026-Jury-Agenda.pdf">Jury Agenda</a></td></tr>
      <tr><td></td><td><a href="/wp-content/uploads/2026/12/December-8-Jury.pdf">Jury Agenda</a></td></tr></table>`)
    const { documents } = await discoverListing(
      sourceConfig('rapides-parish')!,
      1,
      '2026-08-20',
    )
    expect(documents.map((d) => d.meetingDay)).toEqual([
      '2026-11-30',
      '2026-11-30',
      '2026-07-13',
      '2026-12-07',
      undefined,
    ])
    expect(documents.every((d) => !d.postedDay)).toBe(true)
    expect(selectForBackfill(documents[4], asOf)).toBe('undated')
  })

  test('keeps prior-year minutes when the new archive fails and deduplicates a wrong-year fallback', async () => {
    const old = `<a href="/wp-content/uploads/2026/12/December-7-2026-Minutes.pdf">Minutes</a>`
    const request = pages(new Response('', { status: 404 }), old, old, old)
    const source = sourceConfig('rapides-parish')!
    const january = await discoverListing(source, 1, '2027-01-03')
    expect(january.incomplete).toBe(true)
    expect(january.documents).toMatchObject([{ meetingDay: '2026-12-07' }])
    const december = await discoverListing(source, 1, asOf)
    expect(december.incomplete).toBe(true)
    expect(december.documents).toEqual(january.documents)
    expect(request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/2027-police-jury-meetings/',
      '/2026-police-jury-meetings/',
      '/2026-police-jury-meetings/',
      '/2027-police-jury-meetings/',
    ])
  })

  test('keeps the December lookback and a real January posting once each', async () => {
    const old = '<a href="/Docs/2026/meeting.pdf">12-10-26 Meeting File</a>'
    const next = '<a href="/Docs/2027/meeting.pdf">1-8-27 Meeting File</a>'
    pages(old, old + next)
    const result = await discoverListing(sourceConfig('jlcb')!, 0, asOf)
    expect(result.incomplete).toBe(false)
    expect(result.documents.map((d) => d.meetingDay)).toEqual([
      '2026-12-10',
      '2027-01-08',
    ])
    expect(selectForBackfill(result.documents[1], asOf)).toBe('upcoming')
  })

  test('dates Granicus clips and retains committee names without taking the separate upcoming event', async () => {
    const host = 'calcasieuparishla.granicus.com'
    pages(`<table>
      <tr><td>Event, Calcasieu Parish Police Jury</td><td headers="Date">Dec&nbsp;17,&nbsp;2026</td>
      <td><a href="//${host}/AgendaViewer.php?view_id=3&amp;event_id=937">Agenda</a></td></tr>
      <tr><td><span>Event, </span>Ways and Means Committee</td><td><span>Date, </span>October&nbsp; 15,&nbsp;2026</td>
      <td><a href="/AgendaViewer.php?view_id=3&amp;clip_id=704">Agenda</a></td></tr>
      <tr><td>Calcasieu Parish Police Jury</td><td>October 15, 2026</td>
      <td><a href="/AgendaViewer.php?view_id=3&clip_id=705">Agenda</a></td></tr>
      <tr><td>Calcasieu Parish Police Jury</td><td>February 31, 2026</td>
      <td><a href="/AgendaViewer.php?view_id=3&clip_id=706">Agenda</a></td></tr></table>
      <a href="/AgendaViewer.php?view_id=4&clip_id=777">Agenda</a>
      <a href="https://bad.example/AgendaViewer.php?view_id=3&clip_id=778">Agenda</a>
      <a href="/AgendaViewer.php?view_id=3&event_id=no">Agenda</a>`)
    const { documents } = await discoverListing(
      sourceConfig('calcasieu-police-jury')!,
      0,
      asOf,
    )
    expect(documents).toMatchObject([
      {
        meetingDay: '2026-10-15',
        recordKind: 'agenda',
        officialId: 'granicus:clip_id:704',
        title: expect.stringContaining('Ways and Means Committee'),
      },
      { meetingDay: '2026-10-15', officialId: 'granicus:clip_id:705' },
      { officialId: 'granicus:clip_id:706' },
    ])
    expect(documents[2]).not.toHaveProperty('meetingDay')
    expect(documents.every((d) => !d.postedDay)).toBe(true)
  })

  test('reads LED dotted dates, but keeps conflicting or impossible dates open', async () => {
    pages(`<a href="/a.pdf">09.23.26 – Board of Commerce and Industry Agenda</a>
      <a href="/b.pdf">8.2.19 – Board of Commerce and Industry Minutes</a>
      <a href="/Ci-Board-Meeting-JUN-26-2024.pdf">06.24.24 – Board of Commerce and Industry Minutes</a>
      <a href="/Agenda-04-20-2020.pdf">04.21.20 – Board of Commerce and Industry Agenda</a>
      <a href="/c.pdf">2.29.25 – Board of Commerce and Industry Minutes</a>`)
    const result = await discoverListing(sourceConfig('led-bci')!, 0, asOf)
    expect(result.incomplete).toBe(true)
    expect(result.documents.map((d) => d.meetingDay)).toEqual([
      '2026-09-23',
      '2019-08-02',
      undefined,
      undefined,
      undefined,
    ])
    expect(
      result.documents
        .slice(2)
        .every((d) => selectForBackfill(d, asOf) === 'undated'),
    ).toBe(true)
  })

  test('uses calendar event dates for CPRA monthly updates and minutes, without inventing a publication date', async () => {
    pages(`<div class="result-content"><div class="date"><em>Wed, Feb 25, 2026 -- 9:30 a.m.</em></div>
      <a href="/wp-content/uploads/2026/03/2-25-25-CPRA-Minutes.pdf">Meeting Minutes</a>
      <a href="/wp-content/uploads/2026/03/February-2026-Implementation-Update.pdf">Implementation Update</a></div>
      <div class="result-content"><a href="/wp-content/uploads/2026/03/March-2026-Implementation-Update.pdf">Implementation Update</a></div>`)
    const { documents } = await discoverListing(
      sourceConfig('cpra')!,
      0,
      '2026-06-30',
    )
    expect(documents.map((d) => d.meetingDay)).toEqual([
      '2026-02-25',
      '2026-02-25',
      undefined,
    ])
    expect(documents.every((d) => !d.postedDay)).toBe(true)
  })

  test('uses the Bond Commission row for a hashed packet and ignores footer PDFs', async () => {
    pages(`<table><tr><td><div>12/10/2026</div></td><td>State Bond Commission</td>
      <td><a href="https://documents.usrfiles.com/ugd/abc.pdf"><div>Packet</div></a></td></tr></table>
      <a href="/ada.pdf">ADA Medical Inquiry Form</a>`)
    const { documents } = await discoverListing(
      sourceConfig('state-bond-commission')!,
      0,
      asOf,
    )
    expect(documents).toMatchObject([
      {
        meetingDay: '2026-12-10',
        recordKind: 'agenda',
        title: expect.stringContaining('State Bond Commission'),
      },
    ])
    expect(documents[0]).not.toHaveProperty('postedDay')
  })

  test('reads the explicit LPSC posting only for its linked file and identifies abbreviated minutes', async () => {
    pages(`<ul><li><a href="/docs/agenda/Dec_16_2026_Agenda.pdf">December 16, 2026 Agenda Revised</a> (posted 12/11/2026)</li>
      <li><a href="/docs/agenda/Dec_16_2026_Supp.pdf">December 16, 2026 Supplemental Agenda</a></li>
      <li><a href="/docs/minutes/Oct_22_2026_Min.pdf">October 22, 2026</a></li></ul>`)
    const { documents } = await discoverListing(sourceConfig('lpsc')!, 0, asOf)
    expect(documents).toMatchObject([
      {
        recordKind: 'agenda',
        meetingDay: '2026-12-16',
        postedDay: '2026-12-11',
      },
      { recordKind: 'agenda', meetingDay: '2026-12-16' },
      { recordKind: 'minutes', meetingDay: '2026-10-22' },
    ])
    expect(documents[1]).not.toHaveProperty('postedDay')
    expect(documents[2]).not.toHaveProperty('postedDay')
  })

  test('strips impossible future publishedDate on conflicting Port Manchac minutes while keeping upcoming notices', async () => {
    pages(`<ul>
      <li><a href="/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf">October 14, 2027</a></li>
      <li><a href="/wp-content/uploads/2026/12/MINUTES-DECEMBER102026.pdf">December 10, 2026</a></li>
    </ul>`)
    const { documents: minutesDocs } = await discoverListing(
      configuration('port-manchac'),
      1,
      '2026-12-18',
    )
    expect(minutesDocs).toHaveLength(2)
    expect(minutesDocs[0]).toMatchObject({
      recordKind: 'minutes',
      url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
    })
    expect(minutesDocs[0].meetingDay).toBeUndefined()
    expect(minutesDocs[0].publishedDate).toBeUndefined()
    expect(selectForBackfill(minutesDocs[0], '2026-12-18')).toBe('undated')
    expect(minutesDocs[1]).toMatchObject({
      recordKind: 'minutes',
      meetingDay: '2026-12-10',
    })
    expect(selectForBackfill(minutesDocs[1], '2026-12-18')).toBe('current')

    pages(`<ul>
      <li><a href="/wp-content/uploads/2026/12/MEETINGNOTICE-JANUARY142027.pdf">January 14, 2027</a></li>
    </ul>`)
    const { documents: noticeDocs } = await discoverListing(
      configuration('port-manchac'),
      0,
      '2026-12-18',
    )
    expect(noticeDocs).toHaveLength(1)
    expect(noticeDocs[0].meetingDay).toBe('2027-01-14')
    expect(selectForBackfill(noticeDocs[0], '2026-12-18')).toBe('upcoming')
  })
})
