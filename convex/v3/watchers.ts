import { v } from 'convex/values'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import type { SourceConfig } from '../sources/registry'
import { SOURCES, sourceConfig } from '../sources/registry'
import type { JurisdictionSlug, ReceiptCategory } from '../validators'
import { jurisdictionSlug } from '../validators'
import { sha256Hex } from './hash'
import { enqueueSignalInDb } from './queue'
import {
  addDaysIso,
  chicagoTodayFromMs,
  computeNextOutcomeCheckAt,
  isValidIsoDay,
} from './time'
import type { V3DocKind } from './validators'
import {
  v3AnyDocumentId,
  v3DocKind,
  v3DocProvenance,
  v3ReaderMode,
} from './validators'

export { computeNextOutcomeCheckAt }

const MAX_EXTRACTED_TEXT_CHARS = 450_000
const MIN_OCR_TEXT_CHARS = 20
const MAX_LEGACY_RECEIPT_SLUGS = 50
const DEFAULT_MINUTES_LAG_DAYS = 21
const DEFAULT_GRACE_DAYS = 14
const DEFAULT_HARNESS_VERSION = 'v3.0.0'
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i

const DEFAULT_BODY_VIDEO_HOSTS: Readonly<Record<string, ReadonlyArray<string>>> =
  {
    'lafayette-parish': ['www.youtube.com', 'youtube.com', 'youtu.be'],
    'rapides-parish': ['www.youtube.com', 'youtube.com', 'youtu.be'],
    'east-baton-rouge-parish': [
      'www.youtube.com',
      'youtube.com',
      'batonrouge.granicus.com',
    ],
    'orleans-parish': [
      'council.nola.gov',
      'cityofno.granicus.com',
      'www.youtube.com',
    ],
    'orleans-swbno': ['www.youtube.com'],
    'ascension-parish': ['www.youtube.com'],
    'livingston-parish': ['www.youtube.com'],
    'calcasieu-police-jury': ['www.youtube.com'],
    'bossier-police-jury': ['www.youtube.com'],
    'st-bernard-parish': ['www.youtube.com'],
    'plaquemines-parish': ['www.youtube.com'],
    'ouachita-police-jury': ['www.youtube.com'],
    lpsc: ['www.youtube.com'],
  }

export function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    if (!parsed.hostname || parsed.hostname.length === 0) return false
    if (parsed.username || parsed.password || parsed.port) return false
    return true
  } catch {
    return false
  }
}

export function matchesAllowedHttpsHost(
  url: string,
  allowedHosts: ReadonlyArray<string>,
): boolean {
  if (!isValidHttpsUrl(url)) return false
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    return allowedHosts.some((entry) => {
      const normalized = entry.trim().toLowerCase()
      if (normalized.length === 0) return false
      if (normalized.startsWith('*.')) {
        const suffix = normalized.slice(1) // ".example.com"
        return (
          hostname.endsWith(suffix) &&
          hostname.length > suffix.length &&
          !hostname.startsWith('.')
        )
      }
      return hostname === normalized
    })
  } catch {
    return false
  }
}

export function isAllowedDocumentUrl(
  url: string,
  allowedHosts: ReadonlyArray<string>,
  docKind: V3DocKind,
  allowedVideoHosts: ReadonlyArray<string> = [],
): boolean {
  const effectiveHosts =
    docKind === 'video_transcript'
      ? [...allowedHosts, ...allowedVideoHosts]
      : allowedHosts
  return matchesAllowedHttpsHost(url, effectiveHosts)
}

export function resolveBodyAllowedVideoHosts(
  body: Pick<Doc<'v3Bodies'>, 'allowedVideoHosts'> | null,
): string[] {
  if (body?.allowedVideoHosts === undefined || body.allowedVideoHosts.length === 0) {
    return []
  }
  return [
    ...new Set(
      body.allowedVideoHosts.map((h) => h.trim().toLowerCase()).filter(Boolean),
    ),
  ]
}

export function resolveBodyAllowedHosts(
  body: Pick<Doc<'v3Bodies'>, 'allowedHosts' | 'urls' | 'outcomeSources'> | null,
  source: Pick<Doc<'sources'>, 'allowedHosts'> | null,
  reg: Pick<SourceConfig, 'allowedHosts'> | null,
): string[] {
  if (body?.allowedHosts !== undefined && body.allowedHosts.length > 0) {
    return [...new Set(body.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))]
  }
  if (source?.allowedHosts !== undefined && source.allowedHosts.length > 0) {
    return [...new Set(source.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))]
  }
  if (reg?.allowedHosts !== undefined && reg.allowedHosts.length > 0) {
    return [...new Set(reg.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))]
  }
  const hosts = new Set<string>()
  const candidateUrls = [
    ...(body?.urls ?? []),
    ...(body?.outcomeSources.map((s) => s.url) ?? []),
  ]
  for (const rawUrl of candidateUrls) {
    if (!isValidHttpsUrl(rawUrl)) continue
    try {
      hosts.add(new URL(rawUrl).hostname.toLowerCase())
    } catch {
      // Ignore malformed URLs when deriving fallback hosts.
    }
  }
  return [...hosts]
}

export const seedBodiesFromRegistry = internalMutation({
  args: {
    now: v.optional(v.number()),
  },
  returns: v.object({
    created: v.number(),
    updated: v.number(),
  }),
  handler: async (ctx, args) => {
    let created = 0
    let updated = 0
    const chicagoYear = chicagoTodayFromMs(args.now ?? Date.now()).slice(0, 4)

    for (const config of SOURCES) {
      const resolvedRootUrl = config.rootUrl.replaceAll('{year}', chicagoYear)
      if (!isValidHttpsUrl(resolvedRootUrl)) {
        throw new Error(
          `Registry source "${config.slug}" has non-https rootUrl.`,
        )
      }
      const urlSet = new Set<string>([resolvedRootUrl])
      const outcomeSources = config.listings.map((listing) => {
        const rawUrl = listing.kind === 'html' ? listing.url : resolvedRootUrl
        const url = rawUrl.replaceAll('{year}', chicagoYear)
        if (!isValidHttpsUrl(url)) {
          throw new Error(
            `Registry source "${config.slug}" has non-https outcomeSource URL.`,
          )
        }
        urlSet.add(url)
        return {
          label: listing.label,
          url,
          kind: listing.kind,
        }
      })

      const adapterKinds = [...new Set(config.listings.map((l) => l.kind))]
      const existing = await ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', config.slug))
        .unique()

      const allowedVideoHosts =
        existing?.allowedVideoHosts ?? [
          ...(DEFAULT_BODY_VIDEO_HOSTS[config.slug] ?? []),
        ]

      const fields = {
        slug: config.slug,
        name: config.name,
        jurisdictionSlug: config.jurisdictionSlug,
        category: config.category,
        urls: [...urlSet],
        allowedHosts: config.allowedHosts,
        allowedVideoHosts,
        adapterKinds,
        outcomeSources,
        checkIntervalHours: config.cadenceHours,
        expectedMinutesLagDays: DEFAULT_MINUTES_LAG_DAYS,
        graceDays: DEFAULT_GRACE_DAYS,
      }

      if (existing !== null) {
        await ctx.db.patch('v3Bodies', existing._id, fields)
        updated += 1
      } else {
        await ctx.db.insert('v3Bodies', {
          ...fields,
          status: 'active',
        })
        created += 1
      }
    }

    return { created, updated }
  },
})

export const getBodyContractForFetch = internalQuery({
  args: { bodySlug: v.string() },
  returns: v.union(
    v.object({
      bodySlug: v.string(),
      name: v.string(),
      jurisdictionSlug,
      allowedHosts: v.array(v.string()),
      allowedVideoHosts: v.array(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const [body, source] = await Promise.all([
      ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
        .unique(),
      ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
        .unique(),
    ])
    const reg = sourceConfig(args.bodySlug)
    if (body === null && source === null && reg === null) {
      return null
    }
    return {
      bodySlug: args.bodySlug,
      name: body?.name ?? source?.name ?? reg?.name ?? args.bodySlug,
      jurisdictionSlug:
        body?.jurisdictionSlug ??
        source?.jurisdictionSlug ??
        reg!.jurisdictionSlug,
      allowedHosts: resolveBodyAllowedHosts(body, source, reg),
      allowedVideoHosts: resolveBodyAllowedVideoHosts(body),
    }
  },
})

export const archiveDiscoveredDocument = internalMutation({
  args: {
    bodySlug: v.string(),
    url: v.string(),
    title: v.string(),
    extractedText: v.string(),
    docKind: v3DocKind,
    provenance: v.optional(v3DocProvenance),
    contentHash: v.optional(v.string()),
    publishedDate: v.optional(v.string()),
    meetingDay: v.optional(v.string()),
    matterKey: v.optional(v.string()),
    harnessVersion: v.optional(v.string()),
    priority: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.object({
    sourceDocumentId: v3AnyDocumentId,
    contentHash: v.string(),
    status: v.union(
      v.literal('new'),
      v.literal('amended'),
      v.literal('unchanged'),
    ),
    jobId: v.union(v.id('v3WorkQueue'), v.null()),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const harnessVersion = args.harnessVersion ?? DEFAULT_HARNESS_VERSION
    const provenance = args.provenance ?? 'server_verified'

    let source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
      .unique()

    const body = await ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
      .unique()

    const reg = sourceConfig(args.bodySlug)

    if (body === null && source === null && reg === null) {
      throw new Error(`Unknown bodySlug "${args.bodySlug}". Seed v3Bodies first.`)
    }

    const allowedHosts = resolveBodyAllowedHosts(body, source, reg)
    const allowedVideoHosts = resolveBodyAllowedVideoHosts(body)
    if (
      !isAllowedDocumentUrl(
        args.url,
        allowedHosts,
        args.docKind,
        allowedVideoHosts,
      )
    ) {
      throw new Error(
        `Document URL "${args.url}" is not an allowed https host for body "${args.bodySlug}".`,
      )
    }

    const jurisdictionSlugValue =
      body?.jurisdictionSlug ?? source?.jurisdictionSlug ?? reg!.jurisdictionSlug

    // Never queue a partial record under the hash of the whole document.
    const storedText = args.extractedText
    if (
      storedText.length > MAX_EXTRACTED_TEXT_CHARS ||
      new TextEncoder().encode(storedText).byteLength > 900_000
    ) {
      throw new Error('Record exceeds the archive text limit. Review required.')
    }

    const contentHash =
      args.contentHash !== undefined &&
      SHA256_HEX_PATTERN.test(args.contentHash.trim())
        ? args.contentHash.trim().toLowerCase()
        : await sha256Hex(storedText)

    // Isolate worker_supplied uploads in v3WorkerDocuments so they NEVER
    // populate or suppress V2 sourceDocuments ingestion (sources/store.ts).
    if (provenance === 'worker_supplied') {
      const existingWorkerByHash = await ctx.db
        .query('v3WorkerDocuments')
        .withIndex('by_bodySlug_and_contentHash', (q) =>
          q.eq('bodySlug', args.bodySlug).eq('contentHash', contentHash),
        )
        .first()

      if (existingWorkerByHash !== null) {
        const existingMeta = await ctx.db
          .query('v3DocumentMeta')
          .withIndex('by_workerDocumentId', (q) =>
            q.eq('workerDocumentId', existingWorkerByHash._id),
          )
          .unique()

        if (existingMeta === null) {
          await ctx.db.insert('v3DocumentMeta', {
            workerDocumentId: existingWorkerByHash._id,
            bodySlug: args.bodySlug,
            jurisdictionSlug: jurisdictionSlugValue,
            docKind: args.docKind,
            provenance: 'worker_supplied',
            url: existingWorkerByHash.url,
            archivedAt: now,
          })
        }

        if (body !== null) {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: now,
            lastSuccessAt: now,
            lastError: undefined,
          })
        }
        return {
          sourceDocumentId: existingWorkerByHash._id,
          contentHash,
          status: 'unchanged' as const,
          jobId: null,
        }
      }

      const existingWorkerByUrl = await ctx.db
        .query('v3WorkerDocuments')
        .withIndex('by_bodySlug_and_url', (q) =>
          q.eq('bodySlug', args.bodySlug).eq('url', args.url),
        )
        .first()

      const docStatus: 'new' | 'amended' =
        existingWorkerByUrl !== null ? 'amended' : 'new'

      const workerDocumentId = await ctx.db.insert('v3WorkerDocuments', {
        bodySlug: args.bodySlug,
        jurisdictionSlug: jurisdictionSlugValue,
        url: args.url,
        title: args.title,
        contentHash,
        extractedText: storedText,
        docKind: args.docKind,
        ...(args.publishedDate === undefined
          ? {}
          : { publishedDate: args.publishedDate }),
        archivedAt: now,
      })

      await ctx.db.insert('v3DocumentMeta', {
        workerDocumentId,
        bodySlug: args.bodySlug,
        jurisdictionSlug: jurisdictionSlugValue,
        docKind: args.docKind,
        provenance: 'worker_supplied',
        url: args.url,
        archivedAt: now,
      })

      const enqueued = await enqueueSignalInDb(ctx, {
        dedupeKey: `ingest_doc:${args.bodySlug}:${contentHash}`,
        jobType: 'ingest_doc',
        bodySlug: args.bodySlug,
        ...(args.meetingDay === undefined ? {} : { meetingDay: args.meetingDay }),
        ...(args.matterKey === undefined ? {} : { matterKey: args.matterKey }),
        sourceDocumentId: workerDocumentId,
        ...(args.priority === undefined ? {} : { priority: args.priority }),
        harnessVersion,
        payloadJson: JSON.stringify({
          docKind: args.docKind,
          provenance: 'worker_supplied',
          url: args.url,
          title: args.title,
          changeKind: docStatus,
        }),
        now,
      })

      if (body !== null) {
        await ctx.db.patch('v3Bodies', body._id, {
          lastCheckedAt: now,
          lastSuccessAt: now,
          lastError: undefined,
        })
      }

      return {
        sourceDocumentId: workerDocumentId,
        contentHash,
        status: docStatus,
        jobId: enqueued.jobId,
      }
    }

    // server_verified archival writes to sourceDocuments + v3DocumentMeta
    source = await resolveOrCreateSource(ctx, args.bodySlug, args.url, body, source, reg)

    if (source === null) {
      throw new Error(`Unknown bodySlug "${args.bodySlug}". Seed v3Bodies first.`)
    }

    const existingByHash = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_contentHash', (q) =>
        q.eq('sourceId', source._id).eq('contentHash', contentHash),
      )
      .first()

    if (existingByHash !== null) {
      const existingMeta = await ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', existingByHash._id),
        )
        .unique()

      if (existingMeta === null) {
        await ctx.db.insert('v3DocumentMeta', {
          sourceDocumentId: existingByHash._id,
          bodySlug: args.bodySlug,
          jurisdictionSlug: jurisdictionSlugValue,
          docKind: args.docKind,
          provenance: 'server_verified',
          url: existingByHash.url,
          archivedAt: now,
        })
      } else if (existingMeta.provenance === 'worker_supplied') {
        await ctx.db.patch('v3DocumentMeta', existingMeta._id, {
          provenance: 'server_verified',
        })
      }

      if (body !== null) {
        await ctx.db.patch('v3Bodies', body._id, {
          lastCheckedAt: now,
          lastSuccessAt: now,
          lastError: undefined,
        })
      }
      return {
        sourceDocumentId: existingByHash._id,
        contentHash,
        status: 'unchanged' as const,
        jobId: null,
      }
    }

    const existingByUrl = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', source._id).eq('url', args.url),
      )
      .first()

    const docStatus: 'new' | 'amended' =
      existingByUrl !== null ? 'amended' : 'new'

    const sourceDocumentId = await ctx.db.insert('sourceDocuments', {
      sourceId: source._id,
      url: args.url,
      title: args.title,
      contentHash,
      extractedText: storedText,
      extractedTextTruncated: false,
      ...(args.publishedDate === undefined
        ? {}
        : { publishedDate: args.publishedDate }),
      fetchedAt: now,
      status: 'fetched',
    })

    await ctx.db.insert('v3DocumentMeta', {
      sourceDocumentId,
      bodySlug: args.bodySlug,
      jurisdictionSlug: jurisdictionSlugValue,
      docKind: args.docKind,
      provenance: 'server_verified',
      url: args.url,
      archivedAt: now,
    })

    const enqueued = await enqueueSignalInDb(ctx, {
      dedupeKey: `ingest_doc:${args.bodySlug}:${contentHash}`,
      jobType: 'ingest_doc',
      bodySlug: args.bodySlug,
      ...(args.meetingDay === undefined ? {} : { meetingDay: args.meetingDay }),
      ...(args.matterKey === undefined ? {} : { matterKey: args.matterKey }),
      sourceDocumentId,
      ...(args.priority === undefined ? {} : { priority: args.priority }),
      harnessVersion,
      payloadJson: JSON.stringify({
        docKind: args.docKind,
        provenance: 'server_verified',
        url: args.url,
        title: args.title,
        changeKind: docStatus,
      }),
      now,
    })

    if (body !== null) {
      await ctx.db.patch('v3Bodies', body._id, {
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastError: undefined,
      })
    }

    return {
      sourceDocumentId,
      contentHash,
      status: docStatus,
      jobId: enqueued.jobId,
    }
  },
})

function inferV2DocKind(
  title: string,
  url: string,
  sourceCategory: string,
): V3DocKind {
  const combined = `${title} ${url}`.toLowerCase()
  if (sourceCategory === 'audit' || /\baudit\b/.test(combined)) {
    return 'audit'
  }
  const hasMinutes = /\bminutes\b/.test(combined)
  const hasAgenda = /\bagenda\b/.test(combined)
  if (hasMinutes && !hasAgenda) {
    return 'minutes'
  }
  if (hasAgenda) {
    return 'agenda'
  }
  return 'other'
}

export const backfillV2DocumentMeta = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    batchSize: v.optional(v.number()),
  },
  returns: v.object({
    created: v.number(),
    skipped: v.number(),
    scanned: v.number(),
    nextCursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.max(1, Math.min(100, Math.round(args.batchSize ?? 50)))
    const page = await ctx.db
      .query('sourceDocuments')
      .paginate({ cursor: args.cursor ?? null, numItems })

    const sourceCache = new Map<Id<'sources'>, Doc<'sources'> | null>()
    let created = 0
    let skipped = 0

    for (const doc of page.page) {
      const existingMeta = await ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', doc._id),
        )
        .unique()
      if (existingMeta !== null) {
        skipped += 1
        continue
      }

      let source = sourceCache.get(doc.sourceId)
      if (source === undefined) {
        source = await ctx.db.get('sources', doc.sourceId)
        sourceCache.set(doc.sourceId, source)
      }
      if (source === null) {
        skipped += 1
        continue
      }

      const docKind = inferV2DocKind(doc.title, doc.url, source.category)
      await ctx.db.insert('v3DocumentMeta', {
        sourceDocumentId: doc._id,
        bodySlug: source.slug,
        jurisdictionSlug: source.jurisdictionSlug,
        docKind,
        provenance: 'server_verified',
        url: doc.url,
        archivedAt: doc.fetchedAt,
      })
      created += 1
    }

    return {
      created,
      skipped,
      scanned: page.page.length,
      nextCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    }
  },
})

type GroupedHunt = {
  bodySlug: string
  meetingDay: string
  windowKey: string
  matterKeys: string[]
  pastGraceMatterKeys: string[]
  triggers: Set<string>
  maxPriority: number
  pastGrace: boolean
}

async function sweepOverdueMattersInDb(
  ctx: MutationCtx,
  params: {
    today: string
    now: number
    harnessVersion: string
  },
): Promise<{
  transitionedToAwaiting: number
  outcomeHuntsEnqueued: number
}> {
  const { today, now, harnessVersion } = params
  if (!isValidIsoDay(today)) {
    throw new Error(`Invalid today date "${today}". Expected YYYY-MM-DD.`)
  }

  let transitionedToAwaiting = 0
  let outcomeHuntsEnqueued = 0
  const transitionedIds = new Set<Id<'v3Matters'>>()
  const bodyCache = new Map<string, Doc<'v3Bodies'> | null>()

  const loadBody = async (bodySlug: string) => {
    if (bodyCache.has(bodySlug)) {
      return bodyCache.get(bodySlug) ?? null
    }
    const row = await ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', bodySlug))
      .unique()
    bodyCache.set(bodySlug, row)
    return row
  }

  const groupedHunts = new Map<string, GroupedHunt>()

  const recordMatterHunt = async (
    matter: Doc<'v3Matters'>,
    trigger: 'upcoming_overdue' | 'awaiting_recheck',
  ) => {
    const body = await loadBody(matter.bodySlug)
    const lagDays = body?.expectedMinutesLagDays ?? DEFAULT_MINUTES_LAG_DAYS
    const graceDays = body?.graceDays ?? DEFAULT_GRACE_DAYS
    const meetingDay = matter.scheduledDay ?? today
    const expectedOutcomeByDay =
      matter.expectedOutcomeByDay !== undefined &&
      isValidIsoDay(matter.expectedOutcomeByDay)
        ? matter.expectedOutcomeByDay
        : isValidIsoDay(meetingDay)
          ? addDaysIso(meetingDay, lagDays)
          : today
    const graceDeadlineDay = addDaysIso(expectedOutcomeByDay, graceDays)
    const pastGrace = today >= graceDeadlineDay
    const windowKey = today
    const groupKey = `${matter.bodySlug}\u0000${meetingDay}\u0000${windowKey}`

    const existingGroup = groupedHunts.get(groupKey)
    if (existingGroup !== undefined) {
      if (!existingGroup.matterKeys.includes(matter.matterKey)) {
        existingGroup.matterKeys.push(matter.matterKey)
      }
      if (
        pastGrace &&
        !existingGroup.pastGraceMatterKeys.includes(matter.matterKey)
      ) {
        existingGroup.pastGraceMatterKeys.push(matter.matterKey)
      }
      existingGroup.triggers.add(trigger)
      existingGroup.maxPriority = Math.max(
        existingGroup.maxPriority,
        matter.priorityScore,
        80,
      )
      if (pastGrace) existingGroup.pastGrace = true
    } else {
      groupedHunts.set(groupKey, {
        bodySlug: matter.bodySlug,
        meetingDay,
        windowKey,
        matterKeys: [matter.matterKey],
        pastGraceMatterKeys: pastGrace ? [matter.matterKey] : [],
        triggers: new Set([trigger]),
        maxPriority: Math.max(matter.priorityScore, 80),
        pastGrace,
      })
    }
  }

  // 1. Transition upcoming matters whose scheduledDay has passed -> awaiting_record.
  // Use .gt('scheduledDay', '') so undefined scheduledDays never starve overdue rows.
  // Note: in_committee matters are NEVER touched by this sweep.
  const overdueUpcoming = await ctx.db
    .query('v3Matters')
    .withIndex('by_state_and_scheduledDay', (q) =>
      q
        .eq('state', 'upcoming')
        .gt('scheduledDay', '')
        .lt('scheduledDay', today),
    )
    .take(100)

  for (const matter of overdueUpcoming) {
    if (matter.scheduledDay === undefined) continue
    const nextCheckAt = computeNextOutcomeCheckAt(matter.scheduledDay, now)
    await ctx.db.patch('v3Matters', matter._id, {
      state: 'awaiting_record',
      alertEligible: false,
      nextCheckAt,
      updatedAt: now,
    })
    transitionedIds.add(matter._id)
    transitionedToAwaiting += 1
    await recordMatterHunt(matter, 'upcoming_overdue')
  }

  // 2. For awaiting_record matters whose nextCheckAt is due, enqueue grouped hunt_outcome
  // (including pastGrace: true when past expectedOutcomeByDay + graceDays)
  // and advance nextCheckAt along the day 0 noon -> day 3 -> day 7 -> weekly schedule.
  // Use .gt('nextCheckAt', 0) so undefined nextCheckAt rows never starve due rows.
  const dueAwaiting = await ctx.db
    .query('v3Matters')
    .withIndex('by_state_and_nextCheckAt', (q) =>
      q.eq('state', 'awaiting_record').gt('nextCheckAt', 0).lte('nextCheckAt', now),
    )
    .take(100)

  for (const matter of dueAwaiting) {
    if (transitionedIds.has(matter._id)) continue
    if (matter.nextCheckAt === undefined) continue

    const nextCheckAt = computeNextOutcomeCheckAt(
      matter.scheduledDay ?? today,
      now,
    )
    await ctx.db.patch('v3Matters', matter._id, {
      nextCheckAt,
      updatedAt: now,
    })
    await recordMatterHunt(matter, 'awaiting_recheck')
  }

  // 3. Enqueue one grouped hunt_outcome job per (bodySlug, meetingDay, checkWindow).
  for (const group of groupedHunts.values()) {
    const dedupeKey = `hunt:${group.bodySlug}:${group.meetingDay}:${group.windowKey}`
    const job = await enqueueSignalInDb(ctx, {
      dedupeKey,
      jobType: 'hunt_outcome',
      bodySlug: group.bodySlug,
      meetingDay: group.meetingDay,
      matterKey: group.matterKeys[0],
      priority: group.maxPriority,
      harnessVersion,
      payloadJson: JSON.stringify({
        matterKey: group.matterKeys[0],
        matterKeys: group.matterKeys,
        scheduledDay: group.meetingDay,
        triggers: [...group.triggers],
        pastGrace: group.pastGrace,
        pastGraceMatterKeys: group.pastGraceMatterKeys,
      }),
      today,
      now,
    })
    if (job.enqueued) outcomeHuntsEnqueued += 1
  }

  return {
    transitionedToAwaiting,
    outcomeHuntsEnqueued,
  }
}

export const sweepOverdueMatters = internalMutation({
  args: {
    today: v.string(),
    now: v.number(),
    harnessVersion: v.optional(v.string()),
  },
  returns: v.object({
    transitionedToAwaiting: v.number(),
    outcomeHuntsEnqueued: v.number(),
  }),
  handler: async (ctx, args) => {
    return await sweepOverdueMattersInDb(ctx, {
      today: args.today,
      now: args.now,
      harnessVersion: args.harnessVersion ?? DEFAULT_HARNESS_VERSION,
    })
  },
})

export const sweepOverdueMattersCron = internalMutation({
  args: {},
  returns: v.object({
    transitionedToAwaiting: v.number(),
    outcomeHuntsEnqueued: v.number(),
  }),
  handler: async (ctx) => {
    const now = Date.now()
    const today = chicagoTodayFromMs(now)
    return await sweepOverdueMattersInDb(ctx, {
      today,
      now,
      harnessVersion: DEFAULT_HARNESS_VERSION,
    })
  },
})

export const getCutoverReaderMode = internalQuery({
  args: {},
  returns: v3ReaderMode,
  handler: async (ctx) => {
    const config = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    return config?.readerMode ?? 'v2'
  },
})

export const listDueBodiesForPoll = internalQuery({
  args: {
    now: v.number(),
    limit: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      slug: v.string(),
      name: v.string(),
      checkIntervalHours: v.number(),
      lastCheckedAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const now = args.now
    const limit = Math.max(1, Math.min(20, Math.round(args.limit ?? 6)))
    const active = await ctx.db
      .query('v3Bodies')
      .withIndex('by_status_and_lastCheckedAt', (q) => q.eq('status', 'active'))
      .order('asc')
      .take(200)

    const due = active
      .filter((body) => {
        const last = body.lastCheckedAt ?? 0
        const intervalMs = Math.max(1, body.checkIntervalHours) * 60 * 60 * 1000
        return now - last >= intervalMs
      })
      .slice(0, limit)

    return due.map((body) => ({
      slug: body.slug,
      name: body.name,
      checkIntervalHours: body.checkIntervalHours,
      ...(body.lastCheckedAt === undefined
        ? {}
        : { lastCheckedAt: body.lastCheckedAt }),
    }))
  },
})

// Rotate known links within the existing fetch budget. Record attempts
// before fetching so one dead link cannot monopolize a one-document poll.
export const selectPollUrls = internalMutation({
  args: {
    bodySlug: v.string(),
    urls: v.array(v.string()),
    limit: v.number(),
    now: v.optional(v.number()),
  },
  returns: v.array(v.string()),
  handler: async (ctx, { bodySlug, urls, limit, now = Date.now() }) => {
    const budget = Math.min(10, Math.max(1, Math.floor(limit)))
    const fresh: string[] = []
    const known: Array<{url: string; last: number}> = []
    let latest: Doc<'v3ListingChecks'> | null = null
    const checks = new Map<string, Doc<'v3ListingChecks'>>()
    for (const url of new Set(urls)) {
      const check = await ctx.db.query('v3ListingChecks')
        .withIndex('by_bodySlug_and_url', q => q.eq('bodySlug', bodySlug).eq('url', url))
        .unique()
      if (check) {
        checks.set(url, check)
        if (!latest || latest.attemptedAt < check.attemptedAt) latest = check
        known.push({url, last: check.attemptedAt})
        continue
      }
      const archived = await ctx.db.query('v3DocumentMeta')
        .withIndex('by_bodySlug_and_url', q => q.eq('bodySlug', bodySlug).eq('url', url))
        .order('desc').first()
      if (archived) known.push({url, last: archived.archivedAt})
      else fresh.push(url)
    }
    known.sort((a, b) => a.last - b.last)
    const revisit = known.map(item => item.url)
    // Alternate discovery and amendment checks even when the cap is one.
    const reserve = budget > 1 || latest?.wasRecheck === false
    const selected = (reserve
      ? [...revisit.slice(0, 1), ...fresh, ...revisit.slice(1)]
      : [...fresh, ...revisit]).slice(0, budget)
    for (const url of selected) {
      const previous = checks.get(url)
      const fields = {attemptedAt: now, wasRecheck: !fresh.includes(url)}
      if (previous) await ctx.db.patch('v3ListingChecks', previous._id, fields)
      else await ctx.db.insert('v3ListingChecks', {bodySlug, url, ...fields})
    }
    return selected
  },
})

export const recordBodyPollResult = internalMutation({
  args: {
    bodySlug: v.string(),
    ok: v.boolean(),
    error: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const body = await ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
      .unique()
    if (body === null) return null
    const errorText =
      args.error !== undefined && args.error.trim().length > 0
        ? args.error.trim().slice(0, 400)
        : undefined
    await ctx.db.patch('v3Bodies', body._id, {
      lastCheckedAt: now,
      ...(args.ok ? { lastSuccessAt: now } : {}),
      ...(errorText !== undefined
        ? { lastError: errorText }
        : args.ok
          ? { lastError: undefined }
          : { lastError: 'poll_failed' }),
    })
    return null
  },
})

async function resolveOrCreateSource(
  ctx: MutationCtx,
  bodySlug: string,
  fallbackUrl: string,
  body: Doc<'v3Bodies'> | null,
  source: Doc<'sources'> | null,
  reg: SourceConfig | null,
): Promise<Doc<'sources'> | null> {
  if (source !== null) return source
  if (body !== null) {
    const rootUrl = body.urls[0] ?? fallbackUrl
    const derivedHosts = resolveBodyAllowedHosts(body, null, reg)
    const sourceId = await ctx.db.insert('sources', {
      slug: body.slug,
      name: body.name,
      jurisdictionSlug: body.jurisdictionSlug,
      category: body.category,
      rootUrl,
      allowedHosts: derivedHosts,
      adapterType: 'v3_watcher',
      cadenceHours: body.checkIntervalHours,
      status: body.status,
    })
    return await ctx.db.get('sources', sourceId)
  }
  if (reg !== null) {
    const sourceId = await ctx.db.insert('sources', {
      slug: reg.slug,
      name: reg.name,
      jurisdictionSlug: reg.jurisdictionSlug,
      category: reg.category,
      rootUrl: reg.rootUrl,
      allowedHosts: reg.allowedHosts,
      adapterType: [...new Set(reg.listings.map((l) => l.kind))].join('+'),
      cadenceHours: reg.cadenceHours,
      status: 'active',
    })
    return await ctx.db.get('sources', sourceId)
  }
  throw new Error(`Unknown bodySlug "${bodySlug}". Seed v3Bodies first.`)
}

// Fail-closed scanned PDF handoff: Convex fetched and SHA-256 hashed the
// official PDF bytes from an allowlisted host and stored them in Convex file
// storage. The newsroom worker downloads that exact artifact, verifies its
// SHA-256, runs OCR, and posts extracted text back to completeOcrPdf.
export const recordPendingOcrPdf = internalMutation({
  args: {
    bodySlug: v.string(),
    url: v.string(),
    title: v.string(),
    docKind: v3DocKind,
    ocrStorageId: v.id('_storage'),
    pdfSha256: v.string(),
    publishedDate: v.optional(v.string()),
    meetingDay: v.optional(v.string()),
    matterKey: v.optional(v.string()),
    harnessVersion: v.optional(v.string()),
    priority: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.object({
    sourceDocumentId: v.id('sourceDocuments'),
    contentHash: v.string(),
    status: v.union(
      v.literal('new'),
      v.literal('amended'),
      v.literal('unchanged'),
    ),
    jobId: v.union(v.id('v3WorkQueue'), v.null()),
    needsOcr: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const harnessVersion = args.harnessVersion ?? DEFAULT_HARNESS_VERSION
    const pdfSha256 = args.pdfSha256.trim().toLowerCase()
    if (!SHA256_HEX_PATTERN.test(pdfSha256)) {
      throw new Error('pdfSha256 must be a 64-character lowercase hex SHA-256.')
    }

    let source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
      .unique()

    const body = await ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', args.bodySlug))
      .unique()

    const reg = sourceConfig(args.bodySlug)

    if (body === null && source === null && reg === null) {
      throw new Error(`Unknown bodySlug "${args.bodySlug}". Seed v3Bodies first.`)
    }

    const allowedHosts = resolveBodyAllowedHosts(body, source, reg)
    const allowedVideoHosts = resolveBodyAllowedVideoHosts(body)
    if (
      !isAllowedDocumentUrl(
        args.url,
        allowedHosts,
        args.docKind,
        allowedVideoHosts,
      )
    ) {
      throw new Error(
        `Document URL "${args.url}" is not an allowed https host for body "${args.bodySlug}".`,
      )
    }

    const jurisdictionSlugValue =
      body?.jurisdictionSlug ?? source?.jurisdictionSlug ?? reg!.jurisdictionSlug

    source = await resolveOrCreateSource(
      ctx,
      args.bodySlug,
      args.url,
      body,
      source,
      reg,
    )
    if (source === null) {
      throw new Error(`Unknown bodySlug "${args.bodySlug}". Seed v3Bodies first.`)
    }

    const enqueueOcrJob = async (sourceDocumentId: Id<'sourceDocuments'>) =>
      await enqueueSignalInDb(ctx, {
        dedupeKey: `ocr_pdf:${args.bodySlug}:${pdfSha256}`,
        jobType: 'ocr_pdf',
        bodySlug: args.bodySlug,
        ...(args.meetingDay === undefined ? {} : { meetingDay: args.meetingDay }),
        ...(args.matterKey === undefined ? {} : { matterKey: args.matterKey }),
        sourceDocumentId,
        ...(args.priority === undefined ? {} : { priority: args.priority }),
        harnessVersion,
        payloadJson: JSON.stringify({
          url: args.url,
          title: args.title,
          bodySlug: args.bodySlug,
          docKind: args.docKind,
          pdfSha256,
        }),
        now,
      })

    const existingByHash = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_contentHash', (q) =>
        q.eq('sourceId', source._id).eq('contentHash', pdfSha256),
      )
      .first()

    if (existingByHash !== null) {
      const existingMeta = await ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', existingByHash._id),
        )
        .unique()

      const hasExistingText = existingByHash.extractedText.trim().length > 0

      if (existingMeta !== null) {
        if (existingMeta.needsOcr === false && hasExistingText) {
          if (existingMeta.ocrStorageId !== args.ocrStorageId) {
            await ctx.storage.delete(args.ocrStorageId)
          }
          if (body !== null) {
            await ctx.db.patch('v3Bodies', body._id, {
              lastCheckedAt: now,
              lastSuccessAt: now,
              lastError: undefined,
            })
          }
          return {
            sourceDocumentId: existingByHash._id,
            contentHash: pdfSha256,
            status: 'unchanged' as const,
            jobId: null,
            needsOcr: false,
          }
        }

        if (existingMeta.needsOcr === true) {
          if (
            existingMeta.ocrStorageId !== undefined &&
            existingMeta.ocrStorageId !== args.ocrStorageId
          ) {
            await ctx.storage.delete(args.ocrStorageId)
          } else if (existingMeta.ocrStorageId === undefined) {
            await ctx.db.patch('v3DocumentMeta', existingMeta._id, {
              ocrStorageId: args.ocrStorageId,
              pdfSha256,
              provenance: 'server_verified',
            })
          }
          const enqueued = await enqueueOcrJob(existingByHash._id)
          if (body !== null) {
            await ctx.db.patch('v3Bodies', body._id, {
              lastCheckedAt: now,
              lastSuccessAt: now,
              lastError: undefined,
            })
          }
          return {
            sourceDocumentId: existingByHash._id,
            contentHash: pdfSha256,
            status: 'unchanged' as const,
            jobId: enqueued.enqueued ? enqueued.jobId : null,
            needsOcr: true,
          }
        }

        if (hasExistingText) {
          await ctx.storage.delete(args.ocrStorageId)
          if (body !== null) {
            await ctx.db.patch('v3Bodies', body._id, {
              lastCheckedAt: now,
              lastSuccessAt: now,
              lastError: undefined,
            })
          }
          return {
            sourceDocumentId: existingByHash._id,
            contentHash: pdfSha256,
            status: 'unchanged' as const,
            jobId: null,
            needsOcr: false,
          }
        }

        await ctx.db.patch('v3DocumentMeta', existingMeta._id, {
          provenance: 'server_verified',
          needsOcr: true,
          ocrStorageId: args.ocrStorageId,
          pdfSha256,
        })
        const enqueued = await enqueueOcrJob(existingByHash._id)
        if (body !== null) {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: now,
            lastSuccessAt: now,
            lastError: undefined,
          })
        }
        return {
          sourceDocumentId: existingByHash._id,
          contentHash: pdfSha256,
          status: 'unchanged' as const,
          jobId: enqueued.jobId,
          needsOcr: true,
        }
      }

      if (hasExistingText) {
        await ctx.storage.delete(args.ocrStorageId)
        await ctx.db.insert('v3DocumentMeta', {
          sourceDocumentId: existingByHash._id,
          bodySlug: args.bodySlug,
          jurisdictionSlug: jurisdictionSlugValue,
          docKind: args.docKind,
          provenance: 'server_verified',
          url: existingByHash.url,
          archivedAt: now,
          needsOcr: false,
          pdfSha256,
        })
        if (body !== null) {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: now,
            lastSuccessAt: now,
            lastError: undefined,
          })
        }
        return {
          sourceDocumentId: existingByHash._id,
          contentHash: pdfSha256,
          status: 'unchanged' as const,
          jobId: null,
          needsOcr: false,
        }
      }

      await ctx.db.insert('v3DocumentMeta', {
        sourceDocumentId: existingByHash._id,
        bodySlug: args.bodySlug,
        jurisdictionSlug: jurisdictionSlugValue,
        docKind: args.docKind,
        provenance: 'server_verified',
        url: existingByHash.url,
        archivedAt: now,
        needsOcr: true,
        ocrStorageId: args.ocrStorageId,
        pdfSha256,
      })
      const enqueued = await enqueueOcrJob(existingByHash._id)
      if (body !== null) {
        await ctx.db.patch('v3Bodies', body._id, {
          lastCheckedAt: now,
          lastSuccessAt: now,
          lastError: undefined,
        })
      }
      return {
        sourceDocumentId: existingByHash._id,
        contentHash: pdfSha256,
        status: 'unchanged' as const,
        jobId: enqueued.jobId,
        needsOcr: true,
      }
    }

    const existingByUrl = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', source._id).eq('url', args.url),
      )
      .first()

    const docStatus: 'new' | 'amended' =
      existingByUrl !== null ? 'amended' : 'new'

    const sourceDocumentId = await ctx.db.insert('sourceDocuments', {
      sourceId: source._id,
      url: args.url,
      title: args.title,
      contentHash: pdfSha256,
      storageId: args.ocrStorageId,
      extractedText: '',
      extractedTextTruncated: false,
      ...(args.publishedDate === undefined
        ? {}
        : { publishedDate: args.publishedDate }),
      fetchedAt: now,
      status: 'fetched',
    })

    await ctx.db.insert('v3DocumentMeta', {
      sourceDocumentId,
      bodySlug: args.bodySlug,
      jurisdictionSlug: jurisdictionSlugValue,
      docKind: args.docKind,
      provenance: 'server_verified',
      url: args.url,
      archivedAt: now,
      needsOcr: true,
      ocrStorageId: args.ocrStorageId,
      pdfSha256,
    })

    const enqueued = await enqueueOcrJob(sourceDocumentId)

    if (body !== null) {
      await ctx.db.patch('v3Bodies', body._id, {
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastError: undefined,
      })
    }

    return {
      sourceDocumentId,
      contentHash: pdfSha256,
      status: docStatus,
      jobId: enqueued.jobId,
      needsOcr: true,
    }
  },
})

export const getOcrArtifactForNewsroom = internalQuery({
  args: {
    sourceDocumentId: v.string(),
  },
  returns: v.object({
    needsOcr: v.boolean(),
    pdfUrl: v.optional(v.string()),
    pdfSha256: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const docId = ctx.db.normalizeId('sourceDocuments', args.sourceDocumentId)
    if (docId === null) {
      return { needsOcr: false }
    }
    const meta = await ctx.db
      .query('v3DocumentMeta')
      .withIndex('by_sourceDocumentId', (q) => q.eq('sourceDocumentId', docId))
      .unique()
    if (meta === null || meta.needsOcr !== true) {
      return { needsOcr: false }
    }
    const pdfUrl =
      meta.ocrStorageId === undefined
        ? null
        : await ctx.storage.getUrl(meta.ocrStorageId)
    return {
      needsOcr: true,
      ...(pdfUrl === null ? {} : { pdfUrl }),
      ...(meta.pdfSha256 === undefined ? {} : { pdfSha256: meta.pdfSha256 }),
    }
  },
})

export const completeOcrPdf = internalMutation({
  args: {
    jobId: v.id('v3WorkQueue'),
    leaseToken: v.string(),
    docId: v.id('sourceDocuments'),
    bodySlug: v.string(),
    expectedPdfSha256: v.string(),
    extractedText: v.string(),
    ocrEngine: v.string(),
    pageCount: v.optional(v.number()),
    harnessVersion: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      docId: v.id('sourceDocuments'),
      enqueuedJobId: v.id('v3WorkQueue'),
      contentHash: v.string(),
    }),
    v.object({
      ok: v.literal(false),
      kind: v.union(
        v.literal('not_found'),
        v.literal('conflict'),
        v.literal('invalid'),
      ),
      code: v.union(
        v.literal('not_found'),
        v.literal('job_scope_mismatch'),
        v.literal('lease_mismatch'),
        v.literal('lease_expired'),
        v.literal('body_slug_mismatch'),
        v.literal('not_pending_ocr'),
        v.literal('sha256_mismatch'),
        v.literal('invalid_extracted_text'),
        v.literal('invalid_ocr_engine'),
      ),
      message: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now()
    const [job, doc, meta] = await Promise.all([
      ctx.db.get('v3WorkQueue', args.jobId),
      ctx.db.get('sourceDocuments', args.docId),
      ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', args.docId),
        )
        .unique(),
    ])
    if (job === null) {
      return {
        ok: false as const,
        kind: 'not_found' as const,
        code: 'not_found' as const,
        message: 'OCR queue job not found.',
      }
    }
    if (doc === null || meta === null) {
      return {
        ok: false as const,
        kind: 'not_found' as const,
        code: 'not_found' as const,
        message: 'Document or metadata not found.',
      }
    }
    if (
      job.jobType !== 'ocr_pdf' ||
      job.sourceDocumentId !== args.docId ||
      job.bodySlug !== args.bodySlug
    ) {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'job_scope_mismatch' as const,
        message: 'Queue job does not match the target OCR document or body.',
      }
    }
    if (job.status !== 'leased' || job.leaseToken !== args.leaseToken) {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'lease_mismatch' as const,
        message:
          'OCR queue job is not actively leased with the supplied leaseToken.',
      }
    }
    if ((job.leaseExpiresAt ?? 0) <= now) {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'lease_expired' as const,
        message: 'OCR queue job lease has expired.',
      }
    }
    if (meta.bodySlug !== args.bodySlug) {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'body_slug_mismatch' as const,
        message: `Document belongs to body "${meta.bodySlug}", not "${args.bodySlug}".`,
      }
    }
    if (meta.needsOcr !== true || meta.provenance !== 'server_verified') {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'not_pending_ocr' as const,
        message: 'Document is not awaiting official OCR completion.',
      }
    }
    const expectedHash = args.expectedPdfSha256.trim().toLowerCase()
    if (
      meta.pdfSha256 === undefined ||
      meta.pdfSha256.toLowerCase() !== expectedHash
    ) {
      return {
        ok: false as const,
        kind: 'conflict' as const,
        code: 'sha256_mismatch' as const,
        message:
          'Provided expectedPdfSha256 does not match the official archived PDF.',
      }
    }
    const nonWhitespaceChars = args.extractedText
      .replace(/^\[\[(?:Page|Section) [^\]]+\]\]$/gm, '')
      .replace(/\s+/g, '').length
    if (nonWhitespaceChars < MIN_OCR_TEXT_CHARS) {
      return {
        ok: false as const,
        kind: 'invalid' as const,
        code: 'invalid_extracted_text' as const,
        message: `OCR extractedText must contain at least ${MIN_OCR_TEXT_CHARS} non-whitespace characters.`,
      }
    }
    if (
      args.extractedText.length > MAX_EXTRACTED_TEXT_CHARS ||
      new TextEncoder().encode(args.extractedText).byteLength > 900_000
    ) {
      return {
        ok: false as const,
        kind: 'invalid' as const,
        code: 'invalid_extracted_text' as const,
        message: `OCR extractedText exceeds maximum allowed size (${MAX_EXTRACTED_TEXT_CHARS} characters / 900,000 bytes).`,
      }
    }
    const ocrEngine = args.ocrEngine.trim()
    if (ocrEngine.length === 0) {
      return {
        ok: false as const,
        kind: 'invalid' as const,
        code: 'invalid_ocr_engine' as const,
        message: 'ocrEngine must be a non-empty string.',
      }
    }

    await ctx.db.patch('sourceDocuments', doc._id, {
      extractedText: args.extractedText,
      extractedTextTruncated: false,
      ...(args.pageCount !== undefined &&
      Number.isFinite(args.pageCount) &&
      args.pageCount >= 0
        ? { parsedPages: Math.round(args.pageCount) }
        : {}),
    })

    // Mark provenance as 'server_verified_ocr' to distinguish verified official
    // PDF bytes transcribed by worker OCR from native server PDF extraction.
    await ctx.db.patch('v3DocumentMeta', meta._id, {
      needsOcr: false,
      ocrEngine,
      ocrCompletedAt: now,
      provenance: 'server_verified_ocr',
    })

    const harnessVersion =
      args.harnessVersion !== undefined && args.harnessVersion.trim().length > 0
        ? args.harnessVersion.trim()
        : DEFAULT_HARNESS_VERSION

    const enqueued = await enqueueSignalInDb(ctx, {
      dedupeKey: `ingest_doc:${meta.bodySlug}:${doc.contentHash}`,
      jobType: 'ingest_doc',
      bodySlug: meta.bodySlug,
      sourceDocumentId: doc._id,
      harnessVersion,
      payloadJson: JSON.stringify({
        docKind: meta.docKind,
        provenance: 'server_verified_ocr',
        url: doc.url,
        title: doc.title,
        changeKind: 'new',
        ocrEngine,
        pdfSha256: meta.pdfSha256,
      }),
      now,
    })

    return {
      ok: true as const,
      docId: doc._id,
      enqueuedJobId: enqueued.jobId,
      contentHash: doc.contentHash,
    }
  },
})

export function normalizeOfficialUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol === 'http:' ? 'https:' : parsed.protocol
    if (protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    const params = [...parsed.searchParams.entries()]
      .filter(([key]) => !/^utm_/i.test(key))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const search =
      params.length > 0 ? `?${new URLSearchParams(params).toString()}` : ''
    return `${protocol}//${host}${pathname}${search}`
  } catch {
    return null
  }
}

const MATCH_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'over',
  'parish',
  'city',
  'council',
  'board',
  'police',
  'jury',
  'louisiana',
  'public',
  'meeting',
  'regular',
  'special',
  'ordinance',
  'resolution',
  'approves',
  'approved',
  'approval',
  'adopts',
  'adopted',
  'adoption',
  'votes',
  'voted',
  'passes',
  'passed',
  'awards',
  'awarded',
  'considers',
  'proposes',
  'proposed',
  'agenda',
  'minutes',
  'motion',
  'item',
])

const MIN_MATCH_OVERLAP_TOKENS = 2
const MIN_MATCH_OVERLAP_RATIO = 0.35

function tokenizeMatchText(
  text: string,
  jurisdictionSlugValue?: JurisdictionSlug,
): Set<string> {
  const jurTokens = new Set(
    (jurisdictionSlugValue ?? '')
      .toLowerCase()
      .split('-')
      .filter((t) => t.length >= 3),
  )
  const tokens = text
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(
      (token) =>
        token.length >= 3 &&
        !MATCH_STOP_WORDS.has(token) &&
        !jurTokens.has(token),
    )
  return new Set(tokens)
}

function normalizeAnchorToken(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(
      /^(?:ordinance|ord\.?|resolution|res\.?|docket|case|contract|parcel|no\.?|#)[\s._-]*/i,
      '',
    )
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (cleaned.length < 4 || !/\d/.test(cleaned)) return null
  if (/^(?:19|20)\d{2}$/.test(cleaned)) return null
  return cleaned
}

function hasExactAnchorMatch(
  matter: Pick<Doc<'v3Matters'>, 'anchorType' | 'anchorValue'>,
  legacyText: string,
): boolean {
  if (matter.anchorType === 'none' || matter.anchorValue === undefined) {
    return false
  }
  const normalized = normalizeAnchorToken(matter.anchorValue)
  if (normalized === null) return false
  const parts = normalized
    .split('-')
    .filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (parts.length === 0) return false
  const pattern = new RegExp(
    `(?<![a-z0-9])${parts.join('[\\s._-]+')}(?![a-z0-9])`,
    'i',
  )
  return pattern.test(legacyText)
}

function evaluateMatterContentMatch(
  matter: Doc<'v3Matters'>,
  legacy: {
    slug: string
    headline: string
    jurisdictionSlug: JurisdictionSlug
    category?: ReceiptCategory
  },
): { score: number; anchorMatch: boolean; overlap: number; ratio: number } | null {
  if (matter.jurisdictionSlug !== legacy.jurisdictionSlug) return null
  if (legacy.category !== undefined && matter.category !== legacy.category) {
    return null
  }

  const legacyText = `${legacy.headline} ${legacy.slug}`
  const anchorMatch = hasExactAnchorMatch(matter, legacyText)

  const legacyTokens = tokenizeMatchText(legacyText, legacy.jurisdictionSlug)
  const matterTokens = tokenizeMatchText(
    `${matter.title} ${matter.slug}`,
    matter.jurisdictionSlug,
  )

  let overlap = 0
  for (const token of legacyTokens) {
    if (matterTokens.has(token)) overlap += 1
  }
  const denom = legacyTokens.size + matterTokens.size
  const ratio = denom > 0 ? (2 * overlap) / denom : 0

  const hasSufficientOverlap =
    overlap >= MIN_MATCH_OVERLAP_TOKENS && ratio >= MIN_MATCH_OVERLAP_RATIO

  if (!anchorMatch && !hasSufficientOverlap) {
    return null
  }

  const score =
    (anchorMatch ? 10_000 : 0) + overlap * 100 + Math.round(ratio * 100)
  return { score, anchorMatch, overlap, ratio }
}

export function chooseBestMatterMatch(
  candidates: ReadonlyArray<Doc<'v3Matters'>>,
  legacy: {
    slug: string
    headline: string
    jurisdictionSlug: JurisdictionSlug
    category?: ReceiptCategory
  },
): Doc<'v3Matters'> | null {
  if (candidates.length === 0) return null

  let bestScore = -1
  let bestMatches: Doc<'v3Matters'>[] = []

  for (const matter of candidates) {
    const evaluation = evaluateMatterContentMatch(matter, legacy)
    if (evaluation === null) continue
    if (evaluation.score > bestScore) {
      bestScore = evaluation.score
      bestMatches = [matter]
    } else if (evaluation.score === bestScore) {
      bestMatches.push(matter)
    }
  }

  // Never auto-accept unqualified candidates and never break ties.
  if (bestMatches.length !== 1) return null
  return bestMatches[0]
}

type LegacyReceiptCandidate = {
  slug: string
  jurisdictionSlug: JurisdictionSlug
  category: ReceiptCategory
  headline: string
  documentId?: Id<'sourceDocuments'>
  urls: string[]
}

const RECEIPT_CURSOR_PREFIX = 'rec:'
const PUBLICATION_CURSOR_PREFIX = 'pub:'

// Paginated backfill linking published V2 receipts (/receipt/$slug) to existing
// V3 matters (/matter/$slug) via shared sourceDocumentId in non-superseded
// v3MatterEvents or matching normalized official source URL + jurisdiction. Idempotent.
export const backfillLegacyRedirects = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    batchSize: v.optional(v.number()),
  },
  returns: v.object({
    processed: v.number(),
    linked: v.number(),
    skipped: v.number(),
    isDone: v.boolean(),
    nextCursor: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.max(1, Math.min(25, Math.round(args.batchSize ?? 10)))
    const rawCursor = args.cursor ?? null
    const phase: 'receipts' | 'publications' =
      rawCursor !== null && rawCursor.startsWith(PUBLICATION_CURSOR_PREFIX)
        ? 'publications'
        : 'receipts'
    const innerCursor =
      rawCursor === null
        ? null
        : rawCursor.startsWith(PUBLICATION_CURSOR_PREFIX)
          ? rawCursor.slice(PUBLICATION_CURSOR_PREFIX.length) || null
          : rawCursor.startsWith(RECEIPT_CURSOR_PREFIX)
            ? rawCursor.slice(RECEIPT_CURSOR_PREFIX.length) || null
            : rawCursor

    const resolveActivePipelineGeneration = async (): Promise<string | null> => {
      const activeSwitch = await ctx.db
        .query('pipelineSwitch')
        .withIndex('by_key', (q) => q.eq('key', 'read'))
        .unique()
      if (!activeSwitch?.generation) return null
      const release = await ctx.db
        .query('pipelineReleases')
        .withIndex('by_generation', (q) =>
          q.eq('generation', activeSwitch.generation!),
        )
        .unique()
      if (
        release === null ||
        release.state !== 'active' ||
        release.activatedAt === undefined
      ) {
        return null
      }
      return activeSwitch.generation
    }

    const legacyItems: LegacyReceiptCandidate[] = []
    let pageIsDone = true
    let nextCursor: string | undefined

    if (phase === 'receipts') {
      const page = await ctx.db
        .query('receipts')
        .withIndex('by_reviewState_and_citizenHeatScore', (q) =>
          q.eq('reviewState', 'verified'),
        )
        .paginate({ cursor: innerCursor, numItems })

      const docCache = new Map<
        Id<'sourceDocuments'>,
        Doc<'sourceDocuments'> | null
      >()
      for (const receipt of page.page) {
        if (receipt.publishedAt === undefined) continue
        let doc = docCache.get(receipt.documentId)
        if (doc === undefined) {
          doc = await ctx.db.get('sourceDocuments', receipt.documentId)
          docCache.set(receipt.documentId, doc)
        }
        const urls = [
          ...(doc !== null ? [doc.url] : []),
          ...receipt.citations.map((c) => c.url),
        ]
        legacyItems.push({
          slug: receipt.slug,
          jurisdictionSlug: receipt.jurisdictionSlug,
          category: receipt.category,
          headline: receipt.headline,
          documentId: receipt.documentId,
          urls,
        })
      }

      if (!page.isDone) {
        pageIsDone = false
        nextCursor = `${RECEIPT_CURSOR_PREFIX}${page.continueCursor}`
      } else {
        const activeGen = await resolveActivePipelineGeneration()
        if (activeGen !== null) {
          const hasPublications = await ctx.db
            .query('pipelinePublications')
            .withIndex('by_generation_and_slug', (q) =>
              q.eq('generation', activeGen),
            )
            .take(1)
          if (hasPublications.length > 0) {
            pageIsDone = false
            nextCursor = PUBLICATION_CURSOR_PREFIX
          } else {
            pageIsDone = true
          }
        } else {
          pageIsDone = true
        }
      }
    } else {
      const activeGen = await resolveActivePipelineGeneration()
      if (activeGen === null) {
        pageIsDone = true
      } else {
        const page = await ctx.db
          .query('pipelinePublications')
          .withIndex('by_generation_and_slug', (q) =>
            q.eq('generation', activeGen),
          )
          .paginate({ cursor: innerCursor, numItems })

        for (const pub of page.page) {
          if (pub.withdrawnAt !== undefined) continue
          legacyItems.push({
            slug: pub.slug,
            jurisdictionSlug: pub.jurisdictionSlug,
            category: pub.category,
            headline: pub.headline,
            urls: [pub.documentUrl, ...pub.citations.map((c) => c.url)],
          })
        }

        if (!page.isDone) {
          pageIsDone = false
          nextCursor = `${PUBLICATION_CURSOR_PREFIX}${page.continueCursor}`
        } else {
          pageIsDone = true
        }
      }
    }

    let processed = 0
    let linked = 0
    let skipped = 0

    // Filter out already-redirected slugs first so repeat runs stay minimal.
    const pendingItems: LegacyReceiptCandidate[] = []
    for (const item of legacyItems) {
      processed += 1
      const legacySlug = item.slug.trim()
      if (legacySlug.length === 0) {
        skipped += 1
        continue
      }
      const existingRedirect = await ctx.db
        .query('v3LegacyRedirects')
        .withIndex('by_legacySlug', (q) => q.eq('legacySlug', legacySlug))
        .unique()
      if (existingRedirect !== null) {
        skipped += 1
        continue
      }
      pendingItems.push({ ...item, slug: legacySlug })
    }

    if (pendingItems.length > 0) {
      const jurisdictions = new Set<JurisdictionSlug>(
        pendingItems.map((item) => item.jurisdictionSlug),
      )
      const perJurisdictionTake =
        jurisdictions.size <= 10
          ? 100
          : Math.max(40, Math.floor(1000 / jurisdictions.size))

      const mattersByJurisdiction = new Map<
        JurisdictionSlug,
        Doc<'v3Matters'>[]
      >()
      for (const jur of jurisdictions) {
        const rows = await ctx.db
          .query('v3Matters')
          .withIndex('by_jurisdictionSlug_and_latestEventDay', (q) =>
            q.eq('jurisdictionSlug', jur),
          )
          .order('desc')
          .take(perJurisdictionTake)
        mattersByJurisdiction.set(jur, rows)
      }

      const evidenceByMatterId = new Map<
        Id<'v3Matters'>,
        { docIds: Set<string>; normalizedUrls: Set<string> }
      >()

      const getMatterEvidenceLinks = async (matterId: Id<'v3Matters'>) => {
        const cached = evidenceByMatterId.get(matterId)
        if (cached !== undefined) return cached

        const events = await ctx.db
          .query('v3MatterEvents')
          .withIndex('by_matterId_and_publishedAt', (q) =>
            q.eq('matterId', matterId),
          )
          .order('desc')
          .take(50)

        const supersededIds = new Set<Id<'v3MatterEvents'>>()
        for (const event of events) {
          if (event.replacesEventId !== undefined) {
            supersededIds.add(event.replacesEventId)
          }
        }

        const docIds = new Set<string>()
        const normalizedUrls = new Set<string>()
        for (const event of events) {
          if (supersededIds.has(event._id)) continue
          for (const evidenceDocId of event.evidenceDocIds) {
            docIds.add(String(evidenceDocId))
          }
          for (const citation of event.citations) {
            docIds.add(String(citation.sourceDocumentId))
            const normalized = normalizeOfficialUrl(citation.url)
            if (normalized !== null) {
              normalizedUrls.add(normalized)
            }
          }
        }

        const entry = { docIds, normalizedUrls }
        evidenceByMatterId.set(matterId, entry)
        return entry
      }

      const now = Date.now()
      const seenLegacyInBatch = new Set<string>()
      const legacySlugsByMatter = new Map<Id<'v3Matters'>, string[]>()

      for (const item of pendingItems) {
        if (seenLegacyInBatch.has(item.slug)) {
          skipped += 1
          continue
        }

        const jurMatters =
          mattersByJurisdiction.get(item.jurisdictionSlug) ?? []
        const contentQualified = jurMatters.filter(
          (matter) => evaluateMatterContentMatch(matter, item) !== null,
        )
        if (contentQualified.length === 0) {
          skipped += 1
          continue
        }

        const normalizedItemUrls = new Set<string>()
        for (const rawUrl of item.urls) {
          const normalized = normalizeOfficialUrl(rawUrl)
          if (normalized !== null) normalizedItemUrls.add(normalized)
        }

        const docCandidates: Doc<'v3Matters'>[] = []
        const urlCandidates: Doc<'v3Matters'>[] = []

        for (const matter of contentQualified) {
          const links = await getMatterEvidenceLinks(matter._id)
          if (
            item.documentId !== undefined &&
            links.docIds.has(String(item.documentId))
          ) {
            docCandidates.push(matter)
          } else {
            let urlMatched = false
            for (const normalizedUrl of normalizedItemUrls) {
              if (links.normalizedUrls.has(normalizedUrl)) {
                urlMatched = true
                break
              }
            }
            if (urlMatched) {
              urlCandidates.push(matter)
            }
          }
        }

        // Priority 1: shared sourceDocumentId in non-superseded v3MatterEvents.
        // Priority 2: matching normalized official source URL + same jurisdiction.
        const candidates =
          docCandidates.length > 0 ? docCandidates : urlCandidates
        const matched = chooseBestMatterMatch(candidates, item)
        if (matched === null) {
          skipped += 1
          continue
        }

        await ctx.db.insert('v3LegacyRedirects', {
          legacySlug: item.slug,
          matterSlug: matched.slug,
          matterKey: matched.matterKey,
          createdAt: now,
        })
        seenLegacyInBatch.add(item.slug)

        const currentSlugs =
          legacySlugsByMatter.get(matched._id) ?? [...matched.legacyReceiptSlugs]
        if (
          !currentSlugs.includes(item.slug) &&
          currentSlugs.length < MAX_LEGACY_RECEIPT_SLUGS
        ) {
          const nextSlugs = [...currentSlugs, item.slug]
          legacySlugsByMatter.set(matched._id, nextSlugs)
          await ctx.db.patch('v3Matters', matched._id, {
            legacyReceiptSlugs: nextSlugs,
            updatedAt: now,
          })
        }

        linked += 1
      }
    }

    return {
      processed,
      linked,
      skipped,
      isDone: pageIsDone,
      ...(nextCursor === undefined ? {} : { nextCursor }),
    }
  },
})
