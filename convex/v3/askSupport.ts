import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { formatCalendarDay, isCalendarDay } from '../../src/lib/chicago-day'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { caseNumbers } from '../askRelease'
import { parseQuestion, questionWords, signalTerms } from '../askQuery'
import type { AskQuery } from '../askQuery'
import { publicSiteBase } from '../email/alertEmails'
import { stripReplyPrefixes } from '../email/inboundMail'
import {
  civicOnly,
  noticeFact,
  supportedAnswer,
  supportsSchedule,
} from '../lib/askEvidence'
import { sha256HexOfText } from '../lib/hashing'
import { containsPaymentDetails } from '../pipeline/segmentsSensitive'
import { NOT_STATED, appearsInRecord } from '../receipts/locators'
import { foldForMatch } from '../receipts/quotes'
import { sourceNameForDocument } from '../sources/registry'
import { jurisdictionSlug, receiptCategory } from '../validators'
import type { JurisdictionSlug } from '../validators'
import {
  v3AnchorType,
  v3AnyDocumentId,
  v3Citation,
  v3EventKind,
  v3MatterState,
  v3SourceBasis,
  v3VisualBlock,
} from './validators'
import type {
  V3AnyDocumentId,
  V3Citation,
  V3MatterState,
  V3VisualBlock,
} from './validators'

// Pure TypeScript helpers for V3 Ask retrieval, evidence verification, notice
// guarding, and inbound email reply resolution. No Convex functions are
// registered here; convex/ask.ts and convex/email/inbound.ts import these.

export const V3_MAX_RESULTS = 10
export const V3_MIN_MATCHES = 5
export const V3_MAX_TRACKER_MATTERS = 12
export const V3_MAX_TRACKERS_SCANNED = 50
export const V3_MAX_MATCHED_TRACKERS = 3
export const V3_MAX_ARCHIVED_DOCS = 2
const V3_MAX_ARCHIVED_EXCERPT_CHARS = 1_800
const V3_MAX_DOCS_PER_MATTER = 6
const V3_MAX_EVENTS_PER_MATTER = 10
const V3_TRACKER_STATE_TAKE = 40
const V3_GENERAL_FALLBACK_TAKE = 4

export const V3_GENERAL_FALLBACK_STATES = [
  'outcome_verified',
  'upcoming',
  'deferred',
  'withdrawn',
  'awaiting_record',
  'record_missing',
  'in_committee',
] as const

const V3_TRACKER_SCAN_STATES = [
  'outcome_verified',
  'upcoming',
  'deferred',
  'withdrawn',
  'awaiting_record',
  'record_missing',
  'in_committee',
] as const

export const v3AskReadRequest = v.union(
  v.object({
    kind: v.literal('general'),
    jurisdictionSlug: v.optional(jurisdictionSlug),
  }),
  v.object({ kind: v.literal('tracker'), slug: v.string() }),
  v.object({ kind: v.literal('matter'), slug: v.string() }),
)

export const v3AskRead = v.object({
  request: v3AskReadRequest,
  readerMode: v.union(v.literal('v2'), v.literal('v3')),
  digest: v.string(),
})
export type V3AskRead = Infer<typeof v3AskRead>

export const v3RetrievedEvent = v.object({
  eventKind: v3EventKind,
  eventDay: v.string(),
  headline: v.string(),
  plainSummary: v.string(),
  publishedAt: v.number(),
  correctionReason: v.optional(v.string()),
})
export type V3RetrievedEvent = Infer<typeof v3RetrievedEvent>

export const v3RetrievedMatter = v.object({
  matterId: v.id('v3Matters'),
  matterKey: v.string(),
  slug: v.string(),
  bodySlug: v.string(),
  bodyName: v.union(v.string(), v.null()),
  jurisdictionSlug,
  category: receiptCategory,
  title: v.string(),
  headline: v.string(),
  plainSummary: v.string(),
  state: v3MatterState,
  anchorType: v3AnchorType,
  anchorValue: v.optional(v.string()),
  scheduledDay: v.optional(v.string()),
  expectedOutcomeByDay: v.optional(v.string()),
  latestEventDay: v.string(),
  sourceBasis: v3SourceBasis,
  publishedAt: v.number(),
  trackerSlugs: v.array(v.string()),
  events: v.array(v3RetrievedEvent),
  citations: v.array(v3Citation),
  visualBlocks: v.array(v3VisualBlock),
  checkedSourceUrls: v.array(v.string()),
})
export type V3RetrievedMatter = Infer<typeof v3RetrievedMatter>

export const v3ArchivedRecord = v.object({
  key: v.string(),
  title: v.string(),
  sourceName: v.string(),
  publishedDate: v.union(v.string(), v.null()),
  url: v.string(),
  excerpt: v.string(),
})
export type V3ArchivedRecord = Infer<typeof v3ArchivedRecord>

export const v3MatterDocument = v.object({
  docId: v3AnyDocumentId,
  url: v.string(),
  title: v.string(),
  text: v.string(),
})
export type V3MatterDocument = Infer<typeof v3MatterDocument>

export const v3MatterContextResult = v.object({
  v3Read: v3AskRead,
  matter: v3RetrievedMatter,
  documents: v.array(v3MatterDocument),
  recordText: v.string(),
  recordUrl: v.string(),
})
export type V3MatterContextResult = Infer<typeof v3MatterContextResult>

export const v3GeneralRetrieveResult = v.object({
  active: v.boolean(),
  v3Read: v.optional(v3AskRead),
  matters: v.array(v3RetrievedMatter),
  archivedDocs: v.array(v3ArchivedRecord),
})
export type V3GeneralRetrieveResult = Infer<typeof v3GeneralRetrieveResult>

export const v3TrackerContextResult = v.object({
  active: v.boolean(),
  found: v.boolean(),
  v3Read: v.optional(v3AskRead),
  matters: v.array(v3RetrievedMatter),
})
export type V3TrackerContextResult = Infer<typeof v3TrackerContextResult>

export function matterUrl(siteUrl: string, slug: string): string {
  const base = publicSiteBase(siteUrl)
  const path = `/matter/${encodeURIComponent(slug)}`
  return base ? `${base}${path}` : path
}

export async function isV3AskActive(ctx: QueryCtx): Promise<boolean> {
  const config = await ctx.db
    .query('v3CutoverConfig')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()
  return config?.readerMode === 'v3'
}

export async function lookupV3MatterBySlug(
  ctx: QueryCtx,
  slug: string,
): Promise<Doc<'v3Matters'> | null> {
  if (!slug || slug.length > 256) return null
  const direct = await ctx.db
    .query('v3Matters')
    .withIndex('by_slug', (q) => q.eq('slug', slug))
    .unique()
  if (direct !== null) return direct
  const redirect = await ctx.db
    .query('v3LegacyRedirects')
    .withIndex('by_legacySlug', (q) => q.eq('legacySlug', slug))
    .unique()
  if (redirect === null) return null
  return await ctx.db
    .query('v3Matters')
    .withIndex('by_matterKey', (q) => q.eq('matterKey', redirect.matterKey))
    .unique()
}

type LoadedDocument = {
  id: V3AnyDocumentId
  text: string
  url: string
  title: string
}

async function loadV3Document(
  ctx: QueryCtx,
  docId: V3AnyDocumentId,
  cache: Map<string, LoadedDocument | null>,
): Promise<LoadedDocument | null> {
  if (cache.has(docId)) return cache.get(docId) ?? null
  const sourceDocId = ctx.db.normalizeId('sourceDocuments', docId)
  if (sourceDocId !== null) {
    const doc = await ctx.db.get('sourceDocuments', sourceDocId)
    if (!doc) {
      cache.set(docId, null)
      return null
    }
    const text = doc.reparsedText ?? doc.extractedText
    if (containsPaymentDetails(text)) {
      cache.set(docId, null)
      return null
    }
    const loaded: LoadedDocument = {
      id: doc._id,
      text,
      url: doc.url,
      title: doc.title,
    }
    cache.set(docId, loaded)
    return loaded
  }
  const workerDocId = ctx.db.normalizeId('v3WorkerDocuments', docId)
  if (workerDocId !== null) {
    const doc = await ctx.db.get('v3WorkerDocuments', workerDocId)
    if (!doc || containsPaymentDetails(doc.extractedText)) {
      cache.set(docId, null)
      return null
    }
    const loaded: LoadedDocument = {
      id: doc._id,
      text: doc.extractedText,
      url: doc.url,
      title: doc.title,
    }
    cache.set(docId, loaded)
    return loaded
  }
  cache.set(docId, null)
  return null
}

function activeEventsOf(
  eventsDesc: ReadonlyArray<Doc<'v3MatterEvents'>>,
): Array<Doc<'v3MatterEvents'>> {
  const replaced = new Set<Id<'v3MatterEvents'>>()
  for (const event of eventsDesc) {
    if (event.replacesEventId !== undefined) {
      replaced.add(event.replacesEventId)
    }
  }
  return eventsDesc.filter((event) => !replaced.has(event._id))
}

async function hydrateV3Matter(
  ctx: QueryCtx,
  matter: Doc<'v3Matters'>,
  docCache: Map<string, LoadedDocument | null>,
  includeRecordText: boolean,
): Promise<{
  matter: V3RetrievedMatter
  documents: Array<V3MatterDocument>
  recordText: string
  recordUrl: string
} | null> {
  const [eventsDesc, body] = await Promise.all([
    ctx.db
      .query('v3MatterEvents')
      .withIndex('by_matterId_and_publishedAt', (q) =>
        q.eq('matterId', matter._id),
      )
      .order('desc')
      .take(V3_MAX_EVENTS_PER_MATTER),
    ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', matter.bodySlug))
      .unique(),
  ])

  const events = activeEventsOf(eventsDesc)
  const latestEvent =
    (matter.latestEventId
      ? events.find((event) => event._id === matter.latestEventId)
      : undefined) ?? events.at(0)

  // Verify every citation quote against its archived document text so zero
  // unverified or payment-sensitive quotes can reach the model or client.
  const verifiedCitations: Array<V3Citation> = []
  const seenCitationKeys = new Set<string>()
  const orderedDocIds: Array<V3AnyDocumentId> = []
  const seenDocIds = new Set<string>()
  const trackDocId = (id: V3AnyDocumentId) => {
    if (seenDocIds.has(id) || orderedDocIds.length >= V3_MAX_DOCS_PER_MATTER) {
      return
    }
    seenDocIds.add(id)
    orderedDocIds.push(id)
  }

  for (const event of events) {
    for (const citation of event.citations) {
      trackDocId(citation.sourceDocumentId)
      const doc = await loadV3Document(ctx, citation.sourceDocumentId, docCache)
      if (!doc) continue
      if (!appearsInRecord(citation.quote, doc.text)) continue
      const key = `${citation.url}\n${citation.quote}`
      if (seenCitationKeys.has(key)) continue
      seenCitationKeys.add(key)
      verifiedCitations.push(citation)
    }
    for (const docId of event.evidenceDocIds) {
      trackDocId(docId)
    }
  }

  const checkedSourceUrls = matter.checkedSources
    .map((source) => source.url)
    .filter((url): url is string => typeof url === 'string' && url.length > 0)

  // Keep only matters that have verified citations or at least one readable
  // event/source (for example record_missing / awaiting_record matters with an
  // archived notice).
  if (
    verifiedCitations.length === 0 &&
    orderedDocIds.length === 0 &&
    checkedSourceUrls.length === 0
  ) {
    return null
  }

  let recordText = ''
  let recordUrl =
    verifiedCitations.at(0)?.url ?? checkedSourceUrls.at(0) ?? ''
  const documents: Array<V3MatterDocument> = []
  if (includeRecordText) {
    const sections: Array<string> = []
    for (const docId of orderedDocIds) {
      const doc = await loadV3Document(ctx, docId, docCache)
      if (!doc || !doc.text.trim()) continue
      if (containsPaymentDetails(doc.text)) continue
      if (!recordUrl) recordUrl = doc.url
      documents.push({
        docId: doc.id,
        url: doc.url,
        title: doc.title,
        text: doc.text,
      })
      sections.push(doc.text)
    }
    const joined = sections.join('\n\n')
    if (containsPaymentDetails(joined)) {
      recordText = ''
      documents.length = 0
    } else {
      recordText = joined
    }
  }

  const retrieved: V3RetrievedMatter = {
    matterId: matter._id,
    matterKey: matter.matterKey,
    slug: matter.slug,
    bodySlug: matter.bodySlug,
    bodyName: body?.name ?? null,
    jurisdictionSlug: matter.jurisdictionSlug,
    category: matter.category,
    title: matter.title,
    headline: latestEvent?.headline || matter.title,
    plainSummary: latestEvent?.plainSummary || matter.plainSummary,
    state: matter.state,
    anchorType: matter.anchorType,
    ...(matter.anchorValue === undefined
      ? {}
      : { anchorValue: matter.anchorValue }),
    ...(matter.scheduledDay === undefined
      ? {}
      : { scheduledDay: matter.scheduledDay }),
    ...(matter.expectedOutcomeByDay === undefined
      ? {}
      : { expectedOutcomeByDay: matter.expectedOutcomeByDay }),
    latestEventDay: matter.latestEventDay,
    sourceBasis: matter.sourceBasis,
    publishedAt: latestEvent?.publishedAt ?? matter.updatedAt,
    trackerSlugs: matter.trackerSlugs,
    events: events.slice(0, 5).map((event) => ({
      eventKind: event.eventKind,
      eventDay: event.eventDay,
      headline: event.headline,
      plainSummary: event.plainSummary,
      publishedAt: event.publishedAt,
      ...(event.correctionReason === undefined
        ? {}
        : { correctionReason: event.correctionReason }),
    })),
    citations: verifiedCitations,
    visualBlocks: latestEvent?.visualBlocks ?? [],
    checkedSourceUrls,
  }

  return { matter: retrieved, documents, recordText, recordUrl }
}

type V3Candidate = {
  matter: Doc<'v3Matters'>
  searchHit: boolean
  termHits: number
  categoryMatch: boolean
  placeMatch: boolean
  trackerBoost: number
}

function v3CandidateFit(candidate: V3Candidate): number {
  return (
    candidate.trackerBoost +
    (candidate.categoryMatch ? 2 : 0) +
    (candidate.placeMatch ? 2 : 0) +
    (candidate.searchHit ? 4 : 0) +
    Math.min(candidate.termHits, 4) * 2
  )
}

export function rankV3Candidates(
  candidates: ReadonlyArray<V3Candidate>,
): Array<V3Candidate> {
  return [...candidates].sort(
    (left, right) =>
      v3CandidateFit(right) - v3CandidateFit(left) ||
      right.matter.priorityScore - left.matter.priorityScore ||
      (right.matter.latestEventDay > left.matter.latestEventDay
        ? 1
        : right.matter.latestEventDay < left.matter.latestEventDay
          ? -1
          : 0) ||
      right.matter.updatedAt - left.matter.updatedAt,
  )
}

function matchTrackerSlugs(
  trackers: ReadonlyArray<Doc<'trackers'>>,
  parsed: AskQuery,
): Map<string, number> {
  const terms = parsed.terms
    .split(' ')
    .filter((term) => term.length >= 3 && /^[a-z]/.test(term))
  const scored: Array<{ slug: string; termHits: number; score: number; rank: number }> = []
  for (const tracker of trackers) {
    const words = new Set(
      questionWords(`${tracker.title} ${tracker.slug.replaceAll('-', ' ')}`),
    )
    const termHits = terms.filter((term) =>
      [...words].some(
        (word) => word === term || (term.length >= 4 && word.startsWith(term)),
      ),
    ).length
    const categoryMatch = parsed.categories.includes(tracker.category)
    if (termHits > 0 || categoryMatch) {
      scored.push({
        slug: tracker.slug,
        termHits,
        score: termHits * 2 + (categoryMatch ? 1 : 0),
        rank: tracker.featuredRank ?? Number.MAX_SAFE_INTEGER,
      })
    }
  }
  scored.sort((a, b) => b.score - a.score || a.rank - b.rank)
  const boostBySlug = new Map<string, number>()
  for (const item of scored.slice(0, V3_MAX_MATCHED_TRACKERS)) {
    boostBySlug.set(
      item.slug,
      item.termHits > 0 ? 3 + Math.min(item.termHits, 2) : 1,
    )
  }
  return boostBySlug
}

function archivedExcerpt(text: string, terms: string): string {
  const clean = text
    .replace(/^\[\[(?:Page|Section) [^\]]+\]\]\s*$/gm, '')
    .trim()
  if (clean.length <= V3_MAX_ARCHIVED_EXCERPT_CHARS) return clean
  const lower = clean.toLowerCase()
  const words = terms.split(' ').filter((w) => w.length >= 3)
  let hit = -1
  for (const word of words) {
    hit = lower.indexOf(word.toLowerCase())
    if (hit >= 0) break
  }
  if (hit < 0 || hit < V3_MAX_ARCHIVED_EXCERPT_CHARS / 2) {
    return `${clean.slice(0, V3_MAX_ARCHIVED_EXCERPT_CHARS)}\n[...]`
  }
  const start = Math.max(
    0,
    hit - Math.floor(V3_MAX_ARCHIVED_EXCERPT_CHARS / 3),
  )
  return `[...]\n${clean.slice(start, start + V3_MAX_ARCHIVED_EXCERPT_CHARS)}\n[...]`
}

async function stampV3Read(
  request: V3AskRead['request'],
  readerMode: 'v2' | 'v3',
  evidence: unknown,
): Promise<V3AskRead> {
  return {
    request,
    readerMode,
    digest: await sha256HexOfText(JSON.stringify(evidence)),
  }
}

export async function retrieveV3MatterContext(
  ctx: QueryCtx,
  slug: string,
): Promise<V3MatterContextResult | null> {
  if (!(await isV3AskActive(ctx))) return null
  const matter = await lookupV3MatterBySlug(ctx, slug)
  if (matter === null) return null
  const docCache = new Map<string, LoadedDocument | null>()
  const hydrated = await hydrateV3Matter(ctx, matter, docCache, true)
  if (hydrated === null) return null
  const evidence = {
    matter: hydrated.matter,
    documents: hydrated.documents,
    recordText: hydrated.recordText,
    recordUrl: hydrated.recordUrl,
  }
  const v3Read = await stampV3Read({ kind: 'matter', slug }, 'v3', evidence)
  return { v3Read, ...evidence }
}

export async function retrieveV3TrackerContext(
  ctx: QueryCtx,
  trackerSlug: string,
): Promise<V3TrackerContextResult> {
  if (!(await isV3AskActive(ctx))) {
    return { active: false, found: false, matters: [] }
  }
  if (!trackerSlug || trackerSlug.length > 256) {
    return { active: true, found: false, matters: [] }
  }

  const tracker = await ctx.db
    .query('trackers')
    .withIndex('by_slug', (q) => q.eq('slug', trackerSlug))
    .unique()

  const matchedById = new Map<Id<'v3Matters'>, Doc<'v3Matters'>>()
  const collect = (rows: ReadonlyArray<Doc<'v3Matters'>>) => {
    for (const row of rows) {
      if (row.trackerSlugs.includes(trackerSlug)) {
        matchedById.set(row._id, row)
      }
    }
  }

  // 1. Targeted search using tracker slug/title words.
  const searchTerms = [
    trackerSlug.replaceAll('-', ' '),
    tracker ? tracker.title : '',
  ]
    .join(' ')
    .trim()
  if (searchTerms.length > 0) {
    collect(
      await ctx.db
        .query('v3Matters')
        .withSearchIndex('search_searchText', (q) =>
          q.search('searchText', searchTerms),
        )
        .take(30),
    )
  }

  // 2. Bounded scan across all V3 states via existing compound indexes (never .collect()).
  for (const state of V3_TRACKER_SCAN_STATES) {
    const byRecency = await ctx.db
      .query('v3Matters')
      .withIndex('by_state_and_latestEventDay', (q) => q.eq('state', state))
      .order('desc')
      .take(V3_TRACKER_STATE_TAKE)
    collect(byRecency)

    if (tracker) {
      const byCategory = await ctx.db
        .query('v3Matters')
        .withIndex('by_state_and_category_and_priorityScore', (q) =>
          q.eq('state', state).eq('category', tracker.category),
        )
        .order('desc')
        .take(20)
      collect(byCategory)
    }
  }

  if (tracker === null && matchedById.size === 0) {
    return { active: true, found: false, matters: [] }
  }

  const sorted = [...matchedById.values()].sort(
    (left, right) =>
      (right.latestEventDay > left.latestEventDay
        ? 1
        : right.latestEventDay < left.latestEventDay
          ? -1
          : 0) ||
      right.priorityScore - left.priorityScore ||
      right.updatedAt - left.updatedAt,
  )

  const docCache = new Map<string, LoadedDocument | null>()
  const matters: Array<V3RetrievedMatter> = []
  for (const row of sorted) {
    const hydrated = await hydrateV3Matter(ctx, row, docCache, false)
    if (!hydrated) continue
    matters.push(hydrated.matter)
    if (matters.length >= V3_MAX_TRACKER_MATTERS) break
  }

  const v3Read = await stampV3Read(
    { kind: 'tracker', slug: trackerSlug },
    'v3',
    { matters },
  )
  return { active: true, found: true, v3Read, matters }
}

export async function retrieveV3General(
  ctx: QueryCtx,
  args: { question: string; jurisdictionSlug?: JurisdictionSlug },
): Promise<V3GeneralRetrieveResult> {
  if (!(await isV3AskActive(ctx))) {
    return { active: false, matters: [], archivedDocs: [] }
  }

  const parsed = parseQuestion(args.question)
  const scope = args.jurisdictionSlug
  const place = scope ?? parsed.jurisdictionSlug
  const numbers = caseNumbers(args.question)

  const trackers = (
    await ctx.db.query('trackers').take(V3_MAX_TRACKERS_SCANNED)
  ).filter(
    (tracker) =>
      tracker.archivedAt === undefined &&
      (scope === undefined || tracker.jurisdictionSlug === scope),
  )
  const trackerBoostBySlug = matchTrackerSlugs(trackers, parsed)

  const candidates = new Map<Id<'v3Matters'>, V3Candidate>()
  const add = (
    rows: ReadonlyArray<Doc<'v3Matters'>>,
    signal: { searched?: boolean; term?: boolean } = {},
  ) => {
    for (const matter of rows) {
      if (scope !== undefined && matter.jurisdictionSlug !== scope) continue
      let trackerBoost = 0
      for (const slug of matter.trackerSlugs) {
        const boost = trackerBoostBySlug.get(slug) ?? 0
        if (boost > trackerBoost) trackerBoost = boost
      }
      const seen = candidates.get(matter._id)
      candidates.set(matter._id, {
        matter,
        searchHit: signal.searched === true || seen?.searchHit === true,
        termHits: (seen?.termHits ?? 0) + (signal.term === true ? 1 : 0),
        categoryMatch: parsed.categories.includes(matter.category),
        placeMatch:
          parsed.jurisdictionSlug !== undefined &&
          matter.jurisdictionSlug === parsed.jurisdictionSlug,
        trackerBoost: Math.max(seen?.trackerBoost ?? 0, trackerBoost),
      })
    }
  }

  const searchMatters = async (
    text: string,
    within: JurisdictionSlug | undefined,
  ) => {
    return await ctx.db
      .query('v3Matters')
      .withSearchIndex('search_searchText', (q) => {
        const base = q.search('searchText', text)
        return within === undefined ? base : base.eq('jurisdictionSlug', within)
      })
      .take(V3_MAX_RESULTS)
  }

  for (const number of numbers.slice(0, 2)) {
    add(await searchMatters(number, scope), { searched: true })
  }

  if (parsed.terms.length > 0) {
    add(await searchMatters(parsed.terms, place), { searched: true })
    if (scope === undefined && place !== undefined) {
      add(await searchMatters(parsed.terms, undefined), { searched: true })
    }
    for (const term of signalTerms(parsed.terms)) {
      add(await searchMatters(term, scope), { term: true })
    }
  }

  // Category-targeted bounded lookup across decided, upcoming, and awaiting states.
  for (const category of parsed.categories) {
    for (const state of V3_GENERAL_FALLBACK_STATES) {
      if (place !== undefined) {
        add(
          await ctx.db
            .query('v3Matters')
            .withIndex(
              'by_state_and_jurisdictionSlug_and_category_and_priorityScore',
              (q) =>
                q
                  .eq('state', state)
                  .eq('jurisdictionSlug', place)
                  .eq('category', category),
            )
            .order('desc')
            .take(V3_GENERAL_FALLBACK_TAKE),
        )
      }
      if (scope === undefined) {
        add(
          await ctx.db
            .query('v3Matters')
            .withIndex('by_state_and_category_and_priorityScore', (q) =>
              q.eq('state', state).eq('category', category),
            )
            .order('desc')
            .take(V3_GENERAL_FALLBACK_TAKE),
        )
      }
    }
  }

  // Named parish fallback when no explicit page scope was passed.
  if (parsed.jurisdictionSlug !== undefined && scope === undefined) {
    for (const state of V3_GENERAL_FALLBACK_STATES) {
      add(
        await ctx.db
          .query('v3Matters')
          .withIndex('by_state_and_jurisdictionSlug_and_priorityScore', (q) =>
            q
              .eq('state', state)
              .eq('jurisdictionSlug', parsed.jurisdictionSlug!),
          )
          .order('desc')
          .take(V3_GENERAL_FALLBACK_TAKE),
      )
    }
  }

  // Bounded fallback to recent and high-priority matters across all key V3
  // states so Ask can answer accurately about decided, upcoming, and awaiting
  // matters even on broad questions.
  if (candidates.size < V3_MIN_MATCHES) {
    for (const state of V3_GENERAL_FALLBACK_STATES) {
      const [byPriority, byRecency] = await Promise.all([
        scope !== undefined
          ? ctx.db
              .query('v3Matters')
              .withIndex(
                'by_state_and_jurisdictionSlug_and_priorityScore',
                (q) => q.eq('state', state).eq('jurisdictionSlug', scope),
              )
              .order('desc')
              .take(V3_GENERAL_FALLBACK_TAKE)
          : ctx.db
              .query('v3Matters')
              .withIndex('by_state_and_priorityScore', (q) =>
                q.eq('state', state),
              )
              .order('desc')
              .take(V3_GENERAL_FALLBACK_TAKE),
        scope !== undefined
          ? ctx.db
              .query('v3Matters')
              .withIndex(
                'by_state_and_jurisdictionSlug_and_latestEventDay',
                (q) => q.eq('state', state).eq('jurisdictionSlug', scope),
              )
              .order('desc')
              .take(V3_GENERAL_FALLBACK_TAKE)
          : ctx.db
              .query('v3Matters')
              .withIndex('by_state_and_latestEventDay', (q) =>
                q.eq('state', state),
              )
              .order('desc')
              .take(V3_GENERAL_FALLBACK_TAKE),
      ])
      add(byPriority)
      add(byRecency)
    }
  }

  const ranked = rankV3Candidates([...candidates.values()])
  const docCache = new Map<string, LoadedDocument | null>()
  const matters: Array<V3RetrievedMatter> = []
  let directHits = 0

  for (const candidate of ranked) {
    const hydrated = await hydrateV3Matter(ctx, candidate.matter, docCache, false)
    if (!hydrated) continue
    if (
      numbers.length > 0 &&
      !hydrated.matter.citations.some(({ quote }) =>
        caseNumbers(quote).some((num) => numbers.includes(num)),
      ) &&
      !(
        hydrated.matter.anchorValue &&
        caseNumbers(hydrated.matter.anchorValue).some((num) =>
          numbers.includes(num),
        )
      )
    ) {
      continue
    }
    matters.push(hydrated.matter)
    if (candidate.searchHit || candidate.termHits > 0) directHits += 1
    if (matters.length >= V3_MAX_RESULTS) break
  }

  // Keep sourceDocuments archive fallback working in V3 mode just like V2,
  // including server-verified V3 documents stored with status === 'fetched'
  // (such as archive-only records that were intentionally skipped for matter cards).
  const archivedDocs: Array<V3ArchivedRecord> = []
  if (directHits < 2 && parsed.terms.length > 0) {
    const [noReceiptRows, fetchedRows] = await Promise.all([
      ctx.db
        .query('sourceDocuments')
        .withSearchIndex('search_extractedText', (q) =>
          q.search('extractedText', parsed.terms).eq('status', 'no_receipts'),
        )
        .take(V3_MAX_ARCHIVED_DOCS),
      ctx.db
        .query('sourceDocuments')
        .withSearchIndex('search_extractedText', (q) =>
          q.search('extractedText', parsed.terms).eq('status', 'fetched'),
        )
        .take(V3_MAX_ARCHIVED_DOCS * 2),
    ])
    const seenDocIds = new Set<string>()
    const candidateDocs: Array<{
      doc: Doc<'sourceDocuments'>
      metaJurisdiction?: JurisdictionSlug
    }> = []
    for (const doc of noReceiptRows) {
      if (seenDocIds.has(doc._id)) continue
      seenDocIds.add(doc._id)
      candidateDocs.push({ doc })
    }
    for (const doc of fetchedRows) {
      if (seenDocIds.has(doc._id)) continue
      const meta = await ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', doc._id),
        )
        .unique()
      if (
        meta === null ||
        (meta.provenance !== 'server_verified' &&
          meta.provenance !== 'server_verified_ocr')
      ) {
        continue
      }
      seenDocIds.add(doc._id)
      candidateDocs.push({ doc, metaJurisdiction: meta.jurisdictionSlug })
    }
    for (const { doc, metaJurisdiction } of candidateDocs) {
      if (archivedDocs.length >= V3_MAX_ARCHIVED_DOCS) break
      const source = await ctx.db.get('sources', doc.sourceId)
      const docJurisdiction = source?.jurisdictionSlug ?? metaJurisdiction
      if (scope !== undefined && docJurisdiction !== scope) continue
      if (containsPaymentDetails(doc.extractedText)) continue
      const excerpt = archivedExcerpt(doc.extractedText, parsed.terms)
      if (containsPaymentDetails(excerpt)) continue
      archivedDocs.push({
        key: `archive:${archivedDocs.length + 1}`,
        title: doc.title,
        sourceName:
          sourceNameForDocument(source, doc) || 'Louisiana public record',
        publishedDate: doc.publishedDate ?? null,
        url: doc.url,
        excerpt,
      })
    }
  }

  const v3Read = await stampV3Read(
    { kind: 'general', jurisdictionSlug: scope },
    'v3',
    { matters, archivedDocs },
  )
  return { active: true, v3Read, matters, archivedDocs }
}

export function isV3NoticeState(state: V3MatterState): boolean {
  return (
    state === 'upcoming' ||
    state === 'awaiting_record' ||
    state === 'record_missing' ||
    state === 'in_committee'
  )
}

// Catches formal vote/decision outcomes AND idiomatic approval/rejection
// paraphrases (e.g. "gave the drainage bond the green light", "signed off",
// "okayed", "moved ahead", "pushed through") so no paraphrase can turn an
// agenda, committee referral, or notice into a verified outcome.
const OUTCOME_CLAIM = new RegExp(
  [
    String.raw`\b(?:accepted|adopted|approved|authorized|awarded|cancelled|canceled|carried|cleared|decided|defeated|deferred|denied|disapproved|dismissed|enacted|failed|finalized|granted|halted|killed|lost|nixed|okayed|overruled|overturned|paid|passed|postponed|prevailed|ratified|rejected|repealed|rescinded|rescheduled|resolved|revoked|scrapped|shelved|signed|stalled|sustained|tabled|unanimous(?:ly)?|upheld|vetoed|voted|withdrew|withdrawn|won)\b`,
    String.raw`\b\d+\s*(?:[-–—]|to)\s*\d+\b`,
    String.raw`\bgreen[\s-]?light(?:ed|ing|s)?\b`,
    String.raw`\bgreen[\s-]?lit\b`,
    String.raw`\bgo[\s-]?ahead\b`,
    String.raw`\bthumbs[\s-]?(?:up|down)\b`,
    String.raw`\bsign(?:ed|s|ing)?\s+off(?:\s+on)?\b`,
    String.raw`\bok(?:ay)?(?:ed|['’]d)\b`,
    String.raw`\b(?:gave|giv(?:en|es|ing)|grant(?:ed|ing|s)?|receiv(?:ed|ing|es)?|won|got|secured|gained)\b[^.!?]{0,80}\b(?:the\s+(?:nod|ok|okay|blessing|backing|approval|green\s*light|go-?ahead|thumbs\s*up)|(?:final\s+|formal\s+|official\s+|unanimous\s+)?(?:approval|adoption|authorization|passage|ratification|rejection|denial|award)|its\s+blessing)\b`,
    String.raw`\b(?:final|formal|official|unanimous)\s+(?:approval|adoption|authorization|passage|ratification|rejection|denial)\b`,
    String.raw`\bmov(?:ed|ing)\s+(?:ahead|forward)\b`,
    String.raw`\bwent\s+(?:through|ahead|forward|into\s+effect)\b`,
    String.raw`\btook\s+(?:place|effect)\b`,
    String.raw`\bpush(?:ed|ing)\s+through\b`,
    String.raw`\brubber[\s-]?stamp(?:ed|ing|s)?\b`,
    String.raw`\bstruck\s+down\b`,
    String.raw`\bshot\s+down\b`,
    String.raw`\bturned\s+down\b`,
    String.raw`\bthrew\s+out\b`,
    String.raw`\bpulled\s+the\s+plug\b`,
    String.raw`\b(?:is|are|was|were)\s+now\s+(?:binding|law|final|effective|in\s+effect|active|approved|official)\b`,
    String.raw`\bbecame\s+law\b`,
    String.raw`\b(?:won|got|received|gained|secured)\s+(?:final\s+)?approval\b`,
    String.raw`\bfell\s+short\b`,
    String.raw`\bfailed\s+to\s+pass\b`,
    String.raw`\b(?:did\s+not|didn['’]t)\s+pass\b`,
    String.raw`\b(?:endorsed|blessed|advanced|blocked|locked\s+in|sealed)\b`,
    String.raw`(?<!bond\s|loan\s|debt\s)\bbacked\b(?!\s+by\b)`,
  ].join('|'),
  'i',
)

const SPECIFIC_STATUS_QUESTION =
  /\b(?:what(?:'s|’s|\s+is|\s+was)\s+(?:happening|going\s+on|the\s+status|the\s+latest|the\s+update)|where\s+does\b.*\bstand|status\s+of\s+the)\b/i

const SPECIFIC_PAST_ACTION =
  /\bthe\s+(?:council|board|commission|jury|parish|city|mayor|committee|legislature|senate|house|governor)\s+(?:(?:has|have|had)\s+)?(?:gave|given|granted|voted|passed|approved|adopted|rejected|denied|deferred|tabled|withdrew|withdrawn|awarded|signed|cleared|okayed|moved|backed|endorsed|blocked|halted|killed|nixed|scrapped|advanced|enacted|ratified|finalized|decided|chose|chosen|picked|selected|spent|allocated|appropriated|committed|issued|filed|introduced|referred|sent)\b/i

const ABBREV_END =
  /\b(?:St|No|Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec|Dr|Mr|Mrs|Ms|Jr|Sr|vs|La|R\.S|U\.S|Ave|Blvd|Rd|Dept|Gov|Rep|Sen|Pres|Sec|Art|Ch|Inc|Ltd|Corp|Co|LLC)\.\s*$/i

export function hasOutcomeClaim(text: string): boolean {
  return OUTCOME_CLAIM.test(text)
}

export function splitSentences(text: string): Array<string> {
  const parts = text.trim().split(/(?<=[.!?])\s+/)
  const out: Array<string> = []
  for (const part of parts) {
    if (!part) continue
    if (out.length > 0 && ABBREV_END.test(out[out.length - 1])) {
      out[out.length - 1] = `${out[out.length - 1]} ${part}`
    } else {
      out.push(part)
    }
  }
  return out
}

function normalizeClaimSentence(sentence: string): string {
  return foldForMatch(sentence)
    .replace(/[.!?]$/, '')
    .toLowerCase()
}

function hasCompleteClaimSentence(text: string, claim: string): boolean {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .some((line) => normalizeClaimSentence(line) === claim)
}

// Hardened wrapper around askEvidence.supportedAnswer that also catches
// idiomatic approval/rejection paraphrases and requires verbatim sentence
// grounding for every outcome claim.
export function strictSupportedAnswer(
  question: string,
  answer: string,
  quotes: ReadonlyArray<string>,
  recordText?: string,
): boolean {
  if (!supportedAnswer(question, answer, quotes, recordText)) return false
  for (const sentence of splitSentences(answer)) {
    if (!hasOutcomeClaim(sentence)) continue
    const claim = normalizeClaimSentence(sentence)
    if (!quotes.some((quote) => hasCompleteClaimSentence(quote, claim))) {
      return false
    }
    if (
      recordText !== undefined &&
      !hasCompleteClaimSentence(recordText, claim)
    ) {
      return false
    }
  }
  return true
}

// Hardened wrapper around askEvidence.civicOnly: allows zero-citation civic
// background ONLY for general Louisiana process questions when the answer
// makes no specific filing/vote/decision outcome claim (formal or idiomatic).
export function strictCivicOnly(question: string, answer: string): boolean {
  return (
    civicOnly(question, answer) &&
    !hasOutcomeClaim(answer) &&
    !SPECIFIC_STATUS_QUESTION.test(question) &&
    !SPECIFIC_PAST_ACTION.test(answer)
  )
}

export function normalizeLocator(
  locator: string | undefined,
): string | undefined {
  const clean = locator?.trim() ?? ''
  if (!clean || clean.toLowerCase() === NOT_STATED.toLowerCase()) {
    return undefined
  }
  return clean
}

// Extracts seconds from a timestamp locator such as "Section 00:14:25" or
// "Section 1:02:03" or "Section 14:25". Returns undefined for page numbers
// and non-timestamp sections (e.g. "Page 4", "Section 3.2").
export function parseTimestampSec(
  locator: string | undefined,
): number | undefined {
  const clean = normalizeLocator(locator)
  if (!clean) return undefined
  const match =
    /^(?:Section\s+)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\s|$|-)/i.exec(clean)
  if (!match) return undefined
  const hours = match[1] ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  if (minutes >= 60 || seconds >= 60) return undefined
  return hours * 3600 + minutes * 60 + seconds
}

export function v3StateLabel(
  matter: Pick<V3RetrievedMatter, 'state' | 'scheduledDay'>,
  today: string,
): { status: string; note: string } {
  const day =
    matter.scheduledDay && isCalendarDay(matter.scheduledDay)
      ? matter.scheduledDay
      : undefined
  const formattedDay = day ? formatCalendarDay(day) : undefined

  switch (matter.state) {
    case 'upcoming':
      if (day && day >= today) {
        return {
          status: 'Upcoming',
          note: `Scheduled for ${formattedDay}. No vote or outcome has been verified yet.`,
        }
      }
      return {
        status: 'Original notice',
        note: formattedDay
          ? `Was scheduled for ${formattedDay}. We have the agenda. We haven't verified the result.`
          : `Date unknown. We have the agenda. We haven't verified the result.`,
      }
    case 'awaiting_record':
      return {
        status: 'Awaiting official record',
        note: formattedDay
          ? `Was scheduled for ${formattedDay}. We have the agenda. We haven't verified the result.`
          : `We have the agenda. We haven't verified the result.`,
      }
    case 'record_missing':
      return {
        status: 'Record missing',
        note: formattedDay
          ? `Was scheduled for ${formattedDay}. The expected official record has not been posted, so we haven't verified the result.`
          : `The expected official record has not been posted, so we haven't verified the result.`,
      }
    case 'in_committee':
      return {
        status: 'In committee',
        note: 'Referred to committee. No final vote has been verified.',
      }
    case 'outcome_verified':
      return {
        status: 'Outcome verified',
        note: 'Verified from official record.',
      }
    case 'deferred':
      return {
        status: 'Deferred',
        note: 'Officially deferred or postponed.',
      }
    case 'withdrawn':
      return {
        status: 'Withdrawn',
        note: 'Officially withdrawn.',
      }
  }
}

export function summarizeVisualBlocks(
  blocks: ReadonlyArray<V3VisualBlock>,
  validCitationIds: ReadonlySet<string>,
  state: V3MatterState,
  today: string,
): Array<Record<string, unknown>> {
  const decided =
    state === 'outcome_verified' ||
    state === 'deferred' ||
    state === 'withdrawn'
  const out: Array<Record<string, unknown>> = []

  for (const block of blocks) {
    switch (block.kind) {
      case 'money_breakdown': {
        const items = block.items
          .filter((item) => validCitationIds.has(item.citationId))
          .map((item) => ({
            label: item.label,
            amountDisplay: item.amountDisplay,
            phase: item.phase,
            citationId: item.citationId,
          }))
        if (items.length > 0) {
          out.push({
            kind: 'money_breakdown',
            title: block.title,
            items,
            ...(block.note ? { note: block.note } : {}),
          })
        }
        break
      }
      case 'before_after': {
        if (!validCitationIds.has(block.citationId)) break
        out.push({
          kind: 'before_after',
          title: block.title,
          metricLabel: block.metricLabel,
          beforeDisplay: block.beforeDisplay,
          afterDisplay: block.afterDisplay,
          ...(block.deltaDisplay ? { deltaDisplay: block.deltaDisplay } : {}),
          ...(block.unit ? { unit: block.unit } : {}),
          citationId: block.citationId,
        })
        break
      }
      case 'vote_breakdown': {
        if (!decided || !validCitationIds.has(block.citationId)) break
        out.push({
          kind: 'vote_breakdown',
          outcome: block.outcome,
          ...(block.yes !== undefined ? { yes: block.yes } : {}),
          ...(block.no !== undefined ? { no: block.no } : {}),
          ...(block.abstain !== undefined ? { abstain: block.abstain } : {}),
          ...(block.absent !== undefined ? { absent: block.absent } : {}),
          summary: block.summary,
          ...(block.rollCall ? { rollCall: block.rollCall } : {}),
          citationId: block.citationId,
        })
        break
      }
      case 'decision_timeline': {
        out.push({
          kind: 'decision_timeline',
          steps: block.steps.map((step) => ({
            ...(step.date ? { date: step.date } : {}),
            label: step.label,
            status: step.status,
          })),
        })
        break
      }
      case 'action_window': {
        if (!validCitationIds.has(block.citationId)) break
        const isPast =
          isCalendarDay(block.deadlineDay) && block.deadlineDay < today
        out.push({
          kind: 'action_window',
          actionLabel: block.actionLabel,
          ...(isPast
            ? { wasScheduledFor: block.deadlineDay, status: 'past_date' }
            : {
                deadlineDay: block.deadlineDay,
                ...(block.timeDisplay ? { timeDisplay: block.timeDisplay } : {}),
                ...(block.location ? { location: block.location } : {}),
                howToParticipate: block.howToParticipate,
              }),
          citationId: block.citationId,
        })
        break
      }
      case 'impact_map': {
        if (!validCitationIds.has(block.citationId)) break
        out.push({
          kind: 'impact_map',
          title: block.title,
          areas: block.areas.map((area) => ({
            label: area.label,
            ...(area.detail ? { detail: area.detail } : {}),
          })),
          citationId: block.citationId,
        })
        break
      }
      case 'missing_record': {
        out.push({
          kind: 'missing_record',
          expectedRecord: block.expectedRecord,
          checkedSources: block.checkedSources.map((s) => s.name),
          ...(block.nextCheckDay ? { nextCheckDay: block.nextCheckDay } : {}),
        })
        break
      }
    }
  }
  return out
}

export function v3MatterForModel(matter: V3RetrievedMatter, today: string) {
  const { status, note } = v3StateLabel(matter, today)
  const validCitationIds = new Set(matter.citations.map((c) => c.id))
  const visualFacts = summarizeVisualBlocks(
    matter.visualBlocks,
    validCitationIds,
    matter.state,
    today,
  )
  return {
    slug: matter.slug,
    title: matter.title,
    headline: matter.headline,
    body: matter.bodyName ?? matter.bodySlug,
    jurisdictionSlug: matter.jurisdictionSlug,
    category: matter.category,
    state: matter.state,
    status,
    scheduleNote: note,
    sourceBasis: matter.sourceBasis,
    ...(matter.anchorValue
      ? { anchor: `${matter.anchorType}:${matter.anchorValue}` }
      : {}),
    ...(matter.scheduledDay ? { scheduledDay: matter.scheduledDay } : {}),
    ...(matter.expectedOutcomeByDay
      ? { expectedOutcomeByDay: matter.expectedOutcomeByDay }
      : {}),
    latestEventDay: matter.latestEventDay,
    plainSummary: matter.plainSummary,
    ...(visualFacts.length > 0 ? { visualFacts } : {}),
    events: matter.events.map((event) => ({
      eventKind: event.eventKind,
      eventDay: event.eventDay,
      headline: event.headline,
      plainSummary: event.plainSummary,
      ...(event.correctionReason
        ? { correctionReason: event.correctionReason }
        : {}),
    })),
    quotes: matter.citations.map((citation, i) => ({
      sourceKey: `${matter.slug}#quote-${i + 1}`,
      citationId: citation.id,
      quote: citation.quote,
      locator: citation.locator,
      docKind: citation.docKind,
      sourceUrl: citation.url,
    })),
  }
}

export function v3MatterAboutText(matter: V3RetrievedMatter): string {
  return [
    matter.title,
    matter.headline,
    matter.plainSummary,
    ...matter.events.map((event) => `${event.headline} ${event.plainSummary}`),
  ].join('\n')
}

export type V3CitationOutput = {
  slug: string
  headline: string
  receiptUrl: string
  pdfUrl: string
  quote: string
  locator?: string
  timestampSec?: number
  schedule?: {
    status: 'upcoming_vote'
    nextDeadline: { date?: string }
    publishedAt: number
  }
}

export function v3CitationOf(
  siteUrl: string,
  matter: V3RetrievedMatter,
  quote: string,
  pdfUrl: string,
  today: string,
  extra?: { locator?: string; timestampSec?: number },
): V3CitationOutput {
  const isUpcomingActive =
    matter.state === 'upcoming' &&
    matter.scheduledDay !== undefined &&
    isCalendarDay(matter.scheduledDay) &&
    matter.scheduledDay >= today
  const locator = normalizeLocator(extra?.locator)
  const timestampSec =
    extra?.timestampSec ?? parseTimestampSec(locator)
  return {
    slug: matter.slug,
    headline: matter.headline,
    receiptUrl: matterUrl(siteUrl, matter.slug),
    pdfUrl,
    quote,
    ...(locator === undefined ? {} : { locator }),
    ...(timestampSec === undefined ? {} : { timestampSec }),
    ...(isUpcomingActive
      ? {
          schedule: {
            status: 'upcoming_vote' as const,
            nextDeadline: { date: matter.scheduledDay },
            publishedAt: matter.publishedAt,
          },
        }
      : {}),
  }
}

// Deterministic guard for V3 matters whose outcome is NOT verified (upcoming,
// awaiting_record, record_missing, in_committee). Even if the model hallucinates
// a vote or idiomatic approval, code strips the unverified result and returns
// only verified notice facts + the true schedule/status note.
export function v3NoticeAnswer(
  siteUrl: string,
  matter: V3RetrievedMatter,
  today: string,
  answer: string,
  quotes: ReadonlyArray<string>,
): {
  outcome: 'answered' | 'refused'
  answer: string
  citations: Array<V3CitationOutput>
} | null {
  if (!isV3NoticeState(matter.state)) return null

  const { status, note } = v3StateLabel(matter, today)
  const when = `${status} · ${note}`

  const checkedLines = [
    matter.plainSummary,
    ...matter.events.map((e) => e.plainSummary),
    ...matter.citations.map((c) => c.quote),
  ]
  const rawDetail = noticeFact(answer, quotes, checkedLines)
  const detail =
    rawDetail && !hasOutcomeClaim(rawDetail.sentence) ? rawDetail : null
  const detailSource = matter.citations.find((c) => c.quote === detail?.source)

  const scheduledDay =
    matter.scheduledDay && isCalendarDay(matter.scheduledDay)
      ? matter.scheduledDay
      : undefined
  const actualScheduleSource = scheduledDay
    ? matter.citations.find((c) =>
        supportsSchedule(matter.headline, scheduledDay, c.quote),
      )
    : undefined

  const urls = new Set(matter.citations.map((c) => c.url))
  const documents = new Set([...urls].map((url) => url.split('#')[0]))
  const primarySource = actualScheduleSource ?? detailSource
  const fallbackUrl =
    primarySource?.url ??
    (urls.size === 1
      ? [...urls][0]
      : documents.size === 1
        ? [...documents][0]
        : (matter.citations[0]?.url ?? matter.checkedSourceUrls[0]))

  const chosenSources: Array<NonNullable<typeof primarySource>> = []
  const seenKeys = new Set<string>()
  const pushSource = (src: typeof primarySource) => {
    if (!src) return
    const key = `${src.url}\n${src.locator}\n${src.timestampSec ?? ''}\n${src.quote}`
    if (seenKeys.has(key)) return
    seenKeys.add(key)
    chosenSources.push(src)
  }
  if (detail && detailSource) pushSource(detailSource)
  pushSource(actualScheduleSource)

  const citations: Array<V3CitationOutput> =
    chosenSources.length > 0
      ? chosenSources.map((src) =>
          v3CitationOf(siteUrl, matter, src.quote, src.url, today, {
            locator: src.locator,
            timestampSec: src.timestampSec,
          }),
        )
      : fallbackUrl
        ? [
            v3CitationOf(siteUrl, matter, '', fallbackUrl, today, {
              locator:
                matter.citations.length === 1 &&
                matter.citations[0].url === fallbackUrl
                  ? matter.citations[0].locator
                  : undefined,
              timestampSec:
                matter.citations.length === 1 &&
                matter.citations[0].url === fallbackUrl
                  ? matter.citations[0].timestampSec
                  : undefined,
            }),
          ]
        : []

  return {
    outcome: citations.length > 0 ? 'answered' : 'refused',
    answer: detail && detailSource ? `${detail.sentence} ${when}` : when,
    citations,
  }
}

// --- Inbound email reply resolution for V3 alert emails ---

const V3_ALERT_PREFIXES = ['New update:', 'Correction:'] as const

// Extracts the headline from a V3 single-matter alert subject
// ("Re: New update: <headline>" or "Re: Correction: <headline>").
export function v3AlertHeadlineFromSubject(
  subject: unknown,
): { prefix: (typeof V3_ALERT_PREFIXES)[number]; headline: string } | null {
  const raw = typeof subject === 'string' ? subject : ''
  const cleaned = stripReplyPrefixes(raw).replace(/\s+/g, ' ').trim()
  for (const prefix of V3_ALERT_PREFIXES) {
    if (cleaned.startsWith(prefix)) {
      const headline = cleaned.slice(prefix.length).trim()
      if (headline.length > 0) return { prefix, headline }
    }
  }
  return null
}

export function v3SubjectMatchesHeadline(
  prefix: (typeof V3_ALERT_PREFIXES)[number],
  subjectHeadline: string,
  matterHeadline: string,
): boolean {
  const sent = `${prefix} ${matterHeadline}`
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 150)
    .replace(/\s+/g, ' ')
    .trim()
  return sent === `${prefix} ${subjectHeadline}`.replace(/\s+/g, ' ').trim()
}

// Extracts unique `/matter/<slug>` slugs from raw inbound email text/HTML
// (for example, the quoted V3 alert email below the resident's reply).
export function extractMatterSlugsFromEmail(body: {
  text?: unknown
  html?: unknown
}): Array<string> {
  const combined = [
    typeof body.text === 'string' ? body.text : '',
    typeof body.html === 'string' ? body.html : '',
  ].join('\n')
  if (!combined) return []
  const matches = combined.matchAll(
    /(?:https?:\/\/[^\s"'<>)]+|(?:^|[\s"'(<]))\/matter\/([a-z0-9][a-z0-9-]{0,200})(?=[#?/\s"'<>),.;]|$)/gim,
  )
  const slugs = new Set<string>()
  for (const match of matches) {
    const slug = decodeURIComponent(match[1]).toLowerCase()
    if (/^[a-z0-9][a-z0-9-]{0,200}$/.test(slug)) {
      slugs.add(slug)
    }
  }
  return [...slugs]
}

// Parses `matterKey` out of a V3 instant alert idempotencyKey:
// `v3:instant:${subscriberId}:${matterKey}:${eventToken}`
export function parseMatterKeyFromDeliveryKey(
  idempotencyKey: string,
  subscriberId: Id<'emailSubscribers'>,
): string | null {
  const prefix = `v3:instant:${subscriberId}:`
  if (!idempotencyKey.startsWith(prefix)) return null
  const rest = idempotencyKey.slice(prefix.length)
  const lastColon = rest.lastIndexOf(':')
  if (lastColon <= 0) return null
  const matterKey = rest.slice(0, lastColon).trim()
  return matterKey.length > 0 ? matterKey : null
}

const RECENT_V3_DELIVERIES = 50

// Resolves the V3 matter a resident replied to:
//   1. If the subject matches a V3 single-matter alert ("New update:" /
//      "Correction:") and matches a recent V3 instant delivery to this
//      subscriber, return that matter's canonical slug.
//   2. Otherwise, if the quoted email body contains exactly one `/matter/<slug>`
//      link that resolves to a real v3Matters row (directly or via
//      v3LegacyRedirects), return that matter's canonical slug.
export async function resolveRepliedV3MatterSlug(
  ctx: MutationCtx,
  subscriberId: Id<'emailSubscribers'>,
  input: { subject?: unknown; text?: unknown; html?: unknown },
): Promise<string | null> {
  if (!(await isV3AskActive(ctx))) return null
  const parsedSubject = v3AlertHeadlineFromSubject(input.subject)
  if (parsedSubject !== null) {
    const deliveries = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_subscriberId_and_createdAt', (q) =>
        q.eq('subscriberId', subscriberId),
      )
      .order('desc')
      .take(RECENT_V3_DELIVERIES)

    const matches = new Map<Id<'v3Matters'>, Doc<'v3Matters'>>()
    for (const delivery of deliveries) {
      if (delivery.kind !== 'instant_alert') continue
      const matterKey = parseMatterKeyFromDeliveryKey(
        delivery.idempotencyKey,
        subscriberId,
      )
      if (matterKey === null) continue
      const matter = await ctx.db
        .query('v3Matters')
        .withIndex('by_matterKey', (q) => q.eq('matterKey', matterKey))
        .unique()
      if (!matter || matches.has(matter._id)) continue
      const latestEvent = matter.latestEventId
        ? await ctx.db.get('v3MatterEvents', matter.latestEventId)
        : null
      const candidates = [latestEvent?.headline, matter.title].filter(
        (h): h is string => typeof h === 'string' && h.length > 0,
      )
      if (
        candidates.some((h) =>
          v3SubjectMatchesHeadline(
            parsedSubject.prefix,
            parsedSubject.headline,
            h,
          ),
        )
      ) {
        matches.set(matter._id, matter)
      }
    }
    if (matches.size === 1) {
      return [...matches.values()][0].slug
    }
  }

  const bodySlugs = extractMatterSlugsFromEmail({
    text: input.text,
    html: input.html,
  })
  if (bodySlugs.length === 1) {
    const matter = await lookupV3MatterBySlug(ctx, bodySlugs[0])
    if (matter !== null) return matter.slug
  }

  return null
}
