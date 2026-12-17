import type { ActionCtx } from '../_generated/server'
import { internalAction } from '../_generated/server'
import { hasIndependentReview } from '../ai/models'
import { ModelConfigurationError } from '../ai/types'
import { MAX_RECEIPTS_PER_DOCUMENT } from '../receipts/extractionPrompt'
import { appearsInRecord, NOT_STATED, parseRecord } from '../receipts/locators'
import { reviewedFields } from '../receipts/pipeline'
import { boundaryMatches, foldForMatch } from '../receipts/quotes'
import type { ReviewResult } from '../receipts/reviewPrompt'
import { draftStatements } from '../receipts/statements'
import {
  amountMatchesText,
  checkDraft,
  decideReviewState,
  normalizeDraft,
} from '../receipts/validation'
import type { ReceiptDraft } from '../validators'
import {
  extractItem,
  modelIdentity,
  ModelStop,
  reviewItem,
  triageItem,
} from './modelCalls'
import { hasPaymentDetails, PAYMENT_HOLD } from './modelPrivacy'
import { modelInput, modelResult } from './modelSchema'
import type { ModelInput, ModelReceipt, ModelResult } from './modelSchema'
import { classifyDocument, forceReview } from './policy'
import { MAX_EVIDENCE_CHARS, statusEvidence } from './segments'

function checkEvidence(input: ModelInput) {
  if (hasPaymentDetails(input)) throw new ModelStop('held', PAYMENT_HOLD)
  const primary = input.itemText ?? input.text
  if (
    !input.title.trim() ||
    input.title.length > 1024 ||
    !input.sourceName.trim() ||
    input.sourceName.length > 512 ||
    input.url.length > 4096 ||
    !/^https?:\/\//i.test(input.url) ||
    !input.readerVersion.trim() ||
    input.text.length > MAX_EVIDENCE_CHARS ||
    primary.length > MAX_EVIDENCE_CHARS
  )
    throw new ModelStop(
      'held',
      'Incomplete or oversized item metadata or evidence.',
    )
  const all = parseRecord(input.text).segments.filter((part) => part.folded)
  const item = parseRecord(primary).segments.filter((part) => part.folded)
  if (
    !item.length ||
    all.some((s) => s.locator === NOT_STATED) ||
    item.some(
      (s) =>
        !all.some(
          (a) =>
            a.locator === s.locator && a.text.trimEnd() === s.text.trimEnd(),
        ),
    )
  ) {
    throw new ModelStop(
      'held',
      'The item needs complete evidence with original locators.',
    )
  }
}

// A heading or neighboring excerpt can explain a date or a column, but
// cannot be the sole evidence for this action or supply its dollar figure.
function evidenceProblems(input: ModelInput, draft: ReceiptDraft) {
  const primary = input.itemText ?? input.text
  const problems: string[] = []
  const { segments } = parseRecord(input.text)
  const citations = draft.citations
  if (!citations.some(({ quote }) => appearsInRecord(quote, primary))) {
    problems.push('No citation in the primary item.')
  }
  if (
    citations.some(({ quote }) => {
      const needle = foldForMatch(quote)
      return (
        segments.reduce(
          (count, s) => count + boundaryMatches(s.folded, needle).length,
          0,
        ) !== 1
      )
    })
  )
    problems.push('A quote has no unique source passage.')
  const { amountUsd, items } = draft.moneyImpact
  if (
    items.some(({ citationIndex }) => {
      const quote = citations[citationIndex]?.quote
      return !quote || !appearsInRecord(quote, primary)
    })
  ) {
    problems.push('A spending line cites evidence outside the primary item.')
  }
  if (amountUsd !== null && !amountMatchesText(amountUsd, primary)) {
    problems.push('The primary item does not establish the amount.')
  }
  if (
    classifyDocument(input) === 'agenda' &&
    ['approved', 'denied', 'completed'].includes(draft.status)
  ) {
    problems.push('An agenda alone cannot establish this outcome.')
  }
  return problems
}

function reviewProblems(
  input: ModelInput,
  review: ReviewResult,
  status: ReceiptDraft['status'],
) {
  if (input.itemText === undefined || input.text === input.itemText) return []
  const primary = input.itemText
  // A withdrawal or deferral heading may explain why a proposal remains
  // undecided. It cannot establish approval, denial, a figure or a subject.
  const scope =
    status === 'proposed' || status === 'ongoing'
      ? statusEvidence(input.text, primary)
      : primary
  const missing = review.results.some(
    ({ id, verdict, claims }) =>
      verdict === 'supported' &&
      (id === 'status' ||
        id === 'headline' ||
        id === 'money_amount' ||
        id.startsWith('item_')) &&
      !claims.some(
        (c) =>
          c.supportingPassage &&
          appearsInRecord(
            c.supportingPassage,
            id === 'status' ? scope : primary,
          ),
      ),
  )
  return missing
    ? ['The review places a central claim outside the primary item.']
    : []
}

function stopResult(fingerprint: string, error: unknown): ModelResult {
  if (error instanceof ModelStop) {
    return {
      fingerprint,
      disposition: error.disposition,
      reason: error.message,
      ...(error.retryAfterMs !== undefined && {
        retryAfterMs: error.retryAfterMs,
      }),
      verified: [],
      flagged: [],
    }
  }
  if (error instanceof ModelConfigurationError) {
    return {
      fingerprint,
      disposition: 'blocked',
      reason: 'Check model roles and provider credentials.',
      verified: [],
      flagged: [],
    }
  }
  // The job owner handles infrastructure failures. Replaying enters the
  // journal first, so even an interrupted action cannot repeat a charge.
  throw error
}

export async function runItemModels(
  ctx: ActionCtx,
  input: ModelInput,
): Promise<ModelResult> {
  let fingerprint = ''
  try {
    checkEvidence(input)
    const identity = await modelIdentity(input)
    fingerprint = identity.fingerprint
    const session = { ctx, input, identity }
    const gate = await triageItem(session)
    const forced =
      input.forceExtract ||
      forceReview(statusEvidence(input.text, input.itemText ?? input.text))
    // Reproducibly inspect about one in fifty archive decisions for misses.
    const sample = parseInt(fingerprint.slice(0, 8), 16) % 50 === 0
    if (gate.lane === 'archive_only' && !forced && !sample) {
      return {
        fingerprint,
        disposition: 'archived',
        reason: gate.reason,
        verified: [],
        flagged: [],
      }
    }

    const role = gate.lane === 'high_heat' ? 'MODEL_PRIMARY' : 'MODEL_STANDARD'
    const extraction = await extractItem(session, role)
    const { receipts, emptyReason } = extraction.result
    if (!receipts.length) {
      if (gate.lane === 'archive_only' && !forced && emptyReason?.trim()) {
        return {
          fingerprint,
          disposition: 'archived',
          reason: 'Archive sample returned no receipt.',
          verified: [],
          flagged: [],
        }
      }
      throw new ModelStop(
        'held',
        'No draft matched the item. Check the extraction and boundaries.',
      )
    }
    if (receipts.length > MAX_RECEIPTS_PER_DOCUMENT || emptyReason?.trim()) {
      throw new ModelStop(
        'held',
        'Extraction count or empty reason needs reconciliation.',
      )
    }
    const drafts = receipts.map(normalizeDraft)
    const failed = drafts.flatMap((draft, index) => {
      const problems = checkDraft(draft, input.text)
      return problems.length ? [{ index, draft, problems }] : []
    })
    if (failed.length) {
      const repair = await extractItem(
        session,
        role,
        failed.map(({ draft, problems }) => ({ draft, problems })),
      )
      if (
        repair.result.receipts.length === failed.length &&
        !repair.result.emptyReason?.trim()
      ) {
        failed.forEach(({ index }, at) => {
          drafts[index] = normalizeDraft(repair.result.receipts[at])
        })
      }
    }

    const verified: ModelReceipt[] = []
    const flagged: ModelReceipt[] = []
    const seen = new Set<string>()
    for (const draft of drafts) {
      const statements = draftStatements(draft)
      const draftProblems = checkDraft(draft, input.text)
      if (!draftProblems.length)
        draftProblems.push(...evidenceProblems(input, draft))
      const key = JSON.stringify([
        draft.status,
        draft.headline,
        draft.citations,
      ])
      if (seen.has(key)) draftProblems.push('Duplicate draft in this item.')
      seen.add(key)
      const review = draftProblems.length
        ? null
        : await reviewItem(session, statements)
      if (review) {
        if (!hasIndependentReview(extraction.modelId, review.modelId))
          draftProblems.push(
            'The stored model names do not establish independent review.',
          )
        draftProblems.push(
          ...reviewProblems(input, review.result, draft.status),
        )
      }
      const decision = decideReviewState({
        draft,
        draftProblems,
        statements,
        documentText: input.text,
        review: review
          ? { kind: 'finished', result: review.result }
          : { kind: 'skipped' },
      })
      const receipt = reviewedFields(input, draft, extraction.modelId, {
        decision,
        reviewModel: review?.modelId ?? null,
      })
      if (decision.reviewState === 'verified' && review) verified.push(receipt)
      else flagged.push(receipt)
    }
    return {
      fingerprint,
      verified,
      flagged,
      disposition: flagged.length ? 'held' : 'verified',
      reason: flagged.length
        ? 'One or more drafts need review.'
        : gate.lane === 'archive_only'
          ? 'Recovered a receipt from the archive lane.'
          : 'All drafts passed independent review and evidence checks.',
    }
  } catch (error) {
    return stopResult(fingerprint, error)
  }
}

export const run = internalAction({
  args: modelInput.fields,
  returns: modelResult,
  handler: runItemModels,
})
