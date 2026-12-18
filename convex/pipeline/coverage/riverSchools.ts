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
import { getJson, isId, object, PUBLIC_AGENT, readListing } from './shared'
import type { Discover, Report } from './shared'

const PORTAL = 'https://simbli.eboardsolutions.com'
const OPSB = '36031512'
const PUBLIC_JSON = { Accept: 'application/json' }
const SCHOOL = 'https://www.ppsb.org'

const TOKEN_RE = /^[a-zA-Z0-9]{8,128}={0,2}$/
const BUSINESS_MEETING = /^Board Business Meeting$/i
const MINUTES_WORD = /\bminutes\b/i
const SBPSB_PDF =
  /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/sbpsborg\/[^ ]+\.pdf /i
const ICS_FOLD = /\r?\n[ \t]/g
const ICS_UID = /^UID:(\d+)@www\.ppsb\.org#(\d{8})\s*$/m
const ICS_DTSTART = /^DTSTART;TZID=(?:US\/Central|America\/Chicago):(\d{8})T/m
const ICS_SUMMARY = /^SUMMARY:([^\r\n]+)/m
const ICS_BOARD = /school board meeting/i
const ICS_CANCELLED_STATUS = /^STATUS:CANCELLED/m
const ICS_CANCELLED_TITLE = /cancel(?:ed|led)/i
const ICS_CALNAME =
  /^X-WR-CALNAME:Plaquemines Parish School Board - School Board Calendar\s*$/m
const EDLIO_PDF = /\/ourpages\/auto\/[^ ]+\.pdf /i
const AGENDA_OR_NOTICE = /agenda|notice/i

type Meeting = {
  day: string
  title: string
  site: string
  meeting: string
  zone: string
}

const token = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN_RE.test(value)

export function publicMeetings(html: string, district: string): Meeting[] {
  const grid = 'ContentPlaceHolder1_MeetingGrid_newGrid.'
  const key = grid + 'dataBuffer='
  const start = html.indexOf(key)
  const end = html.indexOf(';' + grid, start + key.length)
  if (start < 0 || end < 0) throw new Error('No public meeting grid.')
  const data: unknown = JSON.parse(html.slice(start + key.length, end))
  if (!Array.isArray(data) || data.length > 100)
    throw new Error('Unexpected Simbli grid.')
  const districtId = Number(district)
  const meetings: Meeting[] = []
  for (const row of data) {
    if (
      !object(row) ||
      row.MM_DistrictID !== districtId ||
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
  if (!district || !html.includes(`ViewMeeting("${district}","`)) {
    throw new Error('No readable public school calendar.')
  }
  const rows = publicMeetings(html, district)
  if (!rows.length) throw new Error('No public calendar rows.')
  if (rows[0].day < daysFrom(now.toISOString().slice(0, 10), -65))
    report('Stale school meeting calendar.')
  const calendar: FoundDocument = {
    url: source.rootUrl,
    title: source.name + ' and minutes publication status',
    recordKind: 'other',
  }
  if (district !== OPSB) return [calendar]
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
        !isId(row.MinuteContentMeetingID)
      ) {
        report('Missing public minutes identifier.')
        continue
      }
      const path = `/SB_Meetings/ViewMinuteAttachment.aspx?S=${OPSB}&MID=${meeting}&IID=${item}&AID=${row.encrID}`
      if (row.AttachmentURL !== '..' + path) {
        report('Minutes link does not match the public item.')
        continue
      }
      const day = extractPublishedDate('', row.Title)
      files.push({
        url: PORTAL + path,
        title: 'Minutes submitted for consideration · ' + row.Title.trim(),
        recordKind: 'minutes',
        ...(day && { meetingDay: day, publishedDate: day }),
      })
    }
  }
  return files
}

async function schoolMinutes(
  source: SourceConfig,
  rows: Meeting[],
  now: Date,
  report: Report,
) {
  const start = daysFrom(now.toISOString().slice(0, 10), -65)
  const business = rows.filter(
    (row) => row.day >= start && BUSINESS_MEETING.test(row.title),
  )
  if (!business.length || business.length > 4)
    report('Missing or incomplete public board business meetings.')
  const docs: FoundDocument[] = []
  for (const row of business.slice(0, 4)) {
    const key = `?sct=&endid=${row.site}&enmid=${row.meeting}`
    try {
      const tree = await getJson(
        source,
        `${PORTAL}/Services/api/GetAgendaTree/${key}&enuid=&v=`,
        PUBLIC_JSON,
      )
      if (!Array.isArray(tree)) throw new Error('Missing public agenda tree.')
      const candidates = tree.filter(
        (entry: unknown) =>
          object(entry) &&
          entry.Visibility === 0 &&
          entry.Deleted === false &&
          entry.HasAttachment === true &&
          typeof entry.Title === 'string' &&
          MINUTES_WORD.test(entry.Title),
      )
      if (!candidates.length || candidates.length > 3)
        report('Missing or incomplete minutes items.')
      for (const entry of candidates.slice(0, 3)) {
        if (!object(entry) || !token(entry.ID)) {
          report('Missing public minutes item.')
          continue
        }
        const url = `${PORTAL}/Services/api/GetItemContents/${key}&enaid=${entry.ID}&enuid=&entz=${row.zone}&view=0`
        const fields = await getJson(source, url, PUBLIC_JSON)
        const files = attachedMinutes(fields, row.meeting, entry.ID, report)
        if (!files.length) report('No readable public minutes attachments.')
        docs.push(...files)
      }
    } catch {
      report('Could not read a public board minutes item.')
    }
  }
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

export const bernardSchoolFinance: Discover = async (source, now, report) => {
  const files: FoundDocument[] = []
  for (const suffix of ['annual-budget', 'bid-advertisements-rfps']) {
    try {
      const url = `${source.rootUrl}/${suffix}`
      const html = await readListing(source, url, {
        'User-Agent': PUBLIC_AGENT,
        Accept: 'text/html,application/json',
      })
      const records = documentLinks(html, url, SBPSB_PDF, source.allowedHosts)
      if (!records.length) throw new Error('Missing school board documents.')
      files.push(...records)
    } catch {
      report(`Could not read the St. Bernard school board ${suffix} page.`)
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
  for (const part of ics.replace(ICS_FOLD, '').split('BEGIN:VEVENT').slice(1)) {
    const event = part.split('END:VEVENT')[0]
    const uid = ICS_UID.exec(event)
    const date = ICS_DTSTART.exec(event)?.[1]
    const title = ICS_SUMMARY.exec(event)?.[1].trim()
    if (
      !uid ||
      !date ||
      uid[2] !== date ||
      !title ||
      !ICS_BOARD.test(title) ||
      ICS_CANCELLED_STATUS.test(event) ||
      ICS_CANCELLED_TITLE.test(title)
    )
      continue
    const meetingDay = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`
    if (!validDay(meetingDay) || meetingDay < start || meetingDay > end)
      continue
    events.push({
      id: uid[1],
      meetingDay,
      title,
      copies: checkedEvents.get(`${uid[1]}#${date}`) ?? [],
    })
  }
  return events.sort((a, b) => b.meetingDay.localeCompare(a.meetingDay))
}

export const plaqueminesSchoolMeetings: Discover = async (
  source,
  now,
  report,
) => {
  const ics = await readListing(source, source.rootUrl)
  if (!ics.startsWith('BEGIN:VCALENDAR') || !ICS_CALNAME.test(ics))
    throw new Error('Missing district calendar.')
  const events = boardEvents(ics, now.toISOString().slice(0, 10))
  const files: FoundDocument[] = []
  if (events.length > 8) report('School board event limit reached.')
  for (const event of events.slice(0, 8)) {
    const detail = `${SCHOOL}/apps/events/${event.id}/`
    let links: string[]
    try {
      const html = await readListing(source, detail)
      links = documentLinks(html, detail, EDLIO_PDF, source.allowedHosts).map(
        (d) => d.url,
      )
      if (!links.length)
        report('No direct district PDF linked from a school event.')
    } catch {
      report('Could not refresh a Plaquemines school event.')
      links = event.copies.map(
        (path) => new URL('/ourpages/auto/' + path, SCHOOL).href,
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
          title: `${event.title} · ${file}`,
          recordKind: AGENDA_OR_NOTICE.test(file) ? 'agenda' : 'other',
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
