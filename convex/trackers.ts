import { v } from 'convex/values'

import { query } from './_generated/server'
import schema from './schema'

// Featured trackers for the home strip, lowest rank first. Trackers without a
// rank stay off the strip.
export const featured = query({
  args: {},
  returns: v.array(schema.doc('trackers')),
  handler: async (ctx) => {
    return await ctx.db
      .query('trackers')
      .withIndex('by_featuredRank', (q) => q.gte('featuredRank', 0))
      .take(6)
  },
})

export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(schema.doc('trackers'), v.null()),
  handler: async (ctx, args) => {
    return await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
  },
})
