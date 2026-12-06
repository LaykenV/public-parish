import {
  HEAT_SIGNAL_BANDS,
  HEAT_SIGNAL_MINIMUM_USD,
  HEAT_SIGNALS,
  RECEIPT_CATEGORIES,
  RECEIPT_STATUSES,
} from '../validators'
import type { HeatSignal, ReceiptDraft, ReviewState } from '../validators'
import type { HeatDecision } from './heat'
import { enforceHeatBand } from './heat'
import type { ReviewResult } from './reviewPrompt'
import type { Statement, StatementId } from './statements'
import { formatUsd, signalOfStatement } from './statements'
import { appearsVerbatim, foldForMatch, wordCount } from './quotes'
import { containsMarker } from './locators'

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

// Dollar figures

const SCALE: Partial<Record<string, number>> = {
  thousand: 1e3,
  k: 1e3,
  million: 1e6,
  m: 1e6,
  mm: 1e6,
  mn: 1e6,
  billion: 1e9,
  b: 1e9,
  bn: 1e9,
}

export type DollarFigure = {
  text: string
  // Signed. A leading minus or accounting parentheses make it negative.
  cents: number
  // The rounding step the writing implies, in cents. "$6.3 million" is
  // written to the nearest $100,000; "$6,299,776" to the nearest dollar.
  stepCents: number
  // Where the figure sits in the folded text.
  start: number
  end: number
}

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?`
const SCALE_WORD = String.raw`(?:\s?(thousand|million|billion|bn|mm|mn|k|m|b)\b)?`
// One pattern, so a figure is never read twice. Groups:
// 1 "(", 2 leading minus, 3 minus after the currency, 4-6 a prefixed
// amount, 7-9 an amount followed by "dollars" or "USD", 10 ")".
const MONEY = new RegExp(
  String.raw`(\()?((?<![\w.,])-)?\s?(?:(?:US\$|\$|\bUSD\b)\s?(-)?\s?${NUMBER}${SCALE_WORD}|(?<![\w.,$])${NUMBER}${SCALE_WORD}\s?(?:dollars|USD)\b)(\))?`,
  'gi',
)
// Anything that marks money. Each one must sit inside a figure the parser
// read, or the text has money the checker cannot read.
const MONEY_MARK = /US\$|\$|\bUSD\b/gi

function readFigure(match: RegExpMatchArray): DollarFigure | null {
  // Groups that did not match are undefined at runtime.
  const groups = match as unknown as Array<string | undefined>
  const open = groups[1] !== undefined
  const close = groups[10] !== undefined
  const minus = groups[2] !== undefined || groups[3] !== undefined
  const digits = groups[4] ?? groups[7]
  const fraction = groups[5] ?? groups[8] ?? ''
  const unit = groups[6] ?? groups[9] ?? ''
  if (digits === undefined) return null
  const value = Number(`${digits.replaceAll(',', '')}${fraction}`)
  const scale = unit ? SCALE[unit.toLowerCase()] : 1
  if (!Number.isFinite(value) || scale === undefined) return null
  const negative = minus || (open && close)
  const decimals = Math.max(fraction.length - 1, 0)
  const cents = Math.round(value * scale * 100)
  const start = match.index ?? 0
  return {
    text: match[0].trim(),
    cents: negative && cents !== 0 ? -cents : cents,
    stepCents: Math.max(Math.round((scale * 100) / 10 ** decimals), 1),
    start,
    end: start + match[0].length,
  }
}

// Every dollar figure the text writes: "$1,250,000", "-$1.25 million",
// "($450K)", "USD 999", "1,250,000 dollars".
export function dollarFigures(text: string): DollarFigure[] {
  const figures: DollarFigure[] = []
  for (const match of foldForMatch(text).matchAll(MONEY)) {
    const figure = readFigure(match)
    if (figure !== null) figures.push(figure)
  }
  return figures
}

export function dollarFiguresInCents(text: string): Set<number> {
  return new Set(dollarFigures(text).map((figure) => figure.cents))
}

// Money marks the parser could not turn into a figure, such as a bare "$"
// or "USD" with no number after it. Returns a short snippet for each.
export function unreadableMoney(text: string): string[] {
  const folded = foldForMatch(text)
  const spans = dollarFigures(text)
  const found: string[] = []
  for (const mark of folded.matchAll(MONEY_MARK)) {
    const at = mark.index
    if (spans.some((span) => at >= span.start && at < span.end)) continue
    found.push(folded.slice(at, at + 16).trim())
  }
  return found
}

// Financial tables often put a dollar sign only on the first and total
// rows:
//   Cash held for protested taxes $ 2,859,000
//   Cash held in escrow-overpaid taxes 343,996
//   Total cash available for settlements $ 7,242,199
// An unprefixed number counts as dollars only inside such a table: a block
// of labeled rows with the same number of amount cells, one of them a
// "Total" row, where the first row or the total row has a dollar sign in
// the same column. A count or an ordinance number next to one dollar row
// does not count.
const TABLE_CELL = /^(\()?(-)?(\$)?(\d{1,3}(?:,\d{3})+)(\.\d{2})?(\))?$/

type TableRow = {
  label: string
  cells: Array<{ cents: number; hasSign: boolean }>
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
    const cents = Math.round(
      Number(`${groups[4]!.replaceAll(',', '')}${groups[5] ?? ''}`) * 100,
    )
    cells.unshift({
      cents: negative ? -cents : cents,
      hasSign: groups[3] !== undefined,
    })
  }
  const label = tokens.join(' ')
  return cells.length > 0 && /\p{L}/u.test(label) ? { label, cells } : null
}

function tableBlockCents(block: TableRow[]): number[] {
  const width = block[0].cells.length
  const total = block.find((row) => /^total\b/i.test(row.label))
  if (
    block.length < 2 ||
    total === undefined ||
    block.some((row) => row.cells.length !== width)
  ) {
    return []
  }
  const found: number[] = []
  for (let column = 0; column < width; column += 1) {
    if (block[0].cells[column].hasSign || total.cells[column].hasSign) {
      found.push(...block.map((row) => row.cells[column].cents))
    }
  }
  return found
}

function tableDollarCents(text: string): number[] {
  const found: number[] = []
  let block: TableRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const row = tableRow(line)
    if (row !== null) {
      block.push(row)
      continue
    }
    if (block.length > 0) found.push(...tableBlockCents(block))
    block = []
  }
  if (block.length > 0) found.push(...tableBlockCents(block))
  return found
}

// The signed dollar amounts a record states, in whole cents.
export function recordDollarCents(text: string): Set<number> {
  return new Set([...dollarFiguresInCents(text), ...tableDollarCents(text)])
}

export function amountMatchesText(amountUsd: number, text: string): boolean {
  return recordDollarCents(text).has(Math.round(amountUsd * 100))
}

// A draft figure matches a record figure when it equals it, or when it is
// that figure correctly rounded to the step the draft writes it at, is not
// zero, keeps at least two significant digits, and has the same sign.
// "$6.3 million" passes for "$6,299,776". "$6 million" and "$0 million" do
// not.
export function figureMatchesRecord(
  figure: DollarFigure,
  recordCents: ReadonlySet<number>,
): boolean {
  if (recordCents.has(figure.cents)) return true
  const size = Math.abs(figure.cents)
  if (size === 0) return false
  const significantDigits = Math.floor(Math.log10(size / figure.stepCents)) + 1
  if (significantDigits < 2) return false
  for (const cents of recordCents) {
    if (Math.sign(cents) !== Math.sign(figure.cents)) continue
    const rounded =
      Math.round(Math.abs(cents) / figure.stepCents) * figure.stepCents
    if (rounded === size) return true
  }
  return false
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
  const recordCents = recordDollarCents(documentText)
  const problems: string[] = []
  for (const { label, text } of readerFacingTexts(draft)) {
    for (const snippet of unreadableMoney(text)) {
      problems.push(
        `The ${label} has money the checker cannot read near "${snippet}".`,
      )
    }
    for (const figure of dollarFigures(text)) {
      if (!figureMatchesRecord(figure, recordCents)) {
        problems.push(
          `Dollar figure "${figure.text}" in the ${label} does not match any dollar figure in the record.`,
        )
      }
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
    if (!Number.isFinite(amount) || amount < 0) {
      problems.push('moneyImpact.amountUsd is not a positive number.')
    } else if (!amountMatchesText(amount, documentText)) {
      problems.push(
        `moneyImpact.amountUsd ${amount} does not match any dollar figure in the document.`,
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
    } else if (!appearsVerbatim(citation.quote, documentText)) {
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
// A claim must say something.
export const MIN_CLAIM_WORDS = 2

type ReviewEntry = ReviewResult['results'][number]
type ReviewClaim = ReviewEntry['claims'][number]

function passageProblem(
  statement: Statement,
  claim: ReviewClaim,
  documentText: string,
): string | null {
  const passage = claim.supportingPassage ?? ''
  const where = `"${claim.claim}" (${statement.id})`
  if (
    passage.trim().length < MIN_PASSAGE_CHARACTERS ||
    wordCount(passage) < MIN_PASSAGE_WORDS
  ) {
    return `The reviewer's passage for ${where} is too short to support anything.`
  }
  if (!appearsVerbatim(passage, documentText)) {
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
  const problems: string[] = []
  if (wordCount(claim.claim) < MIN_CLAIM_WORDS) {
    problems.push(
      `The reviewer gave a claim with no words for ${statement.id}.`,
    )
  }
  if (claim.status !== 'supported') {
    problems.push(
      `${claim.status === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): ${claim.claim}${claim.note ? `. ${claim.note}` : ''}`,
    )
    return problems
  }
  const passage = passageProblem(statement, claim, documentText)
  if (passage !== null) problems.push(passage)
  return problems
}

// A statement is supported only when the verdict on its full text is
// supported and every claim under it is supported by a real passage.
function statementProblems(
  statement: Statement,
  entry: ReviewEntry,
  documentText: string,
): string[] {
  if (entry.claims.length === 0) {
    return [`The reviewer did not check ${statement.id}.`]
  }
  const problems = entry.claims.flatMap((claim) =>
    claimProblems(statement, claim, documentText),
  )
  if (entry.verdict !== 'supported') {
    problems.push(
      `${entry.verdict === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): the statement as written.${entry.verdictNote ? ` ${entry.verdictNote}` : ''}`,
    )
  }
  return problems
}

// Code owns coverage. The reviewer must answer exactly once for every
// statement it was sent and for nothing else.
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
  for (const missed of review.missedSignals) {
    if (signals.includes(missed.signal)) continue
    if (!(HEAT_SIGNALS as readonly string[]).includes(missed.signal)) continue
    if (statements.some((s) => signalOfStatement(s.id) === missed.signal)) {
      // The draft listed it and the reviewer rejected it. Keep it dropped.
      continue
    }
    if (
      wordCount(missed.supportingPassage) >= MIN_PASSAGE_WORDS &&
      missed.supportingPassage.trim().length >= MIN_PASSAGE_CHARACTERS &&
      appearsVerbatim(missed.supportingPassage, documentText)
    ) {
      signals.push(missed.signal)
      signalNotes.push(`Added heat signal ${missed.signal} the draft missed.`)
    } else {
      signalNotes.push(
        `Ignored missed signal ${missed.signal}: its passage is not in the document.`,
      )
    }
  }
  return {
    problems,
    signals,
    signalNotes,
    statementsChecked: statements.length,
  }
}

// The largest amount the receipt itself states, in dollars: amountUsd and
// every figure in its reader-facing text. Those figures already passed the
// money backstop.
export function largestStatedUsd(draft: ReceiptDraft): number {
  let largest = draft.moneyImpact.amountUsd ?? 0
  for (const { text } of readerFacingTexts(draft)) {
    for (const figure of dollarFigures(text)) {
      largest = Math.max(largest, figure.cents / 100)
    }
  }
  return largest
}

// Drops a threshold signal, such as contract_over_100k, when the receipt
// states no amount at or over its threshold.
export function applySignalMinimums(
  signals: readonly HeatSignal[],
  draft: ReceiptDraft,
): { signals: HeatSignal[]; notes: string[] } {
  const largest = largestStatedUsd(draft)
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
  const draftSignals = applySignalMinimums(input.draft.heatSignals, input.draft)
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
  const minimums = applySignalMinimums(checked.signals, input.draft)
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
