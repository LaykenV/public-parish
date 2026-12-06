import {
  HEAT_SIGNAL_BANDS,
  HEAT_SIGNAL_MINIMUM_USD,
  RECEIPT_CATEGORIES,
  RECEIPT_STATUSES,
} from '../validators'
import type { HeatSignal, ReceiptDraft, ReviewState } from '../validators'
import type { HeatDecision } from './heat'
import { enforceHeatBand } from './heat'
import type { ReviewResult } from './reviewPrompt'
import type { Statement, StatementId } from './statements'
import { formatUsd, signalOfStatement } from './statements'
import type { DollarFigure, Exact, Qualifier } from './money'
import {
  centsOf,
  combineQualifiers,
  labelQualifier,
  moneyText,
  readFoldedMoney,
  readMoney,
  roundsTo,
  sameValue,
} from './money'
import {
  appearsVerbatim,
  boundaryMatches,
  codePointAt,
  codePointBefore,
  foldForMatch,
  isWordCharacter,
  wordCount,
} from './quotes'
import {
  appearsInRecord,
  containsMarker,
  parseRecord,
  runsAcrossBreak,
} from './locators'

export { appearsVerbatim, foldForMatch } from './quotes'

// Deterministic checks that run before and after the reviewer. All pure.

export const LIMITS = {
  headline: 100,
  bullet: 200,
  maxBullets: 3,
  moneySummary: 220,
  whoIsAffected: 180,
  deadlineAction: 160,
  heatReason: 220,
  minCitations: 1,
  maxCitations: 6,
  minQuote: 8,
  maxQuote: 600,
  hookWords: 20,
  hook: 140,
  minBeats: 1,
  maxBeats: 3,
  beat: 200,
  angle: 220,
  maxSignals: 4,
  slug: 96,
} as const

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Dollar figures. The tokenizer and the qualifier list are in money.ts.

export type { DollarFigure, Qualifier } from './money'

// Every dollar figure the text writes: "$1,250,000", "-$1.25 million",
// "($450K)", "USD 999", "1,250,000 dollars", both ends of "$5-10 million".
export function dollarFigures(text: string): DollarFigure[] {
  return readMoney(text).figures
}

export function dollarFiguresInCents(text: string): Set<number> {
  return new Set(dollarFigures(text).map((figure) => figure.cents))
}

// Money the parser could not read whole. Returns a short snippet for each.
export function unreadableMoney(text: string): string[] {
  return readMoney(text).unreadable
}

// Financial tables often put a dollar sign only on the first and total
// rows:
//   Cash held for protested taxes $ 2,859,000
//   Cash held in escrow-overpaid taxes 343,996
//   Cash available for disbursement to taxing bodies 4,039,203
//   Total cash available for settlements $ 7,242,199
// An unprefixed number counts as dollars only when the arithmetic proves
// it: in a column, the rows from a row with a dollar sign down to the row
// before a "Total" row that also has a dollar sign must add up to that
// total. The sum only supplies the currency for the unmarked cells in that
// run; the "$" cells are read like any other money. Every cell in a row
// keeps the qualifier of the row's label (labelQualifier in money.ts), so
// "Paving (up to) 250,000" is a cap even when the table adds up. The rule
// (round 6): a qualified total proves nothing about a component, so it
// makes every unmarked cell it adds up unknown. A label that ends in a
// number or a connector may hold one side of a pair or an identifier, so
// it is not a table row. A block that does not add up adds nothing here.
const TABLE_CELL = /^(\()?(-)?(\$)?(\d{1,3}(?:,\d{3})+)(\.\d{2})?(\))?$/
const PAIR_LABEL = /(?:\p{Nd}|-|(?<![\p{L}\p{N}])(?:to|through|thru|and))$/iu

type TableRow = {
  label: string
  qualifier: Qualifier | null
  cells: Array<{ value: Exact; hasSign: boolean }>
}

function tableRow(rawLine: string): TableRow | null {
  const tokens = foldForMatch(rawLine)
    .replace(/\$\s+/g, '$')
    .split(' ')
    .filter((token) => token.length > 0)
  const cells: TableRow['cells'] = []
  while (tokens.length > 0) {
    const match = TABLE_CELL.exec(tokens[tokens.length - 1])
    if (!match) break
    tokens.pop()
    // Groups that did not match are undefined at runtime.
    const groups = match as unknown as Array<string | undefined>
    const negative =
      groups[2] !== undefined ||
      (groups[1] !== undefined && groups[6] !== undefined)
    const units = BigInt(
      `${groups[4]!.replaceAll(',', '')}${(groups[5] ?? '').slice(1)}`,
    )
    cells.unshift({
      value: {
        units: negative ? -units : units,
        exp: groups[5] === undefined ? 2 : 0,
      },
      hasSign: groups[3] !== undefined,
    })
  }
  const label = tokens.join(' ')
  if (cells.length === 0 || !/\p{L}/u.test(label) || PAIR_LABEL.test(label)) {
    return null
  }
  return { label, qualifier: labelQualifier(label), cells }
}

const isTotalRow = (row: TableRow) => /^total\b/i.test(row.label)

type TableCell = { value: Exact; qualifier: Qualifier | null }

function tableBlockCells(block: TableRow[]): TableCell[] {
  const found: TableCell[] = []
  block.forEach((first, start) => {
    if (isTotalRow(first)) return
    const width = first.cells.length
    first.cells.forEach((cell, column) => {
      if (!cell.hasSign) return
      let sum = 0n
      for (let end = start; end < block.length; end += 1) {
        const row = block[end]
        if (row.cells.length !== width) return
        const total = row.cells[column]
        if (end > start && isTotalRow(row)) {
          if (total.hasSign && sameValue(total.value, { units: sum, exp: 0 })) {
            for (let index = start; index <= end; index += 1) {
              const added = block[index]
              if (added.cells[column].hasSign) continue
              found.push({
                value: added.cells[column].value,
                qualifier: row.qualifier === null ? added.qualifier : 'unknown',
              })
            }
          }
          return
        }
        sum += total.value.units * 10n ** BigInt(total.value.exp)
      }
    })
  })
  return found
}

function tableDollarCells(rows: ReadonlyArray<TableRow | null>): TableCell[] {
  const found: TableCell[] = []
  let block: TableRow[] = []
  for (const row of rows) {
    if (row !== null) {
      block.push(row)
      continue
    }
    if (block.length > 0) found.push(...tableBlockCells(block))
    block = []
  }
  if (block.length > 0) found.push(...tableBlockCells(block))
  return found
}

// A dollar figure the record states. qualifier is null for an exact
// amount; pair holds both values when it is one of a pair.
export type RecordFigure = Pick<
  DollarFigure,
  'cents' | 'value' | 'qualifier' | 'pair'
>

// The last record read. A review reads the same record many times.
let lastRecord: { text: string; figures: RecordFigure[] } | null = null

// Every dollar figure the record states. Money is read from the record with
// its page and section marker lines taken out, so a page break cannot split
// a figure from its qualifier. Each line is folded on its own and joined
// with a space, which is what folding the whole text gives, so every figure
// can be traced back to its line and that line's table row.
export function recordFigures(documentText: string): RecordFigure[] {
  if (lastRecord !== null && lastRecord.text === documentText) {
    return lastRecord.figures
  }
  const lines = parseRecord(documentText).withoutMarkers.split('\n')
  const rows = lines.map(tableRow)
  const lineSpans: Array<{ end: number; row: TableRow | null }> = []
  let joined = ''
  lines.forEach((line, index) => {
    const folded = moneyText(line)
    if (folded.length === 0) return
    if (joined.length > 0) joined += ' '
    joined += folded
    lineSpans.push({ end: joined.length, row: rows[index] })
  })
  const found = new Map<string, RecordFigure>()
  const add = (figure: RecordFigure) => {
    const pair = figure.pair?.map((side) => `${side.units}e${side.exp}`)
    const key = `${figure.value.units}e${figure.value.exp}|${figure.qualifier}|${pair}`
    found.set(key, figure)
  }
  // Figures come in text order, so one pointer finds each one's line.
  let line = 0
  for (const figure of readFoldedMoney(joined).figures) {
    while (line < lineSpans.length - 1 && figure.start >= lineSpans[line].end) {
      line += 1
    }
    const qualifier = combineQualifiers(
      figure.qualifier,
      lineSpans[line]?.row?.qualifier ?? null,
    )
    add({
      cents: figure.cents,
      value: figure.value,
      qualifier,
      pair: qualifier === null ? figure.pair : null,
    })
  }
  for (const cell of tableDollarCells(rows)) {
    add({
      cents: centsOf(cell.value),
      value: cell.value,
      qualifier: cell.qualifier,
      pair: null,
    })
  }
  const figures = [...found.values()]
  lastRecord = { text: documentText, figures }
  return figures
}

// True when the amount is a whole number of cents: 1250000.5 is, and
// 1250000.004 is not.
export function isWholeCents(amount: number): boolean {
  return Number.isFinite(amount) && Number(amount.toFixed(2)) === amount
}

// True when the record states this exact amount (C2): a figure with no
// qualifier that is not one of a pair.
export function amountMatchesText(amountUsd: number, text: string): boolean {
  if (!isWholeCents(amountUsd)) return false
  const amount = { units: BigInt(Math.round(amountUsd * 100)), exp: 0 }
  return recordFigures(text).some(
    (figure) =>
      figure.qualifier === null &&
      figure.pair === null &&
      sameValue(figure.value, amount),
  )
}

const significantDigits = (value: Exact) =>
  (value.units < 0n ? -value.units : value.units).toString().replace(/^0+/, '')
    .length

// True when the draft value equals the record value, or is that value
// correctly rounded to the step the draft writes it at, is not zero, keeps
// at least two significant digits, and has the same sign. "$6.3 million"
// passes for "$6,299,776". "$6 million" and "$0 million" do not.
function sameAmount(draft: Exact, record: Exact): boolean {
  if (sameValue(draft, record)) return true
  return significantDigits(draft) >= 2 && roundsTo(record, draft)
}

const samePair = (a: readonly [Exact, Exact], b: readonly [Exact, Exact]) =>
  sameValue(a[0], b[0]) && sameValue(a[1], b[1])

// The rule (round 6). Every record figure a draft figure could stand for.
//   - A pair matches only a pair with the same two values in the same
//     order (C4).
//   - An exact record figure takes a plain draft figure, rounded or not, or
//     an "about" one that rounds it. Nothing else.
//   - A record figure with a qualifier class takes only the same class at
//     the same value, with no rounding (C3).
//   - An unknown qualifier, on either side, matches nothing.
export function compatibleRecordFigures(
  figure: DollarFigure,
  record: readonly RecordFigure[],
): RecordFigure[] {
  if (figure.qualifier === 'unknown') return []
  return record.filter((candidate) => {
    if (figure.pair !== null || candidate.pair !== null) {
      return (
        figure.pair !== null &&
        candidate.pair !== null &&
        samePair(figure.pair, candidate.pair)
      )
    }
    if (candidate.qualifier === null) {
      if (figure.qualifier === null) {
        return sameAmount(figure.value, candidate.value)
      }
      return (
        figure.qualifier === 'about' &&
        !sameValue(figure.value, candidate.value) &&
        sameAmount(figure.value, candidate.value)
      )
    }
    return (
      candidate.qualifier !== 'unknown' &&
      candidate.qualifier === figure.qualifier &&
      sameValue(figure.value, candidate.value)
    )
  })
}

// Why a draft figure matched nothing, in words the extraction model and the
// owner can act on.
function figureProblem(
  figure: DollarFigure,
  label: string,
  record: readonly RecordFigure[],
): string {
  const close = record.filter((candidate) =>
    sameAmount(figure.value, candidate.value),
  )
  const where = `Dollar figure "${figure.text}" in the ${label}`
  if (figure.pair !== null) {
    return `${where} is one of two amounts. The record must give the same two amounts in the same order.`
  }
  if (close.some((candidate) => candidate.pair !== null)) {
    return `${where} is one of two amounts in the record. Give both amounts, in the record's order.`
  }
  if (
    close.some(
      (candidate) =>
        candidate.qualifier !== null &&
        candidate.qualifier !== 'unknown' &&
        candidate.qualifier === figure.qualifier,
    )
  ) {
    return `${where} rounds a figure the record qualifies. Copy the record's figure exactly.`
  }
  if (close.length > 0) {
    return `${where} does not keep the record's kind of qualifier. "about" for "approximately" is fine; "more than" for "at least" is not.`
  }
  return `${where} does not match any dollar figure in the record.`
}

// Every place a resident or a viewer reads words from the draft.
export function readerFacingTexts(
  draft: ReceiptDraft,
): Array<{ label: string; text: string }> {
  const texts = [
    { label: 'headline', text: draft.headline },
    ...draft.tldrBullets.map((text, index) => ({
      label: `bullet ${index + 1}`,
      text,
    })),
    { label: 'money summary', text: draft.moneyImpact.summary },
    { label: 'who is affected', text: draft.whoIsAffected },
    { label: 'deadline action', text: draft.nextDeadline.action },
    { label: 'video hook', text: draft.videoBrief.hook },
    ...draft.videoBrief.beats.map((beat, index) => ({
      label: `beat ${index + 1}`,
      text: beat.text,
    })),
    { label: 'video angle', text: draft.videoBrief.angle },
  ]
  return texts.filter(
    (entry): entry is { label: string; text: string } => entry.text !== null,
  )
}

// The money backstop. It does not depend on the reviewer: a dollar figure a
// resident reads must be one the record states, or a correct rounding of
// one, and any money the checker cannot read flags the draft.
export function unmatchedDollarFigures(
  draft: ReceiptDraft,
  documentText: string,
): string[] {
  const record = recordFigures(documentText)
  const problems: string[] = []
  for (const { label, text } of readerFacingTexts(draft)) {
    for (const snippet of unreadableMoney(text)) {
      problems.push(
        `The ${label} has money the checker cannot read near "${snippet}".`,
      )
    }
    for (const figure of dollarFigures(text)) {
      if (compatibleRecordFigures(figure, record).length > 0) continue
      problems.push(figureProblem(figure, label, record))
    }
  }
  return problems
}

// Dates

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

// Draft checks

function tooLong(label: string, value: string, max: number): string | null {
  return value.trim().length === 0
    ? `${label} is empty.`
    : value.length > max
      ? `${label} is ${value.length} characters; the cap is ${max}.`
      : null
}

// Blank optional fields mean "not stated". Turn them into null so a model
// that writes "" instead of null is not flagged for it.
export function normalizeDraft(draft: ReceiptDraft): ReceiptDraft {
  const blankToNull = (value: string | null) =>
    value === null || value.trim().length === 0 ? null : value
  return {
    ...draft,
    whoIsAffected: blankToNull(draft.whoIsAffected),
    nextDeadline: {
      date: blankToNull(draft.nextDeadline.date),
      action: blankToNull(draft.nextDeadline.action),
    },
    videoBrief: {
      ...draft.videoBrief,
      angle: blankToNull(draft.videoBrief.angle),
    },
  }
}

// Checks a draft before any reviewer sees it. Returns plain problems; an
// empty list means the draft passed.
export function checkDraft(
  draft: ReceiptDraft,
  documentText: string,
): string[] {
  const problems: Array<string | null> = []
  problems.push(tooLong('Headline', draft.headline, LIMITS.headline))
  if (!RECEIPT_CATEGORIES.includes(draft.category)) {
    problems.push(`Category ${draft.category} is not allowed.`)
  }
  if (!RECEIPT_STATUSES.includes(draft.status)) {
    problems.push(`Status ${draft.status} is not allowed.`)
  }
  if (
    draft.tldrBullets.length === 0 ||
    draft.tldrBullets.length > LIMITS.maxBullets
  ) {
    problems.push(
      `There are ${draft.tldrBullets.length} bullets; allowed is 1 to ${LIMITS.maxBullets}.`,
    )
  }
  draft.tldrBullets.forEach((bullet, index) =>
    problems.push(tooLong(`Bullet ${index + 1}`, bullet, LIMITS.bullet)),
  )
  problems.push(
    tooLong('Money summary', draft.moneyImpact.summary, LIMITS.moneySummary),
  )
  const amount = draft.moneyImpact.amountUsd
  if (amount !== null) {
    // Signed like the record: a loss the record shows as ($5,000) is -5000.
    if (!Number.isFinite(amount)) {
      problems.push('moneyImpact.amountUsd is not a number.')
    } else if (!isWholeCents(amount)) {
      problems.push(
        `moneyImpact.amountUsd ${amount} is not a whole number of cents.`,
      )
    } else if (!amountMatchesText(amount, documentText)) {
      const cents = Math.round(amount * 100)
      problems.push(
        recordFigures(documentText).some((figure) => figure.cents === cents)
          ? `moneyImpact.amountUsd ${amount} is not an exact figure in the document. The record qualifies it or gives it as one of two amounts, so amountUsd must be null.`
          : `moneyImpact.amountUsd ${amount} does not match any dollar figure in the document.`,
      )
    }
  }
  if (draft.whoIsAffected !== null) {
    problems.push(
      tooLong('Who is affected', draft.whoIsAffected, LIMITS.whoIsAffected),
    )
  }
  if (
    draft.nextDeadline.date !== null &&
    !isCalendarDate(draft.nextDeadline.date)
  ) {
    problems.push(
      `nextDeadline.date ${draft.nextDeadline.date} is not a real YYYY-MM-DD date.`,
    )
  }
  if (draft.nextDeadline.action !== null) {
    problems.push(
      tooLong(
        'Deadline action',
        draft.nextDeadline.action,
        LIMITS.deadlineAction,
      ),
    )
  }
  if (
    !Number.isInteger(draft.citizenHeatScore) ||
    draft.citizenHeatScore < 1 ||
    draft.citizenHeatScore > 100
  ) {
    problems.push(
      `citizenHeatScore ${draft.citizenHeatScore} is not a whole number from 1 to 100.`,
    )
  }
  if (
    draft.heatSignals.length === 0 ||
    draft.heatSignals.length > LIMITS.maxSignals ||
    draft.heatSignals.some(
      (signal) =>
        !Object.prototype.hasOwnProperty.call(HEAT_SIGNAL_BANDS, signal),
    )
  ) {
    problems.push('heatSignals must list 1 to 4 rubric signals.')
  }
  problems.push(tooLong('Heat reason', draft.heatReason, LIMITS.heatReason))
  if (
    draft.citations.length < LIMITS.minCitations ||
    draft.citations.length > LIMITS.maxCitations
  ) {
    problems.push(
      `There are ${draft.citations.length} citations; allowed is ${LIMITS.minCitations} to ${LIMITS.maxCitations}.`,
    )
  }
  draft.citations.forEach((citation, index) => {
    const label = `Citation ${index + 1}`
    if (
      citation.quote.trim().length < LIMITS.minQuote ||
      citation.quote.length > LIMITS.maxQuote
    ) {
      problems.push(
        `${label} quote must be ${LIMITS.minQuote} to ${LIMITS.maxQuote} characters.`,
      )
    } else if (containsMarker(citation.quote)) {
      problems.push(`${label} quote includes a page or section marker.`)
    } else if (runsAcrossBreak(citation.quote, documentText)) {
      problems.push(`${label} quote runs across a page or section break.`)
    } else if (!appearsInRecord(citation.quote, documentText)) {
      problems.push(
        `${label} quote does not appear word for word in the document.`,
      )
    }
  })
  const { hook, beats, angle } = draft.videoBrief
  problems.push(tooLong('Video hook', hook, LIMITS.hook))
  if (hook.trim().split(/\s+/).length > LIMITS.hookWords) {
    problems.push(`Video hook is over ${LIMITS.hookWords} words.`)
  }
  if (beats.length < LIMITS.minBeats || beats.length > LIMITS.maxBeats) {
    problems.push(
      `There are ${beats.length} video beats; allowed is ${LIMITS.minBeats} to ${LIMITS.maxBeats}.`,
    )
  }
  beats.forEach((beat, index) => {
    problems.push(tooLong(`Beat ${index + 1}`, beat.text, LIMITS.beat))
    if (
      !Number.isInteger(beat.citationIndex) ||
      beat.citationIndex < 0 ||
      beat.citationIndex >= draft.citations.length
    ) {
      problems.push(
        `Beat ${index + 1} points at citation ${beat.citationIndex}, which does not exist.`,
      )
    }
  })
  if (angle !== null) {
    problems.push(tooLong('Video angle', angle, LIMITS.angle))
  }
  problems.push(...unmatchedDollarFigures(draft, documentText))
  return problems.filter((problem): problem is string => problem !== null)
}

// Review checks

export type ReviewCheck = {
  // Problems that keep the receipt from being verified.
  problems: string[]
  // Heat signals after the reviewer's corrections. A wrong signal changes
  // the ranking; it never blocks the receipt.
  signals: HeatSignal[]
  signalNotes: string[]
  statementsChecked: number
}

// A supporting passage needs real content: enough characters and at least
// two runs of letters or digits. "$1,250,000" passes. "." does not.
export const MIN_PASSAGE_CHARACTERS = 8
export const MIN_PASSAGE_WORDS = 2

// What the reviewer's spans may leave uncovered in a statement: whitespace
// and these punctuation marks, nothing else. No joining words. A dash, a
// parenthesis, "$", "%", and every letter and digit must sit inside a span,
// since each of them can change what a statement says ("-$5", "($5)", "5%").
// Even these marks must be covered when they sit right before a digit, since
// then they are part of the number: ".5%", "$.50", "'25".
export const UNCOVERED_ALLOWED = /^[\s.,;:!?"']*$/

type ReviewEntry = ReviewResult['results'][number]
type ReviewClaim = ReviewEntry['claims'][number]

export type SpanCoverage = {
  // Spans that do not appear in the statement text.
  missing: string[]
  // Stretches of the statement no span covers, other than allowed gaps.
  uncovered: string[]
}

// Code, not the reviewer, checks that the spans cover the statement.
//
// The rule (rounds 4 and 5). A span is an exact copy of part of the statement:
// spans are matched and gaps are measured against the original statement
// text, with no folding of quotes, dashes, or spaces, on word boundaries.
// Folding is only for matching passages against the record. A span that
// appears more than once covers its first occurrence that no identical
// span has taken yet. Spans may overlap and may come in any order. Every
// character outside all spans must be whitespace or one of
// UNCOVERED_ALLOWED, a gap with no whitespace in it that sits between two
// letters or digits is inside a word ("won't") and must be covered, and a
// mark right before a digit is part of the number (".5%") and must be
// covered. "in 2025." may leave its final period out.
export function spanCoverage(
  statementText: string,
  spans: readonly string[],
): SpanCoverage {
  const text = statementText
  const covered = new Array<boolean>(text.length).fill(false)
  const taken = new Map<string, Set<number>>()
  const missing: string[] = []
  for (const span of spans) {
    const matches = boundaryMatches(text, span)
    if (wordCount(span) === 0 || matches.length === 0) {
      missing.push(span)
      continue
    }
    const used = taken.get(span) ?? new Set<number>()
    const at = matches.find((index) => !used.has(index)) ?? matches[0]
    used.add(at)
    taken.set(span, used)
    covered.fill(true, at, at + span.length)
  }
  const uncovered: string[] = []
  for (let index = 0; index < text.length;) {
    if (covered[index]) {
      index += 1
      continue
    }
    let end = index
    while (end < text.length && !covered[end]) end += 1
    const gap = text.slice(index, end)
    const insideWord =
      !/\s/.test(gap) &&
      isWordCharacter(codePointBefore(text, index)) &&
      isWordCharacter(codePointAt(text, end))
    // A mark right before a digit is part of the number. Code points, so
    // the "." in ".𝟝%" counts.
    let frontOfNumber = false
    for (let at = index; at < end; at += 1) {
      if (
        !/\s/.test(text[at]) &&
        /^\p{N}/u.test(codePointAt(text, at + 1) ?? '')
      ) {
        frontOfNumber = true
      }
    }
    if (frontOfNumber) {
      uncovered.push(gap.trim())
    } else if (!UNCOVERED_ALLOWED.test(gap) || insideWord) {
      const trimmed = gap.replace(/^[\s.,;:!?"']+|[\s.,;:!?"']+$/g, '')
      uncovered.push(trimmed.length > 0 ? trimmed : gap)
    }
    index = end
  }
  return { missing, uncovered }
}

function passageProblem(
  statement: Statement,
  claim: ReviewClaim,
  documentText: string,
): string | null {
  const passage = claim.supportingPassage ?? ''
  const where = `"${claim.span}" (${statement.id})`
  if (
    passage.trim().length < MIN_PASSAGE_CHARACTERS ||
    wordCount(passage) < MIN_PASSAGE_WORDS
  ) {
    return `The reviewer's passage for ${where} is too short to support anything.`
  }
  if (!appearsInRecord(passage, documentText)) {
    return `The reviewer's passage for ${where} is not in the document.`
  }
  // A beat is checked against its own citation, not the whole record.
  if (
    statement.citedPassage !== undefined &&
    !appearsVerbatim(passage, statement.citedPassage)
  ) {
    return `The reviewer's passage for ${where} is not inside the beat's cited passage.`
  }
  return null
}

function claimProblems(
  statement: Statement,
  claim: ReviewClaim,
  documentText: string,
): string[] {
  if (claim.status !== 'supported') {
    return [
      `${claim.status === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): ${claim.span}${claim.note ? `. ${claim.note}` : ''}`,
    ]
  }
  const passage = passageProblem(statement, claim, documentText)
  return passage === null ? [] : [passage]
}

// A statement is supported only when its spans cover every word of it,
// each span is supported by a real passage of its own, and the verdict on
// its full text is supported.
function statementProblems(
  statement: Statement,
  entry: ReviewEntry,
  documentText: string,
): string[] {
  if (entry.claims.length === 0) {
    return [`The reviewer did not check ${statement.id}.`]
  }
  const coverage = spanCoverage(
    statement.text,
    entry.claims.map((claim) => claim.span),
  )
  const problems = [
    ...coverage.missing.map(
      (span) =>
        `The reviewer's span "${span}" for ${statement.id} is not in the statement.`,
    ),
    ...coverage.uncovered.map(
      (words) =>
        `The reviewer's spans for ${statement.id} leave out "${words}".`,
    ),
  ]
  problems.push(
    ...entry.claims.flatMap((claim) =>
      claimProblems(statement, claim, documentText),
    ),
  )
  if (entry.verdict !== 'supported') {
    problems.push(
      `${entry.verdict === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): the statement as written.${entry.verdictNote ? ` ${entry.verdictNote}` : ''}`,
    )
  }
  return problems
}

// Code owns coverage. The reviewer must answer exactly once for every
// statement it was sent and for nothing else. Heat signals are statements
// too: the reviewer confirms or rejects each signal the draft listed, and
// cannot add one.
export function checkReview(
  review: ReviewResult,
  statements: readonly Statement[],
  documentText: string,
): ReviewCheck {
  const sent = new Set(statements.map((statement) => statement.id))
  const answers = new Map<StatementId, ReviewEntry[]>()
  const problems: string[] = []
  const signalNotes: string[] = []
  const signals: HeatSignal[] = []
  for (const entry of review.results) {
    const seen = answers.get(entry.id)
    if (seen === undefined) answers.set(entry.id, [entry])
    else seen.push(entry)
  }
  for (const [id, entries] of answers) {
    if (!sent.has(id)) {
      problems.push(`The reviewer answered ${id}, which was not sent.`)
    } else if (entries.length > 1) {
      problems.push(`The reviewer answered ${id} more than once.`)
    }
  }
  for (const statement of statements) {
    const entries = answers.get(statement.id) ?? []
    const signal = signalOfStatement(statement.id)
    if (entries.length !== 1) {
      if (entries.length === 0) {
        problems.push(`The reviewer did not check ${statement.id}.`)
      }
      // Coverage problems block the receipt, so the signal is moot.
      if (signal !== null) signals.push(signal)
      continue
    }
    const failures = statementProblems(statement, entries[0], documentText)
    if (signal === null) {
      problems.push(...failures)
    } else if (failures.length > 0) {
      signalNotes.push(`Dropped heat signal ${signal}: ${failures.join(' ')}`)
    } else {
      signals.push(signal)
    }
  }
  return {
    problems,
    signals,
    signalNotes,
    statementsChecked: statements.length,
  }
}

// The rule (round 6). The largest amount the receipt itself states, in
// dollars, measured by the record (C5). amountUsd must equal an exact
// record figure. A figure in the text counts only when it proves a minimum
// and every record figure it matched proves one too, and then only as much
// as the smallest of them: "$1.00 million" with $999,999 and $1,000,000 in
// the record counts as $999,999. An exact figure or a lower bound ("at
// least", "more than") proves its stated value. A pair proves only its
// smaller value. An estimate, an upper bound, or an unknown qualifier
// proves nothing, on either side.
const provesMinimum = (qualifier: Qualifier | null) =>
  qualifier === null || qualifier === 'atLeast' || qualifier === 'moreThan'

const minimumOf = (figure: RecordFigure) =>
  figure.pair === null
    ? figure.cents
    : Math.min(centsOf(figure.pair[0]), centsOf(figure.pair[1]))

export function largestStatedUsd(
  draft: ReceiptDraft,
  documentText: string,
): number {
  const record = recordFigures(documentText)
  let largestCents = 0
  const amount = draft.moneyImpact.amountUsd
  if (amount !== null && amountMatchesText(amount, documentText)) {
    largestCents = Math.round(amount * 100)
  }
  for (const { text } of readerFacingTexts(draft)) {
    for (const figure of dollarFigures(text)) {
      if (!provesMinimum(figure.qualifier)) continue
      const matches = compatibleRecordFigures(figure, record)
      if (matches.length === 0) continue
      const proven = matches.map((match) =>
        provesMinimum(match.qualifier) ? minimumOf(match) : -Infinity,
      )
      largestCents = Math.max(largestCents, Math.min(...proven))
    }
  }
  return largestCents / 100
}

// Drops a threshold signal, such as contract_over_100k, when the receipt
// states no record amount at or over its threshold.
export function applySignalMinimums(
  signals: readonly HeatSignal[],
  draft: ReceiptDraft,
  documentText: string,
): { signals: HeatSignal[]; notes: string[] } {
  const largest = largestStatedUsd(draft, documentText)
  const kept: HeatSignal[] = []
  const notes: string[] = []
  for (const signal of signals) {
    const minimum = HEAT_SIGNAL_MINIMUM_USD[signal]
    if (minimum !== undefined && largest < minimum) {
      notes.push(
        `Dropped heat signal ${signal}: the receipt states no amount of ${formatUsd(minimum)} or more.`,
      )
    } else {
      kept.push(signal)
    }
  }
  return { signals: kept, notes }
}

export type ReviewDecision = {
  reviewState: ReviewState
  reviewNotes: string
  heat: HeatDecision
}

export type ReviewInput =
  | { kind: 'finished'; result: ReviewResult }
  | { kind: 'failed'; detail: string }
  | { kind: 'skipped' }

function heatNote(heat: HeatDecision): string | null {
  return heat.clamped
    ? `Heat score ${heat.modelScore} was clamped to ${heat.score} to fit the ${heat.strongest} band.`
    : null
}

// verified needs a clean draft, a finished review that answers for every
// statement, and every claim supported by text that is really there.
export function decideReviewState(input: {
  draft: ReceiptDraft
  draftProblems: string[]
  statements: readonly Statement[]
  review: ReviewInput
  documentText: string
}): ReviewDecision {
  const draftSignals = applySignalMinimums(
    input.draft.heatSignals,
    input.draft,
    input.documentText,
  )
  const draftHeat = enforceHeatBand(
    input.draft.citizenHeatScore,
    draftSignals.signals,
  )
  const join = (parts: Array<string | null>) =>
    parts.filter((part): part is string => part !== null).join(' ')
  if (input.draftProblems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: join([
        `Failed checks before review: ${input.draftProblems.join(' ')}`,
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'skipped') {
    return {
      reviewState: 'pending',
      reviewNotes: join([
        'Review has not run yet.',
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'failed') {
    return {
      reviewState: 'pending',
      reviewNotes: join([
        `Review did not finish: ${input.review.detail}`,
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  const checked = checkReview(
    input.review.result,
    input.statements,
    input.documentText,
  )
  const minimums = applySignalMinimums(
    checked.signals,
    input.draft,
    input.documentText,
  )
  const heat = enforceHeatBand(input.draft.citizenHeatScore, minimums.signals)
  const tail = [...checked.signalNotes, ...minimums.notes, heatNote(heat)]
  if (checked.problems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: join([...checked.problems, ...tail]),
      heat,
    }
  }
  return {
    reviewState: 'verified',
    reviewNotes: join([
      `All ${checked.statementsChecked} statements matched the document.`,
      ...tail,
    ]),
    heat,
  }
}

export function slugify(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\$/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const trimmed = base.slice(0, LIMITS.slug - 8).replace(/-+$/, '')
  return trimmed.length > 0 ? trimmed : 'receipt'
}

export function isValidSlug(slug: string): boolean {
  return slug.length <= LIMITS.slug && SLUG_PATTERN.test(slug)
}
