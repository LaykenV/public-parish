// An edition holds references and stable delivery keys. No message, address,
// management token or encrypted copy of subscriber data belongs here.
import { defineTable } from 'convex/server'
import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import {
  jurisdictionSlug,
  receiptStatus,
  storedNextDeadline,
} from '../validators'

export const liveTiming = literals('instant', 'weekly')
const cursor = v.union(v.string(), v.null())
const subscriberId = v.id('emailSubscribers')
const sweepId = v.id('pipelineDeliverySweeps')
const selection = v.array(v.id('pipelineDeliveryCandidates'))
const unit = { eventKey: v.string(), revision: v.string() }
const identity = {
  epoch: v.number(),
  timing: liveTiming,
  edition: v.string(),
}
const change = literals('date', 'outcome', 'correction', 'other')
export const liveDeliveryTables = {
  pipelineDeliveryPermits: defineTable({
    epoch: v.number(),
    generation: v.string(),
    shadow: v.string(),
    liveFrom: v.number(),
    authorizedAt: v.number(),
    previous: v.optional(v.string()),
    releaseApproval: v.string(),
    approval: v.string(),
    shadowThrough: v.number(),
    shadowPass: v.number(),
  }).index('by_epoch', ['epoch']),
  pipelineDeliverySweeps: defineTable({
    ...identity,
    phase: literals('records', 'readers', 'done'),
    asOf: v.number(),
    cursor,
    loaded: v.number(),
    excluded: v.number(),
    readers: v.number(),
    held: v.number(),
    subscriberId: v.optional(subscriberId),
    lastOrdinal: v.number(),
    selected: selection,
    consentHash: v.optional(v.string()),
  }).index('by_epoch_and_timing_and_edition', ['epoch', 'timing', 'edition']),
  pipelineDeliveryCandidates: defineTable({
    sweepId,
    ordinal: v.number(),
    publicationId: v.id('pipelinePublications'),
    shadowDraftId: v.id('pipelineDrafts'),
    proofHash: v.string(),
    ...unit,
    materialDigest: v.string(),
    matterKey: v.string(),
    change,
    firstSeenAt: v.number(),
    verifiedAt: v.number(),
    acceptedAt: v.optional(v.number()),
    postedDay: v.optional(v.string()),
    publishedDate: v.optional(v.string()),
    trackerSlugs: v.array(v.string()),
    receipt: v.object({
      jurisdictionSlug,
      status: receiptStatus,
      reviewState: v.literal('verified'),
      nextDeadline: storedNextDeadline,
      citizenHeatScore: v.number(),
    }),
  }).index('by_sweepId_and_ordinal', ['sweepId', 'ordinal']),
  pipelineDeliveryOutbox: defineTable({
    ...identity,
    subscriberId,
    sweepId,
    selected: selection,
    consentHash: v.string(),
    state: literals(
      'planned',
      'cancelled',
      'queued',
      'sent',
      'uncertain',
      'failed',
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
    deliveryId: v.optional(v.id('emailDeliveries')),
    outboundId: v.optional(v.string()),
  })
    .index('by_sweepId_and_state', ['sweepId', 'state'])
    .index('by_deliveryId', ['deliveryId'])
    .index('by_state_and_updatedAt', ['state', 'updatedAt'])
    .index('by_timing_and_createdAt', ['timing', 'createdAt']),
  pipelineDeliveryClaims: defineTable({
    subscriberId,
    timing: liveTiming,
    key: v.string(),
    outboxId: v.id('pipelineDeliveryOutbox'),
    createdAt: v.number(),
  }).index('by_subscriberId_and_timing_and_key', [
    'subscriberId',
    'timing',
    'key',
  ]),
  pipelineDeliveryLegacy: defineTable({
    subscriberId,
    deliveryId: v.id('emailDeliveries'),
    timing: liveTiming,
    weekKey: v.optional(v.string()),
    receiptIds: v.array(v.id('receipts')),
    units: v.array(v.object(unit)),
  }).index('by_subscriberId', ['subscriberId']),
  // Outbound component IDs expire. Retain a final observed acknowledgement
  // separately from consent and the current management link.
  pipelineDeliveryAcknowledgements: defineTable({
    subscriberId,
    addressHash: v.string(),
    deliveryId: v.id('emailDeliveries'),
    outboundId: v.string(),
    checkedAt: v.optional(v.number()),
    acceptedAt: v.optional(v.number()),
    nextAt: v.optional(v.number()),
    retired: v.boolean(),
  })
    .index('by_deliveryId', ['deliveryId'])
    .index('by_subscriberId_and_retired', ['subscriberId', 'retired'])
    .index('by_retired_and_nextAt', ['retired', 'nextAt'])
    .index('by_nextAt', ['nextAt']),
  pipelineDeliveryHolds: defineTable({
    subscriberId,
    addressHash: v.string(),
    reason: literals(
      'manual',
      'bounced',
      'complained',
      'rejected',
      'unknown',
      'failed',
    ),
    heldAt: v.number(),
  }).index('by_addressHash', ['addressHash']),
}
