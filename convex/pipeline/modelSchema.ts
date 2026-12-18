import { literals } from 'convex-helpers/validators'
import { defineTable } from 'convex/server'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import {
  aiRoute,
  heatSignal,
  jurisdictionSlug,
  modelRole,
  receiptDraft,
  reviewState,
  sourceCategory,
  storedCitation,
  storedMoneyImpact,
  storedNextDeadline,
  storedVideoBrief,
} from '../validators'

// These drafts never enter receipts or sourceDocuments. A private job supplies
// its own document version and the exact page/section spans for this item.
export const modelInput = v.object({
  generation: v.string(),
  jobId: v.id('pipelineJobs'),
  claimToken: v.string(),
  itemKey: v.string(),
  versionKey: v.string(),
  sourceSlug: v.string(),
  sourceName: v.string(),
  sourceCategory,
  jurisdictionSlug,
  title: v.string(),
  url: v.string(),
  publishedDate: v.optional(v.string()),
  recordKind: v.optional(literals('agenda', 'minutes', 'order', 'other')),
  text: v.string(),
  itemText: v.optional(v.string()),
  itemFingerprint: v.optional(v.string()),
  readerVersion: v.string(),
  forceExtract: v.optional(v.boolean()),
  allowPaid: v.optional(v.boolean()),
})
export type ModelInput = Infer<typeof modelInput>

export const modelReceipt = receiptDraft
  .pick(
    'headline',
    'category',
    'tldrBullets',
    'status',
    'citizenHeatScore',
    'heatSignals',
    'heatReason',
  )
  .extend({
    jurisdictionSlug,
    plainEnglishSummary: v.optional(v.string()),
    moneyImpact: storedMoneyImpact,
    whoIsAffected: v.optional(v.string()),
    nextDeadline: storedNextDeadline,
    heatModelScore: v.number(),
    heatModelSignals: v.array(heatSignal),
    citations: v.array(storedCitation),
    videoBrief: storedVideoBrief,
    reviewState,
    extractionModel: v.string(),
    reviewModel: v.optional(v.string()),
    reviewNotes: v.string(),
    promptVersions: v.object({ extraction: v.string(), review: v.string() }),
    searchText: v.string(),
  })
export type ModelReceipt = Infer<typeof modelReceipt>

export const modelResult = v.object({
  disposition: literals('verified', 'archived', 'held', 'blocked', 'retry'),
  reason: v.string(),
  fingerprint: v.string(),
  verified: v.array(modelReceipt),
  flagged: v.array(modelReceipt),
  retryAfterMs: v.optional(v.number()),
})
export type ModelResult = Infer<typeof modelResult>

// A stable request identity excludes the random prompt fences. The wire digest
// still records the actual, fenced request. Both are private, not cache keys
// supplied by a client.
export const modelIntent = modelInput
  .pick(
    'generation',
    'jobId',
    'claimToken',
    'itemKey',
    'versionKey',
    'sourceSlug',
    'jurisdictionSlug',
    'readerVersion',
  )
  .extend({
    packetKey: v.string(),
    fingerprint: v.string(),
    evidenceDigest: v.string(),
    bindingDigest: v.string(),
    promptDigest: v.string(),
    callKey: v.string(),
    wireDigest: v.string(),
    wireModel: v.string(),
    stage: literals('triage', 'extraction', 'repair', 'review'),
  })
export type ModelIntent = Infer<typeof modelIntent>

export const modelAttemptState = literals(
  'in_flight',
  'cached',
  'retry',
  'blocked',
  'held',
  'held_closed',
  'uncertain',
  'released',
)

export const modelTables = {
  pipelineModelBudgets: defineTable({
    generation: v.string(),
    mode: literals('pilot', 'backfill', 'monitor'),
    enabled: v.boolean(),
    expiresAt: v.number(),
    totalMicros: v.number(),
    packetMicros: v.number(),
    parishMicros: v.number(),
    liveReserveMicros: v.number(),
    chargedMicros: v.number(),
    updatedAt: v.number(),
  }).index('by_generation', ['generation']),

  pipelineModelSpend: defineTable({
    generation: v.string(),
    kind: literals('parish', 'packet', 'stage'),
    key: v.string(),
    calls: v.number(),
    cacheReuses: v.number(),
    chargedMicros: v.number(),
    updatedAt: v.number(),
  }).index('by_generation_and_kind_and_key', ['generation', 'kind', 'key']),

  pipelineModelReplays: defineTable({
    generation: v.string(),
    sourceGeneration: v.string(),
    through: v.number(),
  }).index('by_generation', ['generation']),

  pipelineModelUses: defineTable({
    generation: v.string(),
    jobId: v.id('pipelineJobs'),
    callKey: v.string(),
    attemptId: v.id('pipelineModelAttempts'),
    reusedAt: v.number(),
  }).index('by_jobId_and_callKey', ['jobId', 'callKey']),

  pipelineMonthlyConfig: defineTable({
    scope: literals('monitor'),
    limitMicros: v.number(),
    updatedAt: v.number(),
  }).index('by_scope', ['scope']),

  pipelineMonthlyCaps: defineTable({
    scope: literals('monitor'),
    month: v.string(),
    limitMicros: v.number(),
    chargedMicros: v.number(),
    calls: v.number(),
    updatedAt: v.number(),
  }).index('by_scope_and_month', ['scope', 'month']),

  pipelineModelAttempts: defineTable({
    ...modelIntent.fields,
    logId: v.id('aiUsageLogs'),
    role: modelRole,
    route: aiRoute,
    requestedModel: v.string(),
    servedModel: v.optional(v.string()),
    state: modelAttemptState,
    detail: v.string(),
    attempt: v.number(),
    reservedMicros: v.number(),
    chargedMicros: v.number(),
    budgetMonth: v.optional(v.string()),
    startedAt: v.number(),
    expiresAt: v.number(),
    settledAt: v.optional(v.number()),
    // Only successful, schema-checked replies, bounded before storage. Reparse
    // them and run deterministic evidence checks again on every cache hit.
    responseJson: v.optional(v.string()),
    responseDigest: v.optional(v.string()),
    resolvedAt: v.optional(v.number()),
    resolution: v.optional(v.string()),
  })
    .index('by_generation_and_callKey', ['generation', 'callKey'])
    .index('by_callKey_and_state', ['callKey', 'state'])
    .index('by_generation_and_state', ['generation', 'state'])
    .index('by_state_and_expiresAt', ['state', 'expiresAt'])
    .index('by_logId', ['logId']),
}
