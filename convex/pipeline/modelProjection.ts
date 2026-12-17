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
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const monthName =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? /
const dateBefore = new RegExp(monthName.source + '$')
const namedDate = new RegExp(
  '(' +
    monthName.source +
    ')(\\d{1,2})(?:st|nd|rd|th)?(?:,? ((?:19|20)\\d{2}))?\\b',
  'g',
)
function printedDays(text: string) {
  const days = new Set<string>()
  for (const m of lower(text).matchAll(namedDate)) {
    if (!m[3]) continue
    const month = months.indexOf(m[1].slice(0, 3)) + 1
    days.add(
      m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0'),
    )
  }
  for (const m of text.matchAll(
    /\b(\d{1,2})[/-](\d{1,2})[/-]((?:19|20)\d{2})\b/g,
  ))
    days.add(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
  for (const m of text.matchAll(/\b(?:19|20)\d{2}-\d{2}-\d{2}\b/g))
    days.add(m[0])
  return [...days].filter(isCalendarDay)
}
function datesSupported(text: string, days: Set<string>) {
  for (const m of lower(text).matchAll(namedDate)) {
    const month = months.indexOf(m[1].slice(0, 3)) + 1
    const suffix =
      '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (
      ![...days].some((d) => (m[3] ? d === m[3] + suffix : d.endsWith(suffix)))
    )
      return false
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
  figures: Set<string>,
  venue: string[],
  fiscal: Set<string>,
) {
  const folded = lower(text)
  if (Array.from(folded).some((c) => /\p{Nd}/u.test(c) && !/\d/.test(c)))
    return false
  for (const year of folded.matchAll(fiscalYear)) {
    if (
      !fiscal.has(year[0]) &&
      !quotes.some((q) => appearsVerbatim(year[0], q))
    )
      return false
  }
  const money = dollarFigures(folded)
  if (money.length && checkPlainSummary(text, quotes.join('\n')).length)
    return false
  const ordinary = folded
    .replace(fiscalYear, (y) => ' '.repeat(y.length))
    .replace(/\b(?:\d{1,2}\s*(?:-|:|to)\s*\d{1,2})\b/g, (s, at) => {
      const around = folded.slice(Math.max(0, at - 60), at + s.length + 25)
      if (
        units.test(folded.slice(at + s.length)) ||
        /^ (?:am|pm)\b/.test(folded.slice(at + s.length))
      )
        return s
      return /\b(?:vote[sd]?|tally|approved|passed|adopted|denied|rejected|margin)\b/.test(
        around,
      )
        ? ' '.repeat(s.length)
        : s
    })
  for (const match of ordinary.matchAll(scalar)) {
    const at = match.index
    if (money.some((m) => at >= m.start && at < m.end)) continue
    const before = ordinary.slice(0, at)
    const after = ordinary.slice(at + match[0].length)
    const unit = units.exec(after)?.[1]
    if (
      !unit &&
      (dateBefore.test(before) ||
        /^(?:19|20)\d{2},?$/.test(match[0]) ||
        /(?:\b(?:fy|docket|resolution|ordinance|no\.?) |\b[a-z]-)$/.test(
          before,
        ))
    )
      continue
    if (unit && /^(?: members?| commissioners?) (?:were )?absent\b/.test(after))
      continue
    if (figures.has(measure(match[0], unit))) continue
    // Match a complete time, street number with street name, or state
    // and ZIP. A clock, suite or street number cannot prove a count.
    if (!unit && venue.length) {
      const clock = [...ordinary.matchAll(/\b\d{1,2}:\d{2} (?:am|pm)\b/g)].find(
        (t) => t.index <= at && at < t.index + t[0].length,
      )?.[0]
      const street =
        (before.endsWith(', ') || before.endsWith(' at ')) &&
        ordinary.slice(at).match(/^\d{1,6} [a-z'-]+ [a-z'-]+\b/)?.[0]
      const zip =
        /\bla $/.test(before) && /^\d{5}$/.test(match[0]) && 'la ' + match[0]
      const piece = clock || street || zip
      if (piece && venue.some((q) => appearsVerbatim(piece, q))) continue
    }
    return false
  }
  for (const match of ordinary.matchAll(countWord)) {
    const after = ordinary.slice(match.index + match[0].length)
    const unit = units.exec(after)?.[1]
    if (
      !unit ||
      /^(?: members?| commissioners?) (?:were )?absent\b/.test(after)
    )
      continue
    const quantity = match[0] + ' ' + unit
    if (!quotes.some((q) => appearsVerbatim(quantity, q))) return false
  }
  return true
}

// Require the whole name in one cited passage. A surname in a vote plus
// an unrelated first name elsewhere cannot prove a full name. A civic
// title alone says nothing about which individual held that office.
const office =
  /^(?:the|a|an|who|when|how|where|why|on|in|at|by|to|for|with|under|and|of|from|this|that|after|before|starting|effective|new|city|parish|commission|commissioners?|council|councilmembers?|members?|service|public|police|jury|school|board|government|consolidated|councilman|councilwoman|chairman|chairwoman|chair|mayor|president|director|superintendent|judge|sheriff|captain|chief|senator|representative|attorney|mr|mrs|ms|dr|no|resolution|ordinance|motion|district|agenda|docket|january|february|march|april|may|june|july|august|september|october|november|december)$/i
const proper = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}'-]*(?:\s+\p{Lu}[\p{L}'-]*)*/gu
function namesSupported(
  text: string,
  quotes: string[],
  jurisdiction: string,
  rosters: string[],
  venue: string[],
) {
  const place = jurisdiction.replace(/-parish$/, '').split('-')
  const body = foldForMatch(text).replace(/'s\b/g, '')
  for (const m of body.matchAll(proper)) {
    const words = m[0].split(' ')
    const before = body.slice(0, m.index)
    const after = body.slice(m.index + m[0].length)
    const titled =
      /\b(?:mayor|commissioners?|president|chair|judge|sheriff|council ?members?)\b/i.test(
        words.slice(0, -1).join(' '),
      ) ||
      /\b(?:(?:mr|ms|mrs|dr)\.|mayor|commissioners?|chair|judge|sheriff|council ?members?) $/i.test(
        before,
      )
    const actor =
      /\b(?:(?:moved|seconded|proposed|motion|requested) by|awarded to) $/i.test(
        before,
      ) ||
      /^\s+(?:voted|voting|moved|seconded|spoke|said|testified|objected|requested|proposed|asked|abstained|opposed|supported|was absent|was awarded|received|won)\b/i.test(
        after,
      )
    const name = words.filter(
      (w) =>
        !office.test(w) &&
        !place.includes(w.toLowerCase()) &&
        w !== 'Louisiana',
    )
    if (!name.length || (name.length === 1 && !titled && !actor)) continue
    const phrase = lower(name.join(' '))
    if (quotes.some((q) => appearsVerbatim(phrase, q))) continue
    const surname = lower(name[name.length - 1])
    if (
      name.length > 1 &&
      rosters.some(
        (r) =>
          appearsVerbatim(phrase, r) &&
          boundaryMatches(r, surname).length === 1,
      ) &&
      quotes.some(
        (q) =>
          /\b(?:commissioner|chairman|nays|yeas|ayes)\b/.test(q) &&
          appearsVerbatim(surname, q),
      )
    )
      continue
    if (
      !actor &&
      !titled &&
      venue.some((v) =>
        appearsVerbatim(phrase, v.replace(/\broom "([a-z0-9]+)"/g, 'room $1')),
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
  const full = parseRecord(evidence).segments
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
    if (
      hit.length !== 1 ||
      boundaryMatches(hit[0].folded, foldForMatch(quote)).length !== 1
    )
      continue
    const normalized = lower(quote)
    if (
      segments.some(
        (s) =>
          s.locator === pageOrSection &&
          s.text.trimEnd() === hit[0].text.trimEnd(),
      )
    ) {
      own.add(JSON.stringify([pageOrSection, quote]))
      quotes.push(normalized)
      continue
    }
    if (
      segments.some((s) => s.locator === pageOrSection) &&
      /^fy (?:20)?\d{2}\/(?:20)?\d{2} general amendments and separate amendments \(final adoption\)$/.test(
        normalized,
      )
    ) {
      const label = normalized.match(fiscalYear)?.[0]
      if (label) fiscal.add(label)
    }
    if (
      segments.some((s) => s.locator === pageOrSection) &&
      /^\d{2}-\d{2}-20\d{2} final adoption$/.test(normalized)
    )
      for (const day of printedDays(normalized)) days.add(day)
    if (!/^(?:Page|Section) 1$/.test(pageOrSection)) continue
    if (
      /^present were (?:chairman|chairwoman|commissioner)\b.+\bcommissioner\b.+\b(?:was|were) absent\.?$/.test(
        normalized,
      )
    )
      rosters.push(normalized)
    // Only an independently cited schedule on the opening page can
    // supply a meeting time and address. Never import quantities or votes.
    if (
      /\b(?:meeting|commission|agenda|hearing)\b/i.test(hit[0].text) &&
      /\b\d{1,2}:\d{2}\b/.test(hit[0].text) &&
      receipt.citations.some(
        (c) =>
          c.quote === quote &&
          c.pageOrSection === pageOrSection &&
          c.url === source,
      )
    ) {
      schedule.push(normalized)
      for (const day of printedDays(normalized)) days.add(day)
      if (
        /\blouisiana public service commission\b/i.test(hit[0].text) &&
        /\bbusiness and executive session\b/i.test(hit[0].text)
      )
        schedule.push('lpsc business and executive session')
    }
  }
  const figures = new Set(quotes.flatMap((q) => Array.from(quantities(q))))
  const supported = (text: string) => {
    const time = /\b\d{1,2}:\d{2}\b/.exec(text)?.[0]
    const venue = time && schedule.some((q) => q.includes(time)) ? schedule : []
    return (
      !!text.trim() &&
      datesSupported(text, days) &&
      quantitiesSupported(text, quotes, figures, venue, fiscal) &&
      namesSupported(text, quotes, receipt.jurisdictionSlug, rosters, venue)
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
      !amountMatchesText(moneyImpact.amountUsd, quotes.join('\n'))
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
