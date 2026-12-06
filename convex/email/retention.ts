import { v } from 'convex/values'

import { components, internal } from '../_generated/api'
import { internalMutation } from '../_generated/server'

const BATCH_SIZE = 100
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
      .take(BATCH_SIZE)
    for (const subscriber of stale) {
      const deliveries = await ctx.db
        .query('emailDeliveries')
        .withIndex('by_subscriberId_and_createdAt', (q) =>
          q.eq('subscriberId', subscriber._id),
        )
        .take(20)
      for (const delivery of deliveries) {
        await ctx.db.delete('emailDeliveries', delivery._id)
      }
      await ctx.db.delete('emailSubscribers', subscriber._id)
    }
    const continued = stale.length === BATCH_SIZE
    if (continued) {
      await ctx.scheduler.runAfter(
        0,
        internal.email.retention.removeUnverifiedSubscribers,
        {},
      )
    }
    return { deleted: stale.length, continued }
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
