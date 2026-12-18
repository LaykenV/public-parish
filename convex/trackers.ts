import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { query } from './_generated/server'
import schema from './schema'
import { activeGeneration, releasedTracker } from './pipeline/released'

// Old rows can hold a mixed dollar sum, an expired vote label and a
// milestone without a machine-readable day. Pages use dated receipts.
const publicTracker = schema
  .doc('trackers')
  .omit('totalDollarsLabel', 'statusLabel', 'nextMilestone')
  .extend({
    coverUrl: v.optional(v.string()),
  })

type PublicTracker = Infer<typeof publicTracker>

async function withCover(
  ctx: QueryCtx,
  tracker: Doc<'trackers'>,
): Promise<PublicTracker> {
  const {
    totalDollarsLabel: _total,
    statusLabel: _status,
    nextMilestone: _milestone,
    ...view
  } = tracker
  const generation = await activeGeneration(ctx)
  if (generation) {
    const latest = (await releasedTracker(ctx, generation, view.slug, 1)).at(0)
    // Never surface an old rollup or infer a total across new events.
    view.summaryPlainEnglish =
      latest?.plainEnglishSummary ??
      latest?.headline ??
      'No verified update is available for this tracker.'
  }
  if (view.coverStorageId === undefined) return view
  const coverUrl = await ctx.storage.getUrl(view.coverStorageId)
  return coverUrl === null ? view : { ...view, coverUrl }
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
      if (row.archivedAt !== undefined) continue
      const generation = await activeGeneration(ctx)
      if (
        generation &&
        !(await releasedTracker(ctx, generation, row.slug, 1)).length
      )
        continue
      views.push(await withCover(ctx, row))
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
