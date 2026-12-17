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
}
type Action = Infer<typeof historyAction>
type Kind = Infer<typeof historyRecordKind>

export async function keyFor(...parts: unknown[]): Promise<string> {
  return sha256HexOfText(JSON.stringify(parts))
}

function validateCitations(input: VerifiedHistoryInput): CitedSpan[] | null {
  const citations = input.receipt.citations
  if (
    citations.length < LIMITS.minCitations ||
    citations.length > LIMITS.maxCitations
  )
    return null
  const { segments } = parseRecord(input.evidenceText)
  const primary = input.itemText
    ? parseRecord(input.itemText).segments
    : segments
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
    const matches = segments.flatMap((segment) => {
      if (
        segment.locator === NOT_STATED ||
        (declared && declared.pageOrSection !== segment.locator)
      )
        return []
      return boundaryMatches(segment.folded, quote).map((at) => ({
        citation: {
          quote: c.quote,
          pageOrSection: segment.locator,
          url: input.url,
        },
        prefix: segment.folded.slice(Math.max(0, at - 100), at).trim(),
        suffix: segment.folded.slice(at + quote.length, at + quote.length + 75),
        inItem: primary.some(
          (p) =>
            p.locator === segment.locator &&
            p.text.trimEnd() === segment.text.trimEnd(),
        ),
      }))
    })
    // A locator plus a repeated row is still ambiguous. A reconstructed
    // legacy receipt must be checked against the new reading first.
    if (matches.length !== 1) return null
    spans.push(matches[0])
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
  const title = /^([A-Z]-\d{5}) Order \d+\b/i.exec(input.title)
  const header = /^Order No\.?\s+([A-Z]-\d{5})\s+Page (\d{1,4})\b/i.exec(text)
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
): Identifier[] {
  const ids: Identifier[] = []
  for (const [citationIndex, span] of spans.entries()) {
    for (const [scheme, pattern] of schemes) {
      if (
        scheme === 'docket' &&
        input.sourceSlug !== 'lpsc' &&
        input.bodyKey !== 'lpsc'
      )
        continue
      if (
        (scheme === 'summary' || scheme === 'zoning') &&
        input.sourceSlug !== 'st-bernard-parish'
      )
        continue
      for (const match of span.citation.quote.matchAll(pattern)) {
        const raw = match[0]
        let value = normalizedIdentifier(match.at(1) ?? raw)
        const shortNumber =
          (scheme === 'ordinance' ||
            scheme === 'resolution' ||
            scheme === 'summary') &&
          /^\d+$/.test(value)
        const year = match.at(2) ?? input.meetingDate?.slice(0, 4)
        const before = foldForMatch(
          span.prefix + ' ' + span.citation.quote.slice(0, match.index),
        )
        const prior =
          /\b(?:amend(?:ing|ed|ment)?|under|pursuant to|earlier|prior|reference(?:d)?|in accordance with|of|adopted|order no\.?|repeal(?:ing)?|related to|previous|citing|by|from|to|see)(?:\s+(?:the|docket|case|no\.?)){0,3}$/i.test(
            before,
          )
        const prefix = foldForMatch(span.citation.quote.slice(0, match.index))
        const heading =
          (scheme === 'docket' &&
            input.recordKind === 'order' &&
            /^order number$/i.test(prefix)) ||
          /^(?:(?:\d+[.)]|\||-)\s*)?(?:ex(?:hibit)?\.?\s*\d+\s*\|?\s*|docket(?: no\.?| number)?\s*|(?:motion|resolution)\s*-?\s*(?:no\.?\s*)?)?$/i.test(
            prefix,
          )
        const printedOrder =
          scheme === 'docket' &&
          /^order no\.?$/i.test(prefix) &&
          !!orderHeader(input, span.citation.quote, span.citation.pageOrSection)
        const introduced =
          (scheme === 'ordinance' || scheme === 'resolution') &&
          /^(?:\d{1,3}[.)]\s+)?(?:adoption|introduction|consideration|(?:first|second|final) reading) of$/i.test(
            before,
          )
        const primary =
          span.inItem &&
          scheme !== 'zoning' &&
          (printedOrder || introduced || (!prior && heading)) &&
          (!shortNumber || !!year) &&
          !(scheme === 'docket' && /\d\s+\d/.test(raw))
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
function printedHeading(input: VerifiedHistoryInput, spans: CitedSpan[]) {
  if (!input.itemText) return undefined
  const primary = parseRecord(input.itemText).segments.filter((s) => s.folded)
  const item = primary.at(0)
  if (!item || item.locator === NOT_STATED) return undefined
  const officialCaption =
    (input.bodyKey ?? input.sourceSlug) === 'lpsc' &&
    /\bLOUISIANA PUBLIC SERVICE COMMISSION\b/i.test(
      item.folded.slice(0, 250),
    ) &&
    /^([A-Z]-\d{5}) (?:Filing|Order) \d+\b/i.exec(input.title)
  const caption =
    officialCaption &&
    /\b(?:DOCKET (?:NO\.?|NUMBER)|ORDER NUMBER)\s+([A-Z]-\d{5})\b/i.exec(
      item.text.slice(0, 400),
    )
  const useCaption =
    caption &&
    caption[1] === officialCaption[1] &&
    (input.recordKind === 'order' || !/^ORDER NUMBER/i.test(caption[0]))
  const order = orderHeader(input, item.text.trimStart(), item.locator)
  const bossierNumber =
    input.sourceSlug === 'bossier-city' && input.recordKind === 'minutes'
      ? /^The following ordinance offered and adopted:\n(ORDINANCE NO\. \d+ OF \d{4})(?:\n|$)/.exec(
          item.text.trimStart(),
        )?.[1]
      : undefined
  const quote =
    order ??
    bossierNumber ??
    (useCaption
      ? caption[0]
      : item.text
          .trimStart()
          .split(/[\r\n]/, 1)[0]
          .trim())
  const opening =
    /^(?:\d{1,3}[.)]\s+)?(?:ex(?:hibit)?\.?\s+\d+\s+[A-Z]\s*[-‐‑‒–—−]|docket (?:no\.?|number)\s+[A-Z]\s*[-‐‑‒–—−]|summary\s+no\.?|(?:adoption|introduction|consideration|(?:first|second|final) reading) of (?:ordinance|resolution) no\.?|cal(?:endar)?\.?\s+no\.?|motion\s*-?\s*no\.?|o\s*r\s*d\s*i\s*n\s*a\s*n\s*c\s*e\s+(?:no\.?|#)|r\s*e\s*s\s*o\s*l\s*u\s*t\s*i\s*o\s*n\s+(?:no\.?|#)|(?:CO|PO|JO|CR|PR|JR)[-‐‑‒–—−]\d)/i
  if (
    (!order && !useCaption && !opening.test(quote)) ||
    quote.length > LIMITS.maxQuote ||
    spans.some((s) => s.inItem && appearsVerbatim(quote, s.citation.quote))
  )
    return undefined
  const other = primary
    .flatMap((s) => s.text.split(/[\r\n]/))
    .filter((line) => opening.test(line.trim()))
  if (!order && !useCaption && other.length !== 1) return undefined
  const matches = parseRecord(input.evidenceText).segments.filter(
    (s) =>
      s.locator === item.locator && s.text.trimEnd() === item.text.trimEnd(),
  )
  if (
    matches.length !== 1 ||
    boundaryMatches(item.folded, foldForMatch(quote)).length !== 1
  )
    return undefined
  const span = {
    citation: { quote, url: input.url, pageOrSection: item.locator },
    prefix: '',
    suffix: '',
    inItem: true,
  }
  const ids = identifiers(input, [span])
  if (ids.length !== 1 || !ids[0].primary) return undefined
  const sameId = identifiers(input, spans).some(
    (id) =>
      id.primary && id.scheme === ids[0].scheme && id.value === ids[0].value,
  )
  if (
    sameId &&
    (ids[0].scheme !== 'docket' ||
      spans.some(
        (s) => s.inItem && /\bex(?:hibit)?\.?\s*\d+/i.test(s.citation.quote),
      ))
  )
    return undefined
  return span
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

function statedDate(day: string, text: string): boolean {
  if (!isCalendarDate(day)) return false
  const [year, m, d] = day.split('-')
  const month = months[Number(m) - 1]
  const named = '(?:' + month + '|' + month.slice(0, 3) + '\\.?' + ')'
  const formats = [
    day,
    '0?' +
      Number(m) +
      '[/.-]0?' +
      Number(d) +
      '[/.-](?:' +
      year +
      '|' +
      year.slice(2) +
      ')',
    named + '\\s+0?' + Number(d) + '(?:st|nd|rd|th)?,?\\s+' + year,
    '0?' +
      Number(d) +
      '(?:st|nd|rd|th)?\\s+(?:day of\\s+)?' +
      named +
      ',?\\s+' +
      year,
  ]
  return new RegExp('\\b(?:' + formats.join('|') + ')\\b', 'i').test(text)
}

// A model sometimes starts the quote at "approved". Read the immediate
// context from the same stored segment to catch "if approved", "not
// approved", or an earlier vote. Never borrow a result from a heading.
function asserts(spans: CitedSpan[], pattern: RegExp, date?: string): boolean {
  for (const span of spans) {
    if (!span.inItem) continue
    const text = foldForMatch(span.citation.quote)
    for (const match of text.matchAll(pattern)) {
      const before = foldForMatch(
        span.prefix + ' ' + text.slice(0, match.index),
      )
      const after = text.slice(match.index + match[0].length) + span.suffix
      if (
        /\b(?:if|unless|whether|without|not|never|no|could|would|may|might|will|shall|should|to be|conditional on|prior|previous(?:ly)?|earlier|originally|already|last year)\b[^.;:!?]{0,55}$/i.test(
          before,
        )
      )
        continue
      if (
        /^\s+(?:previously|earlier|last (?:month|year)|if|unless)\b/i.test(
          after,
        )
      )
        continue
      const when =
        /^\s+(?:in|on)\s+(?:[A-Za-z]+\.?\s+\d{1,2},?\s+)?(20\d{2})\b/i.exec(
          after,
        )
      if (when && date && when[1] !== date.slice(0, 4)) continue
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
    const text = foldForMatch(span.citation.quote)
    for (const match of text.matchAll(label)) {
      const prefix = foldForMatch(
        span.prefix + ' ' + text.slice(0, match.index),
      )
      if (
        /\b(?:if|previously|earlier|prior|not|would|might|could|unless|proposed|requested)\b[^.;!?]{0,50}$/i.test(
          prefix,
        )
      )
        continue
      const rest = text.slice(match.index + match[0].length)
      const printed =
        /^(?:[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d\d|20\d\d-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d\d)\b/i.exec(
          rest,
        )
      if (
        !printed ||
        /^\s+(?:if|unless)\b/i.test(rest.slice(printed[0].length))
      )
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
) {
  if (
    input.sourceSlug !== 'lafayette-parish' ||
    kind !== 'other' ||
    input.receipt.status !== 'denied' ||
    !input.itemText
  )
    return undefined
  const segments = parseRecord(input.evidenceText).segments.filter(
    (s) => s.folded,
  )
  const [header, body] = segments
  if (
    segments.length !== 2 ||
    header.locator !== body.locator ||
    !header.text.includes(
      'General Amendments and Separate Amendments (Final Adoption)',
    ) ||
    [...header.text.matchAll(/^\d{2}-\d{2}-20\d\d Final Adoption$/gm)]
      .length !== 1 ||
    !/^SA \d{1,3}\n(?:PARISH|CITY) /.test(body.text) ||
    !/\nFAILED$/.test(body.text.trimEnd()) ||
    [...body.text.matchAll(/^(?:SA \d+|FAILED|PASSED|ADOPTED)$/gm)].length !==
      2 ||
    !spans.some(
      (s) => s.inItem && foldForMatch(s.citation.quote) === body.folded,
    )
  )
    return undefined
  const date = spans.find(
    (s) =>
      !s.inItem &&
      s.citation.pageOrSection === header.locator &&
      /^\d{2}-\d{2}-20\d\d Final Adoption$/.test(s.citation.quote),
  )
  if (!date) return undefined
  const [m, d, y] = date.citation.quote.slice(0, 10).split('-')
  const day = [y, m, d].join('-')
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
    /^[A-Z]-\d{5} Filing \d+\b/i.test(input.title)
  )
    return { action, hold: 'filing_cannot_establish_vote' }
  if (kind === 'minutes') {
    const commission = commissionDecision(input, spans)
    if (commission) return commission
  }
  const states = (pattern: RegExp) => asserts(spans, pattern, input.meetingDate)
  if (status === 'approved' || status === 'denied') {
    const uncertain = { action, hold: 'result_needs_evidence' } as const
    if (kind === 'order') {
      if (
        /\b(?:proposed|draft|unsigned|tentative|requested) order\b/i.test(
          input.title + ' ' + text,
        ) ||
        !states(
          /\b(?:it is (?:hereby )?ordered|signed order|order (?:was )?(?:signed|issued))\b/gi,
        )
      )
        return uncertain
      const granted = states(
        /\b(?:granted|approved|authorized|certified|commission (?:accepts|approves|adopts|grants)|order(?:s|ed)? (?:a|the) (?:refund|payment))\b/gi,
      )
      const rejected = states(/\b(?:denied|dismissed|rejected)\b/gi)
      if (granted === rejected || granted !== (status === 'approved'))
        return uncertain
      return { action: 'order' }
    }
    const approval = states(
      /\b(?:adopted|motion (?:was )?(?:passed|carried)|voted to (?:approve|adopt|accept|grant|retain|reverse|vacate|authorize|award|certify)|hereby (?:approved|authorized)|was approved|approved by|approved (?=(?:an?|the|\d)\b)|granted|awarded|signed (?:a|an|the))\b/gi,
    )
    const denial = states(
      /\b(?:denied|rejected|motion (?:was )?(?:defeated|failed)|voted (?:no|against|to (?:deny|reject))|not approved)\b/gi,
    )
    const otherMotion =
      /\b(?:motion|voted) to (?:defer|postpone|withdraw|table|cancel|reconsider)\b/i.test(
        text,
      )
    if (
      otherMotion ||
      (status === 'denied'
        ? !denial
        : !approval ||
          denial ||
          /\b(?:not (?:approved|adopted|granted)|motion to (?:deny|reject))\b/i.test(
            text,
          ))
    )
      return uncertain
    if (
      status === 'approved' &&
      /\b(?:contract|award)\b/i.test(review) &&
      states(/\b(?:was awarded|awarded (?:a|the) contract)\b/gi)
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
          foldForMatch(s.citation.quote).toLowerCase() ===
            'the following items were ' + word + ':' &&
          appearsVerbatim(s.citation.quote, applicable),
      )
    const unsupported = { action, hold: 'result_needs_evidence' } as const
    if (/\b(?:withdrawn|withdrew)\b/i.test(review))
      return group('withdrawn') ||
        states(
          /\b(?:was withdrawn|were withdrawn|withdrew|withdrawn from|item withdrawn|voted to withdraw)\b/gi,
        )
        ? { action: 'withdrawn' }
        : unsupported
    if (/\bcancell?ed\b/i.test(review))
      return states(
        /\b(?:(?:is|was|has been|hereby) cancell?ed|voted to cancel)\b/gi,
      )
        ? { action: 'cancelled' }
        : unsupported
    if (/\b(?:deferred|postponed|rescheduled)\b/i.test(review))
      return group('deferred') ||
        states(
          /\b(?:deferred|postponed|rescheduled|voted to (?:defer|postpone))\b/gi,
        )
        ? { action: 'deferred' }
        : unsupported
    if (
      /\bappeal\b/i.test(review) &&
      /\b(?:appeal (?:was )?filed|filed (?:an |a )?appeal)\b/i.test(text)
    )
      return { action: 'appeal' }
  }
  if (status === 'completed' || status === 'ongoing') {
    if (
      /\b(?:has paid|paid|payment issued)\b/i.test(review) &&
      states(/\b(?:paid (?=to |\$)|payment (?:was )?issued\b)/gi)
    )
      return { action: 'payment' }
    if (
      /\b(?:executed|signed)\b/i.test(review) &&
      states(/\b(?:executed|signed) (?:a |the )?(?:contract|agreement)\b/gi)
    )
      return { action: 'contract' }
  }
  if (
    status === 'completed' &&
    !states(
      /\b(?:completed|finished|was delivered|is complete|work has concluded)\b/gi,
    )
  )
    return { action, hold: 'result_needs_evidence' }
  return { action }
}

function motionKind(text: string): string | undefined {
  const types = [
    ['intervention', /\b(?:intervention|intervene)\b/i],
    ['settlement', /\bsettlement\b/i],
    ['subpoena', /\bsubpoena\b/i],
    [
      'counsel',
      /\b(?:legal (?:counsel|services)|outside counsel|retain [A-Z][a-z]+ [A-Z][a-z]+)\b/,
    ],
  ] as const
  const found = types.filter(([, pattern]) => pattern.test(text))
  return found.length === 1 ? found[0][0] : undefined
}

export async function deriveEvent(input: VerifiedHistoryInput) {
  if (
    'reviewState' in input.receipt &&
    input.receipt.reviewState !== 'verified'
  ) {
    throw new Error('History requires a verified receipt.')
  }
  const spans = validateCitations(input)
  const heading = spans && printedHeading(input, spans)
  const reviewed = spans ?? []
  const sources = heading ? [...reviewed, heading] : reviewed
  const citations = sources.map((s) => s.citation)
  const ids = identifiers(input, sources)
  const bodyKey = input.bodyKey ?? input.sourceSlug
  const kind = inferKind(input)
  const ballot =
    kind === 'minutes'
      ? supplementalBallot(input, reviewed, citations.length)
      : undefined
  if (ballot) citations.push(ballot.span.citation)
  const budgetDay = failedAmendment(input, reviewed, kind)
  const text = foldForMatch(
    reviewed
      .filter((s) => s.inItem)
      .map((s) => s.citation.quote)
      .join(' '),
  )
  const allText = foldForMatch(reviewed.map((s) => s.citation.quote).join(' '))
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
  const adoptedOn =
    ballot &&
    /\badopted on (?:this )?the (\d{1,2}) ?(?:st|nd|rd|th) day of ([A-Za-z]+),? (20\d\d)/i.exec(
      foldForMatch(ballot.span.citation.quote),
    )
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
    next &&
    /\b(?:file|submit|register|send|mail|written comments?|objections?|applications? due|reply by)\b/i.test(
      input.receipt.nextDeadline.action ?? '',
    )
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
    action === 'order'
      ? explicitDates(
          reviewed,
          /\b(?:this order (?:was )?(?:issued|signed|rendered)(?: on)?|by order of the commission,? baton rouge, louisiana,?)\s+/gi,
        )
      : undefined
  const occurredDate =
    action === 'order'
      ? issued?.date
      : kind !== 'agenda' && (!notice || action === 'deferred')
        ? meetingDay
        : undefined
  const effective = ['approved', 'order', 'contract', 'award'].includes(action)
    ? explicitDates(
        reviewed,
        /\b(?:takes? effect|(?:is|becomes?|shall (?:be|become)|will (?:be|become)) effective)(?: on| as of)?\s+/gi,
      )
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
          reviewed.filter((s) => s.inItem).map((s) => s.citation),
          ballot?.rollCall,
          input.itemText,
        )
  hold ??= vote?.hold
  const tally = vote?.tally
  const primaries = new Map(
    ids
      .filter((id) => id.primary)
      .map((id) => [id.scheme + ':' + id.value, id]),
  )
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
  const exhibitText = heading ? text + ' ' + heading.citation.quote : text
  const exhibits = new Set(
    [...exhibitText.matchAll(/\bEx(?:hibit)?\.?\s*(\d+)\b/gi)].map((m) => m[1]),
  )
  if (primary?.scheme === 'docket' && exhibits.size > 1)
    hold ??= 'multiple_exhibits'
  const redocketed =
    /\b(?:appeal|resubmi(?:tted|ssion)|reconsideration|amendment to|motion to amend)\b/i.test(
      text,
    )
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
  const sourceText = parseRecord(
    input.itemText ?? input.evidenceText,
  ).withoutMarkers
  // A single resolution can authorize multiple contracts, awards and
  // invoices. Their common authorization is a lead for owner review.
  const separate = ['award', 'contract', 'payment', 'completed'].includes(
    action,
  )
  const scope =
    !redocketed && !separate && identity && !hold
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
