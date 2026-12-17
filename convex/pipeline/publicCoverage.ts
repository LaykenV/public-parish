import { v } from 'convex/values'
import type { QueryCtx } from '../_generated/server'
import type { JurisdictionSlug } from '../validators'
import { candidateSources, listingInfo } from './catalog'
import { getGeneration, getListing } from './work'

export const agency = v.object({
  name: v.string(),
  url: v.string(),
  through: v.string(),
})

// Report only the sources actually checked for the active release. A shadow
// may be working on a newer revision or a correction. Keep that run private.
export async function publishedChecks(
  ctx: QueryCtx,
  generation: string,
  place: JurisdictionSlug,
) {
  const run = await getGeneration(ctx, generation)
  if (!run) return []
  const included = new Set(run.sourceSlugs)
  const rows = []
  for (const source of candidateSources) {
    if (source.jurisdictionSlug !== place || !included.has(source.slug))
      continue
    const checks = await Promise.all(
      listingInfo(source).map((info) =>
        getListing(ctx, generation, info.listingKey),
      ),
    )
    const success = checks.flatMap((row) =>
      row?.lastSuccessAt ? [row.lastSuccessAt] : [],
    )
    const incomplete = checks.some(
      (row) =>
        !row?.lastCompleteAt ||
        !!row.lastProblem ||
        row.lastCompleteAt < (row.lastAttemptAt ?? 0),
    )
    rows.push({
      slug: source.slug,
      released: {
        name: source.name,
        url: source.rootUrl,
        through: run.asOfDay,
      },
      // Use the oldest successful listing so that a fresh agenda cannot
      // make a stale page of minutes look current.
      lastSuccessAt:
        success.length === checks.length ? Math.min(...success) : undefined,
      scheduled: false,
      failed: !success.length && checks.some((c) => !!c?.lastProblem),
      partial: incomplete,
    })
  }
  return rows
}
