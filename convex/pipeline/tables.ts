import { literals } from 'convex-helpers/validators'
import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { jurisdictionSlug, storedCitation } from '../validators'
import { modelReceipt } from './modelSchema'

export const jobStage = literals('discover', 'fetch', 'read', 'model')
export const jobState = literals('queued', 'running', 'done', 'held', 'dead')
export const jobLane = literals('notice', 'followup', 'current', 'history')
export const runMode = literals('backfill', 'shadow', 'replay')
export const deploymentState = literals('running', 'paused', 'sealed')
export const selection = literals(
  'current',
  'upcoming',
  'unresolved',
  'context',
  'undated',
  'outside',
)
export const documentKind = literals('agenda', 'minutes', 'order', 'other')
export const claim = v.object({
  jobId: v.id('pipelineJobs'),
  claimToken: v.string(),
})
export const pageData = v.object({
  number: v.number(),
  locator: v.string(),
  text: v.string(),
  digest: v.string(),
  method: literals('native', 'ocr', 'html', 'text', 'blocked'),
  issues: v.array(v.string()),
})
export const itemData = v.object({
  ordinal: v.number(),
  label: v.string(),
  kind: literals('item', 'context', 'unstructured'),
  status: literals('ready', 'held'),
  digest: v.string(),
  fingerprint: v.string(),
  evidence: v.string(),
  spans: v.array(
    v.object({
      page: v.number(),
      start: v.number(),
      end: v.number(),
      role: literals('item', 'context'),
    }),
  ),
  issues: v.array(v.string()),
})
export const discovered = v.object({
  url: v.string(),
  title: v.string(),
  publishedDate: v.optional(v.string()),
  meetingDay: v.optional(v.string()),
  postedDay: v.optional(v.string()),
  revisedDay: v.optional(v.string()),
  officialId: v.optional(v.string()),
  recordKind: v.optional(documentKind),
})
export const importDisposition = literals(
  'rediscovered',
  'queued',
  'outside',
  'other_source',
  'held',
)
export const pipelineTables = {
  // One resumable census of the old archive per generation. A catch-up
  // pass revisits updated receipts as well as newly inserted documents.
  pipelineWatermarks: defineTable({
    generation: v.string(),
    pass: v.number(),
    through: v.number(),
    cursor: v.union(v.string(), v.null()),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
    scanned: v.number(),
    held: v.number(),
    matched: v.number(),
    queued: v.number(),
    undated: v.number(),
    outside: v.number(),
    otherSources: v.number(),
    missingOriginal: v.number(),
  }).index('by_generation', ['generation']),
  pipelineArchiveImports: defineTable({
    generation: v.string(),
    documentId: v.id('sourceDocuments'),
    sourceSlug: v.optional(v.string()),
    status: importDisposition,
    reason: v.optional(v.string()),
    selection: v.optional(selection),
    scanId: v.optional(v.id('pipelineScans')),
    observationId: v.optional(v.id('pipelineObservations')),
    undated: v.boolean(),
    unresolved: v.boolean(),
    missingOriginal: v.boolean(),
    checkedAt: v.number(),
    pass: v.number(),
  })
    .index('by_generation_and_documentId', ['generation', 'documentId'])
    .index('by_generation_and_status', ['generation', 'status']),

  pipelineGenerations: defineTable({
    generation: v.string(),
    mode: runMode,
    state: deploymentState,
    sourceSlugs: v.array(v.string()),
    asOfDay: v.string(),
    startedAt: v.number(),
    updatedAt: v.number(),
    allowPaid: v.boolean(),
    automatic: v.boolean(),
    // Configurable recent window (default 30 days) and explicit opt-ins for
    // paying to extract undated or older context archives (both off by default).
    backfillWindowDays: v.optional(v.number()),
    includeUndatedPaid: v.optional(v.boolean()),
    includeContextPaid: v.optional(v.boolean()),
    paidUpcomingOnly: v.optional(v.boolean()),
    paidSinceDay: v.optional(v.string()),
    reuseFromGeneration: v.optional(v.string()),
    // Used for fair rotation between sources even when one listing has a
    // multi-year archive. The separate stage lanes reserve space for notices.
    cursor: v.number(),
    lastDispatchAt: v.optional(v.number()),
  })
    .index('by_generation', ['generation'])
    .index('by_state_and_automatic_and_lastDispatchAt', [
      'state',
      'automatic',
      'lastDispatchAt',
    ]),

  pipelineListings: defineTable({
    generation: v.string(),
    sourceSlug: v.string(),
    listingKey: v.string(),
    label: v.string(),
    nextAt: v.number(),
    intervalMs: v.number(),
    lastAttemptAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    lastCompleteAt: v.optional(v.number()),
    latestScanId: v.optional(v.id('pipelineScans')),
    // A rolling archive pass must rediscover every source before sealing.
    refreshPending: v.optional(v.boolean()),
    lastProblem: v.optional(v.string()),
  })
    .index('by_generation_and_listingKey', ['generation', 'listingKey'])
    .index('by_generation_and_nextAt', ['generation', 'nextAt']),

  // Count work on the check that created it. A listing returning 200 is not
  // evidence that a packet was read, reviewed or followed through.
  pipelineScans: defineTable({
    generation: v.string(),
    listingKey: v.string(),
    sourceSlug: v.string(),
    startedAt: v.number(),
    checkedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    problem: v.optional(v.string()),
    found: v.number(),
    excluded: v.number(),
    unchanged: v.number(),
    versions: v.number(),
    pages: v.number(),
    items: v.number(),
    verified: v.number(),
    archived: v.number(),
    pending: v.number(),
    held: v.number(),
    failed: v.number(),
  })
    .index('by_generation_and_listingKey_and_startedAt', [
      'generation',
      'listingKey',
      'startedAt',
    ])
    .index('by_generation_and_startedAt', ['generation', 'startedAt']),

  pipelineJobs: defineTable({
    generation: v.string(),
    sourceSlug: v.string(),
    scanId: v.id('pipelineScans'),
    stage: jobStage,
    lane: jobLane,
    state: jobState,
    targetId: v.optional(v.id('pipelineTargets')),
    versionId: v.optional(v.id('pipelineVersions')),
    itemId: v.optional(v.id('pipelineItems')),
    observationId: v.optional(v.id('pipelineObservations')),
    ocrStorageId: v.optional(v.id('_storage')),
    dueAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    attempts: v.number(),
    claimToken: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  })
    .index('by_generation_and_state_and_lane_and_dueAt', [
      'generation',
      'state',
      'lane',
      'dueAt',
    ])
    .index('by_generation_and_state_and_lane_and_sourceSlug_and_dueAt', [
      'generation',
      'state',
      'lane',
      'sourceSlug',
      'dueAt',
    ])
    .index('by_generation_and_sourceSlug_and_state_and_dueAt', [
      'generation',
      'sourceSlug',
      'state',
      'dueAt',
    ])
    .index('by_generation_and_state_and_expiresAt', [
      'generation',
      'state',
      'expiresAt',
    ])
    .index('by_generation_and_state_and_reason', [
      'generation',
      'state',
      'reason',
    ])
    .index('by_scanId_and_state', ['scanId', 'state'])
    .index('by_itemId', ['itemId'])
    .index('by_targetId_and_state', ['targetId', 'state']),
  pipelineAttempts: defineTable({
    jobId: v.id('pipelineJobs'),
    claimToken: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    outcome: literals(
      'running',
      'expired',
      'retry',
      'done',
      'held',
      'dead',
      'paused',
    ),
    reason: v.optional(v.string()),
  }).index('by_jobId_and_claimToken', ['jobId', 'claimToken']),

  // Official identity and observation are separate so a renamed link or
  // reversion to previously seen bytes doesn't delete history.
  pipelineTargets: defineTable({
    generation: v.string(),
    sourceSlug: v.string(),
    recordKey: v.string(),
    bodyKey: v.string(),
    url: v.string(),
    lastSeenAt: v.number(),
    firstSeenAt: v.number(),
    lastFetchAt: v.optional(v.number()),
    lastFullAt: v.optional(v.number()),
    etag: v.optional(v.string()),
    lastModified: v.optional(v.string()),
    currentVersionId: v.optional(v.id('pipelineVersions')),
    currentReadingId: v.optional(v.id('pipelineReadings')),
    unresolved: v.optional(v.boolean()),
  }).index('by_generation_and_sourceSlug_and_recordKey', [
    'generation',
    'sourceSlug',
    'recordKey',
  ]),
  pipelineObservations: defineTable({
    ...discovered.fields,
    generation: v.string(),
    sourceSlug: v.string(),
    scanId: v.id('pipelineScans'),
    targetId: v.id('pipelineTargets'),
    observedAt: v.number(),
    urlHash: v.string(),
    selection,
    versionId: v.optional(v.id('pipelineVersions')),
    status: literals(
      'queued',
      'outside',
      'unchanged',
      'fetched',
      'held',
      'failed',
    ),
  })
    .index('by_scanId_and_recordKind_and_meetingDay', [
      'scanId',
      'recordKind',
      'meetingDay',
    ])
    .index('by_generation_and_sourceSlug_and_urlHash', [
      'generation',
      'sourceSlug',
      'urlHash',
    ])
    .index('by_scanId_and_targetId', ['scanId', 'targetId'])
    .index('by_targetId_and_observedAt', ['targetId', 'observedAt'])
    .index('by_generation_and_selection', ['generation', 'selection']),
  pipelineVersions: defineTable({
    ...discovered.fields,
    inferredMeetingDay: v.optional(v.boolean()),
    generation: v.string(),
    sourceSlug: v.string(),
    targetId: v.id('pipelineTargets'),
    versionKey: v.string(),
    previousVersionId: v.optional(v.id('pipelineVersions')),
    digest: v.string(),
    fetchedAt: v.number(),
    storageId: v.id('_storage'),
    contentType: v.string(),
    bytes: v.number(),
    finalUrl: v.string(),
    selection,
  })
    .index('by_targetId_and_fetchedAt', ['targetId', 'fetchedAt'])
    .index('by_generation_and_versionKey', ['generation', 'versionKey'])
    .index('by_generation_and_digest', ['generation', 'digest']),

  pipelineReadings: defineTable({
    generation: v.string(),
    versionId: v.id('pipelineVersions'),
    readerVersion: v.string(),
    ocrDigest: v.optional(v.string()),
    ocrStorageId: v.optional(v.id('_storage')),
    startedAt: v.number(),
    totalPages: v.number(),
    totalItems: v.number(),
    pages: v.number(),
    items: v.number(),
    complete: v.boolean(),
    queuedThrough: v.number(),
    sealedAt: v.optional(v.number()),
    issues: v.array(v.string()),
  }).index('by_versionId_and_readerVersion_and_ocrDigest', [
    'versionId',
    'readerVersion',
    'ocrDigest',
  ]),
  pipelinePages: defineTable({
    readingId: v.id('pipelineReadings'),
    ...pageData.fields,
  }).index('by_readingId_and_number', ['readingId', 'number']),
  pipelineItems: defineTable({
    jurisdictionSlug: v.optional(jurisdictionSlug),
    ...itemData.fields,
    generation: v.string(),
    readingId: v.id('pipelineReadings'),
    itemKey: v.string(),
    itemText: v.string(),
    disposition: literals('pending', 'verified', 'archived', 'held', 'blocked'),
    reason: v.optional(v.string()),
    modelFingerprint: v.optional(v.string()),
  })
    .searchIndex('search_archive', {
      searchField: 'itemText',
      filterFields: ['generation', 'disposition', 'status', 'jurisdictionSlug'],
    })
    .index('by_readingId_and_disposition', ['readingId', 'disposition'])
    .index('by_readingId_and_ordinal', ['readingId', 'ordinal'])
    .index('by_generation_and_disposition', ['generation', 'disposition'])
    .index('by_generation_and_itemKey', ['generation', 'itemKey']),

  pipelineDrafts: defineTable({
    updateDueAt: v.optional(v.number()),
    updateIssue: v.optional(v.string()),
    generation: v.string(),
    mode: runMode,
    itemId: v.id('pipelineItems'),
    versionId: v.id('pipelineVersions'),
    matterKey: v.optional(v.string()),
    eventKey: v.optional(v.string()),
    jurisdictionSlug,
    verifiedAt: v.optional(v.number()),
    receipt: modelReceipt,
    // Keep the exact draft even when the display must drop an unsupported line.
    omittedBullets: v.optional(v.array(v.number())),
    contextCitation: v.optional(storedCitation),
    displayHold: v.optional(v.string()),
    status: literals('verified', 'held', 'flagged'),
    searchText: v.string(),
  })
    .index('by_itemId', ['itemId'])
    .index('by_generation_and_updateIssue', ['generation', 'updateIssue'])
    .index('by_generation_and_updateDueAt', ['generation', 'updateDueAt'])
    .index('by_generation_and_status_and_verifiedAt', [
      'generation',
      'status',
      'verifiedAt',
    ])
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_generation_and_jurisdictionSlug_and_status_and_verifiedAt', [
      'generation',
      'jurisdictionSlug',
      'status',
      'verifiedAt',
    ])
    .searchIndex('search_candidates', {
      searchField: 'searchText',
      filterFields: ['generation', 'jurisdictionSlug', 'status'],
    }),
}
