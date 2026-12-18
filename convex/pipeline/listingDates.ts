import { isCalendarDay } from '../../src/lib/chicago-day'
import type { FoundDocument } from '../sources/adapters'

// These labels belong to the link's own event. They never become posting
// dates or change the title used for identity, classification and replay.
export type ListingRow = FoundDocument & { meetingLabels?: string[] }

const months =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const monthMap = new Map(
  months
    .toLowerCase()
    .split('|')
    .map((m, i) => [m.slice(0, 3), i + 1]),
)

function monthNumber(name: string) {
  return monthMap.get(name.slice(0, 3).toLowerCase()) ?? 0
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

const FILE_EXT_RE = /(?:\.pdf|\.docx?)$/i
const HEX24_PREFIX_RE = /^[a-f0-9]{24}_/i
const UUID_SUFFIX_RE = /[-_][a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const DRAFT_SUFFIX_RE = /(minutes)[-_ ]+draft[-_ ]+\d.*$/i
const SCAN_SERIAL_RE = /(?:^|[^a-z])(?:scan(?:ned)?|skm|mx-m|doc)[-_. ]*\d[\d_.-]*/gi
const STAMP_SUFFIX_RE =
  /(?:^|[^a-z])(?:post(?:ed|ing)?|published|publication|upload(?:ed)?|filed|issued|approved|amended|revised|revision|rev|updated|edited|effective|dated|signed|deadline|due)(?:[-_\s]+(?:on|as of|by|date))?[-_.:\s]*(?=\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat).*/i
const DIGIT_WORD_RE = /(\d)(?:mins|specialmeeting)(?=20\d\d)/gi
const LABEL_SPLIT_RE =
  /(agenda|agend(?!a)|meeting|minutes|minute(?!s)|mins|tac|tpc|new|version)(?=[A-Za-z\d])/gi
const SEP_WS_RE = /[-,._/–\s]+/g
const RANGE_WORDS_RE = /\b\d{1,2}(?:st|nd|rd|th)? (?:and|to|through|&) \d{1,2}\b/i
const ISO_SPACED_RE = /(?<!\d)(20\d{2}) (\d{2}) (\d{2})(?!\d)/g
const DOTTED_YMD_RE = /^(20\d\d)\.(\d{1,2})\.(\d{1,2})(?!\d)/
const COMPACT_YMD_RE = /(?<![a-z\d])(20\d{2})(\d{2})(\d{2})(?!\d)/gi
const numericDate =
  /(?<![a-z\d])(\d{1,2})([-._/ ])(\d{1,2})\2((?:20)?\d{2})(?!\d)/gi
const NON_MEETING_RE =
  /\b(?:bid tab|calendar|schedule|resolution|press releases?|financial report|annual report|budget statement|pay scale|ordinance no|year ended|check register)\b/i
const TANGI_STAMP_RE = /^(\d{2})(\d{2})(\d{2})(?:rev\d+)?\.pdf$/i
const PINEVILLE_RE = /\bcouncil meeting on \d{4}\/\d{2}\/\d{2}\b/i
const AGENDA_OR_MINUTES_RE = /\b(?:agenda|minutes)\b/i
const CITY_ITEM_PREFIX_RE = /^\d+-(?:Item-\d+-)?(?=\d{1,2}-\d{1,2}-\d{2}-Minutes\b)/i
const MEETING_LISTING_RE = /\b(?:agendas?|minutes|meetings?|packets?|hearings?)\b/i
const MEETING_NAME_RE = /\b(?:agendas?|minutes|meetings?|hearings?|packets?|mtg)\b/i
const ERATH_UPLOAD_RE =
  /^https:\/\/townoferath\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/[^/]+\.pdf$/i
const ERATH_SKIP_RE = /^(?:agendaaug112025|aug112025mins)\.pdf$/i
const CITY_AGENDA_STAMP_RE = /\bAgenda[-_](\d{6})\.pdf$/i
const MINUTES_WORD_RE = /\bminutes\b/i
const MINUTES_STAMP_RE = /minutes\s*(\d{6})(?!\d)/i
const CALCASIEU_MONTH_RE = /^(\d{1,2})_(20\d\d)_/
const WEEKDAY_RE =
  /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i
const CITY_MEETING_DIR_RE = /\/Meetings\//i
const CITY_EVENT_PATH_RE =
  /\/(\d{1,2})-(\d{1,2})-(20\d\d)-(?:0?[1-9]|1[0-2])-[0-5]\d-[0-5]\d-(?:AM|PM)\/[^/]+\/?$/i
const REPORTING_EXCLUDE_RE =
  /https?:\/\/|\b(?:contracts?|bids?|rfp|rfq|ordinance|resolution|deadline|posted|published|uploaded|filed|approved on|year ended on)\b/i
const REPORTING_FULL_DATE_RE =
  /(?:^| )\d{1,4} \d\d? (?:\d\d?|20\d\d)(?!\d)|\b20\d{6}\b/
const YEAR_TOKEN_RE = /\b(20\d\d)\b/g
const NUMERIC_MONTH_YEAR_ONLY_RE = /^\s*\d\d?\/20\d\d\s*$/
const NUMERIC_REPORT_CUE_RE =
  /\b(?:minutes|agendas?|meeting reports?|monthly|check registers?|financial statements?)\b/i
const MONTH_YEAR_NUM_RE = /\b(\d\d?)[. /-](20\d\d)\b/g
const YEAR_MONTH_NUM_RE = /\b(20\d\d)[. /-](0?[1-9]|1[0-2])\b/g
const YEAR_SPAN_RE = /\b(20\d\d)\s*[-–/]\s*((?:20)?\d\d)\b/

// A dated "approved", "posted" or "rev" suffix can follow the meeting
// date. Never promote that second stamp or a copier's serial / timestamp.
function eventLabel(text: string) {
  return text
    .replace(FILE_EXT_RE, '')
    .replace(HEX24_PREFIX_RE, '')
    .replace(UUID_SUFFIX_RE, '')
    .replace(DRAFT_SUFFIX_RE, '$1')
    .replace(SCAN_SERIAL_RE, ' ')
    .replace(STAMP_SUFFIX_RE, ' ')
    .replace(DIGIT_WORD_RE, '$1 ')
    .replace(LABEL_SPLIT_RE, '$1 ')
    .trim()
}

function eventText(text: string) {
  return eventLabel(text).replace(SEP_WS_RE, ' ').trim()
}

function collectDates(
  slug: string,
  raw: string,
  labeled: string,
  words: string,
  days: Set<string | undefined>,
) {
  if (RANGE_WORDS_RE.test(words) || namedRange.test(raw)) {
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
    for (const m of words.matchAll(ISO_SPACED_RE))
      days.add(calendarDay(m[1], +m[2], m[3]))
    if (
      slug.startsWith('orleans-exhibition') ||
      slug === 'orleans-quarter-management'
    ) {
      const stamp = DOTTED_YMD_RE.exec(raw)
      if (stamp) days.add(calendarDay(stamp[1], +stamp[2], stamp[3]))
    }
    for (const m of words.matchAll(COMPACT_YMD_RE))
      days.add(calendarDay(m[1], +m[2], m[3]))
  }
  // Preserve the separators. In "10 10.16.2025" the first 10 is a
  // document number. Collapsing punctuation would make 10/10/16.
  for (const m of labeled.matchAll(numericDate))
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
  if (hostname !== 'nola.gov' || !CITY_MEETING_DIR_RE.test(pathname))
    return undefined
  // Only the city's timestamped meeting directories can corroborate a
  // six-digit agenda stamp. Neither an upload path nor the clock qualifies.
  const event = CITY_EVENT_PATH_RE.exec(pathname)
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
    if ((kind !== 'agenda' && kind !== 'minutes') || !ERATH_UPLOAD_RE.test(row.url))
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
  if (NON_MEETING_RE.test(name)) return undefined

  if (slug === 'tangipahoa-library') {
    // Numeric DD/MM or YY/MM variants would collide. The adjacent link
    // explicitly names both the month and the four-digit year here.
    const stamp = TANGI_STAMP_RE.exec(file)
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
    if (!PINEVILLE_RE.test(label)) return undefined
  } else if (city) {
    // A public notice in a New Orleans meeting folder can be named for
    // the filing day. Only the city's event loader can date that notice.
    if (!AGENDA_OR_MINUTES_RE.test(name)) return undefined
    // The Dec. 9 PAC link labels this as Nov. 11. The linked PDF is
    // headed Oct. 7. Neither the label nor the folder resolves the tie.
    if (
      slug === 'orleans-planning-advisory' &&
      row.url.endsWith('/12-9-2026-2-00-00-PM/2-Item-1-11-11-26-Minutes.pdf/')
    )
      return undefined
    // Skip an agenda item number immediately before a short date.
    context[1] = file.replace(CITY_ITEM_PREFIX_RE, '')
  } else if (
    !meetingSeries.has(slug) &&
    !(MEETING_LISTING_RE.test(listing) && MEETING_NAME_RE.test(name))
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
  if (slug === 'vermilion-erath' && ERATH_SKIP_RE.test(file)) return undefined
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

  const prepared = context.map((raw) => {
    const labeled = eventLabel(raw)
    return { raw, labeled, words: labeled.replace(SEP_WS_RE, ' ').trim() }
  })
  const days = new Set<string | undefined>()
  for (const part of prepared)
    collectDates(slug, part.raw, part.labeled, part.words, days)
  if (city) {
    const event = cityEvent(row.url)
    const stamp = CITY_AGENDA_STAMP_RE.exec(file)
    if (event && stamp && stamp[1] === compactStamp(event)) days.add(event)
    if (event && days.size && !days.has(event)) {
      // A later meeting can link prior minutes for approval. An agenda
      // must match. A different year with identical month/day is suspect.
      const [previous] = days
      if (
        !MINUTES_WORD_RE.test(name) ||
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
    const md = shortMonthDay.exec(prepared[1].words)
    for (const heading of row.meetingLabels ?? []) {
      const month = labeledMonth.exec(heading)
      if (md && month && monthNumber(month[1]) === monthNumber(md[1]))
        days.add(calendarDay(month[2], monthNumber(md[1]), md[2]))
    }
  }
  const [day] = days
  if (!day || days.size !== 1) return undefined
  if (slug === 'ebr-library' || slug === 'ouachita-workforce') {
    const stamp = MINUTES_STAMP_RE.exec(file)
    if (stamp && stamp[1] !== compactStamp(day)) return undefined
  }
  if (slug === 'calcasieu-tourism') {
    const month = CALCASIEU_MONTH_RE.exec(file)
    if (
      month &&
      (+day.slice(5, 7) !== +month[1] || day.slice(0, 4) !== month[2])
    )
      return undefined
  }
  const dayWeekday = weekdays[new Date(day).getUTCDay()]
  const dayYear = day.slice(0, 4)
  const dayMonth = +day.slice(5, 7)
  for (const { raw, words } of prepared) {
    const weekday = WEEKDAY_RE.exec(raw)
    if (weekday && dayWeekday !== weekday[1].toLowerCase()) return undefined
    for (const m of words.matchAll(monthYear)) {
      if (dayYear !== m[2] || dayMonth !== monthNumber(m[1])) return undefined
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
  if (/[\\/]/.test(file) || REPORTING_EXCLUDE_RE.test(text)) return undefined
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
      REPORTING_FULL_DATE_RE.test(words)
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
    for (const [, year] of field.matchAll(YEAR_TOKEN_RE)) years.add(+year)
    const numeric =
      NUMERIC_MONTH_YEAR_ONLY_RE.test(field) || NUMERIC_REPORT_CUE_RE.test(text)
    if (numeric) {
      for (const [, month, year] of field.matchAll(MONTH_YEAR_NUM_RE)) {
        if (+month < 1 || +month > 12) return undefined
        years.add(+year)
        periods.add(+month)
      }
      for (const [, year, month] of field.matchAll(YEAR_MONTH_NUM_RE)) {
        years.add(+year)
        periods.add(+month)
      }
      if (periods.size) continue
    }
    const span = YEAR_SPAN_RE.exec(field)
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
