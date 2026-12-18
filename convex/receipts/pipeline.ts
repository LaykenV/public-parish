import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { ActionCtx } from '../_generated/server'
import { internalAction } from '../_generated/server'
import { completeStructured } from '../ai/provider'
import type { ReasoningEffort } from '../ai/types'
import { hasPaymentDetails, PAYMENT_HOLD } from '../pipeline/segmentsSensitive'
import type { ReceiptDraft } from '../validators'
import { reviewState } from '../validators'
import { triageDocument } from './triageGate'
import {
  buildExtractionMessages,
  buildRepairMessage,
  buildSummaryMessage,
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_PROMPT_VERSION,
  extractionResult,
  MAX_RECEIPTS_PER_DOCUMENT,
  SUMMARY_JSON_SCHEMA,
  summaryResult,
} from './extractionPrompt'
import type { ExtractionResult, FailedDraft } from './extractionPrompt'
import {
  buildReviewMessages,
  REVIEW_JSON_SCHEMA,
  REVIEW_PROMPT_VERSION,
  reviewResult,
} from './reviewPrompt'
import type { ReviewResult } from './reviewPrompt'
import { deriveCitations } from './locators'
import { draftStatements } from './statements'
import type { Statement } from './statements'
import type { documentForPipeline } from './store'
import {
  checkDraft,
  checkPlainSummary,
  checkReview,
  decideReviewState,
  EMPTY_SUMMARY_PROBLEM,
  FAILED_CHECKS_PREFIX,
  normalizeDraft,
  slugify,
} from './validation'
import type { ReviewDecision, ReviewInput } from './validation'

type PipelineDocument = Infer<typeof documentForPipeline>

// Measured on 2026-12-10 over the golden set across direct Gemini 4 Neon,
// Gemini 4 Hydrogen, and Meta Muse Ember 1.1: 'low' effort verified 3/3
// receipts with zero checkDraft errors while keeping thinking tokens low.
// Review uses 'high' effort on Muse Ember 1.1: live tests showed 'high' runs
// in ~3s at ~$0.001/review while eliminating structured-verdict flips seen at
// 'low' and 'medium'.
export const EXTRACTION_REASONING_EFFORT: ReasoningEffort = 'low'
export const REVIEW_REASONING_EFFORT: ReasoningEffort = 'high'
export const EXTRACTION_MAX_COMPLETION_TOKENS = 24_000
export const REVIEW_MAX_COMPLETION_TOKENS = 16_000

export const pipelineSummary = v.object({
  status: v.union(
    v.literal('extracted'),
    v.literal('no_receipts'),
    v.literal('failed'),
    v.literal('skipped'),
  ),
  detail: v.optional(v.string()),
  receipts: v.array(
    v.object({
      receiptId: v.id('receipts'),
      slug: v.string(),
      reviewState,
      reviewNotes: v.string(),
    }),
  ),
})
type PipelineSummary = Infer<typeof pipelineSummary>

// Wave 3 ingestion calls this for each new document.
export const processDocument = internalAction({
  args: { documentId: v.id('sourceDocuments') },
  returns: pipelineSummary,
  handler: async (ctx, args) => await processDocumentWith(ctx, args.documentId),
})

export type ProcessOptions = { extractionEffort?: ReasoningEffort }

export async function processDocumentWith(
  ctx: ActionCtx,
  documentId: Id<'sourceDocuments'>,
  options: ProcessOptions = {},
): Promise<PipelineSummary> {
  const attemptId = randomCode()
  const claimed = await ctx.runMutation(internal.receipts.store.claimDocument, {
    documentId,
    attemptId,
  })
  if (!claimed) {
    return {
      status: 'skipped',
      detail:
        'The document is missing, already running, or already has receipts.',
      receipts: [],
    }
  }
  const complete = async (
    status: 'extracted' | 'no_receipts' | 'failed',
    detail: string | undefined,
    receipts: SavedDraft[] = [],
  ): Promise<PipelineSummary> => {
    const saved = await ctx.runMutation(
      internal.receipts.store.completeDocument,
      {
        documentId,
        attemptId,
        status,
        ...(detail === undefined ? {} : { detail }),
        receipts,
      },
    )
    if (saved === null) {
      return {
        status: 'skipped',
        detail:
          'A newer run took over this document after its claim expired, so this run saved nothing.',
        receipts: [],
      }
    }
    return {
      status,
      ...(detail === undefined ? {} : { detail }),
      receipts: saved.map((row, index) => ({
        ...row,
        reviewState: receipts[index].receipt.reviewState,
        reviewNotes: receipts[index].receipt.reviewNotes,
      })),
    }
  }

  const document = await ctx.runQuery(internal.receipts.store.loadDocument, {
    documentId,
  })
  if (!document) {
    return await complete('failed', 'The document or its source is missing.')
  }

  let writerRole: 'MODEL_PRIMARY' | 'MODEL_STANDARD' = 'MODEL_PRIMARY'
  try {
    const triage = await triageDocument(ctx, document)
    if (triage.lane === 'archive_only') {
      return await complete(
        'no_receipts',
        `Archived for Ask only: ${triage.reason}`,
      )
    }
    writerRole =
      triage.lane === 'high_heat' ? 'MODEL_PRIMARY' : 'MODEL_STANDARD'
  } catch (error) {
    return await complete('failed', `Triage stopped: ${errorText(error)}`)
  }

  const effort = options.extractionEffort ?? EXTRACTION_REASONING_EFFORT
  let extraction: { result: ExtractionResult; modelId: string }
  try {
    const outcome = await extract(ctx, document, effort, [], writerRole)
    if (outcome.kind === 'failed') {
      return await complete('failed', outcome.detail)
    }
    extraction = outcome
  } catch (error) {
    return await complete('failed', `Extraction stopped: ${errorText(error)}`)
  }

  const firstDrafts = extraction.result.receipts
    .slice(0, MAX_RECEIPTS_PER_DOCUMENT)
    .map(normalizeDraft)
  if (firstDrafts.length === 0) {
    return await complete(
      'no_receipts',
      extraction.result.emptyReason ?? 'The model found nothing to report.',
    )
  }

  const drafts = await repairDrafts(
    ctx,
    document,
    firstDrafts,
    effort,
    writerRole,
  )
  const toSave: SavedDraft[] = []
  for (const draft of drafts) {
    const reviewed = await reviewAndDecide(ctx, document, draft)
    toSave.push({
      baseSlug: slugify(draft.headline),
      receipt: receiptFields(document, draft, extraction.modelId, reviewed),
    })
  }
  try {
    // One mutation saves every receipt and the document status together.
    return await complete('extracted', undefined, toSave)
  } catch (error) {
    return await complete(
      'failed',
      `Saving receipts failed: ${errorText(error)}`,
    )
  }
}

type SavedDraft = {
  baseSlug: string
  receipt: ReturnType<typeof receiptFields>
}

// One repair round, never a loop. Drafts that fail code checks go back to
// the extraction model once, in one call for the document. A repaired draft
// that still fails is flagged by reviewAndDecide as before. Any failure here
// keeps the first drafts.
async function repairDrafts(
  ctx: ActionCtx,
  document: PipelineDocument,
  drafts: ReceiptDraft[],
  effort: ReasoningEffort,
  writerRole: 'MODEL_PRIMARY' | 'MODEL_STANDARD' = 'MODEL_PRIMARY',
): Promise<ReceiptDraft[]> {
  const failed = drafts.flatMap((draft, index) => {
    const problems = checkDraft(draft, document.text)
    return problems.length === 0 ? [] : [{ index, draft, problems }]
  })
  if (failed.length === 0) return drafts
  try {
    const outcome = await extract(
      ctx,
      document,
      effort,
      failed.map(({ draft, problems }) => ({ draft, problems })),
      writerRole,
    )
    if (outcome.kind === 'failed') return drafts
    const fixed = outcome.result.receipts
    if (fixed.length !== failed.length) return drafts
    const repaired = [...drafts]
    failed.forEach(({ index }, at) => {
      repaired[index] = normalizeDraft(fixed[at])
    })
    return repaired
  } catch {
    return drafts
  }
}

async function extract(
  ctx: ActionCtx,
  document: PipelineDocument,
  reasoningEffort: ReasoningEffort,
  failed: FailedDraft[] = [],
  writerRole: 'MODEL_PRIMARY' | 'MODEL_STANDARD' = 'MODEL_PRIMARY',
): Promise<
  | { kind: 'ok'; result: ExtractionResult; modelId: string }
  | { kind: 'failed'; detail: string }
> {
  if (hasPaymentDetails(document) || hasPaymentDetails(failed))
    return { kind: 'failed', detail: PAYMENT_HOLD }
  const fence = randomCode()
  const outcome = await completeStructured({
    ctx,
    label: {
      scope: 'sources',
      role: writerRole,
      purpose: 'receipt_extraction',
      documentId: document.documentId,
    },
    request: {
      messages: [
        ...buildExtractionMessages(
          {
            sourceName: document.sourceName,
            jurisdictionSlug: document.jurisdictionSlug,
            sourceCategory: document.sourceCategory,
            title: document.title,
            url: document.url,
            publishedDate: document.publishedDate,
            text: document.text,
            textTruncated: document.textTruncated,
          },
          fence,
        ),
        ...(failed.length === 0 ? [] : [buildRepairMessage(failed, fence)]),
      ],
      schemaName: 'receipt_extraction',
      jsonSchema: EXTRACTION_JSON_SCHEMA,
      reasoningEffort,
      maxCompletionTokens: EXTRACTION_MAX_COMPLETION_TOKENS,
    },
    responseValidator: extractionResult,
  })
  if (outcome.outcome === 'failed') {
    return {
      kind: 'failed',
      detail: `Extraction ${outcome.failure.kind}: ${outcome.failure.detail}`,
    }
  }
  return {
    kind: 'ok',
    result: outcome.result.parsed as ExtractionResult,
    modelId: outcome.result.modelId,
  }
}

export type ReviewedDraft = {
  decision: ReviewDecision
  reviewModel: string | null
}

// Checks the draft in code, sends the statements of a clean draft to the
// reviewer, then checks the reviewer's answer in code. A reviewer failure
// leaves the receipt pending.
export async function reviewAndDecide(
  ctx: ActionCtx,
  document: Pick<PipelineDocument, 'documentId' | 'text' | 'title'>,
  draft: ReceiptDraft,
  // A receipt saved before the summary existed has none. Its retry is not
  // flagged for that.
  options: { summaryOptional?: boolean } = {},
): Promise<ReviewedDraft> {
  const statements = draftStatements(draft)
  const draftProblems =
    hasPaymentDetails(document) || hasPaymentDetails(draft)
      ? [PAYMENT_HOLD]
      : checkDraft(draft, document.text).filter(
          (problem) =>
            !(options.summaryOptional && problem === EMPTY_SUMMARY_PROBLEM),
        )
  const decide = (review: ReviewInput) =>
    decideReviewState({
      draft,
      draftProblems,
      statements,
      review,
      documentText: document.text,
    })
  if (draftProblems.length > 0) {
    return { decision: decide({ kind: 'skipped' }), reviewModel: null }
  }
  const { review, reviewModel } = await runReviewer(ctx, document, statements)
  return { decision: decide(review), reviewModel }
}

// One call to the reviewer, which never runs on the extraction model.
async function runReviewer(
  ctx: ActionCtx,
  document: Pick<PipelineDocument, 'documentId' | 'text' | 'title'>,
  statements: Statement[],
): Promise<{ review: ReviewInput; reviewModel: string | null }> {
  try {
    const outcome = await completeStructured({
      ctx,
      label: {
        scope: 'sources',
        role: 'MODEL_REVIEW',
        purpose: 'receipt_review',
        documentId: document.documentId,
      },
      request: {
        messages: buildReviewMessages(
          document.text,
          statements,
          randomCode(),
          document.title,
        ),
        schemaName: 'receipt_review',
        jsonSchema: REVIEW_JSON_SCHEMA,
        reasoningEffort: REVIEW_REASONING_EFFORT,
        maxCompletionTokens: REVIEW_MAX_COMPLETION_TOKENS,
      },
      responseValidator: reviewResult,
    })
    if (outcome.outcome === 'success') {
      return {
        review: {
          kind: 'finished',
          result: outcome.result.parsed as ReviewResult,
        },
        reviewModel: outcome.result.modelId,
      }
    }
    return {
      review: {
        kind: 'failed',
        detail: `${outcome.failure.kind}: ${outcome.failure.detail}`,
      },
      reviewModel: outcome.failure.modelId,
    }
  } catch (error) {
    return {
      review: { kind: 'failed', detail: errorText(error) },
      reviewModel: null,
    }
  }
}

export function receiptFields(
  document: PipelineDocument,
  draft: ReceiptDraft,
  extractionModel: string,
  reviewed: ReviewedDraft,
) {
  return {
    sourceId: document.sourceId,
    documentId: document.documentId,
    ...reviewedFields(document, draft, extractionModel, reviewed),
  }
}

// The shadow reader keeps evidence by version and span. Build the same
// receipt without creating substitute public document or source IDs.
export function reviewedFields(
  document: Pick<
    PipelineDocument,
    'sourceName' | 'jurisdictionSlug' | 'title' | 'text' | 'url'
  >,
  draft: ReceiptDraft,
  extractionModel: string,
  reviewed: ReviewedDraft,
) {
  const { decision } = reviewed
  return {
    jurisdictionSlug: document.jurisdictionSlug,
    category: draft.category,
    headline: draft.headline,
    ...(draft.plainEnglishSummary.trim().length === 0
      ? {}
      : { plainEnglishSummary: draft.plainEnglishSummary }),
    tldrBullets: draft.tldrBullets,
    moneyImpact: {
      summary: draft.moneyImpact.summary,
      ...(draft.moneyImpact.items.length
        ? { items: draft.moneyImpact.items }
        : {}),
      ...(draft.moneyImpact.amountUsd === null
        ? {}
        : { amountUsd: draft.moneyImpact.amountUsd }),
    },
    ...(draft.whoIsAffected === null
      ? {}
      : { whoIsAffected: draft.whoIsAffected }),
    status: draft.status,
    nextDeadline: {
      ...(draft.nextDeadline.date === null
        ? {}
        : { date: draft.nextDeadline.date }),
      ...(draft.nextDeadline.action === null
        ? {}
        : { action: draft.nextDeadline.action }),
    },
    citizenHeatScore: decision.heat.score,
    heatSignals: decision.heat.signals,
    heatReason: draft.heatReason,
    heatModelScore: decision.heat.modelScore,
    heatModelSignals: draft.heatSignals,
    // Code finds the page or section from markers in the record. The model
    // never supplies it.
    citations: deriveCitations(draft.citations, {
      extractedText: document.text,
      url: document.url,
    }),
    videoBrief: {
      hook: draft.videoBrief.hook,
      beats: draft.videoBrief.beats,
      ...(draft.videoBrief.angle === null
        ? {}
        : { angle: draft.videoBrief.angle }),
    },
    reviewState: decision.reviewState,
    extractionModel,
    ...(reviewed.reviewModel === null
      ? {}
      : { reviewModel: reviewed.reviewModel }),
    reviewNotes: decision.reviewNotes.slice(0, 4_000),
    promptVersions: {
      extraction: EXTRACTION_PROMPT_VERSION,
      review: REVIEW_PROMPT_VERSION,
    },
    searchText: [
      draft.headline,
      draft.plainEnglishSummary,
      ...draft.tldrBullets,
      draft.moneyImpact.summary,
      ...draft.moneyImpact.items.map((item) => `${item.amount} ${item.label}`),
      draft.whoIsAffected ?? '',
      document.sourceName,
      document.title,
    ]
      .filter((part) => part.length > 0)
      .join('\n'),
  }
}

// Rebuilds the draft a stored receipt came from, for a review retry. The
// model's own heat score and signals go back in, so the retry checks the
// same draft the first attempt checked and the band is recomputed fresh.
// heatSignals is only what survived code's checks; a receipt whose one
// signal was dropped would otherwise come back with none and be flagged
// before review.
export function draftFromReceipt(receipt: Doc<'receipts'>): ReceiptDraft {
  return {
    headline: receipt.headline,
    category: receipt.category,
    plainEnglishSummary: receipt.plainEnglishSummary ?? '',
    tldrBullets: receipt.tldrBullets,
    moneyImpact: {
      amountUsd: receipt.moneyImpact.amountUsd ?? null,
      summary: receipt.moneyImpact.summary,
      items: receipt.moneyImpact.items ?? [],
    },
    whoIsAffected: receipt.whoIsAffected ?? null,
    status: receipt.status,
    nextDeadline: {
      date: receipt.nextDeadline.date ?? null,
      action: receipt.nextDeadline.action ?? null,
    },
    citizenHeatScore: receipt.heatModelScore,
    heatSignals: receipt.heatModelSignals ?? receipt.heatSignals,
    heatReason: receipt.heatReason,
    citations: receipt.citations.map(({ quote }) => ({ quote })),
    videoBrief: {
      hook: receipt.videoBrief.hook,
      beats: receipt.videoBrief.beats,
      angle: receipt.videoBrief.angle ?? null,
    },
  }
}

export const reviewRetrySummary = v.object({
  status: v.union(v.literal('reviewed'), v.literal('skipped')),
  reviewState: v.optional(reviewState),
  reviewNotes: v.optional(v.string()),
})

// Re-runs review for a receipt left pending by a reviewer failure, without
// extracting again. Wave 3 finds these with store.pendingReviews.
export const retryReview = internalAction({
  args: { receiptId: v.id('receipts') },
  returns: reviewRetrySummary,
  handler: async (ctx, args): Promise<Infer<typeof reviewRetrySummary>> =>
    await retryPendingReview(ctx, args.receiptId, false),
})

// A stored receipt's draft, reviewed against its record. A receipt saved
// before the summary existed is not flagged for having none.
async function reviewStoredReceipt(
  ctx: ActionCtx,
  found: {
    receipt: Doc<'receipts'>
    documentText: string
    documentTitle: string
  },
): Promise<ReviewedDraft> {
  return await reviewAndDecide(
    ctx,
    {
      documentId: found.receipt.documentId,
      text: found.documentText,
      title: found.documentTitle,
    },
    draftFromReceipt(found.receipt),
    { summaryOptional: found.receipt.plainEnglishSummary === undefined },
  )
}

async function retryPendingReview(
  ctx: ActionCtx,
  receiptId: Id<'receipts'>,
  includeFlagged: boolean,
): Promise<Infer<typeof reviewRetrySummary>> {
  const attemptId = randomCode()
  const found = await ctx.runMutation(
    internal.receipts.store.claimPendingReview,
    { receiptId, attemptId, includeFlagged },
  )
  if (!found) return { status: 'skipped' }
  const reviewed = await reviewStoredReceipt(ctx, found)
  const { decision } = reviewed
  const applied = await ctx.runMutation(
    internal.receipts.store.applyRetriedReview,
    {
      receiptId,
      attemptId,
      reviewState: decision.reviewState,
      reviewNotes: decision.reviewNotes.slice(0, 4_000),
      ...(reviewed.reviewModel === null
        ? {}
        : { reviewModel: reviewed.reviewModel }),
      citizenHeatScore: decision.heat.score,
      heatSignals: decision.heat.signals,
      reviewPromptVersion: REVIEW_PROMPT_VERSION,
    },
  )
  if (!applied) return { status: 'skipped' }
  return {
    status: 'reviewed',
    reviewState: decision.reviewState,
    reviewNotes: decision.reviewNotes,
  }
}

export const flaggedReviewSummary = v.object({
  status: v.union(
    v.literal('reviewed'),
    v.literal('previewed'),
    v.literal('skipped'),
  ),
  reviewState: v.optional(reviewState),
  reviewNotes: v.optional(v.string()),
})

// Reviews a flagged receipt again under the current prompt and checks,
// without extracting again, so a receipt an older prompt flagged can
// publish. If the reviewer fails, the receipt is left pending, and running
// this again picks it up. With dryRun the receipt is not changed: the
// decision is only returned. A draft that fails the code checks is flagged
// again before any model call, which costs nothing. Anything else, a dry
// run included, spends one review from the sources allowance and logs it.
//   npx convex run receipts/pipeline:reviewFlaggedAgain '{"receiptId":"...","dryRun":true}'
export const reviewFlaggedAgain = internalAction({
  args: { receiptId: v.id('receipts'), dryRun: v.optional(v.boolean()) },
  returns: flaggedReviewSummary,
  handler: async (ctx, args): Promise<Infer<typeof flaggedReviewSummary>> => {
    if (!args.dryRun) return await retryPendingReview(ctx, args.receiptId, true)
    const found = await ctx.runQuery(internal.receipts.store.flaggedReview, {
      receiptId: args.receiptId,
    })
    if (!found) return { status: 'skipped' }
    const { decision } = await reviewStoredReceipt(ctx, found)
    return {
      status: 'previewed',
      reviewState: decision.reviewState,
      reviewNotes: decision.reviewNotes,
    }
  },
})

export const flaggedRepairSummary = v.object({
  status: v.union(
    v.literal('repaired'),
    v.literal('failed'),
    v.literal('skipped'),
  ),
  detail: v.optional(v.string()),
  slug: v.optional(v.string()),
  reviewState: v.optional(reviewState),
  reviewNotes: v.optional(v.string()),
})
type FlaggedRepairSummary = Infer<typeof flaggedRepairSummary>

// The reviewer's notes for a flagged receipt, as one problem the
// extraction model can act on. A receipt that failed the code checks has
// no reviewer notes; checkDraft gives those problems fresh.
function reviewerProblem(receipt: Doc<'receipts'>): string[] {
  const notes = (receipt.reviewNotes ?? '').trim()
  if (notes.length === 0 || notes.startsWith(FAILED_CHECKS_PREFIX)) return []
  return [
    `A fact-checker compared this receipt with the record and rejected it. Rewrite the parts it names so they say only what the record says: ${notes.slice(0, 2_000)}`,
  ]
}

function sharesCitation(before: ReceiptDraft, after: ReceiptDraft): boolean {
  const squash = (quote: string) => quote.replace(/\s+/g, ' ').trim()
  const cited = new Set(before.citations.map(({ quote }) => squash(quote)))
  return after.citations.some(({ quote }) => cited.has(squash(quote)))
}

// Sends a flagged receipt back to the extraction model once, with the
// problems that flagged it, then runs the new draft through the same code
// checks and reviewer as a new receipt. The result is saved over the
// flagged receipt, so one that now passes publishes and one that does not
// stays flagged with fresh notes. If the model returns no usable draft the
// receipt goes back to flagged unchanged. A receipt left pending by a
// reviewer failure is picked up by reviewFlaggedAgain. Spends one
// extraction and up to one review from the sources allowance.
//   npx convex run receipts/pipeline:repairFlagged '{"receiptId":"..."}'
export const repairFlagged = internalAction({
  args: { receiptId: v.id('receipts') },
  returns: flaggedRepairSummary,
  handler: async (ctx, args): Promise<FlaggedRepairSummary> => {
    const attemptId = randomCode()
    const claimed = await ctx.runMutation(
      internal.receipts.store.claimPendingReview,
      { receiptId: args.receiptId, attemptId, flaggedOnly: true },
    )
    if (!claimed) return { status: 'skipped' }
    const release = async (detail: string): Promise<FlaggedRepairSummary> => {
      await ctx.runMutation(internal.receipts.store.releaseRepairClaim, {
        receiptId: args.receiptId,
        attemptId,
      })
      return { status: 'failed', detail }
    }
    const { receipt } = claimed
    const document = await ctx.runQuery(internal.receipts.store.loadDocument, {
      documentId: receipt.documentId,
    })
    if (!document)
      return await release('The document or its source is missing.')

    if (hasPaymentDetails(document) || hasPaymentDetails(receipt))
      return await release(PAYMENT_HOLD)
    const oldDraft = draftFromReceipt(receipt)
    const problems = [
      ...checkDraft(oldDraft, document.text),
      ...reviewerProblem(receipt),
    ]
    if (problems.length === 0) {
      return await release('Nothing is recorded as wrong with this receipt.')
    }
    let draft: ReceiptDraft
    let modelId: string
    try {
      const outcome = await extract(
        ctx,
        document,
        EXTRACTION_REASONING_EFFORT,
        [{ draft: oldDraft, problems }],
      )
      if (outcome.kind === 'failed') return await release(outcome.detail)
      if (outcome.result.receipts.length !== 1) {
        return await release(
          `The model returned ${outcome.result.receipts.length} receipts, not one.`,
        )
      }
      draft = normalizeDraft(outcome.result.receipts[0])
      modelId = outcome.modelId
    } catch (error) {
      return await release(`Extraction stopped: ${errorText(error)}`)
    }
    // A record can hold several items. A repair that cites none of the
    // passages the old draft cited may be about another item, and saving it
    // would publish a second receipt for that one.
    if (!sharesCitation(oldDraft, draft)) {
      return await release(
        'The new draft cites none of the passages the old one cited, so it may be about a different item.',
      )
    }

    let slug: string | null
    let reviewed: ReviewedDraft
    try {
      reviewed = await reviewAndDecide(ctx, document, draft)
      slug = await ctx.runMutation(internal.receipts.store.applyRepairedDraft, {
        receiptId: args.receiptId,
        attemptId,
        baseSlug: slugify(draft.headline),
        receipt: receiptFields(document, draft, modelId, reviewed),
      })
    } catch (error) {
      return await release(`Saving the repair failed: ${errorText(error)}`)
    }
    if (slug === null) {
      // The models already ran, so this is not a skip.
      return {
        status: 'failed',
        detail:
          'The claim on this receipt was lost before the repair could be saved, so nothing was saved.',
      }
    }
    return {
      status: 'repaired',
      slug,
      reviewState: reviewed.decision.reviewState,
      reviewNotes: reviewed.decision.reviewNotes,
    }
  },
})

export const summaryBackfillResult = v.object({
  status: v.union(
    v.literal('updated'),
    v.literal('skipped'),
    v.literal('rejected'),
    v.literal('failed'),
  ),
  detail: v.string(),
})
type SummaryBackfillResult = Infer<typeof summaryBackfillResult>

// Writes the plain-English summary for one verified receipt saved before
// summaries existed. The receipt keeps its slug, citations, and every other
// field, so links from videos keep working. The extraction model writes
// only the summary, code checks its length and dollar figures, and the
// reviewer checks it against the record like any other statement. Nothing
// is saved unless all of that passes. Spends from the sources allowance.
//   npx convex run receipts/pipeline:backfillPlainSummary '{"receiptId":"..."}'
export const backfillPlainSummary = internalAction({
  args: { receiptId: v.id('receipts') },
  returns: summaryBackfillResult,
  handler: async (ctx, args): Promise<SummaryBackfillResult> =>
    await backfillSummaryFor(ctx, args.receiptId),
})

// The same for up to `limit` verified receipts with no summary, hottest
// first, one at a time.
//   npx convex run receipts/pipeline:backfillPlainSummaries '{"limit":10}'
export const backfillPlainSummaries = internalAction({
  args: { limit: v.number() },
  returns: v.object({
    updated: v.number(),
    rejected: v.number(),
    failed: v.number(),
    skipped: v.number(),
  }),
  handler: async (ctx, args) => {
    const ids = await ctx.runQuery(
      internal.receipts.store.receiptsMissingSummary,
      { limit: args.limit },
    )
    const counts = { updated: 0, rejected: 0, failed: 0, skipped: 0 }
    for (const receiptId of ids) {
      const result = await backfillSummaryFor(ctx, receiptId)
      counts[result.status] += 1
    }
    return counts
  },
})

async function backfillSummaryFor(
  ctx: ActionCtx,
  receiptId: Id<'receipts'>,
): Promise<SummaryBackfillResult> {
  const found = await ctx.runQuery(internal.receipts.store.receiptForSummary, {
    receiptId,
  })
  if (found === null) {
    return {
      status: 'skipped',
      detail: 'The receipt is missing, not verified, or already has a summary.',
    }
  }
  const { receipt, document } = found
  if (hasPaymentDetails(found))
    return { status: 'rejected', detail: PAYMENT_HOLD }
  const fence = randomCode()
  let summary: string
  try {
    const outcome = await completeStructured({
      ctx,
      label: {
        scope: 'sources',
        role: 'MODEL_PRIMARY',
        purpose: 'receipt_extraction',
        documentId: document.documentId,
      },
      request: {
        messages: [
          ...buildExtractionMessages(
            {
              sourceName: document.sourceName,
              jurisdictionSlug: document.jurisdictionSlug,
              sourceCategory: document.sourceCategory,
              title: document.title,
              url: document.url,
              publishedDate: document.publishedDate,
              text: document.text,
              textTruncated: document.textTruncated,
            },
            fence,
          ),
          buildSummaryMessage(draftFromReceipt(receipt), fence),
        ],
        schemaName: 'receipt_summary',
        jsonSchema: SUMMARY_JSON_SCHEMA,
        reasoningEffort: EXTRACTION_REASONING_EFFORT,
        maxCompletionTokens: EXTRACTION_MAX_COMPLETION_TOKENS,
      },
      responseValidator: summaryResult,
    })
    if (outcome.outcome === 'failed') {
      return {
        status: 'failed',
        detail: `Extraction ${outcome.failure.kind}: ${outcome.failure.detail}`,
      }
    }
    summary = (
      outcome.result.parsed as Infer<typeof summaryResult>
    ).plainEnglishSummary.trim()
  } catch (error) {
    return { status: 'failed', detail: errorText(error) }
  }

  const problems = checkPlainSummary(summary, document.text)
  if (problems.length > 0) {
    return { status: 'rejected', detail: problems.join(' ') }
  }
  const statements: Statement[] = [{ id: 'plain_summary', text: summary }]
  const { review } = await runReviewer(ctx, document, statements)
  if (review.kind !== 'finished') {
    return {
      status: 'failed',
      detail: review.kind === 'failed' ? review.detail : 'Review did not run.',
    }
  }
  const checked = checkReview(review.result, statements, document.text)
  if (checked.problems.length > 0) {
    return { status: 'rejected', detail: checked.problems.join(' ') }
  }
  const saved = await ctx.runMutation(internal.receipts.store.setPlainSummary, {
    receiptId,
    plainEnglishSummary: summary,
  })
  return saved
    ? { status: 'updated', detail: summary }
    : {
        status: 'skipped',
        detail: 'The receipt changed while the summary was written.',
      }
}

// A random code for attempt IDs and for the marker lines around untrusted
// text, so a document cannot fake the end of its own fence.
function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}
