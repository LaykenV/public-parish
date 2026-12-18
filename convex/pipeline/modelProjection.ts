// Keep the reviewed draft and event proof intact. This read-time check only
// decides which of those reviewed words may be displayed and indexed.
// The history guard separately checks identifiers, ballots and deadlines.
import { isCalendarDay } from '../../src/lib/chicago-day'
import { parseRecord } from '../receipts/locators'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
  wordCount,
} from '../receipts/quotes'
import {
  amountMatchesText,
  checkPlainSummary,
  dollarFigures,
  LIMITS,
} from '../receipts/validation'
import type { ModelReceipt } from './modelSchema'

type Citations = ModelReceipt['citations']
type Projection = {
  receipt: ModelReceipt
  omittedBullets: number[]
  hold?: string
}

const lower = (s: string) => foldForMatch(s).toLowerCase()
const fiscalYear = /\bfy (?:20)?\d{2}\/(?:20)?\d{2}\b/g
const monthMap = new Map(
  'jan feb mar apr may jun jul aug sep oct nov dec'
    .split(' ')
    .map((m, i) => [m, i + 1]),
)
const monthName =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? /
const dateBefore = new RegExp(monthName.source + '$')
const namedDate = new RegExp(
  '(' +
    monthName.source +
    ')(\\d{1,2})(?:st|nd|rd|th)?(?:,? ((?:19|20)\\d{2}))?\\b',
  'g',
)
const SLASH_DATE_RE = /\b(\d{1,2})[/-](\d{1,2})[/-]((?:19|20)\d{2}|\d{2})\b/g
const ISO_DATE_RE = /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/g
const NON_ASCII_DIGIT_RE = /(?![0-9])\p{Nd}/u
const RATIO_SPAN_RE = /\b(?:\d{1,2}\s*(?:-|:|to)\s*\d{1,2})\b/g
const AM_PM_START_RE = /^ (?:am|pm)\b/
const VOTE_AROUND_RE =
  /\b(?:vote[sd]?|tally|approved|passed|adopted|denied|rejected|margin)\b/
const YEAR_SCALAR_RE = /^(?:19|20)\d{2},?$/
const DOC_PREFIX_RE =
  /(?:\b(?:fy|docket|resolution|ordinance|section|sec\.?|article|art\.?|cal\.?|item|square|lot|ward|district|no\.?) |\b[a-z]-|\d\.)/
const ABSENT_UNIT_RE = /^(?: members?| commissioners?) (?:were )?absent\b/
const CLOCK_SPAN_RE = /\b\d{1,2}:\d{2} (?:am|pm)\b/g
const STREET_ADDR_RE =
  /^\d{1,6} (?:[nswe]\.? )?[a-z0-9'-]+(?: [a-z0-9'-]+){0,2}\b/
const STREET_SUFFIX_RE =
  /\b(street|st\.?|road|rd\.?|avenue|ave\.?|boulevard|blvd\.?|drive|dr\.?|lane|ln\.?|parkway|pkwy\.?)\b/g
const STREET_SUFFIX_NORM: Record<string, string> = {
  st: 'street',
  rd: 'road',
  ave: 'avenue',
  blvd: 'boulevard',
  dr: 'drive',
  ln: 'lane',
  pkwy: 'parkway',
}
function normStreet(s: string) {
  return s.replace(
    STREET_SUFFIX_RE,
    (m) => STREET_SUFFIX_NORM[m.replace(/\.$/, '')] ?? m.replace(/\.$/, ''),
  )
}
const LA_PREFIX_RE = /\bla $/
const ZIP5_RE = /^\d{5}$/
const TITLED_WORDS_RE =
  /\b(?:mayor|commissioners?|president|chair|judge|sheriff|council ?members?)\b/i
const TITLED_BEFORE_RE =
  /\b(?:(?:mr|ms|mrs|dr)\.|mayor|commissioners?|chair|judge|sheriff|council ?members?) $/i
const ACTOR_BEFORE_RE = /\b(?:(?:moved|seconded|proposed|motion|requested) by|awarded to) $/i
const ACTOR_AFTER_RE =
  /^\s+(?:voted|voting|moved|seconded|spoke|said|testified|objected|requested|proposed|asked|abstained|opposed|supported|was absent|was awarded|received|won)\b/i
const VOTE_ROLE_RE = /\b(?:commissioner|chairman|nays|yeas|ayes)\b/
const ROOM_QUOTED_RE = /\broom "([a-z0-9]+)"/g
const FY_AMENDMENTS_RE =
  /^fy (?:20)?\d{2}\/(?:20)?\d{2} general amendments and separate amendments \(final adoption\)$/
const FINAL_ADOPT_RE = /^\d{2}-\d{2}-20\d{2} final adoption$/
const PAGE_ONE_RE = /^(?:Page|Section) 1$/
const ROSTER_LINE_RE =
  /^present were (?:chairman|chairwoman|commissioner)\b.+\bcommissioner\b.+\b(?:was|were) absent\.?$/
const SCHEDULE_MEETING_RE = /\b(?:meeting|commission|agenda|hearing)\b/i
const CLOCK_TIME_RE = /\b\d{1,2}:\d{2}\b/
const LPSC_HEADER_RE = /\blouisiana public service commission\b/i
const LPSC_SESSION_RE = /\bbusiness and executive session\b/i

function printedDays(text: string) {
  const days = new Set<string>()
  for (const m of lower(text).matchAll(namedDate)) {
    if (!m[3]) continue
    const month = monthMap.get(m[1].slice(0, 3)) ?? 0
    days.add(
      m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0'),
    )
  }
  for (const m of text.matchAll(SLASH_DATE_RE)) {
    const year =
      m[3].length === 2 ? (Number(m[3]) <= 49 ? '20' : '19') + m[3] : m[3]
    days.add(year + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
  }
  for (const m of text.matchAll(ISO_DATE_RE)) days.add(m[0])
  return [...days].filter(isCalendarDay)
}
function datesSupported(text: string, days: Set<string>, suffixes: Set<string>) {
  for (const m of lower(text).matchAll(namedDate)) {
    const month = monthMap.get(m[1].slice(0, 3)) ?? 0
    const suffix =
      '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (m[3] ? !days.has(m[3] + suffix) : !suffixes.has(suffix)) return false
  }
  return true
}
const units =
  /^(?:\s+|-)\b((?:(?:local|area|parish|city|school|new|eligible|additional|other|nearby|affected|more) +)?(?:people|persons?|taxpayers?|users?|residents?|attendees?|speakers?|voters?|representatives?|employees?|workers?|teachers?|students?|children|families|households?|homeowners?|landowners?|customers?|participants?|witnesses?|jobs?|houses?|homes?|apartments?|units?|acres?|lots?|miles?|feet|days?|weeks?|months?|years?|hours?|minutes?|vehicles?|businesses?|projects?|grants?|contracts?|permits?|seats?|members?|commissioners?))\b/i
const countWord =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?)(?: (?:hundred|thousand|million))?\b/g
const scalar =
  /(?<![\p{L}\p{N}$])(?:[+-]?\d[\d,]*(?:\.\d+)?|\.\d+)(?:\s*(?:%|percent\b))?(?![\p{L}\p{N}])/giu
function measure(raw: string, unit?: string) {
  const value = raw.replaceAll(',', '').replace(/\s*(?:percent|%)$/i, '%')
  const normalized = value
    .replace(/(\.\d*?)0+(?=%?$)/, '$1')
    .replace(/\.(?=%?$)/, '')
  return normalized + (unit ? ' ' + unit.replace(/^acres$/, 'acre') : '')
}
function quantities(body: string) {
  const text = lower(body)
  const found = new Set<string>()
  for (const m of text.matchAll(scalar)) {
    const after = text.slice(m.index + m[0].length)
    const before = text.slice(0, m.index)
    const unit = units.exec(after)?.[1]
    if (unit && !dateBefore.test(before)) found.add(measure(m[0], unit))
    found.add(measure(m[0]))
  }
  return found
}

// Dates, clock times, document numbers, and vote tallies have their own
// structured guards in history. Do not count a year, docket suffix or
// vote as proof of a number of residents.
function quantitiesSupported(
  text: string,
  quotes: string[],
  quotesJoined: string,
  figures: Set<string>,
  venue: string[],
  fiscal: Set<string>,
  primaryJoined = '',
) {
  const folded = lower(text)
  if (NON_ASCII_DIGIT_RE.test(folded)) return false
  for (const year of folded.matchAll(fiscalYear)) {
    if (
      !fiscal.has(year[0]) &&
      !quotes.some((q) => appearsVerbatim(year[0], q))
    )
      return false
  }
  const money = dollarFigures(folded)
  if (money.length && checkPlainSummary(text, quotesJoined).length) return false
  const ordinary = folded
    .replace(fiscalYear, (y) => ' '.repeat(y.length))
    .replace(RATIO_SPAN_RE, (s, at) => {
      const after = folded.slice(at + s.length)
      if (units.test(after) || AM_PM_START_RE.test(after)) return s
      const around = folded.slice(Math.max(0, at - 60), at + s.length + 25)
      return VOTE_AROUND_RE.test(around) ? ' '.repeat(s.length) : s
    })
  let clocks: RegExpExecArray[] | undefined
  for (const match of ordinary.matchAll(scalar)) {
    const at = match.index
    if (money.some((m) => at >= m.start && at < m.end)) continue
    const before = ordinary.slice(0, at)
    const after = ordinary.slice(at + match[0].length)
    const unit = units.exec(after)?.[1]
    if (
      !unit &&
      (dateBefore.test(before) ||
        YEAR_SCALAR_RE.test(match[0]) ||
        DOC_PREFIX_RE.test(before))
    )
      continue
    if (unit && ABSENT_UNIT_RE.test(after)) continue
    if (figures.has(measure(match[0], unit))) continue
    // Match a complete time, street number with street name, or state
    // and ZIP. A clock, suite or street number cannot prove a count.
    if (!unit && primaryJoined) {
      const street = STREET_ADDR_RE.exec(ordinary.slice(at))?.[0]
      if (
        street &&
        (appearsVerbatim(street, primaryJoined) ||
          appearsVerbatim(normStreet(street), normStreet(primaryJoined)))
      )
        continue
    }
    if (!unit && venue.length) {
      clocks ??= [...ordinary.matchAll(CLOCK_SPAN_RE)]
      const clock = clocks.find(
        (t) => t.index <= at && at < t.index + t[0].length,
      )?.[0]
      const street =
        (before.endsWith(', ') || before.endsWith(' at ')) &&
        STREET_ADDR_RE.exec(ordinary.slice(at))?.[0]
      const zip =
        LA_PREFIX_RE.test(before) &&
        ZIP5_RE.test(match[0]) &&
        'la ' + match[0]
      const piece = clock || street || zip
      if (
        piece &&
        venue.some(
          (q) =>
            appearsVerbatim(piece, q) ||
            (street && appearsVerbatim(normStreet(street), normStreet(q))),
        )
      )
        continue
    }
    return false
  }
  for (const match of ordinary.matchAll(countWord)) {
    const after = ordinary.slice(match.index + match[0].length)
    const unit = units.exec(after)?.[1]
    if (!unit || ABSENT_UNIT_RE.test(after)) continue
    const quantity = match[0] + ' ' + unit
    if (!quotes.some((q) => appearsVerbatim(quantity, q))) return false
  }
  return true
}

// Require the whole name in one cited passage. A surname in a vote plus
// an unrelated first name elsewhere cannot prove a full name. A civic
// title alone says nothing about which individual held that office.
const office =
  /^(?:the|a|an|who|when|how|where|why|on|in|at|by|to|for|with|under|and|of|from|this|that|after|before|starting|effective|new|city|parish|metro|state|local|full|joint|regular|special|executive|finance|budget|planning|zoning|utilities|works|commission|commissioners?|committee|subcommittee|panel|authority|agency|department|office|division|council|councilmembers?|members?|service|public|police|jury|school|board|government|consolidated|councilman|councilwoman|chairman|chairwoman|chair|mayor|president|director|superintendent|judge|sheriff|captain|chief|senator|representative|attorney|mr|mrs|ms|dr|no|resolution|ordinance|motion|district|agenda|docket|january|february|march|april|may|june|july|august|september|october|november|december)$/i
const proper = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}'-]*(?:\s+\p{Lu}[\p{L}'-]*)*/gu
function namesSupported(
  text: string,
  quotes: string[],
  jurisdiction: string,
  rosters: string[],
  venue: string[],
  primaryJoined = '',
  headerNonRoster = '',
) {
  const place = new Set(jurisdiction.replace(/-parish$/, '').split('-'))
  const body = foldForMatch(text).replace(/'s\b/g, ' , ')
  for (const m of body.matchAll(proper)) {
    const words = m[0].split(' ')
    const before = body.slice(0, m.index)
    const after = body.slice(m.index + m[0].length)
    const titled =
      TITLED_WORDS_RE.test(words.slice(0, -1).join(' ')) ||
      TITLED_BEFORE_RE.test(before)
    const actor = ACTOR_BEFORE_RE.test(before) || ACTOR_AFTER_RE.test(after)
    const name = words.filter(
      (w) => !office.test(w) && !place.has(w.toLowerCase()) && w !== 'Louisiana',
    )
    if (!name.length || (name.length === 1 && !titled && !actor)) continue
    const phrase = lower(name.join(' '))
    if (quotes.some((q) => appearsVerbatim(phrase, q))) continue
    if (
      primaryJoined &&
      (appearsVerbatim(phrase, primaryJoined) ||
        appearsVerbatim(normStreet(phrase), normStreet(primaryJoined)))
    )
      continue
    const surname = lower(name[name.length - 1])
    if (
      name.length > 1 &&
      rosters.some(
        (r) =>
          appearsVerbatim(phrase, r) &&
          boundaryMatches(r, surname).length === 1,
      ) &&
      quotes.some((q) => VOTE_ROLE_RE.test(q) && appearsVerbatim(surname, q))
    )
      continue
    if (
      !actor &&
      !titled &&
      headerNonRoster &&
      appearsVerbatim(phrase, headerNonRoster)
    )
      continue
    if (
      !actor &&
      !titled &&
      venue.some((v) =>
        appearsVerbatim(phrase, v.replace(ROOM_QUOTED_RE, 'room $1')),
      )
    )
      continue
    return false
  }
  return true
}

export function reviewedProjection(
  receipt: ModelReceipt,
  citations: Citations,
  primary: string,
  evidence: string = primary,
): Projection {
  const url = receipt.citations[0]?.url
  const segments = parseRecord(primary).segments
  const full = evidence === primary ? segments : parseRecord(evidence).segments
  const primarySet = new Set(
    segments.map((s) => s.locator + '\0' + s.text.trimEnd()),
  )
  const primaryLocators = new Set(segments.map((s) => s.locator))
  const quotes: string[] = []
  const own = new Set<string>()
  const fiscal = new Set<string>()
  const rosters: string[] = []
  const schedule: string[] = []
  // The item carries its own dates. A single date in the captured
  // opening header can identify the meeting. Ignore unrelated pages.
  const opening = full.find((s) => s.folded)
  const headingDays =
    opening?.locator === 'Page 1' ? printedDays(opening.text) : []
  const days = new Set(segments.flatMap((s) => printedDays(s.text)))
  if (headingDays.length === 1) days.add(headingDays[0])
  for (const { quote, pageOrSection, url: source } of citations) {
    if (
      !url ||
      source !== url ||
      quote.trim().length < LIMITS.minQuote ||
      quote.length > LIMITS.maxQuote
    )
      continue
    const hit = full.filter(
      (s) => s.locator === pageOrSection && appearsVerbatim(quote, s.text),
    )
    if (hit.length !== 1) continue
    const matchesOnPage = boundaryMatches(hit[0].folded, foldForMatch(quote)).length
    if (matchesOnPage < 1) continue
    const normalized = lower(quote)
    if (ROSTER_LINE_RE.test(normalized) && matchesOnPage !== 1) continue
    if (primarySet.has(pageOrSection + '\0' + hit[0].text.trimEnd())) {
      own.add(JSON.stringify([pageOrSection, quote]))
      quotes.push(normalized)
      continue
    }
    if (primaryLocators.has(pageOrSection)) {
      if (FY_AMENDMENTS_RE.test(normalized)) {
        const label = normalized.match(fiscalYear)?.[0]
        if (label) fiscal.add(label)
      }
      if (FINAL_ADOPT_RE.test(normalized))
        for (const day of printedDays(normalized)) days.add(day)
    }
    if (!PAGE_ONE_RE.test(pageOrSection)) continue
    if (ROSTER_LINE_RE.test(normalized)) rosters.push(normalized)
    // Only an independently cited schedule on the opening page can
    // supply a meeting time and address. Never import quantities or votes.
    if (
      receipt.citations.some(
        (c) =>
          c.quote === quote &&
          c.pageOrSection === pageOrSection &&
          c.url === source,
      ) &&
      (CLOCK_TIME_RE.test(hit[0].text) ||
        SCHEDULE_MEETING_RE.test(hit[0].text) ||
        STREET_ADDR_RE.test(normalized))
    ) {
      schedule.push(normalized)
      for (const day of printedDays(normalized)) days.add(day)
      if (
        LPSC_HEADER_RE.test(hit[0].text) &&
        LPSC_SESSION_RE.test(hit[0].text)
      )
        schedule.push('lpsc business and executive session')
    }
  }
  const daySuffixes = new Set<string>()
  for (const d of days) daySuffixes.add(d.slice(4))
  const quotesJoined = quotes.join('\n')
  const primaryJoined = segments.map((s) => lower(s.text)).join('\n')
  const headerNonRoster =
    opening?.locator === 'Page 1'
      ? opening.text
          .split('\n')
          .map((line) => lower(line))
          .filter((line) => line && !ROSTER_LINE_RE.test(line))
          .join('\n')
      : ''
  const figures = new Set<string>()
  for (const q of quotes) for (const f of quantities(q)) figures.add(f)
  const supported = (text: string) => {
    const time = CLOCK_TIME_RE.exec(text)?.[0]
    const venue = time && schedule.some((q) => q.includes(time)) ? schedule : []
    return (
      !!text.trim() &&
      datesSupported(text, days, daySuffixes) &&
      quantitiesSupported(
        text,
        quotes,
        quotesJoined,
        figures,
        venue,
        fiscal,
        primaryJoined,
      ) &&
      namesSupported(
        text,
        quotes,
        receipt.jurisdictionSlug,
        rosters,
        venue,
        primaryJoined,
        headerNonRoster,
      )
    )
  }
  const omittedBullets: number[] = []
  const tldrBullets = receipt.tldrBullets.filter((text, index) => {
    if (supported(text)) return true
    omittedBullets.push(index)
    return false
  })
  const {
    headline,
    plainEnglishSummary,
    whoIsAffected,
    moneyImpact,
    nextDeadline,
  } = receipt
  function firstHold() {
    if (!quotes.length) return 'missing_primary_evidence'
    if (!supported(headline)) return 'unsupported_headline'
    if (plainEnglishSummary && !supported(plainEnglishSummary))
      return 'unsupported_summary'
    if (moneyImpact.summary.trim() && !supported(moneyImpact.summary))
      return 'unsupported_money'
    if (
      moneyImpact.amountUsd !== undefined &&
      !amountMatchesText(moneyImpact.amountUsd, quotesJoined)
    )
      return 'unsupported_money'
    for (const item of moneyImpact.items ?? []) {
      const i = item.citationIndex
      if (!Number.isInteger(i) || i < 0 || i >= receipt.citations.length)
        return 'unsupported_money'
      const c = receipt.citations[i]
      if (c.url !== url || !own.has(JSON.stringify([c.pageOrSection, c.quote])))
        return 'unsupported_money'
      const detail = item.label + ' ' + item.amount
      const cited = [lower(c.quote)]
      if (
        !item.amount.trim() ||
        !quantitiesSupported(
          detail,
          cited,
          cited[0],
          quantities(c.quote),
          [],
          new Set<string>(),
        ) ||
        !namesSupported(detail, cited, receipt.jurisdictionSlug, [], [])
      )
        return 'unsupported_money'
    }
    if (whoIsAffected && !supported(whoIsAffected))
      return 'unsupported_affected'
    if (nextDeadline.action && !supported(nextDeadline.action))
      return 'unsupported_deadline'
    if (
      ![plainEnglishSummary, ...tldrBullets].some((t) => t && wordCount(t) >= 3)
    )
      return 'no_supported_detail'
  }
  const hold = firstHold()
  const searchText = hold
    ? ''
    : [
        headline,
        plainEnglishSummary,
        ...tldrBullets,
        moneyImpact.summary,
        ...(moneyImpact.items ?? []).map((i) => i.amount + ' ' + i.label),
        whoIsAffected,
      ]
        .filter(Boolean)
        .join('\n')
  return {
    receipt: { ...receipt, tldrBullets, searchText },
    omittedBullets,
    ...(hold ? { hold } : {}),
  }
}
