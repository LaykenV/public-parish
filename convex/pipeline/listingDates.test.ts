import { describe, expect, test } from 'vitest'

import { listingMeetingDay, reportingPeriod } from './listingDates'
import type { ListingRow } from './listingDates'

function file(name: string, title = 'Download'): ListingRow {
  return {
    url: 'https://example.org/uploads/2026/12/' + encodeURIComponent(name),
    title,
  }
}

describe('meeting days printed on official records', () => {
  test.each([
    ['baker-school-board', 'board-meeting-december1-2026.pdf', '2026-12-01'],
    ['baker-school-board', 'board-agenda-01DEC2026.pdf', '2026-12-01'],
    ['vermilion-erath', 'AgendaDEC142026.pdf', '2026-12-14'],
    ['vermilion-erath', 'Nov92026mins.pdf', '2026-11-09'],
    ['vermilion-erath', 'Oct11mins2021.pdf', '2021-10-11'],
    [
      'orleans-yacht-harbor',
      'MYHMC-Agenda-December-8th-2026.pdf',
      '2026-12-08',
    ],
    [
      'orleans-yacht-harbor',
      '14-MAR-2023-Board-Meeting-Minutes.pdf',
      '2023-03-14',
    ],
    [
      'orleans-downtown',
      'Board-of-Commissioners-Meeting-Minutes-November-3-2026.pdf',
      '2026-11-03',
    ],
    ['orleans-cbd-hdlc', 'CBD-CMM-Agenda-12-02-26.pdf', '2026-12-02'],
    ['orleans-cbd-hdlc', 'CBD-CMM-Meeting-Minutes-11-04-26.pdf', '2026-11-04'],
    ['orleans-exhibition', '2026.12.02-Board-Book-1.pdf', '2026-12-02'],
    ['orleans-downtown', 'Agenda-02-29-2024.pdf', '2024-02-29'],
    [
      'orleans-library',
      'BoardMeetingMinutes3.10.26_updated-5.4.26.pdf',
      '2026-03-10',
    ],
    [
      'orleans-downtown',
      'Minutes-February-2-2026-Approved-March-3-2026.pdf',
      '2026-02-02',
    ],
  ])('%s reads %s', (slug, name, day) => {
    expect(listingMeetingDay(slug, file(name))).toBe(day)
  })

  test('keeps a document number out of the date and a portal ID out of the year', () => {
    const row = file(
      '69d3c6eaffeebd7cbf79b45b_10 10.16.2025 CCEDD Minutes.pdf',
      'October Build EBR Board Meeting Minutes',
    )
    expect(listingMeetingDay('build-ebr', row, 'Board meetings')).toBe(
      '2025-10-16',
    )
  })

  test('only the full year on the England Airpark link resolves the abbreviated archive year', () => {
    const row = file('Feb-17-92.pdf', 'Commission Minutes – February 17, 1992')
    expect(
      listingMeetingDay('rapides-england', row, 'Commission minutes'),
    ).toBe('1992-02-17')
    expect(
      listingMeetingDay(
        'rapides-england',
        file('Feb-17-92.pdf', 'Commission Minutes'),
        'Commission minutes',
      ),
    ).toBeUndefined()
  })

  test('six digits require corroborating evidence for that attachment', () => {
    const library = file('082026.pdf', 'August 2026 (082026.pdf)')
    expect(listingMeetingDay('tangipahoa-library', library)).toBe('2026-08-20')
    expect(
      listingMeetingDay('tangipahoa-library', {
        ...library,
        title: 'July 2026',
      }),
    ).toBeUndefined()
    expect(
      listingMeetingDay('tangipahoa-library', file('082026.pdf')),
    ).toBeUndefined()
    const city = {
      url: 'https://nola.gov/getattachment//NEXT/HDLC/Meetings/Agendas/CBD-Agenda/Architectural-Review-Committee/2022/5-17-2022-12-00-00-AM/CBD-ARC-Agenda-051722.pdf',
      title: 'Agenda',
    }
    expect(listingMeetingDay('orleans-cbd-hdlc-review', city)).toBe(
      '2022-05-17',
    )
    expect(
      listingMeetingDay('orleans-cbd-hdlc-review', {
        ...city,
        url: city.url.replace('051722', '051822'),
      }),
    ).toBeUndefined()
  })

  test('a notice stamp and meeting clock are not the meeting date', () => {
    const base =
      'https://nola.gov/getattachment//NEXT/HDLC/Meetings/Agendas/CBD-Agenda/Commission/2026/12-2-2026-10-00-50-AM/'
    const day = (filename: string) =>
      listingMeetingDay('orleans-cbd-hdlc', {
        url: base + filename,
        title: 'File',
      })
    expect(day('CBD-Public-Notice-11-19-26.pdf')).toBeUndefined()
    expect(day('CBD-CMM-Agenda-12-01-26.pdf')).toBeUndefined()
    expect(day('CBD-CMM-Agenda-12-02-26.pdf')).toBe('2026-12-02')
    expect(day('CBD-CMM-Meeting-Minutes-11-04-26.pdf')).toBe('2026-11-04')
  })

  test.each([
    'Agenda-December-2026.pdf',
    'Agenda-2026.pdf',
    'Agenda-12-2026.pdf',
    'Agenda-November-31-2026.pdf',
    'Minutes-February-29-2026.pdf',
    'Agenda-02-29-26.pdf',
    'Agenda-November-4-and-5-2026.pdf',
    'Agenda November 4-5, 2026.pdf',
    'Agenda-November-4-5-2026.pdf',
    'Agenda-December-1-2026-December-9-2026.pdf',
    'Agenda-Posted-December-4-2026.pdf',
    'Press-Release-Board-Meeting-November-2-2026.pdf',
    'Minutes-Approved-11-22-26.pdf',
    'Agenda-Revision-Date-2026-12-08.pdf',
    'Agenda-Scan20261208.pdf',
    'Agenda-SKM_C360i26121410500.pdf',
    'Board-Meeting-Schedule-2026-12-14.pdf',
    'Annual-report-December-1-2026.pdf',
    'Agenda-11-2026-2.pdf',
  ])('does not manufacture a day for %s', (name) => {
    expect(listingMeetingDay('orleans-downtown', file(name))).toBeUndefined()
  })

  test('ignores dates in upload paths, request arguments, links and unrelated record series', () => {
    const row = {
      url: 'https://example.org/2026/12/05/agenda.pdf?date=2026-12-01#2026-11-30',
      title: 'Download',
    }
    expect(listingMeetingDay('orleans-downtown', row)).toBeUndefined()
    expect(
      listingMeetingDay('orleans-downtown', { ...row, title: row.url }),
    ).toBeUndefined()
    expect(
      listingMeetingDay(
        'baker-school-board',
        file('board-agenda-2024-3-12.pdf'),
      ),
    ).toBeUndefined()
    expect(
      listingMeetingDay(
        'orleans-contracts',
        file('Agreement-11-10-26.pdf'),
        'Contract awards',
      ),
    ).toBeUndefined()
    expect(
      listingMeetingDay(
        'plaquemines-medical',
        file('Meeting-Notice-12-10-26.pdf'),
        'Board meetings',
      ),
    ).toBeUndefined()
    expect(
      listingMeetingDay('orleans-downtown', {
        ...file('Agenda-12-10-26.pdf'),
        recordKind: 'order',
      }),
    ).toBeUndefined()
  })

  test('preserves a loader date and honors its conflict flag', () => {
    const row = { ...file('Agenda-12-10-26.pdf'), meetingDay: '2026-12-11' }
    expect(listingMeetingDay('orleans-downtown', row)).toBe('2026-12-11')
    expect(
      listingMeetingDay('orleans-downtown', { ...row, dateConflict: true }),
    ).toBeUndefined()
  })

  test('uses Erath’s explicit heading when the August 2025 filename disagrees', () => {
    const row = file('Aug112025mins.pdf')
    expect(listingMeetingDay('vermilion-erath', row)).toBeUndefined()
    expect(
      listingMeetingDay('vermilion-erath', {
        ...row,
        meetingDay: '2025-08-13',
      }),
    ).toBe('2025-08-13')
  })
})

describe('optional periods for undated records', () => {
  test.each([
    ['Board minutes – November 2026', 'Minutes.pdf', { year: 2026, month: 11 }],
    [
      '2026 August Financial Statement (PDF)',
      'Archive.aspx',
      { year: 2026, month: 8 },
    ],
    ['10/2021', 'Meeting_Minutes_10_2021.pdf', { year: 2021, month: 10 }],
    ['Meeting minutes', '2024.12-Board-Minutes.pdf', { year: 2024, month: 12 }],
    ['Annual budget 2026', 'Budget.pdf', { year: 2026 }],
    ['FY2026', 'book.pdf', { year: 2026 }],
    ['2026-2027 Budget', 'file.pdf', { year: 2026, endYear: 2027 }],
    [
      'Capital improvement plan 2026–2030',
      'download.pdf',
      { year: 2026, endYear: 2030 },
    ],
    ['FY 2025/26', 'file.pdf', { year: 2025, endYear: 2026 }],
    [
      'FY 2025-26 Financial Statements',
      'file.pdf',
      { year: 2025, endYear: 2026 },
    ],
  ] as const)('keeps the period separate for %s', (title, name, period) => {
    const row = Object.freeze(file(name, title))
    expect(reportingPeriod(row)).toEqual(period)
    expect(listingMeetingDay('orleans-downtown', row)).toBeUndefined()
  })

  test.each([
    ['2026', 'file.pdf'],
    ['December', 'Minutes.pdf'],
    ['2026 Budget', 'Budget-2025.pdf'],
    ['Budget', '6a8202685c02560391c95b83_Archive.pdf'],
    ['Annual audit', 'Archive.aspx'],
    ['December 2026', 'November-2026.pdf'],
    ['City contract FY 2026', 'attachment.pdf'],
    ['Audit 2026-01', 'attachment.pdf'],
    ['January 12, 2026', 'budget.pdf'],
    ['Meeting agenda November 31, 2026', 'meeting.pdf'],
    ['Posted May 2026', 'board.pdf'],
    ['2027–2026 Budget', 'book.pdf'],
    ['2025/29 Budget', 'budget.pdf'],
  ])('does not infer a reporting period from %s and %s', (title, name) => {
    expect(reportingPeriod(file(name, title))).toBeUndefined()
  })

  test('never replaces an existing date or breaks a tie', () => {
    const row = file('Budget-2026.pdf', 'Proposed budget')
    for (const key of [
      'meetingDay',
      'publishedDate',
      'postedDay',
      'revisedDay',
    ])
      expect(reportingPeriod({ ...row, [key]: '2026-11-03' })).toBeUndefined()
    expect(reportingPeriod({ ...row, dateConflict: true })).toBeUndefined()
  })
})
