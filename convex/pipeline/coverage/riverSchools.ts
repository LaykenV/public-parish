import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  fetchAllowed,
  isPdfBytes,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import { daysFrom, validDay } from '../policy'
import { getJson, object, readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'

const portal = 'https://simbli.eboardsolutions.com'
const opsb = '36031512'
const publicJson = { Accept: 'application/json' }

type Meeting = {
  day: string
  title: string
  site: string
  meeting: string
  zone: string
}

function token(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9]{8,128}={0,2}$/.test(value)
}

// Simbli displays the dates, names and minutes status in the listing
// itself. ViewMeeting is an empty app shell without script execution.
// Read the public grid as data. Never evaluate the site's JavaScript.
export function publicMeetings(html: string, district: string): Meeting[] {
  const grid = 'ContentPlaceHolder1_MeetingGrid_newGrid.'
  const key = grid + 'dataBuffer='
  const start = html.indexOf(key)
  const end = html.indexOf(';' + grid, start + key.length)
  if (start < 0 || end < 0) throw new Error('No public meeting grid.')
  const data: unknown = JSON.parse(html.slice(start + key.length, end))
  if (!Array.isArray(data) || data.length > 100)
    throw new Error('Unexpected Simbli grid.')
  const meetings: Meeting[] = []
  for (const row of data) {
    if (
      !object(row) ||
      row.MM_DistrictID !== Number(district) ||
      row.MM_Status !== '1' ||
      row.ACCESS !== 'P' ||
      row.ML_IsPublic !== true ||
      row.MM_AccessLevel !== 0 ||
      row.MM_isTemplate !== false ||
      typeof row.MM_DateTime !== 'string' ||
      typeof row.MM_MeetingTitle !== 'string' ||
      !token(row.EncrSiteId) ||
      !token(row.EncrMeetingId) ||
      !token(row.EncrTimeZone)
    )
      continue
    const day = row.MM_DateTime.slice(0, 10)
    if (!validDay(day)) continue
    meetings.push({
      day,
      title: row.MM_MeetingTitle.trim(),
      site: row.EncrSiteId,
      meeting: row.EncrMeetingId,
      zone: row.EncrTimeZone,
    })
  }
  return meetings.sort((a, b) => b.day.localeCompare(a.day))
}

export const schoolCalendar: Discover = async (source, now, report) => {
  const html = await readListing(source, source.rootUrl)
  const district = new URL(source.rootUrl).searchParams.get('S')
  if (!district || !html.includes('ViewMeeting("' + district + '","')) {
    throw new Error('No readable public school calendar.')
  }
  const rows = publicMeetings(html, district)
  if (!rows.length) throw new Error('No public calendar rows.')
  if (rows[0].day < daysFrom(now.toISOString().slice(0, 10), -65))
    report('Stale school meeting calendar.')
  // This one live page changes as meetings are added. It is a calendar,
  // not one document per meeting and not evidence of the board's votes.
  const calendar: FoundDocument = {
    url: source.rootUrl,
    title: source.name + ' and minutes publication status',
    recordKind: 'other',
  }
  if (district !== opsb) return [calendar]
  return [calendar, ...(await schoolMinutes(source, rows, now, report))]
}

export function attachedMinutes(
  fields: unknown,
  meeting: string,
  item: string,
  report: Report,
): FoundDocument[] {
  if (!Array.isArray(fields)) throw new Error('Missing public agenda fields.')
  const files: FoundDocument[] = []
  for (const field of fields) {
    if (
      !object(field) ||
      field.FieldVisibility !== 0 ||
      field.FieldName !== 'HasMinuteAttachment' ||
      field.HasData !== true ||
      !object(field.MinuteAttachementData)
    )
      continue
    // The public API spells this property "MinuteAttachementData".
    const records = field.MinuteAttachementData.MinuteAttachmentList
    if (!Array.isArray(records))
      throw new Error('Missing minutes attachment list.')
    if (records.length > 20) report('Minutes attachment limit reached.')
    for (const row of records.slice(0, 20)) {
      if (
        !object(row) ||
        row.isConfidential !== false ||
        row.isManagement !== false ||
        row.IsWipItem !== false ||
        row.DownloadStatus !== 3
      )
        continue
      if (
        !token(row.encrID) ||
        typeof row.Title !== 'string' ||
        typeof row.MinuteContentMeetingID !== 'number' ||
        !Number.isSafeInteger(row.MinuteContentMeetingID) ||
        row.MinuteContentMeetingID <= 0
      ) {
        report('Missing public minutes identifier.')
        continue
      }
      const path =
        '/SB_Meetings/ViewMinuteAttachment.aspx?S=' +
        opsb +
        '&MID=' +
        meeting +
        '&IID=' +
        item +
        '&AID=' +
        row.encrID
      if (row.AttachmentURL !== '..' + path) {
        report('Minutes link does not match the public item.')
        continue
      }
      const day = extractPublishedDate('', row.Title)
      files.push({
        url: portal + path,
        title: 'Minutes submitted for consideration · ' + row.Title.trim(),
        recordKind: 'minutes',
        ...(day && { meetingDay: day, publishedDate: day }),
      })
    }
  }
  return files
}

// The regular business agenda carries prior regular and special minutes.
// The public agenda service uses opaque keys containing literal padding.
async function schoolMinutes(
  source: SourceConfig,
  rows: Meeting[],
  now: Date,
  report: Report,
) {
  const start = daysFrom(now.toISOString().slice(0, 10), -65)
  const business = rows.filter(
    (row) => row.day >= start && /^Board Business Meeting$/i.test(row.title),
  )
  if (!business.length || business.length > 4)
    report('Missing or incomplete public board business meetings.')
  const docs: FoundDocument[] = []
  for (const row of business.slice(0, 4)) {
    const key = '?sct=&endid=' + row.site + '&enmid=' + row.meeting
    try {
      const tree = await getJson(
        source,
        portal + '/Services/api/GetAgendaTree/' + key + '&enuid=&v=',
        publicJson,
      )
      if (!Array.isArray(tree)) throw new Error('Missing public agenda tree.')
      const candidates = tree.filter(
        (entry: unknown) =>
          object(entry) &&
          entry.Visibility === 0 &&
          entry.Deleted === false &&
          entry.HasAttachment === true &&
          typeof entry.Title === 'string' &&
          /\bminutes\b/i.test(entry.Title),
      )
      if (!candidates.length || candidates.length > 3)
        report('Missing or incomplete minutes items.')
      for (const entry of candidates.slice(0, 3)) {
        if (!object(entry) || !token(entry.ID)) {
          report('Missing public minutes item.')
          continue
        }
        const url =
          portal +
          '/Services/api/GetItemContents/' +
          key +
          '&enaid=' +
          entry.ID +
          '&enuid=&entz=' +
          row.zone +
          '&view=0'
        const fields = await getJson(source, url, publicJson)
        const files = attachedMinutes(fields, row.meeting, entry.ID, report)
        if (!files.length) report('No readable public minutes attachments.')
        docs.push(...files)
      }
    } catch {
      report('Could not read a public board minutes item.')
    }
  }
  // This endpoint sometimes returns an HTML robot check with HTTP 200.
  // Verify the bytes with exactly the worker's headers before discovery.
  const readable: FoundDocument[] = []
  if (docs.length > 12) report('Minutes PDF verification limit reached.')
  for (const doc of docs.slice(0, 12)) {
    try {
      const { response } = await fetchAllowed(
        doc.url,
        { headers: { 'User-Agent': USER_AGENT } },
        source.allowedHosts,
        8_000,
      )
      if (
        !response.ok ||
        !isPdfBytes(await readBoundedBytes(response, doc.url, 8 * 1024 * 1024))
      ) {
        throw new Error('Unreadable minutes.')
      }
      readable.push(doc)
    } catch {
      report('A public Orleans minutes attachment did not return a PDF.')
    }
  }
  return readable
}

// The district CDN serves real PDFs even when a district page returns
// a challenge. Keep the two listings independent and report partial reads.
export const bernardSchoolFinance: Discover = async (source, now, report) => {
  const files: FoundDocument[] = []
  for (const suffix of ['annual-budget', 'bid-advertisements-rfps']) {
    try {
      const url = source.rootUrl + '/' + suffix
      const html = await readListing(source, url, {
        'User-Agent': 'PublicParish/1.0 (+https://www.publicparish.com)',
        Accept: 'text/html,application/json',
      })
      const records = documentLinks(
        html,
        url,
        /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/sbpsborg\/[^ ]+\.pdf /i,
        source.allowedHosts,
      )
      if (!records.length) throw new Error('Missing school board documents.')
      files.push(...records)
    } catch {
      report('Could not read the St. Bernard school board ' + suffix + ' page.')
      // A checked, dated fallback only. This does not establish currency.
      if (
        suffix === 'annual-budget' &&
        now.toISOString().slice(0, 10) <= '2027-06-30'
      ) {
        files.push({
          url: 'https://resources.finalsite.net/images/v1790001475/sbpsborg/g1vgr5eyuaoqwu24jdnk/2026-2027BudgetbyFunction.pdf',
          title: 'St. Bernard Parish School Board budget for FY 2026-27',
          recordKind: 'other',
        })
      }
    }
  }
  return files
}

// The district's downloadable calendar supplies stable event IDs and
// local dates, but omits some PDFs that are visible on the event pages.
// Checked document links are usable only while the calendar still lists
// that exact event on that same day. The year in /auto/ is an upload path.
const school = 'https://www.ppsb.org'
const checkedEvents = new Map<string, string[]>([
  [
    '64988217#20261214',
    [
      '2026/12/10/54443070/Public Notice December 14 2026 Special Board Meeting.pdf',
    ],
  ],
  [
    '35708370#20261203',
    [
      '2025/12/9/47505337/PPSB Regular Board Meeting - 12-03-2026 - Agenda.pdf',
      '2025/12/9/47505337/Public Notice_ December 3_ 2026.pdf',
    ],
  ],
  [
    '60824979#20261112',
    [
      '2026/11/5/57475039/Special School Board Meeting - 11-12-2026 - Agenda.pdf',
      '2026/11/5/57475039/Spec_ Bd_ Meeting_ Public Notice _11_12_2026.pdf',
    ],
  ],
  [
    '35708366#20261105',
    [
      '2025/12/9/46503753/PPSB Regular Board Meeting - 11-05-2026 - Agenda _ Plaquemines Parish School Board.pdf',
      '2025/12/9/46503753/Public Notice_ Nov_ 5_ 2026 Reg_ Bd_ Mtg_.pdf',
    ],
  ],
])

export function boardEvents(ics: string, day: string) {
  const events: Array<{
    id: string
    meetingDay: string
    title: string
    copies: string[]
  }> = []
  const start = daysFrom(day, -65)
  const end = daysFrom(day, 45)
  for (const part of ics
    .replace(/\r?\n[ \t]/g, '')
    .split('BEGIN:VEVENT')
    .slice(1)) {
    const event = part.split('END:VEVENT')[0]
    const uid = /^UID:(\d+)@www\.ppsb\.org#(\d{8})\s*$/m.exec(event)
    const date =
      /^DTSTART;TZID=(?:US\/Central|America\/Chicago):(\d{8})T/m.exec(
        event,
      )?.[1]
    const title = /^SUMMARY:([^\r\n]+)/m.exec(event)?.[1].trim()
    if (
      !uid ||
      !date ||
      uid[2] !== date ||
      !title ||
      !/school board meeting/i.test(title) ||
      /^STATUS:CANCELLED/m.test(event) ||
      /cancel(?:ed|led)/i.test(title)
    )
      continue
    const meetingDay =
      date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6)
    if (!validDay(meetingDay) || meetingDay < start || meetingDay > end)
      continue
    const copies = checkedEvents.get(uid[1] + '#' + date) ?? []
    events.push({ id: uid[1], meetingDay, title, copies })
  }
  return events.sort((a, b) => b.meetingDay.localeCompare(a.meetingDay))
}

export const plaqueminesSchoolMeetings: Discover = async (
  source,
  now,
  report,
) => {
  const ics = await readListing(source, source.rootUrl)
  if (
    !ics.startsWith('BEGIN:VCALENDAR') ||
    !/^X-WR-CALNAME:Plaquemines Parish School Board - School Board Calendar\s*$/m.test(
      ics,
    )
  ) {
    throw new Error('Missing district calendar.')
  }
  const events = boardEvents(ics, now.toISOString().slice(0, 10))
  const files: FoundDocument[] = []
  if (events.length > 8) report('School board event limit reached.')
  for (const event of events.slice(0, 8)) {
    const detail = school + '/apps/events/' + event.id + '/'
    let links: string[]
    try {
      const html = await readListing(source, detail)
      links = documentLinks(
        html,
        detail,
        /\/ourpages\/auto\/[^ ]+\.pdf /i,
        source.allowedHosts,
      ).map((d) => d.url)
      if (!links.length)
        report('No direct district PDF linked from a school event.')
    } catch {
      report('Could not refresh a Plaquemines school event.')
      links = event.copies.map(
        (path) => new URL('/ourpages/auto/' + path, school).href,
      )
    }
    if (links.length > 40) report('School event file limit reached.')
    for (const url of links.slice(0, 40)) {
      try {
        const file = decodeURIComponent(
          new URL(url).pathname.split('/').pop() ?? '',
        )
        files.push({
          url,
          title: event.title + ' · ' + file,
          recordKind: /agenda|notice/i.test(file) ? 'agenda' : 'other',
          meetingDay: event.meetingDay,
          publishedDate: event.meetingDay,
        })
      } catch {
        report('Malformed link on a school event.')
      }
    }
  }
  return files
}
