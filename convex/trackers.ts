import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { query } from './_generated/server'
import schema from './schema'
import { activeGeneration, releasedTracker } from './pipeline/released'
import { listRecentV3Matters } from './v3/public'
import { MIN_FEED_PRIORITY_SCORE } from './v3/validators'

// Old rows can hold a mixed dollar sum, an expired vote label and a
// milestone without a machine-readable day. Pages use dated receipts.
const publicTracker = schema
  .doc('trackers')
  .omit('totalDollarsLabel', 'statusLabel', 'nextMilestone')
  .extend({
    coverUrl: v.optional(v.string()),
  })

type PublicTracker = Infer<typeof publicTracker>

async function isV3ReaderMode(ctx: QueryCtx): Promise<boolean> {
  const cutover = await ctx.db
    .query('v3CutoverConfig')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()
  return cutover?.readerMode === 'v3'
}

function buildLatestV3MatterByTracker(
  matters: ReadonlyArray<Doc<'v3Matters'>>,
): Map<string, Doc<'v3Matters'>> {
  const latestByTracker = new Map<string, Doc<'v3Matters'>>()
  for (const matter of matters) {
    if (matter.priorityScore < MIN_FEED_PRIORITY_SCORE) continue
    for (const slug of matter.trackerSlugs) {
      if (!latestByTracker.has(slug)) {
        latestByTracker.set(slug, matter)
      }
    }
  }
  return latestByTracker
}

async function withCover(
  ctx: QueryCtx,
  tracker: Doc<'trackers'>,
  v3Context?: {
    enabled: boolean
    latestByTracker?: Map<string, Doc<'v3Matters'>>
  },
): Promise<PublicTracker> {
  const {
    totalDollarsLabel: _total,
    statusLabel: _status,
    nextMilestone: _milestone,
    ...view
  } = tracker
  const v3Enabled = v3Context?.enabled ?? (await isV3ReaderMode(ctx))
  if (v3Enabled) {
    const latestV3 =
      v3Context?.latestByTracker !== undefined
        ? v3Context.latestByTracker.get(view.slug)
        : (await listRecentV3Matters(ctx)).find(
            (matter) =>
              matter.priorityScore >= MIN_FEED_PRIORITY_SCORE &&
              matter.trackerSlugs.includes(view.slug),
          )
    // Never surface a stale V2 rollup when no V3 matter is linked yet.
    view.summaryPlainEnglish =
      latestV3 !== undefined
        ? latestV3.plainSummary || latestV3.title
        : 'No verified update is available for this tracker yet.'
  } else {
    const generation = await activeGeneration(ctx)
    if (generation) {
      const latest = (await releasedTracker(ctx, generation, view.slug, 1)).at(0)
      // Never surface an old rollup or infer a total across new events.
      view.summaryPlainEnglish =
        latest?.plainEnglishSummary ??
        latest?.headline ??
        'No verified update is available for this tracker.'
    }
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
    const activeRows = rows.filter((row) => row.archivedAt === undefined)

    if (await isV3ReaderMode(ctx)) {
      const latestByTracker = buildLatestV3MatterByTracker(
        await listRecentV3Matters(ctx),
      )
      const linkedRows = activeRows.filter((row) =>
        latestByTracker.has(row.slug),
      )
      const selected = linkedRows.length > 0 ? linkedRows : activeRows
      const views = []
      for (const row of selected) {
        views.push(
          await withCover(ctx, row, { enabled: true, latestByTracker }),
        )
      }
      return views
    }

    const views = []
    for (const row of activeRows) {
      const generation = await activeGeneration(ctx)
      if (
        generation &&
        !(await releasedTracker(ctx, generation, row.slug, 1)).length
      )
        continue
      views.push(await withCover(ctx, row, { enabled: false }))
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
    const ids = args.ids.slice(0, 5)
    if (ids.length === 0) return []
    const v3Enabled = await isV3ReaderMode(ctx)
    const latestByTracker = v3Enabled
      ? buildLatestV3MatterByTracker(await listRecentV3Matters(ctx))
      : undefined
    const views = []
    for (const id of ids) {
      const tracker = await ctx.db.get('trackers', id)
      if (tracker !== null) {
        views.push(
          await withCover(ctx, tracker, {
            enabled: v3Enabled,
            latestByTracker,
          }),
        )
      }
    }
    return views
  },
})
