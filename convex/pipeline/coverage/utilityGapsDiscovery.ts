import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import { daysFrom, validDay } from '../policy'
import { publishedNotices } from './northDiscovery'
import { getJson, object, readListing } from './riverFetch'
import type { FoundDocument } from '../../sources/adapters'
import type { Discover } from './riverFetch'

const strip = (html: string) =>
  html
    .replace(/<[^>]*>|&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

// LEPA has three independent calendars on one page. The upload directory
// is often months later than the meeting. Plain "Minutes" has no file.
export function powerMeetings(
  heading:
    'Board Meetings' | 'Operating Committee' | 'LEPA 1 Participants Committee',
): Discover {
  return async (source, _now, report) => {
    const html = await readListing(source, source.rootUrl)
    const section = html
      .split(/<h3\b[^>]*>/i)
      .slice(1)
      .find((block) => strip(block.split(/<\/h3>/i)[0]) === heading)
    if (!section) throw new Error('Missing LEPA section ' + heading)
    const docs: FoundDocument[] = []
    for (const [, row] of section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const date = extractPublishedDate('', strip(row.split(/<a\b/i)[0]))
      const links = documentLinks(
        row,
        source.rootUrl,
        /^https:\/\/lepa\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/[\w.-]+\.pdf (?:Agenda|Minutes)$/i,
        source.allowedHosts,
      )
      if (date && !links.length) report('No LEPA attachment for ' + date)
      for (const link of links) {
        const kind = /^minutes\b/i.test(link.title) ? 'minutes' : 'agenda'
        const file = new URL(link.url).pathname.split('/').pop()!
        // The two September 9 Unit 1 links have the same agenda bytes.
        if (
          (kind === 'minutes' && /agenda/i.test(file)) ||
          (kind === 'agenda' && /minutes/i.test(file))
        ) {
          report('LEPA caption and file type disagree for ' + file)
          continue
        }
        const fileDay = extractPublishedDate(
          '',
          file.replace(/([a-z]+)-(\d+)-(20\d\d)/i, '$1 $2, $3'),
        )
        const conflict = !date || (fileDay && date !== fileDay)
        if (conflict) report('Check LEPA meeting date on ' + file)
        docs.push({
          url: link.url,
          title: source.name + ' ' + kind + ' · ' + (date ?? file),
          recordKind: kind,
          ...(conflict
            ? { dateConflict: true as const }
            : { meetingDay: date }),
        })
      }
      if (docs.length >= 8) break
    }
    return docs
  }
}

// The React calendar passes this public path verbatim to the attachment
// service, including the slash before /Management.
const drainageApi = 'https://lpgdd2.primtek.net/api/'
const drainagePath =
  /^\/Management\/MeetingDocuments\/(Agendas|Minutes)\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.pdf$/i

export const livingstonDrainage: Discover = async (source, now, report) => {
  const rows = await getJson(
    source,
    drainageApi + 'Meeting/GetAllActiveMeetings',
  )
  if (!Array.isArray(rows)) throw new Error('Unexpected drainage calendar')
  const today = now.toISOString().slice(0, 10)
  const start = daysFrom(today, -65)
  const end = daysFrom(today, 45)
  const docs: FoundDocument[] = []
  let review = false
  for (const row of rows) {
    if (!object(row) || row.isActive !== true || row.isDeleted !== false)
      continue
    const day = typeof row.date === 'string' ? row.date.split('T')[0] : ''
    if (!validDay(day)) {
      report('Unrecognized drainage meeting date')
      continue
    }
    if (day < start || day > end) continue
    for (const [folder, path] of [
      ['Agendas', row.agendasFilePath],
      ['Minutes', row.minutesFilePath],
    ]) {
      if (!path) {
        if (folder === 'Agendas') report('No drainage agenda posted for ' + day)
        continue
      }
      if (typeof path !== 'string' || drainagePath.exec(path)?.[1] !== folder) {
        report('Unexpected drainage attachment for ' + day)
        continue
      }
      const url = drainageApi + 'Attachments/' + path
      if (folder === 'Agendas') {
        docs.push({
          url,
          title: source.name + ' agenda · ' + day,
          meetingDay: day,
          recordKind: 'agenda',
        })
      } else {
        // Dec 7's link opens Nov 16 minutes. Nov 2's opens the Oct 19
        // agenda. Neither the column nor the row date proves a vote.
        review = true
        docs.push({
          url,
          title:
            source.name + ' · unverified file in minutes column, row ' + day,
          recordKind: 'other',
          dateConflict: true,
        })
      }
    }
  }
  if (review)
    report(
      'Read the heading of each drainage minutes attachment to verify type and date.',
    )
  return docs.reverse()
}

// The district replaces a single agenda link. Its posting time belongs to
// this row, not to the notice date or a news item elsewhere on the page.
export const waterAgendas: Discover = async (source, _now, report) => {
  const html = await readListing(source, source.rootUrl)
  const docs: FoundDocument[] = []
  for (const [, row] of html.matchAll(
    /<li\b[^>]*\bdata-client-id=["']531["'][^>]*>([\s\S]*?)<\/li>/gi,
  )) {
    const links = documentLinks(
      row,
      source.rootUrl,
      /^https:\/\/tangiwater\.com\/documents\/531\/[\w.%-]+\.pdf (?:.*\b)?agenda\b/i,
      source.allowedHosts,
    )
    for (const link of links) {
      const meetingDay = extractPublishedDate('', strip(row.split(/<\/a>/i)[0]))
      const fileDay = extractPublishedDate(link.url, '')
      const postedDay = extractPublishedDate(
        '',
        strip(row).split(/\bPosted\b/i)[1] ?? '',
      )
      const conflict = !meetingDay || (fileDay && meetingDay !== fileDay)
      if (conflict) report('Check the water agenda date against the file.')
      if (!postedDay) report('Water agenda has no posted date.')
      docs.push({
        url: link.url,
        title: source.name + ' · ' + strip(row.split(/<\/a>/i)[0]),
        recordKind: 'agenda',
        ...(postedDay && { postedDay }),
        ...(conflict
          ? { dateConflict: true as const }
          : { meetingDay, publishedDate: postedDay }),
      })
    }
  }
  return docs
}

// Water uses month-day-year-agenda rather than month-day-year.pdf.
// The state filing date still comes from the second table cell.
const filedWater = publishedNotices(
  /^Tangipahoa Water District$/i,
  /agenda.*\.pdf$/i,
)
export const waterNotices: Discover = async (source, now, report) => {
  const docs = await filedWater(source, now, report)
  for (const doc of docs) {
    const name = new URL(doc.url).pathname.split('/').pop()!
    const meeting = /^([a-z]+)-(\d{1,2})-(20\d\d)-agenda\b/i.exec(name)
    if (meeting && !doc.meetingDay)
      doc.meetingDay = extractPublishedDate('', meeting.slice(1).join(' '))
    if (!doc.meetingDay) report('Check the meeting date for ' + name)
  }
  return docs
}

// Dates in the committee calendar often differ from filename prefixes.
// Never pull a commission agenda or minutes from an adjacent section.
export const portCommittees: Discover = async (source, now, report) => {
  const html = await readListing(source, source.rootUrl)
  const docs: FoundDocument[] = []
  const today = now.toISOString().slice(0, 10)
  const start = daysFrom(today, -65)
  const end = daysFrom(today, 45)
  for (const block of html.split(/<h2\b[^>]*>/i).slice(1)) {
    if (!/^20\d{2} Committee Meetings$/i.test(strip(block.split(/<\/h2>/i)[0])))
      continue
    const calendar = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ?? ''
    for (const row of calendar.split(/<br\b[^>]*>/i)) {
      const meetingDay = extractPublishedDate('', strip(row))
      if (!meetingDay || meetingDay < start || meetingDay > end) continue
      const links = documentLinks(
        row,
        source.rootUrl,
        /^https:\/\/www\.portgbr\.com\/s\/[\w.%-]+\.pdf /i,
        source.allowedHosts,
      )
      if (!links.length)
        report('No port committee agenda linked for ' + meetingDay)
      for (const { url } of links)
        docs.push({
          url,
          title: source.name + ' agenda · ' + meetingDay,
          meetingDay,
          recordKind: 'agenda',
        })
    }
  }
  return docs.reverse()
}

// These monthly links omit the meeting day. Keep both March meetings
// (budget hearing and regular meeting) separate and out of date inference.
export const pontchartrainMinutes: Discover = async (source) => {
  const html = await readListing(source, source.rootUrl)
  return documentLinks(
    html,
    source.rootUrl,
    /^https:\/\/leveedistrict\.org\/wp-content\/uploads\/\d{4}\/\d{2}\/Board[.-]Minutes[.-][\w.-]+\.pdf Board[. ]Minutes[. ]/i,
    source.allowedHosts,
  )
    .filter((row) => /20\d\d/.test(row.title))
    .sort((a, b) =>
      b.url
        .split('/')
        .slice(0, -1)
        .join('/')
        .localeCompare(a.url.split('/').slice(0, -1).join('/')),
    )
    .slice(0, 14)
    .map(({ url, title }) => ({
      url,
      title: source.name + ' · ' + title,
      recordKind: 'minutes',
      dateConflict: true,
    }))
}

// The state index supplies dates and stable direct files for boards that
// post Word documents. Discovery can retain these for a person to read.
export function checkWordFiles(read: Discover): Discover {
  return async (source, now, report) => {
    const docs = await read(source, now, report)
    if (docs.some((doc) => /\.docx?$/i.test(doc.url)))
      report(
        'Word attachments need manual reading. Verify each heading and action.',
      )
    return docs
  }
}
