// A caller's generation is a search filter, never permission to see it.
// Resolve the switch and its release in the same Convex transaction.
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { JurisdictionSlug, ReceiptCategory } from '../validators'
import { clampInt } from './work'

const DECISION_SLUG_RE = /^decision-[0-9a-f]{64}$/

export type Publication = Doc<'pipelinePublications'>
export type Placement = Doc<'pipelinePlacements'>
export function switchRow(ctx: QueryCtx) {
  return ctx.db
    .query('pipelineSwitch')
    .withIndex('by_key', (q) => q.eq('key', 'read'))
    .unique()
}
export function releaseRow(ctx: QueryCtx, generation: string) {
  return ctx.db
    .query('pipelineReleases')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
}
export async function activeGeneration(ctx: QueryCtx) {
  const active = await switchRow(ctx)
  if (!active?.generation) return null
  const row = await releaseRow(ctx, active.generation)
  if (!row || row.state !== 'active' || !row.activatedAt)
    throw new Error('Public records are temporarily unavailable.')
  return active.generation
}
export async function legacySender(ctx: QueryCtx) {
  const active = await switchRow(ctx)
  return !active || (!active.generation && active.sender === 'legacy')
}
export async function releasedBySlug(
  ctx: QueryCtx,
  generation: string,
  slug: string,
) {
  if (slug.length > 256 || (await activeGeneration(ctx)) !== generation)
    return null
  return ctx.db
    .query('pipelinePublications')
    .withIndex('by_generation_and_slug', (q) =>
      q.eq('generation', generation).eq('slug', slug),
    )
    .unique()
}
export async function releasedMatter(ctx: QueryCtx, matterKey: string) {
  const generation = await activeGeneration(ctx)
  if (!generation) return null
  const row = await ctx.db
    .query('pipelinePublications')
    .withIndex('by_generation_and_matterKey', (q) =>
      q.eq('generation', generation).eq('matterKey', matterKey),
    )
    .unique()
  return row && !row.decision.archived ? row : null
}
export async function previousPublication(ctx: QueryCtx, slug: string) {
  // Only a previously activated release can have a shared link. Never
  // resolve a private staging row, even for a guessed valid slug.
  if (!DECISION_SLUG_RE.test(slug)) return null
  // Removing a question introduced by a live update must not uncover
  // a different edition with the same slug. A full rollback changes the
  // generation and restores its own link policy.
  const generation = await activeGeneration(ctx)
  if (generation) {
    const removed = await ctx.db
      .query('pipelineUpdateReverts')
      .withIndex('by_generation_and_matterKey', (q) =>
        q
          .eq('generation', generation)
          .eq('matterKey', slug.slice('decision-'.length)),
      )
      .order('desc')
      .first()
    if (removed && !removed.restoredId) return null
  }
  const entries = await ctx.db
    .query('pipelinePublications')
    .withIndex('by_slug', (q) => q.eq('slug', slug))
    .order('desc')
    .take(32)
  for (const row of entries) {
    const release = await releaseRow(ctx, row.generation)
    if (
      release?.activatedAt &&
      ['retained', 'rolled_back'].includes(release.state)
    )
      return {
        ...row,
        decision: { ...row.decision, archived: true, nextCheck: undefined },
      }
  }
  return null
}
export function placeChannel(slug?: JurisdictionSlug) {
  return slug ? 'place:' + slug : 'all'
}
export function trackerChannel(slug: string) {
  return 'tracker:' + slug
}
export async function materialize(
  ctx: QueryCtx,
  generation: string,
  hits: Placement[],
) {
  const rows = await Promise.all(
    hits.map((hit) => ctx.db.get('pipelinePublications', hit.publicationId)),
  )
  return hits.map((hit, i) => {
    const row = rows[i]
    if (!row || row.generation !== generation || row.decision.archived)
      throw new Error('Public index mismatch.')
    const decision =
      hit.reason && hit.citation
        ? {
            ...row.decision,
            localReason: hit.reason,
            localCitation: hit.citation,
            localSupport: hit.support,
          }
        : row.decision
    return { ...row, decision }
  })
}
const bounded = (n: number) =>
  Number.isSafeInteger(n) ? clampInt(n, 1, 120) : 10
export async function releasedSearch(
  ctx: QueryCtx,
  generation: string,
  args: {
    text: string
    jurisdictionSlug?: JurisdictionSlug
    category?: ReceiptCategory
  },
  limit: number,
) {
  const text = args.text.trim().slice(0, 200)
  if (!text || (await activeGeneration(ctx)) !== generation) return []
  const hits = await ctx.db
    .query('pipelinePlacements')
    .withSearchIndex('search_publications', (q) => {
      const s = q
        .search('searchText', text)
        .eq('generation', generation)
        .eq('channel', placeChannel(args.jurisdictionSlug))
      return args.category ? s.eq('category', args.category) : s
    })
    .take(bounded(limit))
  return materialize(ctx, generation, hits)
}
async function latest(
  ctx: QueryCtx,
  generation: string,
  channel: string,
  limit: number,
  publishedSince: number,
) {
  if ((await activeGeneration(ctx)) !== generation) return []
  const hits = await ctx.db
    .query('pipelinePlacements')
    .withIndex('by_generation_and_channel_and_publishedAt', (q) =>
      q
        .eq('generation', generation)
        .eq('channel', channel)
        .gte('publishedAt', publishedSince),
    )
    .order('desc')
    .take(bounded(limit))
  return materialize(ctx, generation, hits)
}
export const releasedLatest = (
  ctx: QueryCtx,
  generation: string,
  jurisdictionSlug: JurisdictionSlug | undefined,
  limit: number,
  publishedSince = 0,
) =>
  latest(ctx, generation, placeChannel(jurisdictionSlug), limit, publishedSince)
export const releasedTracker = (
  ctx: QueryCtx,
  generation: string,
  trackerSlug: string,
  limit: number,
) => latest(ctx, generation, trackerChannel(trackerSlug), limit, 0)
