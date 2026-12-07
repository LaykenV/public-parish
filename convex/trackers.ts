import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { query } from './_generated/server'
import schema from './schema'

// A tracker as pages see it: the row plus a URL for its stored cover, when
// it has one. Seeded trackers use the art in public/trackers instead.
const publicTracker = schema.doc('trackers').extend({
  coverUrl: v.optional(v.string()),
})

type PublicTracker = Infer<typeof publicTracker>

async function withCover(
  ctx: QueryCtx,
  tracker: Doc<'trackers'>,
): Promise<PublicTracker> {
  if (tracker.coverStorageId === undefined) return tracker
  const coverUrl = await ctx.storage.getUrl(tracker.coverStorageId)
  return coverUrl === null ? tracker : { ...tracker, coverUrl }
}

// Featured trackers for the home strip, lowest rank first. Trackers without a
// rank, archived ones included, stay off the strip.
export const featured = query({
  args: {},
  returns: v.array(publicTracker),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('trackers')
      .withIndex('by_featuredRank', (q) => q.gte('featuredRank', 0))
      .take(6)
    const views = []
    for (const row of rows) {
      if (row.archivedAt === undefined) views.push(await withCover(ctx, row))
    }
    return views
  },
})

// Every tracker page stays up, archived ones too.
export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(publicTracker, v.null()),
  handler: async (ctx, args) => {
    const tracker = await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()
    return tracker === null ? null : await withCover(ctx, tracker)
  },
})

// The trackers one receipt sits on, for "Part of" on its page. A receipt
// holds at most five.
export const byIds = query({
  args: { ids: v.array(v.id('trackers')) },
  returns: v.array(publicTracker),
  handler: async (ctx, args) => {
    const views = []
    for (const id of args.ids.slice(0, 5)) {
      const tracker = await ctx.db.get('trackers', id)
      if (tracker !== null) views.push(await withCover(ctx, tracker))
    }
    return views
  },
})
