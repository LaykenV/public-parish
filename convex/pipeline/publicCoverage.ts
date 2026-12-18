import { chicagoDay } from '../../src/lib/chicago-day'
import { activeUpdates } from './updatePermit'
import { v } from 'convex/values'
import type { QueryCtx } from '../_generated/server'
import type { JurisdictionSlug } from '../validators'
import { candidateSources, listingInfo } from './catalog'
import { knownGapSources } from './launchScope'
import { getGeneration, getListing } from './work'

export const agency = v.object({
  name: v.string(),
  url: v.string(),
  through: v.string(),
})

// Report only the sources actually checked for the active release, plus
// explicit known gaps for parked bodies so no unchecked body looks verified.
export async function publishedChecks(
  ctx: QueryCtx,
  generation: string,
  place: JurisdictionSlug,
) {
  const run = await getGeneration(ctx, generation)
  if (!run) return []
  const live = await activeUpdates(ctx)
  const publisher = live?.row.generation === generation ? live.publisher : null
  // The scheduler writes this clock even on a poll with no new documents.
  const now = publisher?.lastDispatchAt ?? 0
  const included = new Set(run.sourceSlugs)
  const rows = []
  for (const source of candidateSources) {
    if (source.jurisdictionSlug !== place) continue
    if (!included.has(source.slug)) {
      const gap = knownGapSources[source.slug]
      if (gap) {
        rows.push({
          slug: source.slug,
          released: undefined,
          lastSuccessAt: undefined,
          scheduled: false,
          failed: false,
          partial: false,
          gap,
          gapName: source.name,
        })
      }
      continue
    }
    const scheduled = !!publisher?.sourceSlugs.includes(source.slug)
    const checks = await Promise.all(
      listingInfo(source).map((info) =>
        getListing(
          ctx,
          scheduled ? publisher!.generation : generation,
          info.listingKey,
        ),
      ),
    )
    const success = checks.flatMap((row) =>
      row?.lastSuccessAt ? [row.lastSuccessAt] : [],
    )
    const completeTimes = checks.flatMap((row) =>
      row?.lastCompleteAt ? [row.lastCompleteAt] : [],
    )
    const incomplete = checks.some(
      (row) =>
        !row?.lastCompleteAt ||
        !!row.lastProblem ||
        (scheduled && now >= row.lastCompleteAt + row.intervalMs) ||
        row.lastCompleteAt < (row.lastAttemptAt ?? 0),
    )
    const verifiedThrough =
      checks.length && completeTimes.length === checks.length
        ? chicagoDay(Math.min(...completeTimes))
        : checks.length && success.length === checks.length
          ? chicagoDay(Math.min(...success))
          : undefined
    rows.push({
      slug: source.slug,
      released: verifiedThrough
        ? {
            name: source.name,
            url: source.rootUrl,
            through: verifiedThrough,
          }
        : undefined,
      // Use the oldest successful listing so that a fresh agenda cannot
      // make a stale page of minutes look current.
      lastSuccessAt:
        success.length === checks.length ? Math.min(...success) : undefined,
      scheduled,
      failed: !success.length && checks.some((c) => !!c?.lastProblem),
      partial: incomplete,
    })
  }
  return rows
}
