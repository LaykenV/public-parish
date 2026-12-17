import { isCalendarDay } from '../../src/lib/chicago-day'
import type { FoundDocument } from '../sources/adapters'

// These labels belong to the link's own event. They never become posting
// dates or change the title used for identity, classification and replay.
export type ListingRow = FoundDocument & { meetingLabels?: string[] }

const months =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const monthNames = months
  .toLowerCase()
  .split('|')
  .map((m) => m.slice(0, 3))

function monthNumber(name: string) {
  return monthNames.indexOf(name.slice(0, 3).toLowerCase()) + 1
}

export function listingFilename(url: string) {
  const file = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? ''
  try {
    return decodeURIComponent(file)
  } catch {
    return file
  }
}

function linkLabel(title: string, file: string) {
  if (title === file) return ''
  return title.endsWith(' (' + file + ')')
    ? title.slice(0, -file.length - 3)
    : title
}

function calendarDay(year: string, month: number, day: string) {
  // Bound abbreviated years to this archive, without a rolling pivot.
  if (year.length === 2 && (+year < 10 || +year > 35)) return undefined
  const iso = [
    year.length === 2 ? '20' + year : year,
    String(month).padStart(2, '0'),
    day.padStart(2, '0'),
  ].join('-')
  return isCalendarDay(iso) ? iso : undefined
}

const named = new RegExp(
  '(?<![a-z])(' +
    months +
    ') *(\\d{1,2})(?:st|nd|rd|th)?(?: *((?:19|20)\\d{2})| (\\d{2}))(?!\\d)',
  'gi',
)
const dayFirst = new RegExp(
  '(?<!\\d)(\\d{1,2})(' + months + ')((?:20)?\\d{2})(?!\\d)',
  'gi',
)
const yearFirst = new RegExp(
  '(?<!\\d)(20\\d{2}) (' + months + ') (\\d{1,2})(?:st|nd|rd|th)?(?!\\d)',
  'gi',
)
const monthYear = new RegExp(
  '(?<![a-z])(' + months + ') *((?:19|20)\\d{2})(?!\\d)',
  'gi',
)
const harborDate = new RegExp(
  '(?:^| )(\\d{1,2}) (' + months + ') (20\\d\\d)\\b',
  'i',
)
const labeledMonth = new RegExp('^(' + months + ') (20\\d\\d)$', 'i')
const shortMonthDay = new RegExp(
  '(' + months + ') *(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)',
  'i',
)
const namedRange = new RegExp(
  '\\b(?:' +
    months +
    ')[\\s.-]+\\d{1,2}(?:st|nd|rd|th)?\\s*[-–,]\\s*\\d{1,2}(?:st|nd|rd|th)?[,\\s-]+(?:19|20)\\d{2}\\b',
  'i',
)
const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
]

// A dated "approved", "posted" or "rev" suffix can follow the meeting
// date. Never promote that second stamp or a copier's serial / timestamp.
function eventLabel(text: string) {
  return text
    .replace(/(?:\.pdf|\.docx?)$/i, '')
    .replace(/^[a-f0-9]{24}_/i, '')
    .replace(/[-_][a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i, '')
    .replace(/(minutes)[-_ ]+draft[-_ ]+\d.*$/i, '$1')
    .replace(
      /(?:^|[^a-z])(?:scan(?:ned)?|skm|mx-m|doc)[-_. ]*\d[\d_.-]*/gi,
      ' ',
    )
    .replace(
      /(?:^|[^a-z])(?:post(?:ed|ing)?|published|publication|upload(?:ed)?|filed|issued|approved|amended|revised|revision|rev|updated|edited|effective|dated|signed|deadline|due)(?:[-_\s]+(?:on|as of|by|date))?[-_.:\s]*(?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat).*/i,
      ' ',
    )
    .replace(/(\d)(?:mins|specialmeeting)(?=20\d\d)/gi, '$1 ')
    .replace(
      /(agenda|agend(?!a)|meeting|minutes|minute(?!s)|mins|tac|tpc|new|version)(?=[A-Za-z\d])/gi,
      '$1 ',
    )
    .trim()
}

function eventText(text: string) {
  return eventLabel(text)
    .replace(/[-,._/–\s]+/g, ' ')
    .trim()
}

const numericDate =
  /(?<![a-z\d])(\d{1,2})([-._/ ])(\d{1,2})\2((?:20)?\d{2})(?!\d)/gi

function collectDates(
  slug: string,
  text: string,
  days: Set<string | undefined>,
) {
  const words = eventText(text)
  if (
    /\b\d{1,2}(?:st|nd|rd|th)? (?:and|to|through|&) \d{1,2}\b/i.test(words) ||
    namedRange.test(text)
  ) {
    days.add(undefined)
    return
  }
  for (const m of words.matchAll(named)) {
    // England Airpark writes the full year on its link and a two-digit
    // year in the PDF name, including minutes from the 1990s.
    const explicit =
      slug === 'rapides-england'
        ? [...days].find((d) => d?.slice(2, 4) === m[4])
        : undefined
    days.add(
      calendarDay(
        m[3] || explicit?.slice(0, 4) || m[4],
        monthNumber(m[1]),
        m[2],
      ),
    )
  }
  if (slug === 'baker-school-board') {
    for (const m of words.matchAll(dayFirst)) {
      days.add(calendarDay(m[3], monthNumber(m[2]), m[1]))
    }
  }
  for (const m of words.matchAll(yearFirst)) {
    days.add(calendarDay(m[1], monthNumber(m[2]), m[3]))
  }
  if (slug === 'orleans-yacht-harbor') {
    // "14-MAR-2023" here. Other portals number their month-only files
    // "11-November-2026", where 11 is an index and not a day.
    const stamp = harborDate.exec(words)
    if (stamp) days.add(calendarDay(stamp[3], monthNumber(stamp[2]), stamp[1]))
  }

  // Baker uses YYYY-D-M in part of its archive. Its second anchor names
  // the month. A numeric year-first filename alone is ambiguous there.
  if (slug !== 'baker-school-board') {
    for (const m of words.matchAll(/(?<!\d)(20\d{2}) (\d{2}) (\d{2})(?!\d)/g))
      days.add(calendarDay(m[1], +m[2], m[3]))
    if (
      slug.startsWith('orleans-exhibition') ||
      slug === 'orleans-quarter-management'
    ) {
      const stamp = /^(20\d\d)\.(\d{1,2})\.(\d{1,2})(?!\d)/.exec(text)
      if (stamp) days.add(calendarDay(stamp[1], +stamp[2], stamp[3]))
    }
    for (const m of words.matchAll(
      /(?<![a-z\d])(20\d{2})(\d{2})(\d{2})(?!\d)/gi,
    ))
      days.add(calendarDay(m[1], +m[2], m[3]))
  }
  // Preserve the separators. In "10 10.16.2025" the first 10 is a
  // document number. Collapsing punctuation would make 10/10/16.
  for (const m of eventLabel(text).matchAll(numericDate))
    days.add(calendarDay(m[4], +m[1], m[3]))
}

// Dedicated archives with opaque labels ("Download", "PDF", "9/21/26")
// or custom loaders. Restrict filename recovery to meeting series.
const meetingSeries = new Set([
  'baker-school-board',
  'bossier-red-river-waterway',
  'bossier-benton',
  'calcasieu-drainage-2',
  'calcasieu-lake-charles-port',
  'calcasieu-library',
  'calcasieu-library-committees',
  'calcasieu-regional-executive',
  'calcasieu-tourism',
  'calcasieu-westlake',
  'cats-board',
  'cats-finance',
  'cats-planning',
  'ebr-library',
  'lafayette-carencro',
  'lafayette-planning-commission',
  'lafayette-tourism',
  'lafayette-transportation-policy',
  'lafayette-transportation-technical',
  'lafayette-watershed',
  'lafayette-watershed-advisory',
  'orleans-algiers',
  'orleans-audubon',
  'orleans-belt',
  'orleans-downtown',
  'orleans-debt',
  'orleans-exhibition',
  'orleans-exhibition-edd',
  'orleans-exhibition-hotel',
  'orleans-exhibition-parcel',
  'orleans-housing',
  'orleans-lakefront',
  'orleans-library',
  'orleans-mid-city',
  'orleans-port',
  'orleans-quarter-management',
  'orleans-yacht-harbor',
  'orleans-city-park',
  'orleans-business-park',
  'orleans-french-market',
  'orleans-lake-bullard',
  'orleans-redevelopment',
  'ouachita-governments',
  'ouachita-library',
  'ouachita-tensas-levee',
  'ouachita-tourism',
  'ouachita-tourism-development',
  'ouachita-tourism-finance',
  'ouachita-tourism-marketing',
  'ouachita-tourism-personnel',
  'port-manchac',
  'rapides-emergency-planning',
  'st-bernard-port',
  'tangipahoa-library',
  'vermilion-erath',
  'vermilion-gueydan',
])

const cityMeetings =
  /^orleans-(?:(?:cbd-)?hdlc(?:-review)?|design-advisory|vieux-carre(?:-review)?|planning(?:-advisory)?|zoning)$/

function cityEvent(url: string) {
  const { hostname, pathname } = new URL(url)
  if (hostname !== 'nola.gov' || !/\/Meetings\//i.test(pathname))
    return undefined
  // Only the city's timestamped meeting directories can corroborate a
  // six-digit agenda stamp. Neither an upload path nor the clock qualifies.
  const event =
    /\/(\d{1,2})-(\d{1,2})-(20\d\d)-(?:0?[1-9]|1[0-2])-[0-5]\d-[0-5]\d-(?:AM|PM)\/[^/]+\/?$/i.exec(
      pathname,
    )
  return event ? calendarDay(event[3], +event[1], event[2]) : undefined
}

function compactStamp(day: string) {
  return day.slice(5, 7) + day.slice(8) + day.slice(2, 4)
}

// The city loader sees some bare links before toDiscovery classifies them
// as minutes. Its default is the date of the enclosing agenda. Never
// replace an explicit minutes date supplied by a source.
export function hasCityFolderDay(slug: string, row: ListingRow) {
  return (
    !row.recordKind &&
    !!row.meetingDay &&
    row.meetingDay === row.publishedDate &&
    cityMeetings.test(slug) &&
    row.meetingDay === cityEvent(row.url)
  )
}

// Erath's loader flags every heading its date reader cannot parse, including
// "Minutes June12, 2023" and headings with only a month and year. A monthly
// heading alone never breaks the flag. Require both the agenda and minutes
// to name the same complete day independently.
const erathCard = new RegExp(
  '^(Agenda|Minutes) (' +
    months +
    ')(?: *(\\d\\d?))?(?: special(?: meeting)?)? (20\\d\\d)(?: special (?:meeting|session))?$',
  'i',
)

export function corroboratedErathDays(rows: ListingRow[]) {
  const seen = { agenda: new Set<string>(), minutes: new Set<string>() }
  const verified = new Map<ListingRow, string>()
  const partial = new Map<ListingRow, string>()
  for (const row of rows) {
    const kind = row.recordKind
    if (
      (kind !== 'agenda' && kind !== 'minutes') ||
      !/^https:\/\/townoferath\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/[^/]+\.pdf$/i.test(
        row.url,
      )
    )
      continue
    if (!row.dateConflict) {
      if (row.meetingDay) seen[kind].add(row.meetingDay)
      continue
    }
    if (row.meetingDay || row.publishedDate) continue
    const heading = erathCard.exec(eventText(row.title))
    if (!heading || heading[1].toLowerCase() !== kind) continue
    const day = listingMeetingDay('vermilion-erath', {
      url: row.url,
      title: row.title,
    })
    if (
      !day ||
      day.slice(0, 4) !== heading[4] ||
      +day.slice(5, 7) !== monthNumber(heading[2])
    )
      continue
    seen[kind].add(day)
    if (heading[3]) verified.set(row, day)
    else partial.set(row, day)
  }
  for (const [row, day] of partial) {
    if (seen.agenda.has(day) && seen.minutes.has(day)) verified.set(row, day)
  }
  return verified
}

export function listingMeetingDay(slug: string, row: ListingRow, listing = '') {
  if (row.dateConflict) return undefined
  if (row.meetingDay)
    return isCalendarDay(row.meetingDay) ? row.meetingDay : undefined
  // The Medical Center dates notices by filing, sometimes a day early.
  if (slug === 'plaquemines-medical' || row.recordKind === 'order')
    return undefined
  const file = listingFilename(row.url)
  if (/[/\\]/.test(file) || /^https?:\/\//i.test(row.title)) return undefined
  const label = linkLabel(row.title, file)
  const context = [label, file, ...(row.meetingLabels ?? [])]
  const name = context.join(' ').replace(/[-_]/g, ' ')
  if (
    /\b(?:bid tab|calendar|schedule|resolution|press releases?|financial report|annual report|budget statement|pay scale|ordinance no|year ended|check register)\b/i.test(
      name,
    )
  )
    return undefined

  if (slug === 'tangipahoa-library') {
    // Numeric DD/MM or YY/MM variants would collide. The adjacent link
    // explicitly names both the month and the four-digit year here.
    const stamp = /^(\d{2})(\d{2})(\d{2})(?:rev\d+)?\.pdf$/i.exec(file)
    const month = labeledMonth.exec(label)
    if (
      stamp &&
      month &&
      +stamp[1] === monthNumber(month[1]) &&
      '20' + stamp[3] === month[2]
    )
      return calendarDay(month[2], +stamp[1], stamp[2])
    return undefined
  }
  const city = cityMeetings.test(slug)
  if (slug === 'rapides-pineville-notices') {
    if (!/\bcouncil meeting on \d{4}\/\d{2}\/\d{2}\b/i.test(label))
      return undefined
  } else if (city) {
    // A public notice in a New Orleans meeting folder can be named for
    // the filing day. Only the city's event loader can date that notice.
    if (!/\b(?:agenda|minutes)\b/i.test(name)) return undefined
    // The Dec. 9 PAC link labels this as Nov. 11. The linked PDF is
    // headed Oct. 7. Neither the label nor the folder resolves the tie.
    if (
      slug === 'orleans-planning-advisory' &&
      row.url.endsWith('/12-9-2026-2-00-00-PM/2-Item-1-11-11-26-Minutes.pdf/')
    )
      return undefined
    // Skip an agenda item number immediately before a short date.
    context[1] = file.replace(
      /^\d+-(?:Item-\d+-)?(?=\d{1,2}-\d{1,2}-\d{2}-Minutes\b)/i,
      '',
    )
  } else if (
    !meetingSeries.has(slug) &&
    !(
      /\b(?:agendas?|minutes|meetings?|packets?|hearings?)\b/i.test(listing) &&
      /\b(?:agendas?|minutes|meetings?|hearings?|packets?|mtg)\b/i.test(name)
    )
  ) {
    return undefined
  }
  if (slug === 'bossier-benton' && /budget|fund|exhibit/i.test(name))
    return undefined
  if (slug === 'orleans-redevelopment' && !row.meetingLabels?.length)
    return undefined
  // The portal calls this the Feb. 3 agenda. The PDF is headed March 3.
  if (slug === 'baker-school-board' && file === '332026-board-agenda-3-1.pdf')
    return undefined
  // Erath's Aug. 13 meeting has "Aug11" on both downloads. Rely on the
  // regional loader's explicit meeting day, never on these filenames.
  if (
    slug === 'vermilion-erath' &&
    /^(?:agendaaug112025|aug112025mins)\.pdf$/i.test(file)
  )
    return undefined
  // The agenda itself says "Rescheduled to: Wednesday, December 9, 2026".
  // Require the matching event heading, too. Other disagreements stay open.
  if (
    slug === 'orleans-downtown' &&
    row.url ===
      'https://downtownnola.com/wp-content/uploads/2026/12/1.DDD-Board-Agenda-December-1-2026.pdf'
  )
    return row.meetingLabels?.length &&
      row.meetingLabels.every((value) => value === 'December 9, 2026')
      ? '2026-12-09'
      : undefined

  const days = new Set<string | undefined>()
  for (const text of context) collectDates(slug, text, days)
  if (city) {
    const event = cityEvent(row.url)
    const stamp = /\bAgenda[-_](\d{6})\.pdf$/i.exec(file)
    if (event && stamp && stamp[1] === compactStamp(event)) days.add(event)
    if (event && days.size && !days.has(event)) {
      // A later meeting can link prior minutes for approval. An agenda
      // must match. A different year with identical month/day is suspect.
      const [previous] = days
      if (
        !/\bminutes\b/i.test(name) ||
        !previous ||
        previous > event ||
        previous.slice(5) === event.slice(5)
      )
        return undefined
    }
  }
  // The yacht harbor's year panels contain a row for each month. An
  // explicit day in the filename can finish the row, never vice versa.
  if (slug === 'orleans-yacht-harbor' && !days.size) {
    const md = shortMonthDay.exec(eventText(file))
    for (const heading of row.meetingLabels ?? []) {
      const month = labeledMonth.exec(heading)
      if (md && month && monthNumber(month[1]) === monthNumber(md[1]))
        days.add(calendarDay(month[2], monthNumber(md[1]), md[2]))
    }
  }
  const [day] = days
  if (!day || days.size !== 1) return undefined
  if (slug === 'ebr-library' || slug === 'ouachita-workforce') {
    const stamp = /minutes\s*(\d{6})(?!\d)/i.exec(file)
    if (stamp && stamp[1] !== compactStamp(day)) return undefined
  }
  if (slug === 'calcasieu-tourism') {
    const month = /^(\d{1,2})_(20\d\d)_/.exec(file)
    if (
      month &&
      (+day.slice(5, 7) !== +month[1] || day.slice(0, 4) !== month[2])
    )
      return undefined
  }
  for (const text of context) {
    const weekday =
      /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(
        text,
      )
    if (
      weekday &&
      weekdays[new Date(day).getUTCDay()] !== weekday[1].toLowerCase()
    )
      return undefined
    for (const m of eventText(text).matchAll(monthYear)) {
      if (day.slice(0, 4) !== m[2] || +day.slice(5, 7) !== monthNumber(m[1]))
        return undefined
    }
  }
  return day
}

export type ReportingPeriod =
  | { year: number; month: number; endYear?: never }
  | { year: number; endYear?: number; month?: never }

const yearMonth = new RegExp(
  '(?<!\\d)(20\\d\\d) (' + months + ')(?![a-z\\d])',
  'gi',
)
const annualReport =
  /\b(?:budgets?|audit(?:s|ed)?|financial (?:reports?|statements?)|annual report|check registers?|fiscal year|acfr|cafr|fy|capital improvement plan|capital projects plan|water quality report|consumer confidence reports?)\b/i

// Optional sorting information for undated records. A budget labeled
// 2026-27 names two years but says nothing about the first or last day.
export function reportingPeriod(
  row: FoundDocument,
): ReportingPeriod | undefined {
  if (
    row.dateConflict ||
    row.meetingDay ||
    row.publishedDate ||
    row.postedDay ||
    row.revisedDay
  )
    return undefined
  const file = listingFilename(row.url)
  const fields = [linkLabel(row.title, file), file].map((s) =>
    s
      .replace(/^[a-f\d]{24}_/i, '')
      .replace(/_/g, ' ')
      .replace(/\bfy(?=20\d\d)/i, 'FY '),
  )
  const text = fields.join(' ')
  if (
    /[\\/]/.test(file) ||
    /https?:\/\/|\b(?:contracts?|bids?|rfp|rfq|ordinance|resolution|deadline|posted|published|uploaded|filed|approved on|year ended on)\b/i.test(
      text,
    )
  )
    return undefined
  const years = new Set<number>()
  const periods = new Set<number>()
  let range: ReportingPeriod | undefined
  for (const field of fields) {
    const words = eventText(field)
    // Ignore version numbers, identifiers and full dates, even if the
    // meeting parser couldn't resolve a conflict between two days.
    if (
      words.match(named) ||
      words.match(dayFirst) ||
      words.match(yearFirst) ||
      /(?:^| )\d{1,4} \d\d? (?:\d\d?|20\d\d)(?!\d)|\b20\d{6}\b/.test(words)
    )
      return undefined
    for (const [, name, year] of words.matchAll(monthYear)) {
      years.add(+year)
      periods.add(monthNumber(name))
    }
    for (const [, year, name] of words.matchAll(yearMonth)) {
      years.add(+year)
      periods.add(monthNumber(name))
    }
    for (const [, year] of field.matchAll(/\b(20\d\d)\b/g)) years.add(+year)
    const numeric =
      /^\s*\d\d?\/20\d\d\s*$/.test(field) ||
      /\b(?:minutes|agendas?|meeting reports?|monthly|check registers?|financial statements?)\b/i.test(
        text,
      )
    if (numeric) {
      for (const [, month, year] of field.matchAll(
        /\b(\d\d?)[. /-](20\d\d)\b/g,
      )) {
        if (+month < 1 || +month > 12) return undefined
        years.add(+year)
        periods.add(+month)
      }
      for (const [, year, month] of field.matchAll(
        /\b(20\d\d)[. /-](0?[1-9]|1[0-2])\b/g,
      )) {
        years.add(+year)
        periods.add(+month)
      }
      if (periods.size) continue
    }
    const span = /\b(20\d\d)\s*[-–/]\s*((?:20)?\d\d)\b/.exec(field)
    if (span) {
      const endYear =
        span[2].length === 2 ? 2000 + Number(span[2]) : Number(span[2])
      if (
        endYear <= +span[1] ||
        (span[2].length === 2 && endYear !== +span[1] + 1)
      )
        return undefined
      range = { year: +span[1], endYear }
      years.add(endYear)
    }
  }
  if (periods.size > 1 || !years.size) return undefined
  const [year] = years
  if (periods.size === 1 && years.size === 1)
    return { year, month: [...periods][0] }
  if (!annualReport.test(text)) return undefined
  if (range && years.size === 2 && !periods.size) return range
  if (years.size === 1) return { year }
  return undefined
}
