// Keep PDF, HTML and OCR dependencies out of queries and mutations.
import { markerLine } from '../receipts/locators'
import { outlinePacket } from './segmentsOutline'
import { containsPaymentDetails, paymentDetailPages } from './segmentsSensitive'

export const READER_VERSION = 'packet-2026-12-17.1'
export const MAX_PACKET_PAGES = 4_096
export const MAX_PACKET_ITEMS = 4_096
export const MAX_EVIDENCE_CHARS = 32_000
export const MAX_ITEM_SPANS = 128

export type PacketPage = {
  number: number
  locator: string
  text: string
  digest: string
  method: 'native' | 'ocr' | 'html' | 'text' | 'blocked'
  issues: string[]
}

// Offsets are half-open UTF-16 indices into the stored page, after the
// source's own marker-shaped text was neutralized. Pages start at one.
export type PacketSpan = {
  page: number
  start: number
  end: number
  role: 'item' | 'context'
}

export type PacketItem = {
  ordinal: number
  label: string
  kind: 'item' | 'context' | 'unstructured'
  status: 'ready' | 'held'
  evidence: string
  digest: string
  fingerprint: string
  spans: PacketSpan[]
  issues: string[]
}

export type PacketReading = {
  readerVersion: string
  digest: string
  complete: boolean
  totalPages: number
  pages: PacketPage[]
  items: PacketItem[]
  issues: string[]
}

function pageMarker(page: PacketPage) {
  const kind = page.locator === `Page ${page.number}` ? 'Page' : 'Section'
  if (page.locator !== `${kind} ${page.number}`) {
    throw new Error('Invalid evidence locator')
  }
  return markerLine(kind, String(page.number))
}

function extractSpan(page: PacketPage | undefined, span: PacketSpan) {
  if (
    !page ||
    page.number !== span.page ||
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.start > span.end ||
    span.end > page.text.length
  ) {
    throw new Error('Evidence span outside the stored page')
  }
  return page.text.slice(span.start, span.end)
}

// Always separate non-contiguous excerpts, even on the same page. A quote
// must never bridge omitted words. See receipts/locators.ts.
export function assembleEvidence(pages: PacketPage[], spans: PacketSpan[]) {
  return spans
    .map((span) => {
      const page = pages[span.page - 1]
      const text = extractSpan(page, span)
      return `${pageMarker(page)}\n${text}`
    })
    .join('\n\n')
}

// A draft must cite the item itself. Date, column, and heading excerpts
// help a reviewer, but they cannot establish that an unrelated motion passed.
// Use span lengths, not a permissive split on text copied from the source.
export function primaryEvidence(item: PacketItem) {
  const parts: string[] = []
  let offset = 0
  for (const span of item.spans) {
    const section = item.evidence.startsWith('[[Section ', offset)
    const prefix = `${markerLine(section ? 'Section' : 'Page', String(span.page))}\n`
    const end = offset + prefix.length + span.end - span.start
    if (
      span.end < span.start ||
      !item.evidence.startsWith(prefix, offset) ||
      end > item.evidence.length ||
      (end !== item.evidence.length && !item.evidence.startsWith('\n\n', end))
    ) {
      throw new Error('Evidence no longer matches its span inventory')
    }
    if (span.role === 'item') parts.push(item.evidence.slice(offset, end))
    offset = end + 2
  }
  if (!parts.length || offset !== item.evidence.length + 2) {
    throw new Error('Missing item evidence')
  }
  return parts.join('\n\n')
}

const MEMBER_LINE =
  /^\[\[Page (\d+)\]\]\n[ \t]*[•\uF0B7]\s+\d{1,3}[a-z]\d{0,3}\s*[,.)-]/i
const WITHDRAWN_HEADER =
  /(?:^|\n\n)(\[\[Page (\d+)\]\]\n[ \t]*The following items were (?:withdrawn|deferred):[ \t]*)\n\n$/i
const PAGE_OF_LINE = /^Page \d+ of \d+\s*$/gim
const LEADING_ITEM_NUM = /^\s*(?:\d{1,3}[.)]|Ex\.\s*\d+)\s+/i
const MULTI_WS = /\s+/g
const YEAS_CUE = /(?:YEAS?|AYES?)[ \t]*:/i
const HORIZ_WS = /[ \t]+/g
const VOTE_SPLIT =
  /\n| (?=(?:YEAS?|AYES?|NAYS?|NOES?|ABSENT|NOT VOTING|ABSTAIN(?:ED)?) ?:)/i
const BLANK_VOTE_FIELD =
  /^(YEAS?|AYES?|NAYS?|NOES?|ABSENT|NOT VOTING|ABSTAIN(?:ED)?)[ \t]*:[ _-]*$/i
const YES_LABEL = /^(?:YEA|AYE)/
const NO_LABEL = /^(?:NAY|NOE)/
const PLACEHOLDER_X = /\bX{3,}\b/i
const VOTE_WORD = /(?:vote|adopted|seconded|moved)\b/i
const BLANK_DAY_LINE =
  /\b(?:APPROVED|ADOPTED|SIGNED) (?:AND (?:APPROVED|ADOPTED|SIGNED) )?(?:ON )?THIS[ \t]+_{2,}\s*DAY OF\b/i
const BLANK_SIG =
  /\bSIGNATURE(?:\s*:)?\s*_{4}|_{4}[ \t]*(?:\(\s*)?SIGNATURE\b/i
const BLANK_DATE = /\bDATE(?:\s*:)?\s*_{4}|_{4}[ \t]*(?:\(\s*)?DATE\b/i
const BUDGET_REVISION_AUTH = /AUTHORIZATION FOR BUDGETARY REVISIONS/i
const MISSING_ATTACHMENT =
  /\b(?:attachment|exhibit)\s+(?:missing|not (?:included|available|attached|provided))\b/i
const FORM_MARKS =
  /\b(?:yes\s*[({[☐☑☒][^\n]{0,15}\bno\s*[({[☐☑☒]|check (?:one|the appropriate box|all that apply)\b)|[☐☑☒]\s*(?:yes|no)\b/i
const SEALED_ATTACHMENT = /FILED UNDER SEAL\s+INTENTIONALLY OMITTED/i
const SCHEDULE_COLUMNS =
  /(?:Account Description|Budget Detail|GL Code Description|PROJECTION OF (?:REVENUES|EXPENDITURES))[\s\S]{1,420}?(?:vs\nCurrent|New Budget|% Change|Amount\n%)/i

// A Plaquemines clerk can state one disposition for a list of numbered
// bullets. Only a dedicated, adjacent header may qualify the printed member.
// Reviewers still need their own citation inside primaryEvidence for the
// action. Never supply this helper as the text for amount or subject checks.
export function statusEvidence(evidence: string, itemText: string): string {
  const member = MEMBER_LINE.exec(itemText)
  if (!member || !evidence.endsWith(itemText)) return itemText
  const context = evidence.slice(0, evidence.length - itemText.length)
  const label = WITHDRAWN_HEADER.exec(context)
  if (
    !label ||
    Number(member[1]) < Number(label[2]) ||
    Number(member[1]) > Number(label[2]) + 1
  )
    return itemText
  return label[1] + '\n\n' + itemText
}

export type Boundary = {
  page: number
  start: number
  label: string
  kind: PacketItem['kind']
  context: PacketSpan[]
  issues?: string[]
}

function between(pages: PacketPage[], from: Boundary, to?: Boundary) {
  const spans: PacketSpan[] = []
  for (let page = from.page; page <= (to?.page ?? pages.length); page++) {
    const current = pages[page - 1]
    const start = page === from.page ? from.start : 0
    const end = page === to?.page ? to.start : current.text.length
    if (start < end || (page === from.page && current.method === 'blocked')) {
      spans.push({ page, start, end, role: 'item' })
    }
  }
  return spans
}

const MAX_CORE_CHARS = 26_000
const MAX_CORE_SPANS = 32

// Prefer a page break. For single huge pages keep complete lines and split
// only as a last resort. A forced split of a numbered action requires human
// reconciliation before either fragment can be used.
function windows(pages: PacketPage[], spans: PacketSpan[]) {
  const groups: PacketSpan[][] = []
  let group: PacketSpan[] = []
  let used = 0
  let forced = false
  function flush() {
    if (group.length) groups.push(group)
    group = []
    used = 0
  }
  for (const span of spans) {
    const page = pages[span.page - 1]
    let start = span.start
    do {
      if (
        used + span.end - start > MAX_CORE_CHARS ||
        group.length >= MAX_CORE_SPANS
      )
        flush()
      let end = Math.min(span.end, start + MAX_CORE_CHARS)
      if (end < span.end) {
        const line = page.text.lastIndexOf('\n', end - 1)
        if (line > start + MAX_CORE_CHARS / 2) {
          end = line + 1
        } else {
          forced = true
          const tail = page.text.charCodeAt(end - 1)
          if (tail >= 0xd800 && tail <= 0xdbff) end--
        }
      }
      group.push({ ...span, start, end })
      used += end - start
      start = end
    } while (start < span.end)
  }
  flush()
  return { groups, forced }
}

// For overflow windows include surrounding lines with their real locators.
// Never combine material from two different numbered actions.
function neighbor(
  pages: PacketPage[],
  span: PacketSpan,
  previous: boolean,
): PacketSpan {
  const text = pages[span.page - 1].text
  const edge = previous
    ? Math.max(span.end - 640, span.start)
    : Math.min(span.start + 640, span.end)
  const line = previous
    ? text.indexOf('\n', edge)
    : text.lastIndexOf('\n', edge)
  const start =
    previous && edge > span.start
      ? line < 0 || line >= span.end - 1
        ? edge
        : line + 1
      : span.start
  const end =
    !previous && edge < span.end ? (line <= span.start ? edge : line) : span.end
  const low = text.charCodeAt(start)
  const high = text.charCodeAt(end - 1)
  return {
    page: span.page,
    start: low >= 0xdc00 && low <= 0xdfff ? start + 1 : start,
    end: high >= 0xd800 && high <= 0xdbff ? end - 1 : end,
    role: 'context',
  }
}

// Fingerprints only suggest a revision match. The exact marked evidence
// digest controls model reuse. Keep signs, punctuation, dates and case.
function bodyFingerprint(pages: PacketPage[], spans: PacketSpan[]) {
  return spans
    .map((span) => extractSpan(pages[span.page - 1], span))
    .join('\n')
    .replace(PAGE_OF_LINE, '')
    .replace(LEADING_ITEM_NUM, '')
    .replace(MULTI_WS, ' ')
    .trim()
}

// An unsigned resolution can already say “was adopted.” Require value-free
// fields, not just a tally label. Some scanners emit the fields in column
// order, or put all three on one line.
function blankVote(text: string) {
  if (!YEAS_CUE.test(text)) return false
  const empty = new Set<string>()
  for (const part of text.replace(HORIZ_WS, ' ').split(VOTE_SPLIT)) {
    const line = part.trim()
    if (!line) continue
    const field = BLANK_VOTE_FIELD.exec(line)
    if (!field) {
      empty.clear()
      continue
    }
    const label = field[1].toUpperCase()
    empty.add(
      YES_LABEL.test(label) ? 'yes' : NO_LABEL.test(label) ? 'no' : 'other',
    )
    if (empty.size === 3) return true
  }
  return false
}

// St. Bernard binds unsigned extracts into the agenda after the numbered
// proposals. The preprinted "declared adopted" is never a reviewable outcome.
// Keep the original spans, warning and held status, even after accounting for
// the form as archived. A blank tally on its own is not enough.
const EXTRACT_HEADING =
  /^#(\d+)\s+EXTRACT OF THE OFFICIAL PROCEEDINGS OF THE COUNCIL OF THE PARISH OF ST\. BERNARD\b/i
const EMPTY_MOVERS = /\bon (?:the )?motion of X{3,}, seconded by X{3,},/i
const EMPTY_BALLOT =
  /\bYEAS: NAYS: ABSENT: The Council Chair, [^,]{1,80}, cast (?:his|her) vote as X{3,}\./i
const TALLY_FIELD =
  /\b(?:YEAS?|AYES?|NAYS?|NOES?|ABSENT|NOT VOTING|ABSTAIN(?:ED)?)\s*:/gi

export function isBlankExtract(item: PacketItem, pages: PacketPage[]) {
  if (
    item.status !== 'held' ||
    item.kind !== 'item' ||
    item.issues.length !== 1 ||
    item.issues[0] !== 'unfilled_vote_template'
  )
    return false
  const text: string[] = []
  for (const span of item.spans) {
    if (span.role !== 'item') continue
    const page = pages.at(span.page - 1)
    if (
      !page ||
      page.method !== 'native' ||
      page.issues.length ||
      span.start !== 0 ||
      span.end !== page.text.length
    )
      return false
    if (text.length) {
      const continuation = /^Page -(\d+)-\s+Extract (#\d+),? continued\b/i.exec(
        page.text,
      )
      if (continuation) {
        if (
          Number(continuation[1]) !== text.length + 1 ||
          continuation[2] !== item.label
        )
          return false
      } else {
        // A draft exhibit or budget sheet can follow the signature block.
        // It must carry the same summary number and a blank ordinance ID.
        const draft = /(Summary No\. \d+)\s+Ordinance SBPC #XXXX-XX-XX\b/.exec(
          page.text,
        )
        if (!draft || !text[0].includes(draft[1] + '\n')) return false
      }
    }
    text.push(page.text)
  }
  const form = text.join(' ').replace(MULTI_WS, ' ').trim()
  const heading = EXTRACT_HEADING.exec(form)
  return (
    !!heading &&
    item.label === '#' + heading[1] &&
    EMPTY_MOVERS.test(form) &&
    EMPTY_BALLOT.test(form) &&
    form.match(TALLY_FIELD)?.length === 3
  )
}

// Apply the disposition policy after reading. Raw recordings and OCR remain
// unchanged. Never let a template page into a neighboring item's context.
export function completeForReview(
  packet: PacketReading,
  sourceSlug: string,
  recordKind?: string,
) {
  if (packet.complete) return true
  if (
    sourceSlug !== 'st-bernard-parish' ||
    recordKind !== 'agenda' ||
    !packet.pages
      .at(0)
      ?.text.startsWith(
        'PUBLIC NOTICE - ST. BERNARD PARISH COUNCIL MEETING - AGENDA',
      ) ||
    packet.issues.length !== 1 ||
    packet.issues[0] !== 'held_items' ||
    packet.pages.length !== packet.totalPages ||
    packet.pages.some((p) => p.method === 'blocked' || p.issues.length)
  )
    return false
  const agenda = new Set<string>()
  const templates = new Set<number>()
  for (const item of packet.items) {
    if (item.status === 'ready') {
      if (item.issues.length) return false
      if (!templates.size && item.kind === 'item') agenda.add('#' + item.label)
      continue
    }
    if (!agenda.delete(item.label) || !isBlankExtract(item, packet.pages))
      return false
    for (const span of item.spans)
      if (span.role === 'item') templates.add(span.page)
  }
  return (
    templates.size > 0 &&
    !packet.items.some(
      (item) =>
        item.status === 'ready' &&
        item.spans.some((s) => templates.has(s.page)),
    )
  )
}

function issuesFor(pages: PacketPage[], spans: PacketSpan[], evidence: string) {
  const issues: string[] = []
  for (const { page } of spans) {
    if (pages[page - 1].method === 'blocked')
      issues.push(`blocked_page:${page}`)
  }
  if (
    (PLACEHOLDER_X.test(evidence) && VOTE_WORD.test(evidence)) ||
    blankVote(evidence)
  ) {
    issues.push('unfilled_vote_template')
  }
  if (
    BLANK_DAY_LINE.test(evidence) ||
    (BLANK_SIG.test(evidence) && BLANK_DATE.test(evidence)) ||
    BUDGET_REVISION_AUTH.test(evidence)
  ) {
    issues.push('signature_requires_review')
  }
  if (MISSING_ATTACHMENT.test(evidence)) {
    issues.push('missing_attachment')
  }
  if (FORM_MARKS.test(evidence)) {
    issues.push('form_marks_require_review')
  }
  if (SEALED_ATTACHMENT.test(evidence)) {
    issues.push('sealed_attachment')
  }
  return [...new Set(issues)]
}

export function inventoryItems(
  pages: PacketPage[],
  sourceSlug: string,
  hash: (text: string) => string,
): { items: PacketItem[]; issues: string[] } {
  const items: PacketItem[] = []
  const issues: string[] = []
  if (!pages.length) return { items, issues: ['no_readable_text'] }
  const paymentPages = paymentDetailPages(pages)
  const boundaries = outlinePacket(pages, sourceSlug)
  for (const [i, boundary] of boundaries.entries()) {
    const following = boundaries.at(i + 1)
    const core = between(pages, boundary, following)
    // A specialized outline may end an action just before a page it
    // cannot read. That page may still hold the action's vote or proviso.
    const interrupted =
      boundary.kind === 'item' &&
      following?.start === 0 &&
      pages[following.page - 1].method === 'blocked'
    const { groups, forced } = windows(pages, core)
    const form =
      groups.length > 1 &&
      core.some((span) => blankVote(extractSpan(pages[span.page - 1], span)))
    let scheduleHeader: PacketSpan | undefined
    if (groups.length > 1) {
      const first = pages[boundary.page - 1]
      const columns = SCHEDULE_COLUMNS.exec(first.text)
      if (columns)
        scheduleHeader = {
          page: first.number,
          start: columns.index,
          end: columns.index + columns[0].length,
          role: 'context',
        }
    }
    for (const [part, group] of groups.entries()) {
      if (items.length >= MAX_PACKET_ITEMS)
        return { items, issues: ['item_limit'] }
      const spans = [...boundary.context]
      // The first sheet of a financial schedule can be the only one with
      // its column years, units or estimate headings.
      if (part > 0 && scheduleHeader) spans.push(scheduleHeader)
      const prior = part > 0 ? groups[part - 1] : undefined
      const previous = prior?.[prior.length - 1]
      const next = part + 1 < groups.length ? groups[part + 1][0] : undefined
      if (previous) spans.push(neighbor(pages, previous, true))
      spans.push(...group)
      if (next) spans.push(neighbor(pages, next, false))
      const evidence = assembleEvidence(pages, spans)
      if (
        evidence.length > MAX_EVIDENCE_CHARS ||
        spans.length > MAX_ITEM_SPANS
      ) {
        return { items, issues: ['evidence_limit'] }
      }
      const reasons = [
        ...new Set([
          ...(boundary.issues ?? []),
          ...(interrupted ? [`blocked_page:${following.page}`] : []),
          ...(form ? ['unfilled_vote_template'] : []),
          ...issuesFor(pages, spans, evidence),
        ]),
      ]
      if (
        spans.some((span) => paymentPages.has(span.page)) ||
        (spans.length > 1 && containsPaymentDetails(evidence))
      )
        reasons.push('payment_details_review')
      if (forced || (groups.length > 1 && boundary.kind === 'item'))
        reasons.push('unresolved_split')
      items.push({
        ordinal: items.length + 1,
        label:
          groups.length > 1
            ? `${boundary.label} (${part + 1}/${groups.length})`
            : boundary.label,
        kind: boundary.kind,
        status: reasons.length ? 'held' : 'ready',
        evidence,
        digest: hash(evidence),
        fingerprint: hash(bodyFingerprint(pages, group)),
        spans,
        issues: reasons,
      })
    }
  }
  // This independent pass catches gaps and double-counts, including a parser
  // regression that silently skips the tail of a packet.
  const offsets = pages.map(() => 0)
  for (const item of items) {
    for (const span of item.spans) {
      if (span.role !== 'item') continue
      if (offsets[span.page - 1] !== span.start)
        return { items, issues: ['coverage_gap'] }
      offsets[span.page - 1] = span.end
    }
  }
  if (pages.some((page, index) => offsets[index] !== page.text.length))
    issues.push('coverage_gap')
  if (!items.length || !pages.some((page) => page.text.trim()))
    issues.push('no_readable_text')
  if (items.some((item) => item.status === 'held')) issues.push('held_items')
  return { items, issues }
}
