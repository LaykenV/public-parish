import { v } from 'convex/values'

import { components, internal } from '../_generated/api'
import { internalMutation } from '../_generated/server'

const SUBSCRIBER_BATCH = 50
// Delivery rows deleted per run. A subscriber is deleted only after all of
// its delivery rows are gone, so no row is left pointing at nothing.
export const DELIVERY_BATCH = 200
const PENDING_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

// An address that never finished the email check is deleted after a week.
export const removeUnverifiedSubscribers = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), continued: v.boolean() }),
  handler: async (ctx) => {
    const stale = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_state_and_createdAt', (q) =>
        q
          .eq('state', 'pending')
          .lte('createdAt', Date.now() - PENDING_RETENTION_MS),
      )
      .take(SUBSCRIBER_BATCH)
    let budget = DELIVERY_BATCH
    let deleted = 0
    let continued = stale.length === SUBSCRIBER_BATCH
    for (const subscriber of stale) {
      const deliveries = () =>
        ctx.db
          .query('emailDeliveries')
          .withIndex('by_subscriberId_and_createdAt', (q) =>
            q.eq('subscriberId', subscriber._id),
          )
      for (const delivery of await deliveries().take(budget)) {
        await ctx.db.delete('emailDeliveries', delivery._id)
        budget -= 1
      }
      // Reads in a mutation see its own deletes.
      if ((await deliveries().first()) !== null) {
        continued = true
        break
      }
      await ctx.db.delete('emailSubscribers', subscriber._id)
      deleted += 1
      if (budget === 0) {
        continued = true
        break
      }
    }
    if (continued) {
      await ctx.scheduler.runAfter(
        0,
        internal.email.retention.removeUnverifiedSubscribers,
        {},
      )
    }
    return { deleted, continued }
  },
})

// The AgentMail component keeps message bodies until told to drop them.
export const removeFinalizedAgentMailPayloads = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), continued: v.boolean() }),
  handler: async (ctx) => {
    const result = await ctx.runMutation(
      components.agentmail.lib.cleanupFinalizedOutbound,
      {},
    )
    if (result.continued) {
      await ctx.scheduler.runAfter(
        0,
        internal.email.retention.removeFinalizedAgentMailPayloads,
        {},
      )
    }
    return result
  },
})
