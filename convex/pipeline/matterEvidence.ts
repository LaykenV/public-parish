import { commissionDecision } from './matterCommission'
import type { Infer } from 'convex/values'
import { sha256HexOfText } from '../lib/hashing'
import { NOT_STATED, parseRecord } from '../receipts/locators'
import { readMoney } from '../receipts/money'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
} from '../receipts/quotes'
import { isCalendarDate, LIMITS } from '../receipts/validation'
import type { ReceiptDraft, storedCitation } from '../validators'
import type { historyAction, historyRecordKind } from './historySchema'
import type { ModelReceipt } from './modelSchema'
import { statusEvidence } from './segments'
import { checkedVotes, supplementalBallot } from './matterVotes'
import { extractPublishedDate } from '../sources/adapters'

export type VerifiedHistoryInput = {
  generation: string
  sourceSlug: string
  jurisdictionSlug: string
  itemKey: string
  versionKey: string
  bodyKey?: string
  listingKey?: string
  url: string
  title: string
  publishedDate?: string
  meetingDate?: string
  observedAt?: number
  verifiedAt: number
  recordKind?: Infer<typeof historyRecordKind>
  receipt: ReceiptDraft | ModelReceipt
  evidenceText: string
  itemText?: string
}

type Citation = Infer<typeof storedCitation>
export type CitedSpan = {
  citation: Citation
  // Context comes from the stored reading. A quote cut from "amending
  // Ordinance No. 133" cannot turn 133 into this year's new ordinance.
  prefix: string
  suffix: string
  inItem: boolean
  folded?: string
}
type Action = Infer<typeof historyAction>
type Kind = Infer<typeof historyRecordKind>
type ParsedRecord = ReturnType<typeof parseRecord>

const spanFolded = (span: CitedSpan) =>
  span.folded ?? foldForMatch(span.citation.quote)

const ORDER_TITLE_RE = /^([A-Z]-\d{5}) Order \d+\b/i
const ORDER_HEADER_RE = /^Order No\.?\s+([A-Z]-\d{5})\s+Page (\d{1,4})\b/i
const DIGITS_ONLY_RE = /^\d+$/
const PRIOR_REF_RE =
  /\b(?:amend(?:ing|ed|ment)?|under|pursuant to|earlier|prior|reference(?:d)?|in accordance with|of|adopted|order no\.?|repeal(?:ing)?|related to|previous|citing|by|from|to|see)(?:\s+(?:the|docket|case|no\.?)){0,3}$/i
const ORDER_NUMBER_PREFIX_RE = /^order number$/i
const HEADING_PREFIX_RE =
  /^(?:(?:\d+[.)]|\||-)\s*)?(?:ex(?:hibit)?\.?\s*\d+\s*\|?\s*|docket(?: no\.?| number)?\s*|(?:motion|resolution)\s*-?\s*(?:no\.?\s*)?)?$/i
const ORDER_NO_PREFIX_RE = /^order no\.?$/i
const INTRODUCED_PREFIX_RE =
  /^(?:\d{1,3}[.)]\s+)?(?:adoption|introduction|consideration|(?:first|second|final) reading) of$/i
const SPACED_DIGIT_RE = /\d\s+\d/
const LPSC_BODY_RE = /\bLOUISIANA PUBLIC SERVICE COMMISSION\b/i
const LPSC_TITLE_RE = /^([A-Z]-\d{5}) (?:Filing|Order) \d+\b/i
const LPSC_CAPTION_RE = /\b(?:DOCKET (?:NO\.?|NUMBER)|ORDER NUMBER)\s+([A-Z]-\d{5})\b/i
const BOSSIER_ORD_RE =
  /^The following ordinance offered and adopted:\n(ORDINANCE NO\. \d+ OF \d{4})(?:\n|$)/
const OPENING_HEADING_RE =
  /^(?:\d{1,3}[.)]\s+)?(?:ex(?:hibit)?\.?\s+\d+\s+[A-Z]\s*[-‐‑‒–—−]|docket (?:no\.?|number)\s+[A-Z]\s*[-‐‑‒–—−]|summary\s+no\.?|(?:adoption|introduction|consideration|(?:first|second|final) reading) of (?:ordinance|resolution) no\.?|cal(?:endar)?\.?\s+no\.?|motion\s*-?\s*no\.?|o\s*r\s*d\s*i\s*n\s*a\s*n\s*c\s*e\s+(?:no\.?|#)|r\s*e\s*s\s*o\s*l\s*u\s*t\s*i\s*o\s*n\s+(?:no\.?|#)|(?:CO|PO|JO|CR|PR|JR)[-‐‑‒–—−]\d)/i
const EXHIBIT_NUM_RE = /\bex(?:hibit)?\.?\s*\d+/i
const EXHIBIT_CAPTURE_RE = /\bEx(?:hibit)?\.?\s*(\d+)\b/gi
const CONDITIONAL_BEFORE_RE =
  /\b(?:if|unless|whether|without|not|never|no|could|would|may|might|will|shall|should|to be|conditional on|prior|previous(?:ly)?|earlier|originally|already|last year)\b[^.;:!?]{0,55}$/i
const CONDITIONAL_AFTER_RE =
  /^\s+(?:previously|earlier|last (?:month|year)|if|unless)\b/i
const AFTER_YEAR_RE = /^\s+(?:in|on)\s+(?:[A-Za-z]+\.?\s+\d{1,2},?\s+)?(20\d{2})\b/i
const DATE_CONDITIONAL_RE =
  /\b(?:if|previously|earlier|prior|not|would|might|could|unless|proposed|requested)\b[^.;!?]{0,50}$/i
const PRINTED_DATE_RE =
  /^(?:[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d\d|20\d\d-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d\d)\b/i
const AFTER_IF_UNLESS_RE = /^\s+(?:if|unless)\b/i
const LAFAYETTE_FINAL_DATE_RE = /^\d{2}-\d{2}-20\d\d Final Adoption$/gm
const LAFAYETTE_FINAL_EXACT_RE = /^\d{2}-\d{2}-20\d\d Final Adoption$/
const LAFAYETTE_SA_RE = /^SA \d{1,3}\n(?:PARISH|CITY) /
const LAFAYETTE_FAILED_END_RE = /\nFAILED$/
const LAFAYETTE_RESULT_RE = /^(?:SA \d+|FAILED|PASSED|ADOPTED)$/gm
const LPSC_FILING_TITLE_RE = /^[A-Z]-\d{5} Filing \d+\b/i
const DRAFT_ORDER_RE = /\b(?:proposed|draft|unsigned|tentative|requested) order\b/i
const SIGNED_ORDER_RE =
  /\b(?:it is (?:hereby )?ordered|signed order|order (?:was )?(?:signed|issued))\b/gi
const ORDER_GRANTED_RE =
  /\b(?:granted|approved|authorized|certified|commission (?:accepts|approves|adopts|grants)|order(?:s|ed)? (?:a|the) (?:refund|payment))\b/gi
const ORDER_REJECTED_RE = /\b(?:denied|dismissed|rejected)\b/gi
const APPROVAL_RE =
  /\b(?:adopted|motion (?:was )?(?:passed|carried)|voted to (?:approve|adopt|accept|grant|retain|reverse|vacate|authorize|award|certify)|hereby (?:approved|authorized)|was approved|approved by|approved (?=(?:an?|the|\d)\b)|granted|awarded|signed (?:a|an|the))\b/gi
const DENIAL_RE =
  /\b(?:denied|rejected|motion (?:was )?(?:defeated|failed)|voted (?:no|against|to (?:deny|reject))|not approved)\b/gi
const OTHER_MOTION_RE =
  /\b(?:motion|voted) to (?:defer|postpone|withdraw|table|cancel|reconsider)\b/i
const NEGATED_APPROVAL_RE =
  /\b(?:not (?:approved|adopted|granted)|motion to (?:deny|reject))\b/i
const AWARD_REVIEW_RE = /\b(?:contract|award)\b/i
const AWARD_STATED_RE = /\b(?:was awarded|awarded (?:a|the) contract)\b/gi
const WITHDRAWN_REVIEW_RE = /\b(?:withdrawn|withdrew)\b/i
const WITHDRAWN_STATED_RE =
  /\b(?:was withdrawn|were withdrawn|withdrew|withdrawn from|item withdrawn|voted to withdraw)\b/gi
const CANCELLED_REVIEW_RE = /\bcancell?ed\b/i
const CANCELLED_STATED_RE =
  /\b(?:(?:is|was|has been|hereby) cancell?ed|voted to cancel)\b/gi
const DEFERRED_REVIEW_RE = /\b(?:deferred|postponed|rescheduled)\b/i
const DEFERRED_STATED_RE =
  /\b(?:deferred|postponed|rescheduled|voted to (?:defer|postpone))\b/gi
const APPEAL_STATED_RE = /\b(?:appeal (?:was )?filed|filed (?:an |a )?appeal)\b/i
const PAYMENT_REVIEW_RE = /\b(?:has paid|paid|payment issued)\b/i
const PAYMENT_STATED_RE = /\b(?:paid (?=to |\$)|payment (?:was )?issued\b)/gi
const CONTRACT_REVIEW_RE = /\b(?:executed|signed)\b/i
const CONTRACT_STATED_RE = /\b(?:executed|signed) (?:a |the )?(?:contract|agreement)\b/gi
const COMPLETED_STATED_RE =
  /\b(?:completed|finished|was delivered|is complete|work has concluded)\b/gi
const ADOPTED_ON_RE =
  /\badopted on (?:this )?the (\d{1,2}) ?(?:st|nd|rd|th) day of ([A-Za-z]+),? (20\d\d)/i
const PARTICIPATION_RE =
  /\b(?:file|submit|register|send|mail|written comments?|objections?|applications? due|reply by)\b/i
const ORDER_ISSUED_RE =
  /\b(?:this order (?:was )?(?:issued|signed|rendered)(?: on)?|by order of the commission,? baton rouge, louisiana,?)\s+/gi
const EFFECTIVE_DATE_RE =
  /\b(?:takes? effect|(?:is|becomes?|shall (?:be|become)|will (?:be|become)) effective)(?: on| as of)?\s+/gi
const REDOCKETED_RE =
  /\b(?:appeal|resubmi(?:tted|ssion)|reconsideration|amendment to|motion to amend)\b/i
const MOTION_TYPES = [
  ['intervention', /\b(?:intervention|intervene)\b/i],
  ['settlement', /\bsettlement\b/i],
  ['subpoena', /\bsubpoena\b/i],
  [
    'counsel',
    /\b(?:legal (?:counsel|services)|outside counsel|retain [A-Z][a-z]+ [A-Z][a-z]+)\b/,
  ],
] as const
const EFFECTIVE_ACTIONS = new Set(['approved', 'order', 'contract', 'award'])
const SEPARATE_ACTIONS = new Set(['award', 'contract', 'payment', 'completed'])

export async function keyFor(...parts: unknown[]): Promise<string> {
  return sha256HexOfText(JSON.stringify(parts))
}

function validateCitations(
  input: VerifiedHistoryInput,
  evidenceParsed: ParsedRecord,
  itemParsed: ParsedRecord,
): CitedSpan[] | null {
  const citations = input.receipt.citations
  if (
    citations.length < LIMITS.minCitations ||
    citations.length > LIMITS.maxCitations
  )
    return null
  const { segments } = evidenceParsed
  const primarySet =
    itemParsed === evidenceParsed
      ? null
      : new Set(itemParsed.segments.map((p) => p.locator + '\0' + p.text.trimEnd()))
  const spans: CitedSpan[] = []
  for (const c of citations) {
    const quote = foldForMatch(c.quote)
    if (!quote || quote.length > LIMITS.maxQuote) return null
    const declared = 'pageOrSection' in c ? c : null
    if (
      declared &&
      (declared.url !== input.url || declared.pageOrSection === NOT_STATED)
    )
      return null
    let found: CitedSpan | null = null
    if (declared && primarySet !== null) {
      let itemAmbiguous = false
      for (const segment of itemParsed.segments) {
        if (
          segment.locator === NOT_STATED ||
          declared.pageOrSection !== segment.locator
        )
          continue
        const hits = boundaryMatches(segment.folded, quote)
        if (!hits.length) continue
        if (hits.length > 1 || found) {
          itemAmbiguous = true
          break
        }
        const at = hits[0]
        found = {
          citation: {
            quote: c.quote,
            pageOrSection: segment.locator,
            url: input.url,
          },
          prefix: segment.folded.slice(Math.max(0, at - 100), at).trim(),
          suffix: segment.folded.slice(at + quote.length, at + quote.length + 75),
          inItem: true,
          folded: quote,
        }
      }
      if (itemAmbiguous) return null
    }
    if (!found) {
      for (const segment of segments) {
        if (
          segment.locator === NOT_STATED ||
          (declared && declared.pageOrSection !== segment.locator)
        )
          continue
        const hits = boundaryMatches(segment.folded, quote)
        if (!hits.length) continue
        // A locator plus a repeated row is still ambiguous. A reconstructed
        // legacy receipt must be checked against the new reading first.
        if (hits.length > 1 || found) return null
        const at = hits[0]
        found = {
          citation: {
            quote: c.quote,
            pageOrSection: segment.locator,
            url: input.url,
          },
          prefix: segment.folded.slice(Math.max(0, at - 100), at).trim(),
          suffix: segment.folded.slice(at + quote.length, at + quote.length + 75),
          inItem:
            primarySet === null ||
            primarySet.has(segment.locator + '\0' + segment.text.trimEnd()),
          folded: quote,
        }
      }
    }
    if (!found) return null
    spans.push(found)
  }
  return spans.some((s) => s.inItem) ? spans : null
}

export type Identifier = {
  raw: string
  scheme: string
  value: string
  primary: boolean
  citationIndex: number
}

// Read only issuer-specific, printed identifiers in cited spans. A cross
// reference is searchable for review, never a reason to update another vote.
const schemes = [
  ['docket', /\b[A-Z]\s*[-‐‑‒–—−]\s*\d(?:\s*\d){4}\b(?![-‐‑‒–—−]\w)/gi],
  [
    'calendar',
    /\bCAL(?:ENDAR)?\.?\s*(?:NO\.?|#)\s*(\d{1,3},\d{3}|\d{4,6})\b/gi,
  ],
  ['motion', /\bM[-‐‑‒–—−]\d{2}[-‐‑‒–—−]\d{2,5}\b/gi],
  [
    'ordinance',
    /\bO\s*R\s*D\s*I\s*N\s*A\s*N\s*C\s*E\s+(?:NO\.?\s*|#\s*)?(\d{1,6}(?:[-‐‑‒–—−]\d{1,6})?)(?:\s+OF\s+(\d{4}))?\b/gi,
  ],
  [
    'resolution',
    /\bR\s*E\s*S\s*O\s*L\s*U\s*T\s*I\s*O\s*N\s+(?:NO\.?\s*|#\s*)?(\d{1,6}(?:[-‐‑‒–—−]\d{1,6})?)(?:\s+OF\s+(\d{4}))?\b/gi,
  ],
  ['summary', /\bSUMMARY\s+(?:NO\.?|#)\s*(\d{3,6})\b/gi],
  ['zoning', /\bDOCKET\s+(?:NO\.?\s+)?(Z[-‐‑‒–—−]\d{4}[-‐‑‒–—−]\d{3,6})\b/gi],
  ['application', /\bAPPLICATION\s+(?:NO\.?|#)\s*(\d{4}[-‐‑‒–—−]\d{1,6})\b/gi],
  ['council', /\b(?:CO|PO|JO|CR|PR|JR)[-‐‑‒–—−]\d{3}[-‐‑‒–—−]\d{4}\b/gi],
] as const

export function normalizedIdentifier(value: string): string {
  return foldForMatch(value).replace(/[\s,]/g, '').toUpperCase()
}

// A signed order may put the number and physical page on consecutive
// lines. Require agreement with the docket listing and stored locator.
// The same number in a footnote or an application is only a reference.
function orderHeader(
  input: VerifiedHistoryInput,
  text: string,
  locator: string,
) {
  if (
    input.recordKind !== 'order' ||
    (input.bodyKey ?? input.sourceSlug) !== 'lpsc'
  )
    return undefined
  const title = ORDER_TITLE_RE.exec(input.title)
  const header = ORDER_HEADER_RE.exec(text)
  return title &&
    header &&
    title[1] === header[1] &&
    locator === 'Page ' + header[2]
    ? header[0]
    : undefined
}

function identifiers(
  input: VerifiedHistoryInput,
  spans: CitedSpan[],
  indexOffset = 0,
): Identifier[] {
  const ids: Identifier[] = []
  const isLpsc = input.sourceSlug === 'lpsc' || input.bodyKey === 'lpsc'
  const isStBernard = input.sourceSlug === 'st-bernard-parish'
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]
    const citationIndex = i + indexOffset
    for (const [scheme, pattern] of schemes) {
      if (scheme === 'docket' && !isLpsc) continue
      if ((scheme === 'summary' || scheme === 'zoning') && !isStBernard)
        continue
      for (const match of span.citation.quote.matchAll(pattern)) {
        const raw = match[0]
        let value = normalizedIdentifier(match.at(1) ?? raw)
        const shortNumber =
          (scheme === 'ordinance' ||
            scheme === 'resolution' ||
            scheme === 'summary') &&
          DIGITS_ONLY_RE.test(value)
        const year = match.at(2) ?? input.meetingDate?.slice(0, 4)
        const quotePrefix = span.citation.quote.slice(0, match.index)
        const before = foldForMatch(span.prefix + ' ' + quotePrefix)
        const prior = PRIOR_REF_RE.test(before)
        const prefix = foldForMatch(quotePrefix)
        const heading =
          (scheme === 'docket' &&
            input.recordKind === 'order' &&
            ORDER_NUMBER_PREFIX_RE.test(prefix)) ||
          HEADING_PREFIX_RE.test(prefix)
        const printedOrder =
          scheme === 'docket' &&
          ORDER_NO_PREFIX_RE.test(prefix) &&
          !!orderHeader(input, span.citation.quote, span.citation.pageOrSection)
        const introduced =
          (scheme === 'ordinance' || scheme === 'resolution') &&
          INTRODUCED_PREFIX_RE.test(before)
        const primary =
          span.inItem &&
          scheme !== 'zoning' &&
          (printedOrder || introduced || (!prior && heading)) &&
          (!shortNumber || !!year) &&
          !(scheme === 'docket' && SPACED_DIGIT_RE.test(raw))
        // A reference may predate this meeting by years. Do not give it
        // the meeting year unless the cited number itself includes it.
        if (shortNumber && year && (primary || match.at(2))) value += '/' + year
        ids.push({ raw, scheme, value, primary, citationIndex })
      }
    }
  }
  return ids
}

// Keep the worker's citation order unchanged. If the action was cited
// without its printed ID, an exact first line of the primary item or a
// matching LPSC filing caption can supply that ID. Never borrow a packet's
// header, dates or context from another item. This extra locator is
// excluded from status, tally, amount and party extraction.
function printedHeading(
  input: VerifiedHistoryInput,
  spans: CitedSpan[],
  baseIds: Identifier[],
  evidenceParsed: ParsedRecord,
  itemParsed: ParsedRecord,
) {
  if (!input.itemText) return undefined
  const primary = itemParsed.segments.filter((s) => s.folded)
  const item = primary.at(0)
  if (!item || item.locator === NOT_STATED) return undefined
  const officialCaption =
    (input.bodyKey ?? input.sourceSlug) === 'lpsc' &&
    LPSC_BODY_RE.test(item.folded.slice(0, 250)) &&
    LPSC_TITLE_RE.exec(input.title)
  const caption =
    officialCaption && LPSC_CAPTION_RE.exec(item.text.slice(0, 400))
  const useCaption =
    caption &&
    caption[1] === officialCaption[1] &&
    (input.recordKind === 'order' || !/^ORDER NUMBER/i.test(caption[0]))
  const trimmed = item.text.trimStart()
  const order = orderHeader(input, trimmed, item.locator)
  const bossierNumber =
    input.sourceSlug === 'bossier-city' && input.recordKind === 'minutes'
      ? BOSSIER_ORD_RE.exec(trimmed)?.[1]
      : undefined
  const quote =
    order ??
    bossierNumber ??
    (useCaption ? caption[0] : trimmed.split(/[\r\n]/, 1)[0].trim())
  if (
    (!order && !useCaption && !OPENING_HEADING_RE.test(quote)) ||
    quote.length > LIMITS.maxQuote ||
    spans.some((s) => s.inItem && appearsVerbatim(quote, s.citation.quote))
  )
    return undefined
  if (!order && !useCaption) {
    let openings = 0
    for (const s of primary) {
      for (const line of s.text.split(/[\r\n]/)) {
        if (OPENING_HEADING_RE.test(line.trim()) && ++openings > 1)
          return undefined
      }
    }
    if (openings !== 1) return undefined
  }
  const itemTrimmed = item.text.trimEnd()
  let matches = 0
  for (const s of evidenceParsed.segments) {
    if (s.locator === item.locator && s.text.trimEnd() === itemTrimmed) {
      if (++matches > 1) return undefined
    }
  }
  const foldedQuote = foldForMatch(quote)
  if (matches !== 1 || boundaryMatches(item.folded, foldedQuote).length !== 1)
    return undefined
  const span: CitedSpan = {
    citation: { quote, url: input.url, pageOrSection: item.locator },
    prefix: '',
    suffix: '',
    inItem: true,
    folded: foldedQuote,
  }
  const ids = identifiers(input, [span], spans.length)
  if (ids.length !== 1 || !ids[0].primary) return undefined
  const sameId = baseIds.some(
    (id) =>
      id.primary && id.scheme === ids[0].scheme && id.value === ids[0].value,
  )
  if (
    sameId &&
    (ids[0].scheme !== 'docket' ||
      spans.some((s) => s.inItem && EXHIBIT_NUM_RE.test(s.citation.quote)))
  )
    return undefined
  return { span, id: ids[0] }
}

function inferKind(input: VerifiedHistoryInput): Kind {
  if (input.recordKind && input.recordKind !== 'other') return input.recordKind
  const info = (input.title + ' ' + input.url).replace(/[_-]/g, ' ')
  if (/\bminutes\b/i.test(info)) return 'minutes'
  if (/\bagenda\b/i.test(info)) return 'agenda'
  return 'other'
}

const months = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]
const datePatternCache = new Map<string, RegExp>()

function statedDate(day: string, text: string): boolean {
  if (!isCalendarDate(day)) return false
  let re = datePatternCache.get(day)
  if (!re) {
    const [year, m, d] = day.split('-')
    const month = months[Number(m) - 1]
    const named = `(?:${month}|${month.slice(0, 3)}\\.?)`
    const mNum = Number(m)
    const dNum = Number(d)
    re = new RegExp(
      `\\b(?:${day}|0?${mNum}[/.-]0?${dNum}[/.-](?:${year}|${year.slice(2)})|${named}\\s+0?${dNum}(?:st|nd|rd|th)?,?\\s+${year}|0?${dNum}(?:st|nd|rd|th)?\\s+(?:day of\\s+)?${named},?\\s+${year})\\b`,
      'i',
    )
    if (datePatternCache.size >= 512) datePatternCache.clear()
    datePatternCache.set(day, re)
  }
  return re.test(text)
}

// A model sometimes starts the quote at "approved". Read the immediate
// context from the same stored segment to catch "if approved", "not
// approved", or an earlier vote. Never borrow a result from a heading.
function asserts(spans: CitedSpan[], pattern: RegExp, date?: string): boolean {
  const year = date?.slice(0, 4)
  for (const span of spans) {
    if (!span.inItem) continue
    const text = spanFolded(span)
    for (const match of text.matchAll(pattern)) {
      const before = foldForMatch(
        span.prefix + ' ' + text.slice(0, match.index),
      )
      const after = text.slice(match.index + match[0].length) + span.suffix
      if (CONDITIONAL_BEFORE_RE.test(before) || CONDITIONAL_AFTER_RE.test(after))
        continue
      const when = year && AFTER_YEAR_RE.exec(after)
      if (when && when[1] !== year) continue
      return true
    }
  }
  return false
}

// Relative terms such as "ten days after publication" are never turned
// into a calendar date. A public body can issue several effective dates
// in one ordinance, so keep the cited terms when no single day applies.
function explicitDates(spans: CitedSpan[], label: RegExp) {
  const dates = new Map<string, number>()
  for (const [i, span] of spans.entries()) {
    if (!span.inItem) continue
    const text = spanFolded(span)
    for (const match of text.matchAll(label)) {
      const prefix = foldForMatch(
        span.prefix + ' ' + text.slice(0, match.index),
      )
      if (DATE_CONDITIONAL_RE.test(prefix)) continue
      const rest = text.slice(match.index + match[0].length)
      const printed = PRINTED_DATE_RE.exec(rest)
      if (!printed || AFTER_IF_UNLESS_RE.test(rest.slice(printed[0].length)))
        continue
      const day = extractPublishedDate('', printed[0])
      if (day) dates.set(day, i)
    }
  }
  if (dates.size !== 1) return undefined
  const [date, citationIndex] = [...dates][0]
  return { date, citationIndex }
}

// The final Lafayette amendment table records a failed vote as a
// standalone cell. Require the complete primary row and the cited date
// from its own table. Never treat "failed" in the proposal as a decision.
function failedAmendment(
  input: VerifiedHistoryInput,
  spans: CitedSpan[],
  kind: Kind,
  evidenceParsed: ParsedRecord,
) {
  if (
    input.sourceSlug !== 'lafayette-parish' ||
    kind !== 'other' ||
    input.receipt.status !== 'denied' ||
    !input.itemText
  )
    return undefined
  const segments = evidenceParsed.segments.filter((s) => s.folded)
  const [header, body] = segments
  if (
    segments.length !== 2 ||
    header.locator !== body.locator ||
    !header.text.includes(
      'General Amendments and Separate Amendments (Final Adoption)',
    ) ||
    [...header.text.matchAll(LAFAYETTE_FINAL_DATE_RE)].length !== 1 ||
    !LAFAYETTE_SA_RE.test(body.text) ||
    !LAFAYETTE_FAILED_END_RE.test(body.text.trimEnd()) ||
    [...body.text.matchAll(LAFAYETTE_RESULT_RE)].length !== 2 ||
    !spans.some((s) => s.inItem && spanFolded(s) === body.folded)
  )
    return undefined
  const date = spans.find(
    (s) =>
      !s.inItem &&
      s.citation.pageOrSection === header.locator &&
      LAFAYETTE_FINAL_EXACT_RE.test(s.citation.quote),
  )
  if (!date) return undefined
  const [m, d, y] = date.citation.quote.slice(0, 10).split('-')
  const day = `${y}-${m}-${d}`
  return isCalendarDate(day) ? day : undefined
}

function disposition(
  input: VerifiedHistoryInput,
  kind: Kind,
  text: string,
  review: string,
  spans: CitedSpan[],
): { action: Action; hold?: string } {
  const { status } = input.receipt
  const decided =
    status === 'approved' || status === 'denied' || status === 'completed'
  const action = status === 'upcoming_vote' ? 'scheduled' : status
  if (kind === 'agenda' && decided)
    return { action, hold: 'agenda_cannot_establish_result' }
  if (
    kind === 'other' &&
    (status === 'approved' || status === 'denied') &&
    (input.bodyKey ?? input.sourceSlug) === 'lpsc' &&
    LPSC_FILING_TITLE_RE.test(input.title)
  )
    return { action, hold: 'filing_cannot_establish_vote' }
  if (kind === 'minutes') {
    const commission = commissionDecision(input, spans)
    if (commission) return commission
  }
  const states = (pattern: RegExp) => asserts(spans, pattern, input.meetingDate)
  const uncertain = { action, hold: 'result_needs_evidence' } as const
  if (status === 'approved' || status === 'denied') {
    if (kind === 'order') {
      if (
        DRAFT_ORDER_RE.test(input.title + ' ' + text) ||
        !states(SIGNED_ORDER_RE)
      )
        return uncertain
      const granted = states(ORDER_GRANTED_RE)
      const rejected = states(ORDER_REJECTED_RE)
      return granted !== rejected && granted === (status === 'approved')
        ? { action: 'order' }
        : uncertain
    }
    const approval = states(APPROVAL_RE)
    const denial = states(DENIAL_RE)
    if (
      OTHER_MOTION_RE.test(text) ||
      (status === 'denied'
        ? !denial
        : !approval || denial || NEGATED_APPROVAL_RE.test(text))
    )
      return uncertain
    if (
      status === 'approved' &&
      AWARD_REVIEW_RE.test(review) &&
      states(AWARD_STATED_RE)
    )
      return { action: 'award' }
    return { action }
  }
  if (
    status === 'ongoing' ||
    status === 'proposed' ||
    status === 'upcoming_vote'
  ) {
    // An immediate scoped list label can prove a withdrawal or deferral.
    // It cannot make a neighboring item the subject of an approval.
    const applicable = statusEvidence(
      input.evidenceText,
      input.itemText ?? input.evidenceText,
    )
    const group = (word: string) =>
      spans.some(
        (s) =>
          !s.inItem &&
          spanFolded(s).toLowerCase() ===
            'the following items were ' + word + ':' &&
          appearsVerbatim(s.citation.quote, applicable),
      )
    if (WITHDRAWN_REVIEW_RE.test(review))
      return group('withdrawn') || states(WITHDRAWN_STATED_RE)
        ? { action: 'withdrawn' }
        : uncertain
    if (CANCELLED_REVIEW_RE.test(review))
      return states(CANCELLED_STATED_RE) ? { action: 'cancelled' } : uncertain
    if (DEFERRED_REVIEW_RE.test(review))
      return group('deferred') || states(DEFERRED_STATED_RE)
        ? { action: 'deferred' }
        : uncertain
    if (/\bappeal\b/i.test(review) && APPEAL_STATED_RE.test(text))
      return { action: 'appeal' }
  }
  if (status === 'completed' || status === 'ongoing') {
    if (PAYMENT_REVIEW_RE.test(review) && states(PAYMENT_STATED_RE))
      return { action: 'payment' }
    if (CONTRACT_REVIEW_RE.test(review) && states(CONTRACT_STATED_RE))
      return { action: 'contract' }
  }
  if (status === 'completed' && !states(COMPLETED_STATED_RE)) return uncertain
  return { action }
}

function motionKind(text: string): string | undefined {
  let found: string | undefined
  for (const [kind, pattern] of MOTION_TYPES) {
    if (pattern.test(text)) {
      if (found) return undefined
      found = kind
    }
  }
  return found
}

export async function deriveEvent(input: VerifiedHistoryInput) {
  if (
    'reviewState' in input.receipt &&
    input.receipt.reviewState !== 'verified'
  ) {
    throw new Error('History requires a verified receipt.')
  }
  const evidenceParsed = parseRecord(input.evidenceText)
  const itemParsed = input.itemText
    ? parseRecord(input.itemText)
    : evidenceParsed
  const spans = validateCitations(input, evidenceParsed, itemParsed)
  const reviewed = spans ?? []
  const baseIds = identifiers(input, reviewed)
  const heading =
    spans && printedHeading(input, spans, baseIds, evidenceParsed, itemParsed)
  const sources = heading ? [...reviewed, heading.span] : reviewed
  const citations = sources.map((s) => s.citation)
  const ids = heading ? [...baseIds, heading.id] : baseIds
  const bodyKey = input.bodyKey ?? input.sourceSlug
  const kind = inferKind(input)
  const ballot =
    kind === 'minutes'
      ? supplementalBallot(
          input,
          reviewed,
          citations.length,
          evidenceParsed.segments,
          itemParsed.segments,
        )
      : undefined
  if (ballot) citations.push(ballot.span.citation)
  const budgetDay = failedAmendment(input, reviewed, kind, evidenceParsed)
  const itemSpans = reviewed.filter((s) => s.inItem)
  const text = itemSpans.map(spanFolded).join(' ')
  const allText = reviewed.map(spanFolded).join(' ')
  const { action, hold: dispositionHold } = disposition(
    input,
    kind,
    text,
    input.receipt.headline,
    ballot ? [...reviewed, ballot.span] : reviewed,
  )
  let hold = !spans
    ? 'missing_or_ambiguous_locator'
    : budgetDay
      ? undefined
      : dispositionHold
  const meetingDay = input.meetingDate ?? budgetDay
  if (budgetDay && meetingDay !== budgetDay) hold ??= 'date_needs_evidence'
  const adoptedOn = ballot && ADOPTED_ON_RE.exec(spanFolded(ballot.span))
  if (
    adoptedOn &&
    meetingDay &&
    !statedDate(
      meetingDay,
      adoptedOn[2] + ' ' + adoptedOn[1] + ', ' + adoptedOn[3],
    )
  )
    hold ??= 'date_needs_evidence'
  const next = input.receipt.nextDeadline.date ?? undefined
  if (
    (meetingDay && !isCalendarDate(meetingDay)) ||
    (next && !isCalendarDate(next))
  )
    hold = 'invalid_date'
  const notice =
    action === 'proposed' || action === 'scheduled' || action === 'deferred'
  // A due date for written comments or registration is separate from
  // the body's meeting. It cannot select an earlier set of minutes.
  const participation =
    next && PARTICIPATION_RE.test(input.receipt.nextDeadline.action ?? '')
  const announced = participation
    ? action === 'scheduled'
      ? meetingDay
      : undefined
    : (next ?? (action === 'scheduled' ? meetingDay : undefined))
  const scheduledDate =
    notice &&
    announced &&
    (statedDate(announced, allText) ||
      (announced === meetingDay && action !== 'deferred'))
      ? announced
      : undefined
  if (notice && announced && !scheduledDate) hold ??= 'date_needs_evidence'
  const issued =
    action === 'order' ? explicitDates(reviewed, ORDER_ISSUED_RE) : undefined
  const occurredDate =
    action === 'order'
      ? issued?.date
      : kind !== 'agenda' && (!notice || action === 'deferred')
        ? meetingDay
        : undefined
  const effective = EFFECTIVE_ACTIONS.has(action)
    ? explicitDates(reviewed, EFFECTIVE_DATE_RE)
    : undefined
  const dispositionStatus = input.receipt.status
  const orderDecision =
    action === 'order' &&
    (dispositionStatus === 'approved' || dispositionStatus === 'denied')
      ? dispositionStatus
      : undefined
  const vote =
    kind === 'agenda' || kind === 'order' || notice
      ? undefined
      : checkedVotes(
          input.receipt,
          itemSpans.map((s) => s.citation),
          ballot?.rollCall,
          input.itemText,
          input.itemText ? itemParsed.segments : undefined,
        )
  hold ??= vote?.hold
  const tally = vote?.tally
  const primaries = new Map<string, Identifier>()
  for (const id of ids)
    if (id.primary) primaries.set(id.scheme + ':' + id.value, id)
  if (primaries.size > 1) hold ??= 'multiple_primary_identifiers'
  const primary = primaries.size === 1 ? [...primaries.values()][0] : undefined
  const reportedAmount = input.receipt.moneyImpact.amountUsd
  const amountCitationIndex =
    reportedAmount === undefined || reportedAmount === null
      ? undefined
      : reviewed.findIndex(
          (s) =>
            s.inItem &&
            readMoney(s.citation.quote).figures.some(
              (f) =>
                !f.pair &&
                f.qualifier !== 'unknown' &&
                Number.isSafeInteger(f.cents) &&
                f.cents / 100 === reportedAmount,
            ),
        )
  const amountUsd =
    amountCitationIndex !== undefined && amountCitationIndex >= 0
      ? (reportedAmount ?? undefined)
      : undefined
  if (amountCitationIndex === -1) hold ??= 'amount_needs_evidence'
  const motion = motionKind(text)
  const exhibitText = heading
    ? text + ' ' + heading.span.citation.quote
    : text
  const exhibits = new Set<string>()
  for (const m of exhibitText.matchAll(EXHIBIT_CAPTURE_RE)) exhibits.add(m[1])
  if (primary?.scheme === 'docket' && exhibits.size > 1)
    hold ??= 'multiple_exhibits'
  const redocketed = REDOCKETED_RE.test(text)
  const date = meetingDay ?? scheduledDate
  const identity =
    primary?.scheme === 'docket'
      ? motion &&
        exhibits.size === 1 &&
        date && [primary.scheme, primary.value, date, [...exhibits][0], motion]
      : primary && [primary.scheme, primary.value]
  // A docket, agency, date, address, dollar figure or vendor alone cannot
  // establish the question. Leave uncertain records apart for a cited join.
  // Preserve an exact unchanged question across generations and a
  // renumbered agenda. Database IDs and page numbers are deliberately
  // absent. The official URL, entire item and cited motion must agree.
  const plainItem = (value: string) =>
    foldForMatch(value).replace(/^\d{1,3}[.)]\s+/, '')
  const sourceText = itemParsed.withoutMarkers
  // A single resolution can authorize multiple contracts, awards and
  // invoices. Their common authorization is a lead for owner review.
  const scope =
    !redocketed && !SEPARATE_ACTIONS.has(action) && identity && !hold
      ? identity
      : ['item', input.url, date, plainItem(sourceText), plainItem(text), hold]
  const matterKey = await keyFor('matter', bodyKey, scope)
  const eventKey = await keyFor(
    'event',
    matterKey,
    action,
    occurredDate,
    scheduledDate,
    orderDecision,
  )
  const evidenceKey = await keyFor(
    'proof',
    eventKey,
    input.versionKey,
    input.itemKey,
    input.url,
    citations,
  )
  return {
    eventKey,
    matterKey,
    evidenceKey,
    bodyKey,
    citations,
    headingCitationIndex: heading ? reviewed.length : undefined,
    rollCall: ballot?.rollCall,
    ids,
    action,
    meetingDate: meetingDay,
    scheduledDate,
    occurredDate,
    orderDecision,
    effectiveDate: effective?.date,
    effectiveCitationIndex: effective?.citationIndex,
    issuedCitationIndex: issued?.citationIndex,
    tally,
    amountUsd,
    amountCitationIndex:
      amountUsd !== undefined ? amountCitationIndex : undefined,
    recordKind: kind,
    hold,
    needsOrder:
      primary?.scheme === 'docket' &&
      action === 'approved' &&
      motion === 'settlement',
  }
}
