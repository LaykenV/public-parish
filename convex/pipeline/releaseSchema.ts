import { defineTable } from 'convex/server'
import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import {
  jurisdictionSlug,
  receiptCategory,
  receiptStatus,
  storedMoneyImpact,
  storedNextDeadline,
  heatSignal,
  storedCitation,
} from '../validators'
import { followupExpected, historyAction } from './historySchema'

export const releaseReceiptId = v.union(
  v.id('receipts'),
  v.id('pipelinePublications'),
)
export const receiptFields = {
  slug: v.string(),
  jurisdictionSlug,
  sourceName: v.string(),
  category: receiptCategory,
  headline: v.string(),
  plainEnglishSummary: v.optional(v.string()),
  tldrBullets: v.array(v.string()),
  moneyImpact: storedMoneyImpact,
  whoIsAffected: v.optional(v.string()),
  status: receiptStatus,
  nextDeadline: storedNextDeadline,
  citizenHeatScore: v.number(),
  heatSignals: v.array(heatSignal),
  citations: v.array(storedCitation),
  trackerIds: v.array(v.id('trackers')),
  publishedAt: v.number(),
}
export const eventLine = v.object({
  eventKey: v.string(),
  action: historyAction,
  headline: v.string(),
  date: v.optional(v.string()),
  tally: v.optional(v.string()),
  change: v.optional(literals('correction', 'update')),
  replaced: v.boolean(),
  citations: v.array(storedCitation),
})
export const parishEffect = v.object({
  parish: jurisdictionSlug,
  reason: v.string(),
  citation: storedCitation,
  support: v.array(storedCitation),
})
export const decisionSummary = v.object({
  matterKey: v.string(),
  eventKey: v.string(),
  question: v.string(),
  asOfDay: v.string(),
  recordDay: v.optional(v.string()),
  recordKind: literals('agenda', 'minutes', 'order', 'other'),
  updatedAt: v.number(),
  scheduledDate: v.optional(v.string()),
  tally: v.optional(v.string()),
  localReason: v.optional(v.string()),
  localCitation: v.optional(storedCitation),
  localSupport: v.optional(v.array(storedCitation)),
  localEffects: v.optional(v.array(parishEffect)),
  archived: v.boolean(),
  underReview: v.optional(v.boolean()),
  recordDayCorrection: v.optional(
    v.object({
      previousRecordDay: v.string(),
      recordDay: v.string(),
      reason: v.string(),
      correctedAt: v.number(),
    }),
  ),
  nextCheck: v.optional(
    v.object({
      expected: followupExpected,
      dueAt: v.number(),
      lastCheckedAt: v.optional(v.number()),
    }),
  ),
})
export const releaseOverview = v.object({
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
    v.object({ trackerId: v.id('trackers'), receipts: v.number() }),
  ),
  capped: v.boolean(),
})
export const releaseState = literals(
  'building',
  'blocked',
  'ready',
  'active',
  'retained',
  'rolled_back',
)
export const sender = literals('legacy', 'paused', 'released')
export const releaseTables = {
  // One row changes which immutable index the website, Ask and mail read.
  // No checkpoint ever snapshots a person's current preferences here.
  pipelineReviewVersion: defineTable({
    key: v.literal('claims'),
    value: v.number(),
  }).index('by_key', ['key']),
  pipelineSwitch: defineTable({
    key: v.literal('read'),
    epoch: v.number(),
    generation: v.optional(v.string()),
    previous: v.optional(v.string()),
    sender,
    changedAt: v.number(),
  }).index('by_key', ['key']),
  pipelineSwitchHistory: defineTable({
    epoch: v.number(),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    sender,
    at: v.number(),
    reason: v.string(),
    action: literals('activate', 'rollback', 'pause', 'resume'),
    reviewHash: v.optional(v.string()),
  }).index('by_epoch', ['epoch']),
  // The released publication IDs remain valid audit references even
  // after their rows leave the searchable generation.
  pipelineUpdateReverts: defineTable({
    generation: v.string(),
    matterKey: v.string(),
    eventKey: v.string(),
    publicationId: v.id('pipelinePublications'),
    restoredId: v.optional(v.id('pipelinePublications')),
    previousNextCheck: decisionSummary.fields.nextCheck,
    reviewer: v.string(),
    reason: v.string(),
    at: v.number(),
  })
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_generation_and_matterKey', ['generation', 'matterKey']),
  pipelineRecordCorrections: defineTable({
    generation: v.string(),
    publicationId: v.id('pipelinePublications'),
    slug: v.string(),
    matterKey: v.string(),
    eventKey: v.string(),
    originalDigest: v.string(),
    previousRecordDay: v.string(),
    recordDay: v.string(),
    reviewer: v.string(),
    reason: v.string(),
    at: v.number(),
  })
    .index('by_generation_and_slug', ['generation', 'slug'])
    .index('by_matterKey_and_eventKey', ['matterKey', 'eventKey']),
  pipelineReleases: defineTable({
    updates: v.optional(
      v.object({
        publisher: v.string(),
        approval: v.string(),
        since: v.number(),
        pass: v.number(),
        through: v.number(),
      }),
    ),
    updateDigest: v.optional(v.string()),
    generation: v.string(),
    state: releaseState,
    rehearsal: v.boolean(),
    phase: literals('records', 'claims', 'done'),
    auditVersion: v.optional(v.string()),
    assessed: v.number(),
    claims: v.number(),
    unresolved: v.number(),
    day: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    activatedAt: v.optional(v.number()),
    cursor: v.union(v.string(), v.null()),
    problems: v.array(v.string()),
    through: v.number(),
    scanned: v.number(),
    visible: v.number(),
    archived: v.number(),
    skipped: v.number(),
    digest: v.string(),
    overview: releaseOverview,
    sourceSlugs: v.array(v.string()),
    channelCount: v.number(),
    approvalHash: v.optional(v.string()),
    commit: v.optional(v.string()),
  })
    .index('by_generation', ['generation'])
    .index('by_state', ['state']),
  // Every published word comes through currentDraft. An index hit alone
  // cannot grant access to this table. Read the switch in the same query.
  pipelinePublications: defineTable({
    ...receiptFields,
    withdrawnAt: v.optional(v.number()),
    ordinal: v.optional(v.number()),
    archiveOn: v.optional(v.string()),
    refreshOn: v.optional(v.string()),
    update: v.optional(
      v.object({
        publisher: v.string(),
        approval: v.string(),
        acceptedAt: v.number(),
        prior: v.optional(v.id('pipelinePublications')),
        action: historyAction,
        change: v.optional(literals('correction', 'update')),
        supersedes: v.optional(v.string()),
      }),
    ),
    generation: v.string(),
    question: v.string(),
    sourceSlug: v.string(),
    matterKey: v.string(),
    eventKey: v.string(),
    draftId: v.id('pipelineDrafts'),
    recordText: v.string(),
    documentUrl: v.string(),
    originalDigest: v.string(),
    trackerSlugs: v.array(v.string()),
    decision: decisionSummary,
  })
    .index('by_generation_and_refreshOn', ['generation', 'refreshOn'])
    .index('by_generation_and_sourceSlug', [
      'generation',
      'sourceSlug',
      'decision.archived',
    ])
    .index('by_generation_and_slug', ['generation', 'slug'])
    .index('by_generation_and_matterKey', ['generation', 'matterKey'])
    .index('by_generation_and_eventKey', ['generation', 'eventKey'])
    .index('by_slug', ['slug']),
  // A place membership needs either the original jurisdiction or a
  // reviewed local effect. A tracker membership needs a verified project.
  pipelinePlacements: defineTable({
    generation: v.string(),
    channel: v.string(),
    category: receiptCategory,
    publicationId: v.id('pipelinePublications'),
    priority: v.number(),
    heat: v.number(),
    publishedAt: v.number(),
    catalogAt: v.optional(v.number()),
    searchText: v.string(),
    reason: v.optional(v.string()),
    citation: v.optional(storedCitation),
    support: v.optional(v.array(storedCitation)),
  })
    .index('by_generation_and_publicationId', ['generation', 'publicationId'])
    .index('by_generation_and_channel_and_priority', [
      'generation',
      'channel',
      'priority',
    ])
    .index('by_generation_and_channel_and_category_and_priority', [
      'generation',
      'channel',
      'category',
      'priority',
    ])
    .index('by_generation_and_channel_and_catalogAt', [
      'generation',
      'channel',
      'catalogAt',
    ])
    .index('by_generation_and_channel_and_publishedAt', [
      'generation',
      'channel',
      'publishedAt',
    ])
    .index('by_generation_and_channel_and_heat', [
      'generation',
      'channel',
      'heat',
    ])
    .index('by_generation_and_channel_and_category_and_heat', [
      'generation',
      'channel',
      'category',
      'heat',
    ])
    .searchIndex('search_publications', {
      searchField: 'searchText',
      filterFields: ['generation', 'channel', 'category'],
    }),
}
