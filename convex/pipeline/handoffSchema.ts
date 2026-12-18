// This ledger has no addresses, tokens, outbound requests or jobs. A read
// switch can only invalidate a rehearsal. Nothing here selects a live sender.
import { literals } from 'convex-helpers/validators'
import { defineTable } from 'convex/server'
import { v } from 'convex/values'

export const handoffTiming = literals('instant', 'weekly')
export const rehearsalState = literals(
  'planned',
  'rehearsed',
  'uncertain',
  'cancelled',
)
export const handoffReason = literals(
  'reserved',
  'already_reserved',
  'rehearsed',
  'ambiguous',
  'confirmed',
  'not_dispatched',
  'cancelled',
  'expired',
  'paused',
  'sender_changed',
  'suppressed',
  'consent_changed',
  'unresolved_delivery',
  'conflict',
  'stale_evidence',
  'ineligible',
  'duplicate',
  'edition_used',
)
const slot = v.number()
const epoch = v.number()
const units = v.array(
  v.object({
    eventKey: v.string(),
    revision: v.string(),
  }),
)
const material = v.object({
  eventKey: v.string(),
  revision: v.string(),
  matterKey: v.string(),
  change: literals('date', 'outcome', 'correction', 'other'),
  materialDigest: v.string(),
  draftId: v.id('pipelineDrafts'),
  peerId: v.id('pipelineDrafts'),
})
export const handoffTables = {
  pipelineHandoffControls: defineTable({
    key: v.literal('rehearsal'),
    epoch,
    switchEpoch: v.number(),
    previous: v.string(),
    candidate: v.string(),
    sender: v.union(v.string(), v.null()),
    liveFrom: v.number(),
    changedAt: v.number(),
  }).index('by_key', ['key']),
  // A fixture must have an explicit suppression check. An absent row is
  // unknown, so neither planning nor handoff can proceed.
  pipelineHandoffSuppressions: defineTable({
    slot,
    subscriberId: v.id('emailSubscribers'),
    status: literals('clear', 'suppressed', 'unknown'),
    checkedAt: v.number(),
  }).index('by_slot', ['slot']),
  pipelineHandoffIntents: defineTable({
    slot,
    subscriberId: v.id('emailSubscribers'),
    epoch,
    switchEpoch: v.number(),
    sender: v.string(),
    timing: handoffTiming,
    weekKey: v.optional(v.string()),
    units: v.array(material),
    state: rehearsalState,
    reason: handoffReason,
    plannedAt: v.number(),
    expiresAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_state', ['state'])
    .index('by_slot_and_plannedAt', ['slot', 'plannedAt']),
  // A claim outlives a switch, rollback, receipt or PDF replacement.
  // Weekly editions get a separate claim for their Chicago Monday.
  pipelineHandoffClaims: defineTable({
    slot,
    timing: handoffTiming,
    key: v.string(),
    intentId: v.id('pipelineHandoffIntents'),
  })
    .index('by_slot_and_timing_and_key', ['slot', 'timing', 'key'])
    .index('by_intentId', ['intentId']),
  // Keep the full original edition, including queued or uncertain
  // deliveries. A later review cannot silently retarget its receipt IDs.
  pipelineHandoffMappings: defineTable({
    slot,
    deliveryId: v.id('emailDeliveries'),
    timing: handoffTiming,
    weekKey: v.optional(v.string()),
    receiptIds: v.array(v.id('receipts')),
    units,
    checkedAt: v.number(),
  })
    .index('by_deliveryId', ['deliveryId'])
    .index('by_slot', ['slot']),
}
