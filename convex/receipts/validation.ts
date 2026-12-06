import {
  HEAT_SIGNAL_BANDS,
  RECEIPT_CATEGORIES,
  RECEIPT_STATUSES,
} from '../validators'
import type { ReceiptDraft, ReviewState } from '../validators'
import type { ReviewResult } from './reviewPrompt'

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
  beats: 3,
  beat: 200,
  angle: 220,
  maxSignals: 4,
  slug: 96,
} as const

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// Collapse every whitespace run to one space. NFKC also folds PDF ligatures
// such as "ﬁ" into plain letters. Nothing else changes, so a quote that
// passes is the document's own words.
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

export function appearsVerbatim(quote: string, documentText: string): boolean {
  const needle = normalizeForMatch(quote)
  return needle.length > 0 && normalizeForMatch(documentText).includes(needle)
}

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

// Every dollar figure the text states: "$1,250,000", "$1.25 million",
// "$450K", "1,250,000 dollars". Returned in whole cents.
export function dollarFiguresInCents(text: string): Set<number> {
  const figures = new Set<number>()
  const normalized = normalizeForMatch(text)
  const withSign =
    /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(thousand|million|billion|bn|mm|k|m|b)\b)?/gi
  const withWord =
    /\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(thousand|million|billion))?\s+dollars\b/gi
  for (const pattern of [withSign, withWord]) {
    for (const match of normalized.matchAll(pattern)) {
      // A group that did not match is undefined at runtime.
      const [, digits, fraction = '', unit = ''] = match
      const whole = digits.replaceAll(',', '')
      const value = Number(`${whole}${fraction}`)
      const scale = unit ? SCALE[unit.toLowerCase()] : 1
      if (Number.isFinite(value)) figures.add(Math.round(value * scale * 100))
    }
  }
  return figures
}

export function amountMatchesText(amountUsd: number, text: string): boolean {
  return dollarFiguresInCents(text).has(Math.round(amountUsd * 100))
}

function tooLong(label: string, value: string, max: number): string | null {
  return value.trim().length === 0
    ? `${label} is empty.`
    : value.length > max
      ? `${label} is ${value.length} characters; the cap is ${max}.`
      : null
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
  problems.push(
    tooLong('Who is affected', draft.whoIsAffected, LIMITS.whoIsAffected),
  )
  if (
    draft.nextDeadline.date !== null &&
    (!ISO_DATE.test(draft.nextDeadline.date) ||
      Number.isNaN(Date.parse(draft.nextDeadline.date)))
  ) {
    problems.push(
      `nextDeadline.date ${draft.nextDeadline.date} is not YYYY-MM-DD.`,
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
  if (beats.length !== LIMITS.beats) {
    problems.push(
      `There are ${beats.length} video beats; exactly ${LIMITS.beats} are required.`,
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
  problems.push(tooLong('Video angle', angle, LIMITS.angle))
  return problems.filter((problem): problem is string => problem !== null)
}

// Checks the reviewer's answer against the document. A reviewer that cites
// text that is not in the document does not count as support.
export function checkReview(
  review: ReviewResult,
  documentText: string,
): string[] {
  const problems: string[] = []
  if (review.checks.length === 0) {
    problems.push('The reviewer listed no claims to check.')
  }
  for (const check of review.checks) {
    if (check.status !== 'supported') {
      problems.push(
        `${check.status === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${check.field}): ${check.claim}${check.note ? `. ${check.note}` : ''}`,
      )
    } else if (
      check.supportingQuote === null ||
      !appearsVerbatim(check.supportingQuote, documentText)
    ) {
      problems.push(
        `The reviewer's quote for "${check.claim}" (${check.field}) is not in the document.`,
      )
    }
  }
  if (review.verdict !== 'verified') {
    problems.push(
      `Reviewer verdict: flagged${review.discrepancyNote ? `. ${review.discrepancyNote}` : ''}`,
    )
  }
  return problems
}

export type ReviewDecision = { reviewState: ReviewState; reviewNotes: string }

// verified needs a clean draft, a finished review with a verified verdict,
// and every reviewer check supported by text that is really there.
export function decideReviewState(input: {
  draftProblems: string[]
  review:
    | { kind: 'finished'; result: ReviewResult }
    | { kind: 'failed'; detail: string }
    | { kind: 'skipped' }
  documentText: string
}): ReviewDecision {
  if (input.draftProblems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: `Failed checks before review: ${input.draftProblems.join(' ')}`,
    }
  }
  if (input.review.kind === 'skipped') {
    return { reviewState: 'pending', reviewNotes: 'Review has not run yet.' }
  }
  if (input.review.kind === 'failed') {
    return {
      reviewState: 'pending',
      reviewNotes: `Review did not finish: ${input.review.detail}`,
    }
  }
  const problems = checkReview(input.review.result, input.documentText)
  if (problems.length > 0) {
    return { reviewState: 'flagged', reviewNotes: problems.join(' ') }
  }
  return {
    reviewState: 'verified',
    reviewNotes: `All ${input.review.result.checks.length} claims matched the document.`,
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
