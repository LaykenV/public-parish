import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { env, internalAction } from '../_generated/server'
import type { FoundDocument } from '../sources/adapters'
import { probeSourceListings } from '../sources/adapters'
import { sourceConfig } from '../sources/registry'
import { isValidIsoDay } from './time'
import type { V3DocKind } from './validators'

const MAX_CANDIDATES_PER_LISTING = 10
const DEFAULT_MAX_BODIES_PER_TICK = 8
const DEFAULT_MAX_DOCS_PER_BODY = 3
const MAX_BODIES_CAP = 20
const MAX_DOCS_PER_BODY_CAP = 10

const pollEnv = env as typeof env & {
  readonly V3_POLL_MAX_BODIES?: string
  readonly V3_POLL_MAX_DOCS_PER_BODY?: string
}

export function parseIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return fallback
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed < min) return fallback
  return Math.min(max, parsed)
}

export function resolvePollLimits(
  args: { maxBodies?: number; maxDocsPerBody?: number },
  envVars: {
    V3_POLL_MAX_BODIES?: string
    V3_POLL_MAX_DOCS_PER_BODY?: string
  } = pollEnv,
): { maxBodies: number; maxDocsPerBody: number } {
  const envMaxBodies = parseIntEnv(
    envVars.V3_POLL_MAX_BODIES,
    DEFAULT_MAX_BODIES_PER_TICK,
    0,
    MAX_BODIES_CAP,
  )
  const envMaxDocs = parseIntEnv(
    envVars.V3_POLL_MAX_DOCS_PER_BODY,
    DEFAULT_MAX_DOCS_PER_BODY,
    1,
    MAX_DOCS_PER_BODY_CAP,
  )

  const maxBodies =
    args.maxBodies !== undefined && Number.isFinite(args.maxBodies)
      ? Math.max(0, Math.min(MAX_BODIES_CAP, Math.round(args.maxBodies)))
      : envMaxBodies

  const maxDocsPerBody =
    args.maxDocsPerBody !== undefined && Number.isFinite(args.maxDocsPerBody)
      ? Math.max(
          1,
          Math.min(MAX_DOCS_PER_BODY_CAP, Math.round(args.maxDocsPerBody)),
        )
      : envMaxDocs

  return { maxBodies, maxDocsPerBody }
}

function inferDocKindFromText(text: string): V3DocKind | null {
  const lower = text.toLowerCase()
  const hasAgenda = /\bagendas?\b/.test(lower)
  const hasMinutes = /\bminutes?\b/.test(lower)
  const hasNotice = /\bnotices?\b|\bhearings?\b/.test(lower)
  // Conservative: any agenda title (even if it mentions "minutes", "ordinance",
  // "resolution", etc.) must classify as 'agenda' so it cannot bypass the Truth
  // Gate's agenda/notice outcome ban.
  if (hasAgenda) return 'agenda'
  if (hasMinutes) return 'minutes'
  // Conservative: hearing/public notices that reference a proposed ordinance or
  // resolution must classify as 'notice', not as a binding enacted record.
  if (hasNotice) return 'notice'
  if (/\baudits?\b/.test(lower)) return 'audit'
  if (/\bordinances?\b/.test(lower)) return 'ordinance'
  if (/\bresolutions?\b/.test(lower)) return 'resolution'
  if (/\bcontracts?\b/.test(lower)) return 'contract'
  if (/\borders?\b/.test(lower)) return 'order'
  if (/\bpayments?\b/.test(lower)) return 'payment'
  return null
}

export function inferDocKindFromListing(
  title: string,
  url: string,
  options?: {
    recordKind?: FoundDocument['recordKind']
    listingLabel?: string
  },
): V3DocKind {
  // Honor explicit adapter metadata before free-text heuristics.
  if (options?.recordKind === 'agenda') return 'agenda'
  if (options?.recordKind === 'minutes') return 'minutes'
  if (options?.recordKind === 'order') return 'order'
  const fromDoc = inferDocKindFromText(`${title} ${url}`)
  if (fromDoc !== null) return fromDoc
  if (options?.listingLabel !== undefined) {
    const fromLabel = inferDocKindFromText(options.listingLabel)
    if (fromLabel !== null) return fromLabel
  }
  return 'other'
}

// Prioritize verified outcomes and binding records ahead of plain agendas so
// capped polls actively pull decisions rather than filling up solely on agendas.
export function docKindPollPriority(docKind: V3DocKind): number {
  switch (docKind) {
    case 'minutes':
    case 'ordinance':
    case 'resolution':
    case 'order':
    case 'audit':
    case 'contract':
    case 'payment':
      return 3
    case 'agenda':
    case 'notice':
      return 2
    case 'video_transcript':
    case 'other':
      return 1
  }
}

export type PrioritizedPollCandidate = {
  doc: FoundDocument
  docKind: V3DocKind
  priority: number
}

export function prioritizePollCandidates(
  entries: ReadonlyArray<{ doc: FoundDocument; listingLabel?: string }>,
): PrioritizedPollCandidate[] {
  const byUrl = new Map<
    string,
    PrioritizedPollCandidate & { index: number }
  >()
  let index = 0
  for (const entry of entries) {
    const docKind = inferDocKindFromListing(entry.doc.title, entry.doc.url, {
      recordKind: entry.doc.recordKind,
      listingLabel: entry.listingLabel,
    })
    const priority = docKindPollPriority(docKind)
    const existing = byUrl.get(entry.doc.url)
    if (existing === undefined) {
      byUrl.set(entry.doc.url, { doc: entry.doc, docKind, priority, index })
      index += 1
    } else if (priority > existing.priority) {
      byUrl.set(entry.doc.url, {
        doc: entry.doc,
        docKind,
        priority,
        index: existing.index,
      })
    }
  }

  return [...byUrl.values()]
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      const aDate =
        a.doc.publishedDate !== undefined && isValidIsoDay(a.doc.publishedDate)
          ? a.doc.publishedDate
          : null
      const bDate =
        b.doc.publishedDate !== undefined && isValidIsoDay(b.doc.publishedDate)
          ? b.doc.publishedDate
          : null
      if (aDate !== null && bDate !== null && aDate !== bDate) {
        return bDate > aDate ? 1 : -1
      }
      return a.index - b.index
    })
    .map(({ doc, docKind, priority }) => ({ doc, docKind, priority }))
}

export function selectPrioritizedListingCandidates(
  listings: ReadonlyArray<{
    label: string
    found: ReadonlyArray<FoundDocument>
  }>,
  maxPerListing: number = MAX_CANDIDATES_PER_LISTING,
): PrioritizedPollCandidate[] {
  return prioritizePollCandidates(
    listings.flatMap((entry) =>
      prioritizePollCandidates(
        entry.found.map((doc) => ({
          doc,
          listingLabel: entry.label,
        })),
      )
        .slice(0, maxPerListing)
        .map((candidate) => ({
          doc: candidate.doc,
          listingLabel: entry.label,
        })),
    ),
  )
}

type PollBodyResult = {
  slug: string
  ok: boolean
  discovered: number
  archived: number
  enqueued: number
  errors: string[]
}

async function pollBodyImpl(
  ctx: ActionCtx,
  args: { slug: string; maxDocs?: number },
): Promise<PollBodyResult> {
  const config = sourceConfig(args.slug)
  if (config === null) {
    await ctx.runMutation(internal.v3.watchers.recordBodyPollResult, {
      bodySlug: args.slug,
      ok: false,
      error: `No adapter registry config for "${args.slug}".`,
    })
    return {
      slug: args.slug,
      ok: false,
      discovered: 0,
      archived: 0,
      enqueued: 0,
      errors: [`No adapter registry config for "${args.slug}".`],
    }
  }

  const maxDocs = resolvePollLimits({ maxDocsPerBody: args.maxDocs }).maxDocsPerBody
  const now = new Date()
  const { listings } = await probeSourceListings(config, now)
  const errors: string[] = listings
    .filter((entry) => entry.error !== undefined)
    .map((entry) => `${entry.label}: ${entry.error}`)

  // Rank candidates BEFORE applying the per-listing 10-document cap so
  // high-priority minutes/ordinances further down a listing are never dropped.
  const prioritized = selectPrioritizedListingCandidates(listings)

  const byUrl = new Map<string, PrioritizedPollCandidate>()
  for (const item of prioritized) {
    byUrl.set(item.doc.url, item)
  }
  const uniqueUrls = prioritized.map((item) => item.doc.url)
  const selectedUrls: string[] =
    uniqueUrls.length > 0
      ? await ctx.runMutation(internal.v3.watchers.selectPollUrls, {
          bodySlug: args.slug,
          urls: uniqueUrls,
          limit: maxDocs,
        })
      : []

  let archived = 0
  let enqueued = 0
  for (const url of selectedUrls) {
    const candidate = byUrl.get(url)
    if (!candidate) continue
    const { doc, docKind } = candidate
    try {
      const res = await ctx.runAction(
        internal.v3.archiveFetch.fetchOfficialUrl,
        {
          bodySlug: args.slug,
          url: doc.url,
          docKind,
          title: doc.title,
          ...(doc.publishedDate === undefined
            ? {}
            : { publishedDate: doc.publishedDate }),
        },
      )
      archived += 1
      if (res.jobId !== null) {
        enqueued += 1
      }
    } catch (err) {
      errors.push(
        `fetch ${doc.url}: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  const ok = archived > 0 || errors.length === 0
  await ctx.runMutation(internal.v3.watchers.recordBodyPollResult, {
    bodySlug: args.slug,
    ok,
    ...(errors.length === 0 ? {} : { error: errors.join(' | ') }),
  })

  return {
    slug: args.slug,
    ok,
    discovered: uniqueUrls.length,
    archived,
    enqueued,
    errors,
  }
}

export const pollV3Body = internalAction({
  args: {
    slug: v.string(),
    maxDocs: v.optional(v.number()),
  },
  returns: v.object({
    slug: v.string(),
    ok: v.boolean(),
    discovered: v.number(),
    archived: v.number(),
    enqueued: v.number(),
    errors: v.array(v.string()),
  }),
  handler: async (ctx, args) => await pollBodyImpl(ctx, args),
})

export const pollDueV3Bodies = internalAction({
  args: {
    maxBodies: v.optional(v.number()),
    maxDocsPerBody: v.optional(v.number()),
    force: v.optional(v.boolean()),
    bodySlug: v.optional(v.string()),
  },
  returns: v.object({
    polled: v.number(),
    polledBodies: v.number(),
    archived: v.number(),
    enqueued: v.number(),
    failed: v.number(),
    skippedReason: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const { maxBodies, maxDocsPerBody } = resolvePollLimits(args)
    const manualBodySlug = args.bodySlug?.trim()

    // Manual single-body staging override bypasses the cron gate.
    if (manualBodySlug !== undefined && manualBodySlug.length > 0) {
      const res = await pollBodyImpl(ctx, {
        slug: manualBodySlug,
        maxDocs: maxDocsPerBody,
      })
      return {
        polled: 1,
        polledBodies: 1,
        archived: res.archived,
        enqueued: res.enqueued,
        failed: res.ok ? 0 : 1,
      }
    }

    // When invoked by cron (no explicit force: true override), require BOTH
    // SOURCE_MONITORING_ENABLED === 'true' AND v3CutoverConfig.readerMode === 'v3'
    // so V3 cron never writes to sourceDocuments or suppresses V2 ingestion.
    if (args.force !== true) {
      if (env.SOURCE_MONITORING_ENABLED !== 'true') {
        return {
          polled: 0,
          polledBodies: 0,
          archived: 0,
          enqueued: 0,
          failed: 0,
          skippedReason: 'source_monitoring_disabled',
        }
      }
      const readerMode = await ctx.runQuery(
        internal.v3.watchers.getCutoverReaderMode,
        {},
      )
      if (readerMode !== 'v3') {
        return {
          polled: 0,
          polledBodies: 0,
          archived: 0,
          enqueued: 0,
          failed: 0,
          skippedReason: 'reader_mode_not_v3',
        }
      }
    }

    if (maxBodies === 0) {
      return {
        polled: 0,
        polledBodies: 0,
        archived: 0,
        enqueued: 0,
        failed: 0,
        skippedReason: 'max_bodies_zero',
      }
    }

    const due = await ctx.runQuery(internal.v3.watchers.listDueBodiesForPoll, {
      now: Date.now(),
      limit: maxBodies,
    })

    let polled = 0
    let archived = 0
    let enqueued = 0
    let failed = 0

    for (const body of due) {
      try {
        const res = await pollBodyImpl(ctx, {
          slug: body.slug,
          maxDocs: maxDocsPerBody,
        })
        polled += 1
        archived += res.archived
        enqueued += res.enqueued
        if (!res.ok) failed += 1
      } catch {
        polled += 1
        failed += 1
      }
    }

    return { polled, polledBodies: polled, archived, enqueued, failed }
  },
})
