import { literals } from 'convex-helpers/validators'
import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { PARISH_SLUGS, receiptStatus, storedCitation } from '../validators'

export const historyAction = literals(
  'proposed',
  'scheduled',
  'deferred',
  'withdrawn',
  'cancelled',
  'approved',
  'denied',
  'order',
  'appeal',
  'award',
  'contract',
  'payment',
  'completed',
  'audit_finding',
  'ongoing',
)
export const historyRecordKind = literals('agenda', 'minutes', 'order', 'other')
export const historyRelation = literals(
  'identifier',
  'party',
  'place',
  'money',
  'project',
)

// One owner review places one decision in one parish. The agenda, exhibit
// or bid detail explains where the decision applies. It never casts a vote.
const localReference = v.object({
  evidenceId: v.id('historyEvidence'),
  citationIndex: v.number(),
})
const caseId = v.string()
const localMatch = v.union(
  v.object({ kind: v.literal('direct') }),
  v.object({ kind: v.literal('case'), caseId }),
  v.object({
    kind: v.literal('agenda'),
    caseId,
    item: v.number(),
    first: v.number(),
    last: v.number(),
  }),
  v.object({ kind: v.literal('certificate'), caseId }),
  v.object({ kind: v.literal('letting'), caseId }),
)
export const localSelection = v.object({
  generation: v.string(),
  parish: literals(...PARISH_SLUGS),
  role: literals('site', 'service_area'),
  decision: localReference,
  effect: localReference,
  match: localMatch,
})
export const localAnchor = localReference.extend({
  versionKey: v.string(),
  sha256: v.string(),
  itemKey: v.string(),
  pageDigest: v.string(),
  start: v.number(),
  end: v.number(),
  citation: storedCitation,
})
export const localProof = v.object({
  match: localMatch,
  decision: localAnchor,
  effect: localAnchor,
  bridge: v.array(localAnchor),
  digest: v.string(),
})
export const localInspection = localProof.extend({
  raw: v.string(),
  reason: v.string(),
  citation: storedCitation,
  support: v.array(storedCitation),
})
export const moneyKind = literals(
  'award',
  'contract_ceiling',
  'payment',
  'investment',
  'tax_relief',
  'bill_effect',
  'request',
  'unknown',
)
export const moneyDetail = v.object({
  kind: moneyKind,
  currency: v.literal('USD'),
  cents: v.optional(v.number()),
  qualifier: v.optional(v.string()),
  scope: v.optional(v.string()),
  period: v.optional(v.string()),
  obligation: v.optional(v.string()),
  replaces: v.optional(v.id('historyLinks')),
})
export const followupExpected = literals(
  'result',
  'notice',
  'order',
  'next_action',
)
export const checkOutcome = literals(
  'checked',
  'failed',
  'unavailable',
  'partial',
)
export const followupTarget = v.object({
  generation: v.string(),
  matterKey: v.string(),
  sourceSlug: v.string(),
  listingKey: v.optional(v.string()),
  expected: followupExpected,
  dueAt: v.number(),
  token: v.string(),
})
export const checkFields = v.object({
  generation: v.string(),
  followupId: v.id('historyFollowups'),
  sourceSlug: v.string(),
  listingKey: v.optional(v.string()),
  token: v.string(),
  checkedAt: v.number(),
  outcome: checkOutcome,
  scanIds: v.optional(v.array(v.id('pipelineScans'))),
})

// A locator must identify one passage in one retained reading. The
// archive and the improved extraction may have different page boundaries.
export const legacyPassage = v.object({
  reading: literals('extracted', 'reparsed'),
  citation: storedCitation,
})
export const legacyDisposition = literals(
  'archive',
  'replacement',
  'superseded',
  'correction',
  'revoked',
)
export const legacyTargetClaim = v.object({
  linkId: v.id('historyLegacy'),
  evidenceId: v.id('historyEvidence'),
  draftId: v.id('pipelineDrafts'),
  generation: v.string(),
  originalEventKey: v.string(),
  eventKey: v.string(),
  matterKey: v.string(),
  versionKey: v.string(),
  contentHash: v.string(),
  digest: v.string(),
  claimKey: v.string(),
  text: v.string(),
  citationIndex: v.number(),
  citation: storedCitation,
  exact: v.boolean(),
})

// No jobs here deliver mail or write to live receipts, trackers or
// subscriptions. The claim ledger below is independent of serving state.
export const historyTables = {
  historyMatters: defineTable({
    generation: v.string(),
    matterKey: v.string(),
    bodyKey: v.string(),
    jurisdictionSlug: v.string(),
    question: v.string(),
    currentEventKey: v.optional(v.string()),
    state: v.optional(historyAction),
    scheduledDate: v.optional(v.string()),
    hold: v.optional(v.string()),
    redirectTo: v.optional(v.string()),
  })
    .index('by_generation_and_matterKey', ['generation', 'matterKey'])
    .index('by_generation_and_hold', ['generation', 'hold']),

  historyEvents: defineTable({
    generation: v.string(),
    matterKey: v.string(),
    originalMatterKey: v.string(),
    eventKey: v.string(),
    sourceSlug: v.string(),
    listingKey: v.optional(v.string()),
    bodyKey: v.string(),
    headline: v.string(),
    action: historyAction,
    occurredDate: v.optional(v.string()),
    scheduledDate: v.optional(v.string()),
    effectiveDate: v.optional(v.string()),
    orderDecision: v.optional(literals('approved', 'denied')),
    tally: v.optional(v.string()),
    rollCallDigest: v.optional(v.string()),
    amountUsd: v.optional(v.number()),
    recordKind: historyRecordKind,
    firstSeenAt: v.number(),
    verifiedAt: v.number(),
    hold: v.optional(v.string()),
    supersededBy: v.optional(v.string()),
    supersedes: v.optional(v.string()),
    change: v.optional(literals('correction', 'update')),
    needsOrder: v.optional(v.boolean()),
  })
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_generation_and_matterKey_and_occurredDate', [
      'generation',
      'matterKey',
      'occurredDate',
    ]),

  // The same event can have minutes, a summary, an amended record and
  // several legacy receipt URLs. Keep their locators tied to each version.
  historyEvidence: defineTable({
    generation: v.string(),
    eventKey: v.string(),
    evidenceKey: v.string(),
    sourceSlug: v.string(),
    bodyKey: v.string(),
    meetingDate: v.optional(v.string()),
    itemKey: v.string(),
    versionKey: v.string(),
    status: receiptStatus,
    deadlineDate: v.optional(v.string()),
    amountUsd: v.optional(v.number()),
    amountCitationIndex: v.optional(v.number()),
    headingCitationIndex: v.optional(v.number()),
    rollCall: v.optional(
      v.object({
        citationIndex: v.number(),
        anchorIndex: v.number(),
        yeas: v.array(v.string()),
        nays: v.array(v.string()),
        absent: v.array(v.string()),
      }),
    ),
    effectiveCitationIndex: v.optional(v.number()),
    issuedCitationIndex: v.optional(v.number()),
    url: v.string(),
    title: v.string(),
    publishedDate: v.optional(v.string()),
    observedAt: v.number(),
    verifiedAt: v.number(),
    citations: v.array(storedCitation),
  })
    .index('by_generation_and_evidenceKey', ['generation', 'evidenceKey'])
    .index('by_generation_and_bodyKey_and_meetingDate', [
      'generation',
      'bodyKey',
      'meetingDate',
    ])
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_generation_and_itemKey', ['generation', 'itemKey'])
    .index('by_generation_and_sourceSlug_and_url', [
      'generation',
      'sourceSlug',
      'url',
    ]),

  // An authenticated review can associate separate motions with one old
  // URL. Keep the retired review as evidence if someone undoes that choice.
  historyLegacy: defineTable({
    generation: v.string(),
    receiptId: v.id('receipts'),
    receiptDigest: v.string(),
    eventKey: v.string(),
    evidenceId: v.id('historyEvidence'),
    citationIndex: v.number(),
    legacyCitationIndex: v.number(),
    passage: v.string(),
    claimKeys: v.array(v.string()),
    reviewer: v.string(),
    reason: v.string(),
    reviewedAt: v.number(),
    state: literals('linked', 'revoked'),
    revokedBy: v.optional(v.string()),
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.string()),
  }).index('by_generation_and_receiptId_and_state', [
    'generation',
    'receiptId',
    'state',
  ]),

  // Keep accepted corrections when the active read generation changes.
  // One indexed head per original claim. A new review or revocation
  // appends a row and clears only the prior head marker.
  historyLegacyDecisions: defineTable({
    receiptId: v.id('receipts'),
    receiptSlug: v.string(),
    publishedAt: v.number(),
    documentId: v.id('sourceDocuments'),
    contentHash: v.string(),
    digest: v.string(),
    claimKey: v.string(),
    previous: v.string(),
    source: legacyPassage,
    kind: legacyDisposition,
    target: v.optional(legacyTargetClaim),
    correctedText: v.optional(v.string()),
    current: v.boolean(),
    priorId: v.optional(v.id('historyLegacyDecisions')),
    reviewer: v.string(),
    reason: v.string(),
    reviewedAt: v.number(),
  })
    .index('by_receiptId_and_current', ['receiptId', 'current'])
    .index('by_receiptId_and_reviewedAt', ['receiptId', 'reviewedAt'])
    .index('by_receiptId_and_claimKey_and_reviewedAt', [
      'receiptId',
      'claimKey',
      'reviewedAt',
    ]),

  historyLinks: defineTable({
    generation: v.string(),
    eventKey: v.string(),
    evidenceId: v.id('historyEvidence'),
    citationIndex: v.number(),
    bodyKey: v.string(),
    relation: historyRelation,
    scheme: v.string(),
    value: v.string(),
    raw: v.string(),
    role: v.string(),
    state: literals('candidate', 'verified', 'withdrawn'),
    proceedingKey: v.optional(v.string()),
    identifierId: v.optional(v.id('historyLinks')),
    partyId: v.optional(v.id('historyLinks')),
    money: v.optional(moneyDetail),
    localReview: v.optional(
      localProof.extend({
        reviewId: v.id('historyReviews'),
        reviewDigest: v.string(),
      }),
    ),
  })
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_generation_and_relation_and_value_and_state', [
      'generation',
      'relation',
      'value',
      'state',
    ])
    .index('by_generation_and_proceedingKey_and_relation_and_state', [
      'generation',
      'proceedingKey',
      'relation',
      'state',
    ])
    .index('by_generation_and_state', ['generation', 'state'])
    .index('by_generation_and_money_replaces_and_state', [
      'generation',
      'money.replaces',
      'state',
    ])
    .index('by_evidenceId', ['evidenceId']),

  historyReviews: defineTable({
    generation: v.string(),
    eventKey: v.string(),
    reviewer: v.string(),
    reason: v.string(),
    evidenceId: v.id('historyEvidence'),
    citationIndex: v.number(),
    action: literals(
      'confirm',
      'withdraw',
      'link',
      'split',
      'correction',
      'update',
      'hold',
      'release',
      'reconcile',
    ),
    jobId: v.optional(v.id('pipelineJobs')),
    linkId: v.optional(v.id('historyLinks')),
    fromMatterKey: v.optional(v.string()),
    toMatterKey: v.optional(v.string()),
    targetEventKey: v.optional(v.string()),
    crossReference: v.optional(
      v.object({
        evidenceId: v.id('historyEvidence'),
        citationIndex: v.number(),
        phrase: v.string(),
      }),
    ),
    reviewedAt: v.number(),
  }).index('by_generation_and_eventKey', ['generation', 'eventKey']),

  historyFollowups: defineTable(
    followupTarget.extend({
      eventKey: v.string(),
      state: literals('open', 'closed'),
      anchorDay: v.string(),
      scheduledDate: v.optional(v.string()),
      attempts: v.number(),
      failures: v.number(),
      lastAttemptAt: v.optional(v.number()),
      lastCheckedAt: v.optional(v.number()),
      lastCheckedFor: v.optional(followupExpected),
      lastOutcome: v.optional(checkOutcome),
      escalatedAt: v.optional(v.number()),
    }),
  )
    .index('by_generation_and_state_and_dueAt', [
      'generation',
      'state',
      'dueAt',
    ])
    .index('by_generation_and_matterKey', ['generation', 'matterKey'])
    .index('by_generation_and_state_and_escalatedAt', [
      'generation',
      'state',
      'escalatedAt',
    ]),

  historyChecks: defineTable(
    checkFields.extend({
      eventKey: v.string(),
      expected: followupExpected,
      reason: v.optional(
        literals(
          'no_scan',
          'stale_scan',
          'failed_scan',
          'incomplete_scan',
          'no_matching_record',
        ),
      ),
    }),
  ).index('by_followupId_and_checkedAt', ['followupId', 'checkedAt']),
}
