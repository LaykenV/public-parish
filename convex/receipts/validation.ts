import {
  HEAT_SIGNAL_BANDS,
  HEAT_SIGNALS,
  RECEIPT_CATEGORIES,
  RECEIPT_STATUSES,
} from '../validators'
import type { HeatSignal, ReceiptDraft, ReviewState } from '../validators'
import type { HeatDecision } from './heat'
import { enforceHeatBand } from './heat'
import type { ReviewResult } from './reviewPrompt'
import type { Statement, StatementId } from './statements'
import { signalOfStatement } from './statements'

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
  pageOrSection: 80,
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

// Quote matching

// Targeted folds for text copied out of PDFs and web pages. Each one changes
// only spacing or punctuation, never a letter or a digit, so a quote that
// matches is still the document's own words. Superscripts and fraction glyphs
// are left alone on purpose: "10²" is not "102".
const FOLDS: Array<[RegExp, string]> = [
  // Soft hyphens and zero-width characters.
  [/\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g, ''],
  // Curly and straight single quotes and apostrophes, and the prime.
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  // Curly and straight double quotes, and the double prime.
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  // Hyphen and dash variants, and the minus sign.
  [/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-'],
  // PDF ligatures.
  [/\uFB00/g, 'ff'],
  [/\uFB01/g, 'fi'],
  [/\uFB02/g, 'fl'],
  [/\uFB03/g, 'ffi'],
  [/\uFB04/g, 'ffl'],
  [/\uFB05|\uFB06/g, 'st'],
  // Every whitespace run, non-breaking spaces included, becomes one space.
  [/\s+/g, ' '],
]

export function foldForMatch(text: string): string {
  let folded = text
  for (const [pattern, replacement] of FOLDS) {
    folded = folded.replace(pattern, replacement)
  }
  return folded.trim()
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHARACTER.test(character)
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= '0' && character <= '9'
}

// A match must not start or end inside a word or a number. "299,776" is not
// in "$6,299,776", and "$6,299" is not either.
function startsOnBoundary(haystack: string, at: number): boolean {
  const first = haystack[at]
  const before = haystack[at - 1]
  if (isWordCharacter(first) && isWordCharacter(before)) return false
  if (
    isDigit(first) &&
    (before === ',' || before === '.') &&
    isDigit(haystack[at - 2])
  ) {
    return false
  }
  return true
}

function endsOnBoundary(haystack: string, end: number): boolean {
  const last = haystack[end - 1]
  const after = haystack[end]
  if (isWordCharacter(last) && isWordCharacter(after)) return false
  if (
    isDigit(last) &&
    (after === ',' || after === '.') &&
    isDigit(haystack[end + 1])
  ) {
    return false
  }
  return true
}

export function appearsVerbatim(quote: string, documentText: string): boolean {
  const needle = foldForMatch(quote)
  if (needle.length === 0) return false
  const haystack = foldForMatch(documentText)
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) return false
    if (
      startsOnBoundary(haystack, at) &&
      endsOnBoundary(haystack, at + needle.length)
    ) {
      return true
    }
    from = at + 1
  }
}

// Dollar figures

const SCALE: Record<string, number> = {
  thousand: 1e3,
  k: 1e3,
  million: 1e6,
  m: 1e6,
  mm: 1e6,
  billion: 1e9,
  b: 1e9,
  bn: 1e9,
}

export type DollarFigure = {
  text: string
  cents: number
  // The rounding step the writing implies, in cents. "$6.3 million" is
  // written to the nearest $100,000; "$6,299,776" to the nearest dollar.
  stepCents: number
}

// Every dollar figure the text writes with a dollar sign or the word
// "dollars": "$1,250,000", "$1.25 million", "$450K", "1,250,000 dollars".
export function dollarFigures(text: string): DollarFigure[] {
  const figures: DollarFigure[] = []
  const normalized = foldForMatch(text)
  const withSign =
    /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(thousand|million|billion|bn|mm|k|m|b)\b)?/gi
  const withWord =
    /\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(thousand|million|billion))?\s+dollars\b/gi
  for (const pattern of [withSign, withWord]) {
    for (const match of normalized.matchAll(pattern)) {
      // A group that did not match is undefined at runtime.
      const [found, digits, fraction = '', unit = ''] = match
      const value = Number(`${digits.replaceAll(',', '')}${fraction}`)
      const scale = unit ? SCALE[unit.toLowerCase()] : 1
      if (!Number.isFinite(value)) continue
      const decimals = Math.max(fraction.length - 1, 0)
      figures.push({
        text: found.trim(),
        cents: Math.round(value * scale * 100),
        stepCents: Math.max(Math.round((scale * 100) / 10 ** decimals), 1),
      })
    }
  }
  return figures
}

export function dollarFiguresInCents(text: string): Set<number> {
  return new Set(dollarFigures(text).map((figure) => figure.cents))
}

// Financial tables often put a dollar sign only on the first and total rows:
//   Cash held for protested taxes $ 2,859,000
//   Cash held in escrow-overpaid taxes 343,996
// A run of labeled rows that each end in a comma-grouped amount counts as
// dollars when at least one row in the run carries a dollar sign.
const TABLE_ROW = /(\$\s?)?\(?(\d{1,3}(?:,\d{3})+)(\.\d{2})?\)?$/

function tableDollarCents(text: string): number[] {
  const found: number[] = []
  let run: Array<{ cents: number; hasSign: boolean }> = []
  const flush = () => {
    if (run.some((row) => row.hasSign)) {
      found.push(...run.map((row) => row.cents))
    }
    run = []
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = foldForMatch(rawLine)
    const match = TABLE_ROW.exec(line)
    const label = match ? line.slice(0, match.index) : ''
    if (match && /\p{L}/u.test(label)) {
      // A group that did not match is undefined at runtime.
      const [, sign = '', digits, fraction = ''] = match
      run.push({
        cents: Math.round(
          Number(`${digits.replaceAll(',', '')}${fraction}`) * 100,
        ),
        hasSign: sign.length > 0,
      })
    } else {
      flush()
    }
  }
  flush()
  return found
}

// The dollar amounts a record states, in whole cents.
export function recordDollarCents(text: string): Set<number> {
  return new Set([...dollarFiguresInCents(text), ...tableDollarCents(text)])
}

export function amountMatchesText(amountUsd: number, text: string): boolean {
  return recordDollarCents(text).has(Math.round(amountUsd * 100))
}

// A draft figure matches when it equals a record figure, or is that figure
// rounded to the step the draft writes it at: "$6.3 million" for
// "$6,299,776", "$2,052,240" for "$2,052,240.28".
export function figureMatchesRecord(
  figure: DollarFigure,
  recordCents: ReadonlySet<number>,
): boolean {
  for (const cents of recordCents) {
    if (cents === figure.cents) return true
    if (
      Math.round(cents / figure.stepCents) * figure.stepCents ===
      figure.cents
    )
      return true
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
// resident reads must be one the record states, or a plain rounding of one.
export function unmatchedDollarFigures(
  draft: ReceiptDraft,
  documentText: string,
): string[] {
  const recordCents = recordDollarCents(documentText)
  const problems: string[] = []
  for (const { label, text } of readerFacingTexts(draft)) {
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
    } else if (!appearsVerbatim(citation.quote, documentText)) {
      problems.push(
        `${label} quote does not appear word for word in the document.`,
      )
    }
    problems.push(
      tooLong(
        `${label} page or section`,
        citation.pageOrSection,
        LIMITS.pageOrSection,
      ),
    )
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

function claimProblem(
  id: StatementId,
  claim: ReviewResult['results'][number]['claims'][number],
  documentText: string,
): string | null {
  if (claim.status !== 'supported') {
    return `${claim.status === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${id}): ${claim.claim}${claim.note ? `. ${claim.note}` : ''}`
  }
  if (
    claim.supportingPassage === null ||
    !appearsVerbatim(claim.supportingPassage, documentText)
  ) {
    return `The reviewer's passage for "${claim.claim}" (${id}) is not in the document.`
  }
  return null
}

// Code owns coverage. Every statement needs at least one checked claim, and
// every claim needs a supporting passage that is really in the record.
export function checkReview(
  review: ReviewResult,
  statements: readonly Statement[],
  documentText: string,
): ReviewCheck {
  const claimsById = new Map<
    StatementId,
    ReviewResult['results'][number]['claims']
  >()
  for (const result of review.results) {
    claimsById.set(result.id, [
      ...(claimsById.get(result.id) ?? []),
      ...result.claims,
    ])
  }
  const problems: string[] = []
  const signalNotes: string[] = []
  const signals: HeatSignal[] = []
  for (const statement of statements) {
    const claims = claimsById.get(statement.id) ?? []
    const signal = signalOfStatement(statement.id)
    if (claims.length === 0) {
      problems.push(`The reviewer did not check ${statement.id}.`)
      if (signal !== null) signals.push(signal)
      continue
    }
    const failures = claims
      .map((claim) => claimProblem(statement.id, claim, documentText))
      .filter((problem): problem is string => problem !== null)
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
    if (appearsVerbatim(missed.supportingPassage, documentText)) {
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
  const draftHeat = enforceHeatBand(
    input.draft.citizenHeatScore,
    input.draft.heatSignals,
  )
  const join = (parts: Array<string | null>) =>
    parts.filter((part): part is string => part !== null).join(' ')
  if (input.draftProblems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: join([
        `Failed checks before review: ${input.draftProblems.join(' ')}`,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'skipped') {
    return {
      reviewState: 'pending',
      reviewNotes: join(['Review has not run yet.', heatNote(draftHeat)]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'failed') {
    return {
      reviewState: 'pending',
      reviewNotes: join([
        `Review did not finish: ${input.review.detail}`,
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
  const heat = enforceHeatBand(input.draft.citizenHeatScore, checked.signals)
  const tail = [...checked.signalNotes, heatNote(heat)]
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
