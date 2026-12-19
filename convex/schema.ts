import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

import {
  aiCallOutcome,
  aiPurpose,
  aiRoute,
  documentFetchMethod,
  emailDeliveryKind,
  emailDeliveryStatus,
  emailSubscriberState,
  filmedStatus,
  followCadence,
  followTargetWith,
  heatSignal,
  inboundEmailOutcome,
  ingestionRunStatus,
  jurisdictionSlug,
  modelRole,
  receiptCategory,
  receiptStatus,
  reviewState,
  sourceCategory,
  sourceDocumentStatus,
  sourceReportCategory,
  sourceStatus,
  spendingScope,
  storedCitation,
  storedFollowWith,
  storedMoneyImpact,
  storedNextDeadline,
  storedVideoBrief,
  trackerRule,
} from './validators'

import { askArchiveTables } from './pipeline/askArchiveSchema'
import { releaseReceiptId, releaseTables } from './pipeline/releaseSchema'
import { liveDeliveryTables } from './pipeline/liveDeliverySchema'
import { handoffTables } from './pipeline/handoffSchema'
import { pipelineTables } from './pipeline/tables'
import { historyTables } from './pipeline/historySchema'
import { modelTables } from './pipeline/modelSchema'
import { v3Tables } from './v3/schema'

export default defineSchema({
  ...pipelineTables,
  ...askArchiveTables,
  ...releaseTables,
  ...handoffTables,
  ...liveDeliveryTables,
  ...historyTables,
  ...modelTables,
  ...v3Tables,

  // Sources and ingestion

  sources: defineTable({
    slug: v.string(),
    name: v.string(),
    jurisdictionSlug,
    category: sourceCategory,
    rootUrl: v.string(),
    allowedHosts: v.array(v.string()),
    adapterType: v.string(),
    cadenceHours: v.number(),
    status: sourceStatus,
    lastSuccessAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  }).index('by_slug', ['slug']),

  // Immutable snapshots. The raw file lives in storage. extractedText is
  // capped (see MAX_EXTRACTED_TEXT_BYTES) so a row stays under 1 MiB.
  // Ingestion runs the source text through neutralizeMarkers(), then writes
  // a [[Page 4]] or [[Section 3.2]] line, alone on its line, wherever a page
  // or section starts. receipts/locators.ts turns those into locators.
  sourceDocuments: defineTable({
    sourceId: v.id('sources'),
    url: v.string(),
    title: v.string(),
    contentHash: v.string(),
    storageId: v.optional(v.id('_storage')),
    extractedText: v.string(),
    // An improved reading of the same archived PDF. Keep the original text and hash.
    reparsedText: v.optional(v.string()),
    extractedTextTruncated: v.boolean(),
    publishedDate: v.optional(v.string()),
    fetchedAt: v.number(),
    fetchMethod: v.optional(documentFetchMethod),
    firecrawlCredits: v.optional(v.number()),
    parsedPages: v.optional(v.number()),
    emptyPages: v.optional(v.number()),
    status: sourceDocumentStatus,
    statusDetail: v.optional(v.string()),
    // The run that holds the document while status is 'extracting'. A claim
    // older than the timeout can be taken over, and only the holder of the
    // current attemptId can save results.
    attemptId: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
  })
    .index('by_sourceId_and_contentHash', ['sourceId', 'contentHash'])
    // A URL stored once for a source is never fetched again.
    .index('by_sourceId_and_url', ['sourceId', 'url'])
    .index('by_status_and_fetchedAt', ['status', 'fetchedAt'])
    .searchIndex('search_extractedText', {
      searchField: 'extractedText',
      filterFields: ['status'],
    }),

  ingestionRuns: defineTable({
    sourceId: v.id('sources'),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    docsFound: v.number(),
    pendingFetches: v.optional(v.number()),
    failedFetches: v.optional(v.number()),
    failedExtractions: v.optional(v.number()),
    receiptsCreated: v.number(),
    // Filled in as each stored document finishes the receipt pipeline.
    receiptCounts: v.optional(
      v.object({
        verified: v.number(),
        flagged: v.number(),
        pending: v.number(),
      }),
    ),
    status: ingestionRunStatus,
    error: v.optional(v.string()),
  }).index('by_sourceId_and_startedAt', ['sourceId', 'startedAt']),

  // Tracks in-flight, duplicate, and backed-off failed document URLs per
  // source so overlapping runs never double-fetch a URL and stuck/dead URLs
  // cannot starve a source or burn Firecrawl credits every day.
  sourceFetchAttempts: defineTable({
    sourceId: v.id('sources'),
    url: v.string(),
    outcome: v.union(
      v.literal('in_flight'),
      v.literal('duplicate'),
      v.literal('failed'),
    ),
    attempts: v.number(),
    retryAfter: v.number(),
    lastError: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_sourceId_and_url', ['sourceId', 'url']),

  // Monthly Firecrawl Cloud credit ledger for reserve-then-settle budgeting.
  // Tracks this deployment's estimated usage against FIRECRAWL_MONTHLY_CREDIT_CAP.
  firecrawlUsage: defineTable({
    month: v.string(),
    creditsCharged: v.number(),
    callsCount: v.number(),
    updatedAt: v.number(),
  }).index('by_month', ['month']),

  // Core product

  receipts: defineTable({
    slug: v.string(),
    sourceId: v.id('sources'),
    documentId: v.id('sourceDocuments'),
    jurisdictionSlug,
    category: receiptCategory,
    headline: v.string(),
    // Optional only for rows saved before extraction prompt .12. Run
    // receipts/pipeline:backfillPlainSummaries to fill old rows.
    plainEnglishSummary: v.optional(v.string()),
    tldrBullets: v.array(v.string()),
    moneyImpact: storedMoneyImpact,
    whoIsAffected: v.optional(v.string()),
    status: receiptStatus,
    nextDeadline: storedNextDeadline,
    citizenHeatScore: v.number(),
    // Why the score is what it is. heatModelScore is the model's own number;
    // it differs from citizenHeatScore only when code clamped it into band.
    heatSignals: v.array(heatSignal),
    heatReason: v.string(),
    heatModelScore: v.number(),
    // The signals the draft listed, before code dropped any. A review retry
    // rebuilds the draft from these, so it reviews what the first attempt
    // would have. Optional only for rows saved before round 4.
    heatModelSignals: v.optional(v.array(heatSignal)),
    citations: v.array(storedCitation),
    // Display copy of the links. trackerReceipts is the index.
    trackerIds: v.array(v.id('trackers')),
    videoBrief: storedVideoBrief,
    filmedStatus,
    reviewState,
    extractionModel: v.string(),
    reviewModel: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    promptVersions: v.object({
      extraction: v.string(),
      review: v.string(),
    }),
    publishedAt: v.optional(v.number()),
    searchText: v.string(),
    // The review retry that holds a pending receipt. Same timeout as the
    // document claim.
    reviewAttemptId: v.optional(v.string()),
    reviewClaimedAt: v.optional(v.number()),
  })
    .index('by_slug', ['slug'])
    .index('by_documentId', ['documentId'])
    // Public reads start with reviewState = 'verified' on every index below.
    .index('by_reviewState_and_citizenHeatScore', [
      'reviewState',
      'citizenHeatScore',
    ])
    .index('by_reviewState_and_jurisdictionSlug_and_citizenHeatScore', [
      'reviewState',
      'jurisdictionSlug',
      'citizenHeatScore',
    ])
    // The home feed filtered to one category, with or without a place. The
    // second name drops the "and"s to fit the 64-character limit.
    .index('by_reviewState_and_category_and_citizenHeatScore', [
      'reviewState',
      'category',
      'citizenHeatScore',
    ])
    .index('by_reviewState_jurisdictionSlug_category_citizenHeatScore', [
      'reviewState',
      'jurisdictionSlug',
      'category',
      'citizenHeatScore',
    ])
    .index('by_reviewState_and_jurisdictionSlug_and_publishedAt', [
      'reviewState',
      'jurisdictionSlug',
      'publishedAt',
    ])
    .index('by_reviewState_and_filmedStatus_and_citizenHeatScore', [
      'reviewState',
      'filmedStatus',
      'citizenHeatScore',
    ])
    .searchIndex('search_searchText', {
      searchField: 'searchText',
      filterFields: ['reviewState', 'jurisdictionSlug', 'category'],
    }),

  trackers: defineTable({
    slug: v.string(),
    title: v.string(),
    jurisdictionSlug,
    category: receiptCategory,
    summaryPlainEnglish: v.string(),
    totalDollarsLabel: v.string(),
    statusLabel: v.string(),
    nextMilestone: v.optional(v.string()),
    featuredRank: v.optional(v.number()),
    updatedAt: v.number(),
    // Linking rules for trackers made by trackerLifecycle. The six seeded
    // trackers keep theirs in code (trackerLinks.TRACKERS).
    rules: v.optional(v.array(trackerRule)),
    // Missing on rows saved before trackers could be made automatically.
    // Those are the seeded six.
    managedBy: v.optional(v.union(v.literal('seeded'), v.literal('auto'))),
    // An archived tracker leaves the home strip and stops taking new
    // receipts. Its page stays up.
    archivedAt: v.optional(v.number()),
    coverStorageId: v.optional(v.id('_storage')),
  })
    .index('by_slug', ['slug'])
    .index('by_featuredRank', ['featuredRank'])
    .index('by_archivedAt_and_slug', ['archivedAt', 'slug']),

  // Convex cannot index an array field, so "receipts on this tracker" needs a
  // join row. Rows exist only while the receipt is verified.
  trackerReceipts: defineTable({
    trackerId: v.id('trackers'),
    receiptId: v.id('receipts'),
    publishedAt: v.number(),
  })
    .index('by_trackerId_and_publishedAt', ['trackerId', 'publishedAt'])
    .index('by_receiptId', ['receiptId']),

  // Precomputed home overview totals (rebuilt in bounded paginated batches)
  // so public home loads read one compact row instead of scanning receipts.
  overviewRollups: defineTable({
    key: v.literal('home'),
    cells: v.array(
      v.object({
        jurisdictionSlug,
        category: receiptCategory,
        receipts: v.number(),
        dollars: v.number(),
      }),
    ),
    places: v.array(v.object({ jurisdictionSlug, sources: v.number() })),
    sources: v.number(),
    trackers: v.array(
      v.object({
        trackerId: v.id('trackers'),
        receipts: v.number(),
        dollars: v.number(),
      }),
    ),
    capped: v.boolean(),
    updatedAt: v.number(),
  }).index('by_key', ['key']),

  // Coalescing state for debounced overview rollup rebuilds, kept separate
  // from overviewRollups so scheduling a rebuild does not invalidate readers.
  overviewRebuildState: defineTable({
    key: v.literal('home'),
    scheduledFor: v.number(),
    generation: v.number(),
    dirty: v.boolean(),
    updatedAt: v.number(),
  }).index('by_key', ['key']),

  // People, alerts, and Ask

  // Convex Auth keeps its session and account tables in its own component.
  users: defineTable({
    googleAccountId: v.string(),
    email: v.string(),
    emailVerified: v.literal(true),
    name: v.optional(v.string()),
    picture: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastSignedInAt: v.number(),
  }).index('by_googleAccountId', ['googleAccountId']),

  // Addresses never sit here in plain text. addressHash is an HMAC and
  // encryptedAddress is AES-GCM, both keyed from the deployment env, with the
  // same format as v1 so v1 rows import without decryption.
  emailSubscribers: defineTable({
    addressHash: v.string(),
    encryptedAddress: v.string(),
    encryptionVersion: v.literal(1),
    state: emailSubscriberState,
    verifiedAt: v.optional(v.number()),
    unsubscribedAt: v.optional(v.number()),
    managementTokenHash: v.optional(v.string()),
    managementTokenExpiresAt: v.optional(v.number()),
    // The one open email check. A new request replaces it.
    verification: v.optional(
      followTargetWith({
        challengeId: v.string(),
        codeHash: v.string(),
        expiresAt: v.number(),
        attempts: v.number(),
        cadence: followCadence,
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_addressHash', ['addressHash'])
    .index('by_managementTokenHash', ['managementTokenHash'])
    .index('by_verification_challengeId', ['verification.challengeId'])
    .index('by_state_and_createdAt', ['state', 'createdAt']),

  follows: defineTable(
    storedFollowWith({
      subscriberId: v.id('emailSubscribers'),
      cadence: followCadence,
      createdAt: v.number(),
      updatedAt: v.number(),
    }),
  )
    .index('by_subscriberId_and_targetType_and_targetKey', [
      'subscriberId',
      'targetType',
      'targetKey',
    ])
    .index('by_targetType_and_targetKey_and_cadence', [
      'targetType',
      'targetKey',
      'cadence',
    ]),

  emailDeliveries: defineTable({
    idempotencyKey: v.string(),
    subscriberId: v.id('emailSubscribers'),
    kind: emailDeliveryKind,
    receiptIds: v.array(v.id('receipts')),
    unsubscribeTokenHash: v.optional(v.string()),
    outboundId: v.optional(v.string()),
    status: emailDeliveryStatus,
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_idempotencyKey', ['idempotencyKey'])
    .index('by_unsubscribeTokenHash', ['unsubscribeTokenHash'])
    .index('by_subscriberId_and_createdAt', ['subscriberId', 'createdAt']),

  // One row per inbound email, so a webhook retry never answers twice. No
  // address or body is kept here.
  inboundEmailEvents: defineTable({
    messageId: v.string(),
    eventId: v.string(),
    outcome: inboundEmailOutcome,
    reason: v.optional(v.string()),
    receiptId: v.optional(v.id('receipts')),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_messageId', ['messageId'])
    .index('by_eventId', ['eventId'])
    .index('by_createdAt', ['createdAt']),

  askLogs: defineTable({
    question: v.string(),
    answer: v.optional(v.string()),
    receiptIds: v.array(releaseReceiptId),
    outcome: v.union(
      v.literal('answered'),
      v.literal('no_receipts'),
      v.literal('refused'),
      v.literal('failed'),
    ),
    model: v.optional(v.string()),
    browserHash: v.string(),
    createdAt: v.number(),
  })
    .index('by_browserHash_and_createdAt', ['browserHash', 'createdAt'])
    .index('by_createdAt', ['createdAt']),

  // AI spending and accounting

  aiSpendingAllowances: defineTable({
    scope: spendingScope,
    allowanceMicros: v.number(),
    chargedMicros: v.number(),
    enabled: v.boolean(),
    expiresAt: v.number(),
    updatedAt: v.number(),
  }).index('by_scope', ['scope']),

  // One row per model call. The row is written when the call reserves its
  // worst-case cost (outcome 'reserved') and settled to the actual cost after.
  // A row left at 'reserved' keeps its full reservation charged.
  aiUsageLogs: defineTable({
    allowanceId: v.id('aiSpendingAllowances'),
    scope: spendingScope,
    role: modelRole,
    purpose: aiPurpose,
    route: aiRoute,
    requestedModel: v.string(),
    servedModel: v.optional(v.string()),
    pricedModel: v.optional(v.string()),
    documentId: v.optional(v.id('sourceDocuments')),
    requestId: v.optional(v.string()),
    promptTokens: v.optional(v.number()),
    cachedPromptTokens: v.optional(v.number()),
    cacheWritePromptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),
    reservedMicros: v.number(),
    chargedMicros: v.optional(v.number()),
    estimatedUsd: v.optional(v.number()),
    gatewayReportedUsd: v.optional(v.number()),
    latencyMs: v.optional(v.number()),
    outcome: aiCallOutcome,
    httpStatus: v.optional(v.number()),
    errorDetail: v.optional(v.string()),
    createdAt: v.number(),
    settledAt: v.optional(v.number()),
  }).index('by_createdAt', ['createdAt']),

  sourceProblemReports: defineTable({
    receiptId: releaseReceiptId,
    category: sourceReportCategory,
    submissionHash: v.string(),
    browserHash: v.string(),
    outboundId: v.string(),
    deliveryStatus: v.union(
      v.literal('sending'),
      v.literal('sent'),
      v.literal('failed'),
    ),
    deliveryCheckedAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_submissionHash', ['submissionHash'])
    .index('by_browserHash_and_createdAt', ['browserHash', 'createdAt'])
    .index('by_createdAt', ['createdAt']),
})
