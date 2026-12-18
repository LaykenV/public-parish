import { defineTable } from 'convex/server'
import { v } from 'convex/values'

export const askArchiveTables = {
  // A replacement or correction can retire an entire packet without
  // rewriting the sealed backfill or scanning its items.
  pipelineAskReplacements: defineTable({
    generation: v.string(),
    key: v.string(),
    withdrawal: v.optional(
      v.object({ reviewer: v.string(), reason: v.string(), at: v.number() }),
    ),
  }).index('by_generation_and_key', ['generation', 'key']),
}
