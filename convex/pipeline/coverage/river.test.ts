import { afterEach, describe, expect, test, vi } from 'vitest'
import { SOURCES, sourceConfig } from '../../sources/registry'
import { hostAllowed } from '../../sources/http'
import { discoverListing } from '../discovery'
import { authority, officialKey, selectForBackfill } from '../policy'
import { sources } from './river'
import { contractFiles, packetFiles } from './riverDiscovery'
import { stateFiles } from './riverDistricts'
import {
  meetingRows,
  missingCouncilFiles,
  supportingFiles,
} from './riverGranicus'
import { cityMeetingDates, medicalFiles } from './riverMeetings'
import { bernardPortFiles, portArchive } from './riverPorts'
import { attachedMinutes, boardEvents, publicMeetings } from './riverSchools'

const day = '2026-12-17'
const now = new Date(day + 'T12:00:00Z')
function source(slug: string) {
  const item = sources.find((s) => s.slug === slug)
  if (!item) throw new Error('Missing coverage source ' + slug)
  return item
}
function pages(...replies: (Response | string)[]) {
  const mock = vi.fn(async () => {
    const reply = replies.shift()
    if (reply === undefined) throw new Error('Unexpected request.')
    return typeof reply === 'string' ? new Response(reply) : reply
  })
  vi.stubGlobal('fetch', mock)
  return mock
}
afterEach(() => vi.unstubAllGlobals())

test('private additions cover only the three river parishes with distinct slugs and allowed hosts', () => {
  const current = new Set(SOURCES.map((s) => s.slug))
  const known = new Set([...current, ...sources.map((s) => s.slug)])
  expect(known.size).toBe(current.size + sources.length)
  const parishes = ['orleans-parish', 'plaquemines-parish', 'st-bernard-parish']
  for (const config of sources) {
    expect(parishes).toContain(config.jurisdictionSlug)
    expect(config.firecrawl).toBe('never')
    expect(hostAllowed(config.rootUrl, config.allowedHosts)).toBe(true)
    expect(config.listings.length === 0).toBe(Boolean(config.discover))
  }
  for (const slug of [...parishes, 'orleans-swbno'])
    expect(known.has(slug), slug).toBe(true)
})

describe('local authorities and dates', () => {
  function row(id: string, caption: string) {
    return (
      '<tr><td><h3 id="_' +
      id +
      '">Meeting</h3><a href="/AgendaCenter/ViewFile/Agenda/_' +
      id +
      '">' +
      caption +
      '</a></td><td><a href="/AgendaCenter/ViewFile/Minutes/_' +
      id +
      '"><img alt="Minutes"></a></td></tr>'
    )
  }
  test('keeps council 702, port 703 and cancellations in their own listings even on a mixed page', async () => {
    const html =
      '<table>' +
      row('12102026-702', '12-10-26 Council Meeting Notice and Agenda') +
      row('12102026-703', '12-10-26 Port Meeting Notice and Agenda') +
      row(
        '11172026-698',
        'CANCELED Special Council Meeting Notice and Agenda',
      ) +
      '</table>'
    pages(html, html, html)
    const council = await discoverListing(
      sourceConfig('plaquemines-parish')!,
      0,
      day,
    )
    const port = await discoverListing(source('plaquemines-port'), 0, day)
    const canceled = await discoverListing(
      source('plaquemines-hearings'),
      0,
      day,
    )
    expect(council.documents.map((d) => d.officialId)).toEqual([
      'civic:702',
      'civic:702',
    ])
    expect(port.documents.map((d) => d.officialId)).toEqual([
      'civic:703',
      'civic:703',
    ])
    expect(port.documents.map((d) => d.recordKind)).toEqual([
      'agenda',
      'minutes',
    ])
    expect(canceled.documents.map((d) => d.officialId)).toEqual([
      'civic:698',
      'civic:698',
    ])
    const keys = [council, port].flatMap(({ documents }, i) =>
      documents.map((d) =>
        officialKey(
          d,
          authority(i ? 'plaquemines-port' : 'plaquemines-parish', '', d),
        ),
      ),
    )
    expect(new Set(keys).size).toBe(4)
  })
  test('does not turn a repeated hearing schedule into minutes or a case decision', async () => {
    pages(
      '<table>' +
        row('02242026-633', 'Development Board') +
        '<tr><td><a href="/AgendaCenter/ViewFile/Agenda/_10272026-636">Development Board</a></td></tr></table>',
    )
    const { documents, incomplete } = await discoverListing(
      source('plaquemines-development'),
      0,
      day,
    )
    expect(incomplete).toBe(true)
    expect(documents.map((d) => d.recordKind)).toEqual(['agenda', 'other'])
    expect(selectForBackfill(documents[1], day)).toBe('undated')
  })
  test('the annual resolution heading cannot establish approval or override a different number or month', async () => {
    const link = (id: number, title: string) =>
      '<a href="/Archive.aspx?ADID=' + id + '">' + title + '</a>'
    pages(
      link(2623, 'Resolution 2663-09-26') +
        link(2484, 'Resolution 2605-01-26') +
        link(2630, 'Resolution 2670-11-26'),
      link(2482, '2026'),
      '<h1>Resolutions Adopted</h1><h2>January 20, 2026</h2>' +
        link(2486, '2605 (PDF)') +
        '<h2>October 8, 2026</h2>' +
        link(2623, '2663 (PDF)') +
        '<h2>November 4, 2026</h2>' +
        link(2630, '2670 (PDF)'),
    )
    const config = source('st-bernard-resolutions')
    const { documents, incomplete } = await discoverListing(config, 0, day)
    expect(incomplete).toBe(true)
    expect(config.name).not.toMatch(/adopt/i)
    expect(documents.map((d) => d.meetingDay)).toEqual([
      undefined,
      undefined,
      '2026-11-04',
    ])
    expect(documents.map((d) => d.url.split('=').pop())).toEqual([
      '2623',
      '2484',
      '2630',
    ])
    expect(documents[0].title).not.toMatch(/09-26|adopt/i)
    expect(documents[0].publishedDate).toBeUndefined()
  })
  test('pairs short ordinance headings with the signed record, including the prior year during rollover', async () => {
    pages(
      '<a href="/Archive.aspx?ADID=2653">Ordinance 2768-11-26</a>',
      '<a href="/Archive.aspx?ADID=2486">2026</a>',
      '<h2>11-17-26</h2><a href="/Archive.aspx?ADID=2653">2768-11-26 4392 (PDF)</a>',
    )
    const result = await discoverListing(
      source('st-bernard-ordinances'),
      0,
      '2027-01-03',
    )
    expect(result.documents).toMatchObject([{ meetingDay: '2026-11-17' }])
    expect(result.incomplete).toBe(true)
  })
  test('retains the cancellation and the replacement even when the old agenda still looks current', () => {
    const article = (title: string, file: string) =>
      '<article><time>8/1/26</time><h1 class="blog-title"><a>' +
      title +
      '</a></h1><a href="/s/' +
      file +
      '.pdf">Meeting Agenda</a></article>'
    const config = source('st-bernard-port')
    const docs = bernardPortFiles(
      article('August 21, 2026', 'August-2026-Rescheduled-Agenda') +
        article('August 11, 2026 (Canceled)', 'August-2026-Agenda'),
      config.rootUrl,
      config.allowedHosts,
      vi.fn(),
    )
    expect(docs).toMatchObject([
      { meetingDay: '2026-08-21' },
      { meetingDay: '2026-08-11', title: expect.stringContaining('Canceled') },
    ])
  })
  test('keeps railroad and port readings distinct even on the same date', () => {
    const config = source('orleans-belt')
    const html =
      '<h3>NOPB Board Agenda October 2026</h3><h4 class="date">October 28, 2026</h4>' +
      '<a href="/assets/pdf/board-meeting/NOPB-Commission-Agenda-October-2026.pdf">Download PDF</a>' +
      '<a href="/assets/pdf/PONO-Board-Meeting-Agenda-October-28-2026.pdf">Download PDF</a>'
    expect(
      portArchive(html, config.rootUrl, config.allowedHosts, 'NOPB', vi.fn()),
    ).toMatchObject([
      { meetingDay: '2026-10-28', title: expect.stringContaining('NOPB') },
    ])
  })
  test('keeps both November 10 agendas and assigns the joint session only to the evening row', async () => {
    const path = '/nola/media/Municipal-Complex-Advisory-Committee/'
    const regular =
      '<tr><td>November 10, 2026 @ 1 p.m.</td><td>' +
      '<a href="' +
      path +
      'day.pdf">AGENDA</a>' +
      '<a href="' +
      path +
      'minutes.pdf">11/10/26 Meeting Minutes</a></td></tr>'
    const joint =
      '<tr><td>November 10, 2026 <b>6 p.m.</b></td>' +
      '<td>ENONAC/MCAC Joint Meeting</td><td>' +
      '<a href="' +
      path +
      'evening.pdf">AGENDA</a>' +
      '<a href="' +
      path +
      'slides.pdf">Slides</a>' +
      '<a href="' +
      path +
      'video.mp4">Recording</a></td></tr>'
    pages('<table>' + regular + '</table><table>' + joint + '</table>')
    const listing = await discoverListing(
      source('orleans-municipal-complex'),
      0,
      day,
    )
    expect(listing.documents).toMatchObject([
      {
        title: expect.stringMatching(/^Municipal Complex/),
        recordKind: 'agenda',
      },
      { meetingDay: '2026-11-10', recordKind: 'minutes' },
      {
        title: expect.stringMatching(/^ENONAC\/MCAC/),
        recordKind: 'agenda',
        meetingDay: '2026-11-10',
      },
      { title: expect.stringMatching(/^ENONAC\/MCAC/), recordKind: 'other' },
    ])
  })
  test('separates calendar rows, prior minutes and a conflicting January hearing date', () => {
    const base = 'https://nola.gov/getattachment/2026/'
    const report = vi.fn()
    const rows = cityMeetingDates(
      [
        {
          url: base + '12-15-2026-12-30-05-PM/a.pdf',
          title: 'Agenda',
          recordKind: 'agenda',
          publishedDate: '2026-12-30',
        },
        {
          url: base + '12-9-2026-2-00-00-PM/2-Item-1-11-11-26-Minutes.pdf/',
          title: 'For adoption',
          recordKind: 'minutes',
        },
        {
          url: base + '1-12-2027-1-30-00-PM/SNC-005-26-PH-Notice.pdf/',
          title: 'Notice',
        },
        { url: base + '1-1-2026-1-00-00-PM/agenda.pdf', title: 'Prior year' },
      ],
      '2026-08-19',
      report,
    )
    expect(rows).toMatchObject([
      { meetingDay: '2026-12-15', publishedDate: '2026-12-15' },
      { meetingDay: '2026-11-11' },
      { dateConflict: true },
    ])
    expect(report).toHaveBeenCalledOnce()
  })
  test('associates hospital links labeled here with their own captions, including a rescheduling', () => {
    const board = source('plaquemines-medical')
    const link = '<a href="/wp-content/uploads/2026/06/'
    const docs = medicalFiles(
      'June 17, 2026 Notice of Public Meeting Canceled\n\nJune 25, 2026 Notice of Public Meeting Click ' +
        link +
        'notice.pdf">here</a><br>June 25, 2026 Board Meeting Minutes Click ' +
        link +
        'minutes.pdf">here</a>',
      board.rootUrl,
      board.allowedHosts,
      vi.fn(),
    )
    expect(docs[0]).toMatchObject({
      publishedDate: '2026-06-25',
      recordKind: 'agenda',
    })
    expect(docs[0].meetingDay).toBeUndefined()
    expect(docs[1]).toMatchObject({
      meetingDay: '2026-06-25',
      recordKind: 'minutes',
    })
  })
  test('keeps Louisiana board ID and record type distinct in a mixed directory', () => {
    const cell = (file: string) =>
      '<td>December 8, 2026<br><a href="' + file + '">View Minutes</a></td>'
    const rows = stateFiles(
      cell('MeetingMinutes/349_Draft%2012-8-26%20Minutes.pdf') +
        cell('MeetingMinutes/152_signed.pdf') +
        cell('MeetingNotices/349_notice.pdf'),
      349,
      'Minutes',
      '2026-01-01',
      vi.fn(),
    )
    expect(rows).toMatchObject([
      {
        meetingDay: '2026-12-08',
        recordKind: 'minutes',
        title: expect.stringMatching(/Draft/),
      },
    ])
  })
})

describe('school board public records', () => {
  const row = {
    MM_DistrictID: 36031512,
    MM_Status: '1',
    ACCESS: 'P',
    ML_IsPublic: true,
    MM_AccessLevel: 0,
    MM_isTemplate: false,
    MM_DateTime: '2026-12-17T17:30:00',
    MM_MeetingTitle: 'Board Business Meeting',
    EncrSiteId: 'site0001',
    EncrMeetingId: 'meeting001',
    EncrTimeZone: 'timeZone01',
  }
  const grid = 'ContentPlaceHolder1_MeetingGrid_newGrid.'
  const portal = (rows: unknown[]) =>
    'ViewMeeting("36031512","1");' +
    grid +
    'dataBuffer=' +
    JSON.stringify(rows) +
    ';' +
    grid +
    'bind();'
  const file = {
    isConfidential: false,
    isManagement: false,
    IsWipItem: false,
    DownloadStatus: 3,
    encrID: 'document0001==',
    MinuteContentMeetingID: 812,
    Title: '11/19/2026 - Special Board Business Meeting',
    AttachmentURL:
      '../SB_Meetings/ViewMinuteAttachment.aspx?S=36031512&MID=meeting001&IID=minutes001&AID=document0001==',
  }
  const field = (files: unknown[]) => [
    {
      FieldName: 'HasMinuteAttachment',
      FieldVisibility: 0,
      HasData: true,
      MinuteAttachementData: { MinuteAttachmentList: files },
    },
  ]
  test('accepts just public meetings for that district, never templates, private rows or scripts', () => {
    const html = portal([
      row,
      { ...row, ACCESS: 'R' },
      { ...row, MM_DistrictID: 36031969 },
      { ...row, MM_isTemplate: true },
      { ...row, ML_IsPublic: false },
      { ...row, MM_Status: '2' },
      { ...row, MM_DateTime: '2026-02-31' },
    ])
    expect(publicMeetings(html, '36031512')).toMatchObject([
      { day: '2026-12-17', title: 'Board Business Meeting' },
    ])
    expect(() =>
      publicMeetings(grid + 'dataBuffer=launch();' + grid, '36031512'),
    ).toThrow()
  })
  test('skips restricted attachments, unknown download status and mismatched public links', () => {
    const report = vi.fn()
    const docs = attachedMinutes(
      field([
        file,
        { ...file, isConfidential: true },
        { ...file, isManagement: true },
        { ...file, IsWipItem: true },
        { ...file, DownloadStatus: 2 },
        { ...file, AttachmentURL: '../wrong.pdf' },
      ]),
      'meeting001',
      'minutes001',
      report,
    )
    expect(docs).toMatchObject([
      { recordKind: 'minutes', meetingDay: '2026-11-19' },
    ])
    expect(report).toHaveBeenCalledOnce()
  })
  test.each([
    ['<html>Pardon Our Interruption</html>', 1, true],
    ['%PDF-1.7\n', 2, false],
  ] as const)(
    'checks a minutes response by content and keeps a usable calendar on failure (%s)',
    async (bytes, count, partial) => {
      const request = pages(
        portal([row]),
        JSON.stringify([
          {
            Visibility: 0,
            Deleted: false,
            HasAttachment: true,
            Title: 'Minutes',
            ID: 'minutes001',
          },
        ]),
        JSON.stringify(field([file])),
        bytes,
      )
      const result = await discoverListing(
        source('orleans-school-calendar'),
        0,
        day,
      )
      expect(result.documents).toHaveLength(count)
      expect(result.incomplete).toBe(partial)
      expect(request).toHaveBeenCalledTimes(4)
    },
  )
  const event =
    'BEGIN:VEVENT\r\nUID:35708370@www.ppsb.org#20261203\r\nDTSTART;TZID=US/Central:20261203T180000\r\nSUMMARY:Regular School Board Meet\r\n ing\r\nEND:VEVENT\r\n'
  const calendar =
    'BEGIN:VCALENDAR\r\nX-WR-CALNAME:Plaquemines Parish School Board - School Board Calendar\r\n'
  test('uses the original event ID and day, rejects invalid calendar rows and drops expired copies', () => {
    expect(
      boardEvents(
        event +
          event.replace('SUMMARY:', 'STATUS:CANCELLED\r\nSUMMARY:') +
          event.replace('20261203T', '20261204T') +
          event.replace('www.ppsb.org', 'other.example'),
        day,
      ),
    ).toHaveLength(1)
    expect(
      boardEvents(event.replaceAll('20261203', '20261204'), day)[0].copies,
    ).toHaveLength(0)
    expect(boardEvents(event, '2027-05-01')).toHaveLength(0)
  })
  test('reports an inaccessible Edlio event and keeps only the dated official copies for that exact meeting', async () => {
    pages(calendar + event, new Response('', { status: 403 }))
    const result = await discoverListing(
      source('plaquemines-school-meetings'),
      0,
      day,
    )
    expect(result.incomplete).toBe(true)
    expect(result.documents).toHaveLength(2)
    expect(result.documents[0]).toMatchObject({
      meetingDay: '2026-12-03',
      url: expect.stringContaining('/2025/12/9/47505337/'),
    })
  })
  test('uses the refreshed link when accessible and refuses another calendar', async () => {
    pages(
      calendar + event,
      '<a href="/ourpages/auto/2026/12/3/123/ChangedAgenda.pdf">Revised agenda</a>',
      'BEGIN:VCALENDAR\r\n' + event,
    )
    const config = source('plaquemines-school-meetings')
    const result = await discoverListing(config, 0, day)
    expect(result.documents).toMatchObject([
      { url: expect.stringContaining('ChangedAgenda.pdf') },
    ])
    expect(result.incomplete).toBe(false)
    await expect(discoverListing(config, 0, day)).rejects.toThrow(
      'district calendar',
    )
  })
  test('keeps the checked budget only while current, separately from a working bid list', async () => {
    const html =
      '<a href="https://resources.finalsite.net/images/v9/sbpsborg/abc/bids.pdf">Bids</a>'
    pages(
      new Response('', { status: 403 }),
      html,
      new Response('', { status: 403 }),
      html,
    )
    const config = source('st-bernard-school-finance')
    const current = await discoverListing(config, 0, day)
    expect(current.incomplete).toBe(true)
    expect(current.documents).toHaveLength(2)
    expect(current.documents[0].publishedDate).toBeUndefined()
    const future = await discoverListing(config, 0, '2027-07-01')
    expect(future.documents).toMatchObject([
      { title: expect.stringContaining('Bids') },
    ])
  })
})

describe('meeting packets and contracts', () => {
  const granicus = 'https://cityofno.granicus.com/'
  const councilBase = 'https://cityofno.legistar1.com/cityofno/'
  const clip = (title: string, date: string, id: number, view = 42) =>
    '<tr><td><span>Meeting,</span>' +
    title +
    '</td><td><span>hidden timestamp</span>' +
    date +
    '</td><td><a href="AgendaViewer.php?view_id=' +
    view +
    '&amp;clip_id=' +
    id +
    '">Agenda</a></td><td><a href="MinutesViewer.php?view_id=' +
    view +
    '&amp;clip_id=' +
    id +
    '&amp;doc_id=public">Minutes</a></td></tr>'
  test('keeps a vote and staff reports in the right body, view, clip and time window', () => {
    const rows = meetingRows(
      clip('City Planning Commission', 'Nov 10, 2026', 5668, 2) +
        clip('Board of Zoning Adjustments', 'Nov 23, 2026', 5685, 2) +
        clip('City Planning Commission', 'May 1, 2026', 5101, 2),
      2,
      /^City Planning Commission/,
      '2026-10-13',
      vi.fn(),
    )
    expect(rows).toMatchObject([
      { recordKind: 'agenda', meetingDay: '2026-11-10' },
      { recordKind: 'minutes', officialId: 'granicus:clip:5668' },
    ])
    const file = (view: number, id: number, meta: string) =>
      '<a href="' +
      granicus +
      'MetaViewer.php?view_id=' +
      view +
      '&amp;clip_id=' +
      id +
      '&amp;meta_id=' +
      meta +
      '">Report</a>'
    expect(
      supportingFiles(
        file(2, 5668, '836687') +
          file(2, 5685, '123') +
          file(42, 5668, '123') +
          file(2, 5668, 'bogus'),
        rows[0],
      ),
    ).toMatchObject([
      { url: expect.stringContaining('836687'), meetingDay: '2026-11-10' },
    ])
  })
  test('reconciles missing council meetings through official redirects, rejecting the wrong day and known events', async () => {
    const html =
      clip('City Council on 2026-12-01', 'December 1, 2026', 5689) +
      clip('City Council on 2026-11-19', 'November 19, 2026', 5671)
    const prefix = councilBase + 'meetings/2026/11/1017_'
    const redirect = (file: string) =>
      new Response(null, { status: 302, headers: { location: prefix + file } })
    const mock = pages(
      html,
      redirect('A_City_Council_26-11-19_AGENDA.pdf'),
      '%PDF-1.5',
      redirect('M_City_Council_26-11-12_MINUTES.pdf'),
      '%PDF-1.5',
    )
    const report = vi.fn()
    const docs = await missingCouncilFiles(
      source('orleans-council-attachments'),
      [
        {
          url: 'https://cityofno.legistar.com/',
          title: 'Council',
          meetingDay: '2026-12-01',
        },
      ],
      now,
      report,
    )
    expect(docs).toMatchObject([
      {
        officialId: 'legistar:1017',
        meetingDay: '2026-11-19',
        recordKind: 'agenda',
      },
    ])
    expect(mock).toHaveBeenCalledTimes(5)
    expect(report).toHaveBeenCalledOnce()
  })
  test('keeps a draft’s own meeting date and excludes unpublished or foreign Legistar files', () => {
    const meeting = {
      officialId: 'legistar:1350',
      meetingDay: '2026-12-15',
      url: 'https://norta.legistar.com/',
      title: 'Board Agenda (2026-12-15)',
    }
    const url =
      'https://norta.legistar1.com/norta/attachments/6d2497f8-a478-44fd-89a1-690ac983d8f9.pdf'
    const attachment = {
      MatterAttachmentShowOnInternetPage: true,
      MatterAttachmentIsHyperlink: false,
      MatterAttachmentName: '11.17.26 Board Minutes (DRAFT)',
      MatterAttachmentHyperlink: url,
    }
    const item = {
      EventItemEventId: 1350,
      EventItemMatterFile: '26-195',
      EventItemMatterAttachments: [
        attachment,
        { ...attachment, MatterAttachmentShowOnInternetPage: false },
        { ...attachment, MatterAttachmentHyperlink: url + '.docx' },
        {
          ...attachment,
          MatterAttachmentHyperlink: url.replace(
            'norta.legistar1.com',
            'example.org',
          ),
        },
      ],
    }
    const report = vi.fn()
    const docs = packetFiles(
      'norta',
      meeting,
      [item, { ...item, EventItemEventId: 986 }],
      report,
    )
    expect(docs).toMatchObject([
      {
        url,
        meetingDay: '2026-11-17',
        publishedDate: '2026-11-17',
        recordKind: 'minutes',
        title: expect.stringMatching(/DRAFT/),
      },
    ])
    expect(report).toHaveBeenCalledTimes(3)
  })
  test('distinct contracts can have the same ID and literal number signs', () => {
    const file = (name: string) => ({
      id: 'K24-381',
      hyperlink: 'pdfs/' + name,
    })
    const report = vi.fn()
    const docs = contractFiles(
      [
        file('A #3.pdf'),
        file('A #3.pdf'),
        file('B.pdf'),
        file('../other.pdf'),
        file('evil\\path.pdf'),
        { hyperlink: 'https://other.example/c.pdf' },
      ],
      report,
    )
    expect(docs.map((d) => d.url)).toEqual([
      'https://contracts.nola.gov/pdfs/A%20%233.pdf',
      'https://contracts.nola.gov/pdfs/B.pdf',
    ])
    expect(report).toHaveBeenCalledTimes(3)
  })
})
