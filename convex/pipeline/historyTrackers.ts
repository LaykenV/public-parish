import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { appearsVerbatim, foldForMatch } from '../receipts/quotes'
import { ruleMatches, TRACKERS } from '../trackerLinks'
import type {
  JurisdictionSlug,
  ReceiptCategory,
  TrackerRule,
} from '../validators'
import { normalizedIdentifier } from './matterEvidence'
import { proceedingKey } from './matterLinks'

export type TrackerEvidence = {
  proof: Doc<'historyEvidence'>
  category: ReceiptCategory
  jurisdictionSlug: JurisdictionSlug
}

const meta = 'meta-richland-parish-data-center'
// Independent primary records for the two watched proceedings in coverage/state.ts.
// U-37882, filing 182562 p.1 names Evest and Meta in Richland.
// U-37425, order 176967 p.1 names Laidley and Meta in Richland.
// These are tracker memberships only. No event or party crosses dockets.
const metaDockets = new Set(['U-37882', 'U-37425'])
const docketNumber = /\b[A-Z] *- *\d{5}\b/gi
const seeds = new Set(TRACKERS.map((t) => t.slug))
const limit = 200

// A preview or a release batch can load dozens of drafts in one invocation.
// Share only that invocation's snapshot of the active tracker catalog.
const catalogs = new WeakMap<QueryCtx, Promise<Doc<'trackers'>[]>>()
async function catalog(ctx: QueryCtx) {
  const rows = await ctx.db
    .query('trackers')
    .withIndex('by_archivedAt_and_slug', (q) => q.eq('archivedAt', undefined))
    .take(limit + 1)
  if (rows.length <= limit) return rows
  // Keep seeded trackers reachable even past the automatic catalog limit.
  const activeSeeds = await Promise.all(
    TRACKERS.map(({ slug }) =>
      ctx.db
        .query('trackers')
        .withIndex('by_slug', (q) => q.eq('slug', slug))
        .unique(),
    ),
  )
  return [
    ...activeSeeds.filter(
      (row): row is Doc<'trackers'> => !!row && row.archivedAt === undefined,
    ),
    ...rows.slice(0, limit).filter((row) => !seeds.has(row.slug)),
  ]
}

// Only currentDraft calls this with an independently reviewed receipt bound
// to this exact item and version. Never search generated prose, surrounding
// packet text, a sibling draft's quotes or a different event's citations.
export async function automaticTrackers(
  ctx: QueryCtx,
  { proof, category, jurisdictionSlug }: TrackerEvidence,
  links: readonly Doc<'historyLinks'>[],
) {
  const own = links.filter((link) => link.evidenceId === proof._id)
  if (
    own.some(
      (link) =>
        link.state === 'withdrawn' &&
        (link.relation === 'party' ||
          (link.relation === 'identifier' && link.role === 'primary')),
    )
  )
    return []
  const quotes = proof.citations
    .flatMap(({ quote }, i) =>
      i === proof.headingCitationIndex || i === proof.rollCall?.citationIndex
        ? []
        : [foldForMatch(quote)],
    )
    .filter(Boolean)
  if (!quotes.length) return []

  const { bodyKey, sourceSlug } = proof
  const primary = own.find(
    (link) =>
      link.relation === 'identifier' &&
      link.scheme === 'docket' &&
      link.role === 'primary' &&
      link.state === 'verified' &&
      link.bodyKey === bodyKey &&
      bodyKey === 'lpsc' &&
      link.proceedingKey === proceedingKey(bodyKey, link.scheme, link.value) &&
      normalizedIdentifier(link.raw) === link.value &&
      appearsVerbatim(
        link.raw,
        proof.citations[link.citationIndex]?.quote ?? '',
      ) &&
      (sourceSlug === 'lpsc' ||
        sourceSlug === 'lpsc-' + link.value.toLowerCase()),
  )
  const matches = (rule: TrackerRule) => {
    // An old order cited in a new filing is never a tracker identifier.
    for (const phrase of rule.phrases ?? []) {
      for (const id of foldForMatch(phrase).matchAll(docketNumber)) {
        if (normalizedIdentifier(id[0]) !== primary?.value) return false
      }
    }
    return quotes.some((text) =>
      ruleMatches(rule, { sourceSlug, category, text }),
    )
  }
  if (!catalogs.has(ctx)) catalogs.set(ctx, catalog(ctx))
  const rows = await catalogs.get(ctx)!
  const active = new Set(rows.map((row) => row.slug))
  const slugs = TRACKERS.filter((t) => {
    if (!active.has(t.slug)) return false
    if (t.slug === meta && bodyKey === 'lpsc')
      return !!primary && metaDockets.has(primary.value)
    return t.rules.some(matches)
  }).map((t) => t.slug)
  for (const row of rows) {
    if (
      !seeds.has(row.slug) &&
      (row.jurisdictionSlug === 'louisiana' ||
        row.jurisdictionSlug === jurisdictionSlug) &&
      row.rules?.some(
        (rule) =>
          rule.phrases?.length &&
          rule.phrases.every((p) => p.trim()) &&
          matches(rule),
      )
    )
      slugs.push(row.slug)
  }
  return slugs
}
