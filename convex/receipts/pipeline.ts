import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import type { ActionCtx } from '../_generated/server'
import { internalAction } from '../_generated/server'
import { completeStructured } from '../ai/provider'
import type { ReceiptDraft } from '../validators'
import { reviewState } from '../validators'
import {
  buildExtractionMessages,
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_PROMPT_VERSION,
  extractionResult,
  MAX_RECEIPTS_PER_DOCUMENT,
} from './extractionPrompt'
import type { ExtractionResult } from './extractionPrompt'
import { enforceHeatBand } from './heat'
import {
  buildReviewMessages,
  REVIEW_JSON_SCHEMA,
  REVIEW_PROMPT_VERSION,
  reviewResult,
} from './reviewPrompt'
import type { ReviewResult } from './reviewPrompt'
import type { documentForPipeline } from './store'
import { checkDraft, decideReviewState, slugify } from './validation'
import type { ReviewDecision } from './validation'

type PipelineDocument = Infer<typeof documentForPipeline>

const EXTRACTION_MAX_COMPLETION_TOKENS = 24_000
const REVIEW_MAX_COMPLETION_TOKENS = 16_000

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

export async function processDocumentWith(
  ctx: ActionCtx,
  documentId: Id<'sourceDocuments'>,
): Promise<PipelineSummary> {
  const claimed = await ctx.runMutation(internal.receipts.store.claimDocument, {
    documentId,
  })
  if (!claimed) {
    return {
      status: 'skipped',
      detail:
        'The document is missing, already running, or already has receipts.',
      receipts: [],
    }
  }
  const document = await ctx.runQuery(internal.receipts.store.loadDocument, {
    documentId,
  })
  if (!document) {
    await finish(
      ctx,
      documentId,
      'failed',
      'The document or its source is missing.',
    )
    return {
      status: 'failed',
      detail: 'Missing document or source.',
      receipts: [],
    }
  }

  let extraction: { result: ExtractionResult; modelId: string }
  try {
    const outcome = await extract(ctx, document)
    if (outcome.kind === 'failed') {
      await finish(ctx, documentId, 'failed', outcome.detail)
      return { status: 'failed', detail: outcome.detail, receipts: [] }
    }
    extraction = outcome
  } catch (error) {
    const detail = `Extraction stopped: ${errorText(error)}`
    await finish(ctx, documentId, 'failed', detail)
    return { status: 'failed', detail, receipts: [] }
  }

  const drafts = extraction.result.receipts.slice(0, MAX_RECEIPTS_PER_DOCUMENT)
  if (drafts.length === 0) {
    const detail =
      extraction.result.emptyReason ?? 'The model found nothing to report.'
    await finish(ctx, documentId, 'no_receipts', detail)
    return { status: 'no_receipts', detail, receipts: [] }
  }

  const saved: PipelineSummary['receipts'] = []
  for (const draft of drafts) {
    const reviewed = await reviewAndDecide(ctx, document, draft)
    const { receiptId, slug } = await ctx.runMutation(
      internal.receipts.store.saveReceipt,
      {
        baseSlug: slugify(draft.headline),
        receipt: receiptFields(document, draft, extraction.modelId, reviewed),
      },
    )
    saved.push({
      receiptId,
      slug,
      reviewState: reviewed.decision.reviewState,
      reviewNotes: reviewed.decision.reviewNotes,
    })
  }
  await finish(ctx, documentId, 'extracted')
  return { status: 'extracted', receipts: saved }
}

async function extract(
  ctx: ActionCtx,
  document: PipelineDocument,
): Promise<
  | { kind: 'ok'; result: ExtractionResult; modelId: string }
  | { kind: 'failed'; detail: string }
> {
  const outcome = await completeStructured({
    ctx,
    label: {
      scope: 'sources',
      role: 'MODEL_PRIMARY',
      purpose: 'receipt_extraction',
      documentId: document.documentId,
    },
    request: {
      messages: buildExtractionMessages(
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
        fenceCode(),
      ),
      schemaName: 'receipt_extraction',
      jsonSchema: EXTRACTION_JSON_SCHEMA,
      reasoningEffort: 'medium',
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
  heat: ReturnType<typeof enforceHeatBand>
  reviewModel: string | null
}

// Checks the draft in code, sends a clean draft to the reviewer, then checks
// the reviewer's answer in code. A reviewer failure leaves it pending.
export async function reviewAndDecide(
  ctx: ActionCtx,
  document: PipelineDocument,
  draft: ReceiptDraft,
): Promise<ReviewedDraft> {
  const heat = enforceHeatBand(draft.citizenHeatScore, draft.heatSignals)
  const draftProblems = checkDraft(draft, document.text)
  if (draftProblems.length > 0) {
    return {
      decision: decideReviewState({
        draftProblems,
        review: { kind: 'skipped' },
        documentText: document.text,
      }),
      heat,
      reviewModel: null,
    }
  }
  let review:
    | { kind: 'finished'; result: ReviewResult }
    | { kind: 'failed'; detail: string }
  let reviewModel: string | null = null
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
        messages: buildReviewMessages(document.text, draft, fenceCode()),
        schemaName: 'receipt_review',
        jsonSchema: REVIEW_JSON_SCHEMA,
        reasoningEffort: 'high',
        maxCompletionTokens: REVIEW_MAX_COMPLETION_TOKENS,
      },
      responseValidator: reviewResult,
    })
    if (outcome.outcome === 'success') {
      review = {
        kind: 'finished',
        result: outcome.result.parsed as ReviewResult,
      }
      reviewModel = outcome.result.modelId
    } else {
      review = {
        kind: 'failed',
        detail: `${outcome.failure.kind}: ${outcome.failure.detail}`,
      }
      reviewModel = outcome.failure.modelId
    }
  } catch (error) {
    review = { kind: 'failed', detail: errorText(error) }
  }
  return {
    decision: decideReviewState({
      draftProblems,
      review,
      documentText: document.text,
    }),
    heat,
    reviewModel,
  }
}

export function receiptFields(
  document: PipelineDocument,
  draft: ReceiptDraft,
  extractionModel: string,
  reviewed: ReviewedDraft,
) {
  const clampNote = reviewed.heat.clamped
    ? ` Heat score ${reviewed.heat.modelScore} was clamped to ${reviewed.heat.score} to fit the ${reviewed.heat.strongest} band.`
    : ''
  return {
    sourceId: document.sourceId,
    documentId: document.documentId,
    jurisdictionSlug: document.jurisdictionSlug,
    category: draft.category,
    headline: draft.headline,
    tldrBullets: draft.tldrBullets,
    moneyImpact: {
      summary: draft.moneyImpact.summary,
      ...(draft.moneyImpact.amountUsd === null
        ? {}
        : { amountUsd: draft.moneyImpact.amountUsd }),
    },
    whoIsAffected: draft.whoIsAffected,
    status: draft.status,
    nextDeadline: {
      ...(draft.nextDeadline.date === null
        ? {}
        : { date: draft.nextDeadline.date }),
      ...(draft.nextDeadline.action === null
        ? {}
        : { action: draft.nextDeadline.action }),
    },
    citizenHeatScore: reviewed.heat.score,
    heatSignals: reviewed.heat.signals,
    heatReason: draft.heatReason,
    heatModelScore: reviewed.heat.modelScore,
    citations: draft.citations.map((citation) => ({
      quote: citation.quote,
      pageOrSection: citation.pageOrSection,
      url: document.url,
    })),
    videoBrief: draft.videoBrief,
    reviewState: reviewed.decision.reviewState,
    extractionModel,
    ...(reviewed.reviewModel === null
      ? {}
      : { reviewModel: reviewed.reviewModel }),
    reviewNotes: `${reviewed.decision.reviewNotes}${clampNote}`.slice(0, 4_000),
    promptVersions: {
      extraction: EXTRACTION_PROMPT_VERSION,
      review: REVIEW_PROMPT_VERSION,
    },
    searchText: [
      draft.headline,
      ...draft.tldrBullets,
      draft.moneyImpact.summary,
      draft.whoIsAffected,
      document.sourceName,
      document.title,
    ].join('\n'),
  }
}

async function finish(
  ctx: ActionCtx,
  documentId: Id<'sourceDocuments'>,
  status: 'extracted' | 'no_receipts' | 'failed',
  detail?: string,
) {
  await ctx.runMutation(internal.receipts.store.finishDocument, {
    documentId,
    status,
    ...(detail === undefined ? {} : { detail }),
  })
}

// A per-call random code for the marker lines around untrusted text, so a
// document cannot fake the end of its own fence.
function fenceCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}
