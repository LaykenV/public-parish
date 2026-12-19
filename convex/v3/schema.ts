import { defineTable } from 'convex/server'
import { v } from 'convex/values'

import {
  jurisdictionSlug,
  receiptCategory,
  sourceCategory,
  sourceStatus,
} from '../validators'
import {
  v3AlertsMode,
  v3AnchorType,
  v3AnyDocumentId,
  v3CheckedSource,
  v3Citation,
  v3CorrectionKind,
  v3DocKind,
  v3DocProvenance,
  v3EventKind,
  v3GateOutcome,
  v3JobType,
  v3MatterState,
  v3OutcomeSource,
  v3PendingReviewStatus,
  v3PrrStatus,
  v3QueueStatus,
  v3ReaderMode,
  v3ReviewVerdict,
  v3SourceBasis,
  v3VisualBlock,
} from './validators'

export const v3Tables = {
  v3Bodies: defineTable({
    slug: v.string(),
    name: v.string(),
    jurisdictionSlug,
    category: sourceCategory,
    urls: v.array(v.string()),
    allowedHosts: v.optional(v.array(v.string())),
    allowedVideoHosts: v.optional(v.array(v.string())),
    adapterKinds: v.optional(v.array(v.string())),
    outcomeSources: v.array(v3OutcomeSource),
    checkIntervalHours: v.number(),
    expectedMinutesLagDays: v.number(),
    graceDays: v.number(),
    status: sourceStatus,
    lastCheckedAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index('by_slug', ['slug'])
    .index('by_jurisdictionSlug', ['jurisdictionSlug'])
    .index('by_status', ['status'])
    .index('by_status_and_lastCheckedAt', ['status', 'lastCheckedAt'])
    .index('by_status_and_jurisdictionSlug', ['status', 'jurisdictionSlug']),

  v3WorkerDocuments: defineTable({
    bodySlug: v.string(),
    jurisdictionSlug,
    url: v.string(),
    title: v.string(),
    contentHash: v.string(),
    extractedText: v.string(),
    docKind: v3DocKind,
    publishedDate: v.optional(v.string()),
    archivedAt: v.number(),
  })
    .index('by_bodySlug_and_contentHash', ['bodySlug', 'contentHash'])
    .index('by_bodySlug_and_url', ['bodySlug', 'url']),

  // The listing URL may redirect to a different archived URL, or share
  // identical bytes with another link. Track attempts separately from versions.
  v3ListingChecks: defineTable({
    bodySlug: v.string(),
    url: v.string(),
    attemptedAt: v.number(),
    wasRecheck: v.boolean(),
  }).index('by_bodySlug_and_url', ['bodySlug', 'url']),

  v3DocumentMeta: defineTable({
    sourceDocumentId: v.optional(v.id('sourceDocuments')),
    workerDocumentId: v.optional(v.id('v3WorkerDocuments')),
    bodySlug: v.string(),
    jurisdictionSlug,
    docKind: v3DocKind,
    provenance: v3DocProvenance,
    url: v.string(),
    archivedAt: v.number(),
    needsOcr: v.optional(v.boolean()),
    ocrStorageId: v.optional(v.id('_storage')),
    pdfSha256: v.optional(v.string()),
    ocrEngine: v.optional(v.string()),
    ocrCompletedAt: v.optional(v.number()),
  })
    .index('by_sourceDocumentId', ['sourceDocumentId'])
    .index('by_workerDocumentId', ['workerDocumentId'])
    .index('by_bodySlug_and_url', ['bodySlug', 'url'])
    .index('by_bodySlug_and_archivedAt', ['bodySlug', 'archivedAt']),

  v3PendingReviews: defineTable({
    payloadHash: v.string(),
    evidenceHash: v.string(),
    candidateJson: v.string(),
    jobId: v.optional(v.id('v3WorkQueue')),
    bodySlug: v.string(),
    status: v3PendingReviewStatus,
    claimedBy: v.optional(v.string()),
    claimExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_status_and_createdAt', ['status', 'createdAt'])
    .index('by_payloadHash_and_evidenceHash', ['payloadHash', 'evidenceHash']),

  v3WorkQueue: defineTable({
    dedupeKey: v.string(),
    jobType: v3JobType,
    bodySlug: v.string(),
    meetingDay: v.optional(v.string()),
    matterKey: v.optional(v.string()),
    sourceDocumentId: v.optional(v3AnyDocumentId),
    priority: v.number(),
    status: v3QueueStatus,
    leaseOwner: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    attempts: v.number(),
    maxAttempts: v.number(),
    availableAt: v.number(),
    harnessVersion: v.string(),
    payloadJson: v.string(),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_dedupeKey', ['dedupeKey'])
    .index('by_status_and_priority', ['status', 'priority'])
    .index('by_status_and_availableAt', ['status', 'availableAt'])
    .index('by_status_and_leaseExpiresAt', ['status', 'leaseExpiresAt'])
    .index('by_bodySlug_and_meetingDay', ['bodySlug', 'meetingDay']),

  v3Matters: defineTable({
    matterKey: v.string(),
    slug: v.string(),
    bodySlug: v.string(),
    jurisdictionSlug,
    category: receiptCategory,
    title: v.string(),
    plainSummary: v.string(),
    state: v3MatterState,
    anchorType: v3AnchorType,
    anchorValue: v.optional(v.string()),
    scheduledDay: v.optional(v.string()),
    expectedOutcomeByDay: v.optional(v.string()),
    latestEventId: v.optional(v.id('v3MatterEvents')),
    latestEventDay: v.string(),
    sourceBasis: v3SourceBasis,
    priorityScore: v.number(),
    priorityRationale: v.string(),
    alertEligible: v.boolean(),
    checkedSources: v.array(v3CheckedSource),
    lastCheckedAt: v.number(),
    nextCheckAt: v.optional(v.number()),
    trackerSlugs: v.array(v.string()),
    legacyReceiptSlugs: v.array(v.string()),
    harnessVersion: v.string(),
    updatedAt: v.number(),
    searchText: v.string(),
  })
    .index('by_matterKey', ['matterKey'])
    .index('by_slug', ['slug'])
    .index('by_state_and_priorityScore', ['state', 'priorityScore'])
    .index('by_state_and_jurisdictionSlug_and_priorityScore', [
      'state',
      'jurisdictionSlug',
      'priorityScore',
    ])
    .index('by_state_and_category_and_priorityScore', [
      'state',
      'category',
      'priorityScore',
    ])
    .index('by_state_and_jurisdictionSlug_and_category_and_priorityScore', [
      'state',
      'jurisdictionSlug',
      'category',
      'priorityScore',
    ])
    .index('by_state_and_scheduledDay', ['state', 'scheduledDay'])
    .index('by_state_and_jurisdictionSlug_and_scheduledDay', [
      'state',
      'jurisdictionSlug',
      'scheduledDay',
    ])
    .index('by_state_and_category_and_scheduledDay', [
      'state',
      'category',
      'scheduledDay',
    ])
    .index('by_state_and_jurisdictionSlug_and_category_and_scheduledDay', [
      'state',
      'jurisdictionSlug',
      'category',
      'scheduledDay',
    ])
    .index('by_state_and_latestEventDay', ['state', 'latestEventDay'])
    .index('by_jurisdictionSlug_and_latestEventDay', [
      'jurisdictionSlug',
      'latestEventDay',
    ])
    .index('by_state_and_jurisdictionSlug_and_latestEventDay', [
      'state',
      'jurisdictionSlug',
      'latestEventDay',
    ])
    .index('by_state_and_nextCheckAt', ['state', 'nextCheckAt'])
    .index('by_bodySlug_and_state', ['bodySlug', 'state'])
    .searchIndex('search_searchText', {
      searchField: 'searchText',
      filterFields: ['state', 'jurisdictionSlug', 'category'],
    }),

  v3MatterEvents: defineTable({
    matterId: v.id('v3Matters'),
    matterKey: v.string(),
    eventKind: v3EventKind,
    eventDay: v.string(),
    headline: v.string(),
    plainSummary: v.string(),
    evidenceDocIds: v.array(v3AnyDocumentId),
    citations: v.array(v3Citation),
    visualBlocks: v.array(v3VisualBlock),
    sourceBasis: v3SourceBasis,
    writerModel: v.string(),
    writerProvider: v.string(),
    reviewerModel: v.string(),
    reviewerProvider: v.string(),
    payloadHash: v.string(),
    evidenceHash: v.string(),
    reviewAttestationId: v.id('v3ReviewAttestations'),
    harnessVersion: v.string(),
    publishedAt: v.number(),
    replacesEventId: v.optional(v.id('v3MatterEvents')),
    correctionReason: v.optional(v.string()),
  })
    .index('by_matterId_and_publishedAt', ['matterId', 'publishedAt'])
    .index('by_matterKey_and_eventDay', ['matterKey', 'eventDay'])
    .index('by_payloadHash', ['payloadHash']),

  v3ReviewAttestations: defineTable({
    payloadHash: v.string(),
    evidenceHash: v.string(),
    verdict: v3ReviewVerdict,
    reviewerProvider: v.string(),
    reviewerModel: v.string(),
    matterLinkConfirmed: v.boolean(),
    notes: v.string(),
    harnessVersion: v.string(),
    createdAt: v.number(),
  }).index('by_payloadHash_and_evidenceHash', ['payloadHash', 'evidenceHash']),

  v3Corrections: defineTable({
    matterId: v.id('v3Matters'),
    matterKey: v.string(),
    previousEventId: v.optional(v.id('v3MatterEvents')),
    newEventId: v.id('v3MatterEvents'),
    kind: v3CorrectionKind,
    summary: v.string(),
    createdAt: v.number(),
  }).index('by_matterId_and_createdAt', ['matterId', 'createdAt']),

  v3PublicRecordsDrafts: defineTable({
    matterId: v.id('v3Matters'),
    matterKey: v.string(),
    bodySlug: v.string(),
    recipientName: v.string(),
    subject: v.string(),
    bodyText: v.string(),
    status: v3PrrStatus,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_matterKey', ['matterKey'])
    .index('by_status_and_createdAt', ['status', 'createdAt']),

  v3LegacyRedirects: defineTable({
    legacySlug: v.string(),
    matterSlug: v.string(),
    matterKey: v.string(),
    createdAt: v.number(),
  })
    .index('by_legacySlug', ['legacySlug'])
    .index('by_matterKey', ['matterKey']),

  v3GateLogs: defineTable({
    matterKey: v.string(),
    payloadHash: v.string(),
    outcome: v3GateOutcome,
    reasons: v.array(v.string()),
    writerModel: v.string(),
    reviewerModel: v.optional(v.string()),
    harnessVersion: v.string(),
    createdAt: v.number(),
  })
    .index('by_createdAt', ['createdAt'])
    .index('by_outcome_and_createdAt', ['outcome', 'createdAt']),

  v3CutoverConfig: defineTable({
    key: v.literal('default'),
    readerMode: v3ReaderMode,
    alertsMode: v3AlertsMode,
    alertsEnabledAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_key', ['key']),
}
