import { v } from 'convex/values'
import { locatedRecordText } from './recordText'

import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import { sourceConfig } from '../sources/registry'
import type { JurisdictionSlug } from '../validators'
import {
  jurisdictionSlug,
  receiptCategory,
  sourceCategory,
  sourceStatus,
} from '../validators'
import { isValidIsoDay } from './time'
import type { V3AnyDocumentId, V3QueueStatus } from './validators'
import {
  MIN_FEED_PRIORITY_SCORE,
  V3_MATTER_STATES,
  V3_QUEUE_STATUSES,
  v3AlertsMode,
  v3AnchorType,
  v3AnyDocumentId,
  v3CheckedSource,
  v3Citation,
  v3CorrectionKind,
  v3DocKind,
  v3DocProvenance,
  v3EventKind,
  v3GateOutcome,
  v3JobType,
  v3MatterState,
  v3OutcomeSource,
  v3PrrStatus,
  v3ReaderMode,
  v3SourceBasis,
  v3VisualBlock,
} from './validators'
import {
  resolveBodyAllowedHosts,
  resolveBodyAllowedVideoHosts,
} from './watchers'

const DAY_MS = 24 * 60 * 60 * 1000
const STATUS_COUNT_CAP = 200
const MATTER_TRACKER_PER_STATE_SCAN = 100
const COVERED_BODIES_LIMIT = 250
const COVERED_MATTERS_PER_STATE_LIMIT = 100
const MAX_LINKED_TRACKERS = 10

const cutoverConfigResult = v.object({
  readerMode: v3ReaderMode,
  alertsMode: v3AlertsMode,
  alertsEnabledAt: v.optional(v.number()),
  updatedAt: v.number(),
})

const matterSummaryValidator = v.object({
  _id: v.id('v3Matters'),
  matterKey: v.string(),
  slug: v.string(),
  bodySlug: v.string(),
  jurisdictionSlug,
  category: receiptCategory,
  title: v.string(),
  plainSummary: v.string(),
  state: v3MatterState,
  anchorType: v3AnchorType,
  anchorValue: v.optional(v.string()),
  scheduledDay: v.optional(v.string()),
  expectedOutcomeByDay: v.optional(v.string()),
  latestEventId: v.optional(v.id('v3MatterEvents')),
  latestEventDay: v.string(),
  sourceBasis: v3SourceBasis,
  priorityScore: v.number(),
  priorityRationale: v.string(),
  alertEligible: v.boolean(),
  checkedSources: v.array(v3CheckedSource),
  lastCheckedAt: v.number(),
  nextCheckAt: v.optional(v.number()),
  trackerSlugs: v.array(v.string()),
  legacyReceiptSlugs: v.array(v.string()),
  harnessVersion: v.string(),
  updatedAt: v.number(),
})

const feedItemValidator = matterSummaryValidator.extend({
  effectiveRankScore: v.number(),
})

const bodySummaryValidator = v.object({
  _id: v.id('v3Bodies'),
  slug: v.string(),
  name: v.string(),
  jurisdictionSlug,
  category: sourceCategory,
  urls: v.array(v.string()),
  allowedHosts: v.optional(v.array(v.string())),
  allowedVideoHosts: v.optional(v.array(v.string())),
  adapterKinds: v.optional(v.array(v.string())),
  outcomeSources: v.array(v3OutcomeSource),
  checkIntervalHours: v.number(),
  expectedMinutesLagDays: v.number(),
  graceDays: v.number(),
  status: sourceStatus,
  lastCheckedAt: v.optional(v.number()),
  lastSuccessAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
})

const newsroomMatterValidator = matterSummaryValidator.extend({
  bodyName: v.optional(v.string()),
  outcomeSources: v.array(v3OutcomeSource),
  videoSources: v.array(v.string()),
  expectedMinutesLagDays: v.number(),
  graceDays: v.number(),
  allowedHosts: v.array(v.string()),
  allowedVideoHosts: v.array(v.string()),
})

const linkedTrackerValidator = v.object({
  slug: v.string(),
  title: v.string(),
})

const matterEventValidator = v.object({
  _id: v.id('v3MatterEvents'),
  matterId: v.id('v3Matters'),
  matterKey: v.string(),
  eventKind: v3EventKind,
  eventDay: v.string(),
  headline: v.string(),
  plainSummary: v.string(),
  evidenceDocIds: v.array(v3AnyDocumentId),
  citations: v.array(v3Citation),
  visualBlocks: v.array(v3VisualBlock),
  sourceBasis: v3SourceBasis,
  writerModel: v.string(),
  writerProvider: v.string(),
  reviewerModel: v.string(),
  reviewerProvider: v.string(),
  payloadHash: v.string(),
  evidenceHash: v.string(),
  reviewAttestationId: v.id('v3ReviewAttestations'),
  harnessVersion: v.string(),
  publishedAt: v.number(),
  replacesEventId: v.optional(v.id('v3MatterEvents')),
  correctionReason: v.optional(v.string()),
})

const correctionValidator = v.object({
  _id: v.id('v3Corrections'),
  matterId: v.id('v3Matters'),
  matterKey: v.string(),
  previousEventId: v.optional(v.id('v3MatterEvents')),
  newEventId: v.id('v3MatterEvents'),
  kind: v3CorrectionKind,
  summary: v.string(),
  createdAt: v.number(),
})

function projectMatter(doc: Doc<'v3Matters'>) {
  return {
    _id: doc._id,
    matterKey: doc.matterKey,
    slug: doc.slug,
    bodySlug: doc.bodySlug,
    jurisdictionSlug: doc.jurisdictionSlug,
    category: doc.category,
    title: doc.title,
    plainSummary: doc.plainSummary,
    state: doc.state,
    anchorType: doc.anchorType,
    ...(doc.anchorValue === undefined ? {} : { anchorValue: doc.anchorValue }),
    ...(doc.scheduledDay === undefined
      ? {}
      : { scheduledDay: doc.scheduledDay }),
    ...(doc.expectedOutcomeByDay === undefined
      ? {}
      : { expectedOutcomeByDay: doc.expectedOutcomeByDay }),
    ...(doc.latestEventId === undefined
      ? {}
      : { latestEventId: doc.latestEventId }),
    latestEventDay: doc.latestEventDay,
    sourceBasis: doc.sourceBasis,
    priorityScore: doc.priorityScore,
    priorityRationale: doc.priorityRationale,
    alertEligible: doc.alertEligible,
    checkedSources: doc.checkedSources,
    lastCheckedAt: doc.lastCheckedAt,
    ...(doc.nextCheckAt === undefined ? {} : { nextCheckAt: doc.nextCheckAt }),
    trackerSlugs: doc.trackerSlugs,
    legacyReceiptSlugs: doc.legacyReceiptSlugs,
    harnessVersion: doc.harnessVersion,
    updatedAt: doc.updatedAt,
  }
}

function projectBody(doc: Doc<'v3Bodies'>) {
  return {
    _id: doc._id,
    slug: doc.slug,
    name: doc.name,
    jurisdictionSlug: doc.jurisdictionSlug,
    category: doc.category,
    urls: doc.urls,
    ...(doc.allowedHosts === undefined ? {} : { allowedHosts: doc.allowedHosts }),
    ...(doc.allowedVideoHosts === undefined
      ? {}
      : { allowedVideoHosts: doc.allowedVideoHosts }),
    ...(doc.adapterKinds === undefined ? {} : { adapterKinds: doc.adapterKinds }),
    outcomeSources: doc.outcomeSources,
    checkIntervalHours: doc.checkIntervalHours,
    expectedMinutesLagDays: doc.expectedMinutesLagDays,
    graceDays: doc.graceDays,
    status: doc.status,
    ...(doc.lastCheckedAt === undefined
      ? {}
      : { lastCheckedAt: doc.lastCheckedAt }),
    ...(doc.lastSuccessAt === undefined
      ? {}
      : { lastSuccessAt: doc.lastSuccessAt }),
    ...(doc.lastError === undefined ? {} : { lastError: doc.lastError }),
  }
}

function projectEvent(doc: Doc<'v3MatterEvents'>) {
  return {
    _id: doc._id,
    matterId: doc.matterId,
    matterKey: doc.matterKey,
    eventKind: doc.eventKind,
    eventDay: doc.eventDay,
    headline: doc.headline,
    plainSummary: doc.plainSummary,
    evidenceDocIds: doc.evidenceDocIds,
    citations: doc.citations,
    visualBlocks: doc.visualBlocks,
    sourceBasis: doc.sourceBasis,
    writerModel: doc.writerModel,
    writerProvider: doc.writerProvider,
    reviewerModel: doc.reviewerModel,
    reviewerProvider: doc.reviewerProvider,
    payloadHash: doc.payloadHash,
    evidenceHash: doc.evidenceHash,
    reviewAttestationId: doc.reviewAttestationId,
    harnessVersion: doc.harnessVersion,
    publishedAt: doc.publishedAt,
    ...(doc.replacesEventId === undefined
      ? {}
      : { replacesEventId: doc.replacesEventId }),
    ...(doc.correctionReason === undefined
      ? {}
      : { correctionReason: doc.correctionReason }),
  }
}

function projectCorrection(doc: Doc<'v3Corrections'>) {
  return {
    _id: doc._id,
    matterId: doc.matterId,
    matterKey: doc.matterKey,
    ...(doc.previousEventId === undefined
      ? {}
      : { previousEventId: doc.previousEventId }),
    newEventId: doc.newEventId,
    kind: doc.kind,
    summary: doc.summary,
    createdAt: doc.createdAt,
  }
}

// Deterministic ranking floor: hearings within 7 days of `today` always surface
// high, with 0-2 day hearings receiving the highest urgency floor. Resolved
// outcomes factor latestEventDay recency so fresh outcomes outrank stale ones.
export function computeFeedRankScore(
  matter: Pick<
    Doc<'v3Matters'>,
    'state' | 'scheduledDay' | 'latestEventDay' | 'priorityScore'
  >,
  today: string,
): number {
  if (
    matter.state === 'upcoming' &&
    matter.priorityScore >= MIN_FEED_PRIORITY_SCORE &&
    matter.scheduledDay !== undefined &&
    isValidIsoDay(matter.scheduledDay) &&
    isValidIsoDay(today)
  ) {
    const diffDays = Math.round(
      (Date.parse(`${matter.scheduledDay}T00:00:00Z`) -
        Date.parse(`${today}T00:00:00Z`)) /
        DAY_MS,
    )
    if (diffDays >= 0 && diffDays <= 2) {
      return Math.max(matter.priorityScore, 95)
    }
    if (diffDays >= 0 && diffDays <= 7) {
      return Math.max(matter.priorityScore, 90)
    }
  }
  if (
    (matter.state === 'outcome_verified' ||
      matter.state === 'deferred' ||
      matter.state === 'withdrawn') &&
    isValidIsoDay(matter.latestEventDay) &&
    isValidIsoDay(today)
  ) {
    const ageDays = Math.max(
      0,
      Math.round(
        (Date.parse(`${today}T00:00:00Z`) -
          Date.parse(`${matter.latestEventDay}T00:00:00Z`)) /
          DAY_MS,
      ),
    )
    if (ageDays <= 3) {
      return Math.max(matter.priorityScore, Math.min(94, matter.priorityScore + 4))
    }
    if (ageDays <= 7) {
      return Math.max(matter.priorityScore, Math.min(94, matter.priorityScore + 2))
    }
    if (ageDays > 30) {
      const decay = Math.min(15, Math.floor((ageDays - 30) / 7))
      return Math.max(1, matter.priorityScore - decay)
    }
  }
  return matter.priorityScore
}

function clampLimit(limit: number | undefined, fallback: number, max: number) {
  return Math.max(1, Math.min(max, Math.round(limit ?? fallback)))
}

function compareMattersNewestFirst(
  a: Pick<Doc<'v3Matters'>, 'latestEventDay' | 'updatedAt'>,
  b: Pick<Doc<'v3Matters'>, 'latestEventDay' | 'updatedAt'>,
): number {
  if (b.latestEventDay !== a.latestEventDay) {
    return b.latestEventDay > a.latestEventDay ? 1 : -1
  }
  return b.updatedAt - a.updatedAt
}

export async function listRecentV3Matters(
  ctx: QueryCtx,
  perStateLimit = MATTER_TRACKER_PER_STATE_SCAN,
): Promise<Doc<'v3Matters'>[]> {
  const perState = clampLimit(perStateLimit, MATTER_TRACKER_PER_STATE_SCAN, 150)
  const buckets = await Promise.all(
    V3_MATTER_STATES.map((state) =>
      ctx.db
        .query('v3Matters')
        .withIndex('by_state_and_latestEventDay', (q) => q.eq('state', state))
        .order('desc')
        .take(perState),
    ),
  )
  return buckets.flat().sort(compareMattersNewestFirst)
}

async function upsertCutoverConfig(
  ctx: MutationCtx,
  args: { readerMode: 'v2' | 'v3'; alertsMode: 'paused' | 'v3_live' },
) {
  if (args.readerMode === 'v2' && args.alertsMode === 'v3_live') {
    throw new Error('alertsMode "v3_live" requires readerMode "v3"')
  }

  const updatedAt = Date.now()
  const existing = await ctx.db
    .query('v3CutoverConfig')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()

  const alertsEnabledAt =
    args.alertsMode === 'v3_live'
      ? existing?.alertsMode === 'v3_live' &&
        existing.alertsEnabledAt !== undefined
        ? existing.alertsEnabledAt
        : updatedAt
      : undefined

  if (existing === null) {
    await ctx.db.insert('v3CutoverConfig', {
      key: 'default',
      readerMode: args.readerMode,
      alertsMode: args.alertsMode,
      ...(alertsEnabledAt === undefined ? {} : { alertsEnabledAt }),
      updatedAt,
    })
  } else {
    await ctx.db.patch('v3CutoverConfig', existing._id, {
      readerMode: args.readerMode,
      alertsMode: args.alertsMode,
      alertsEnabledAt,
      updatedAt,
    })
  }

  return {
    readerMode: args.readerMode,
    alertsMode: args.alertsMode,
    ...(alertsEnabledAt === undefined ? {} : { alertsEnabledAt }),
    updatedAt,
  }
}

export const getCutoverConfig = query({
  args: {},
  returns: cutoverConfigResult,
  handler: async (ctx) => {
    const row = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (row === null) {
      return {
        readerMode: 'v2' as const,
        alertsMode: 'paused' as const,
        updatedAt: 0,
      }
    }
    return {
      readerMode: row.readerMode,
      alertsMode: row.alertsMode,
      ...(row.alertsEnabledAt === undefined
        ? {}
        : { alertsEnabledAt: row.alertsEnabledAt }),
      updatedAt: row.updatedAt,
    }
  },
})

export const setCutoverConfigInternal = internalMutation({
  args: {
    readerMode: v3ReaderMode,
    alertsMode: v3AlertsMode,
  },
  returns: cutoverConfigResult,
  handler: async (ctx, args) => {
    return await upsertCutoverConfig(ctx, args)
  },
})

export const setCutoverConfig = mutation({
  args: {
    readerMode: v3ReaderMode,
    alertsMode: v3AlertsMode,
  },
  returns: cutoverConfigResult,
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    return await upsertCutoverConfig(ctx, args)
  },
})

export const listFeed = query({
  args: {
    today: v.string(),
    jurisdictionSlug: v.optional(jurisdictionSlug),
    category: v.optional(receiptCategory),
    categories: v.optional(v.array(receiptCategory)),
    limit: v.optional(v.number()),
  },
  returns: v.array(feedItemValidator),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 25, 50)
    const bucketTake = Math.min(limit * 2, 60)
    const unfilteredScanTake = Math.max(bucketTake * 3, 200)
    const byId = new Map<string, Doc<'v3Matters'>>()
    const selectedCategories = [
      ...new Set([
        ...(args.categories ?? []),
        ...(args.category !== undefined ? [args.category] : []),
      ]),
    ]

    const publicStates = [
      'upcoming',
      'outcome_verified',
      'deferred',
      'withdrawn',
    ] as const

    if (selectedCategories.length > 0) {
      // Query per category via compound indexes BEFORE .take() so multi-topic
      // filtering never truncates matching matters behind other categories.
      for (const cat of selectedCategories) {
        const upcomingSoon =
          args.jurisdictionSlug !== undefined
            ? await ctx.db
                .query('v3Matters')
                .withIndex(
                  'by_state_and_jurisdictionSlug_and_category_and_scheduledDay',
                  (q) =>
                    q
                      .eq('state', 'upcoming')
                      .eq('jurisdictionSlug', args.jurisdictionSlug!)
                      .eq('category', cat)
                      .gte('scheduledDay', args.today),
                )
                .order('asc')
                .take(unfilteredScanTake)
            : await ctx.db
                .query('v3Matters')
                .withIndex('by_state_and_category_and_scheduledDay', (q) =>
                  q
                    .eq('state', 'upcoming')
                    .eq('category', cat)
                    .gte('scheduledDay', args.today),
                )
                .order('asc')
                .take(unfilteredScanTake)

        for (const row of upcomingSoon) {
          if (
            row.priorityScore >= MIN_FEED_PRIORITY_SCORE &&
            row.scheduledDay !== undefined &&
            row.scheduledDay >= args.today
          ) {
            byId.set(row._id, row)
          }
        }

        for (const state of publicStates) {
          const byPriorityRows =
            args.jurisdictionSlug !== undefined
              ? await ctx.db
                  .query('v3Matters')
                  .withIndex(
                    'by_state_and_jurisdictionSlug_and_category_and_priorityScore',
                    (q) =>
                      q
                        .eq('state', state)
                        .eq('jurisdictionSlug', args.jurisdictionSlug!)
                        .eq('category', cat)
                        .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
                  )
                  .order('desc')
                  .take(bucketTake)
              : await ctx.db
                  .query('v3Matters')
                  .withIndex('by_state_and_category_and_priorityScore', (q) =>
                    q
                      .eq('state', state)
                      .eq('category', cat)
                      .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
                  )
                  .order('desc')
                  .take(bucketTake)

          for (const row of byPriorityRows) {
            if (
              row.state === 'upcoming' &&
              (row.scheduledDay === undefined || row.scheduledDay < args.today)
            ) {
              continue
            }
            byId.set(row._id, row)
          }
        }
      }
    } else {
      // 1. Upcoming hearings with scheduledDay >= today (never past/stale upcoming),
      // filtering jurisdictionSlug inside the compound index before .take().
      const upcomingSoon =
        args.jurisdictionSlug !== undefined
          ? await ctx.db
              .query('v3Matters')
              .withIndex('by_state_and_jurisdictionSlug_and_scheduledDay', (q) =>
                q
                  .eq('state', 'upcoming')
                  .eq('jurisdictionSlug', args.jurisdictionSlug!)
                  .gte('scheduledDay', args.today),
              )
              .order('asc')
              .take(unfilteredScanTake)
          : await ctx.db
              .query('v3Matters')
              .withIndex('by_state_and_scheduledDay', (q) =>
                q.eq('state', 'upcoming').gte('scheduledDay', args.today),
              )
              .order('asc')
              .take(unfilteredScanTake)

      for (const row of upcomingSoon) {
        if (
          row.priorityScore >= MIN_FEED_PRIORITY_SCORE &&
          row.scheduledDay !== undefined &&
          row.scheduledDay >= args.today
        ) {
          byId.set(row._id, row)
        }
      }

      // 2. High-priority upcoming + resolved public states (never awaiting_record or record_missing)
      for (const state of publicStates) {
        const byPriorityRows =
          args.jurisdictionSlug !== undefined
            ? await ctx.db
                .query('v3Matters')
                .withIndex(
                  'by_state_and_jurisdictionSlug_and_priorityScore',
                  (q) =>
                    q
                      .eq('state', state)
                      .eq('jurisdictionSlug', args.jurisdictionSlug!)
                      .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
                )
                .order('desc')
                .take(bucketTake)
            : await ctx.db
                .query('v3Matters')
                .withIndex('by_state_and_priorityScore', (q) =>
                  q
                    .eq('state', state)
                    .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
                )
                .order('desc')
                .take(bucketTake)

        for (const row of byPriorityRows) {
          if (
            row.state === 'upcoming' &&
            (row.scheduledDay === undefined || row.scheduledDay < args.today)
          ) {
            continue
          }
          byId.set(row._id, row)
        }

        // Also pull newest resolved outcomes by latestEventDay so recent decisions are never starved.
        if (state !== 'upcoming') {
          const byRecencyRows =
            args.jurisdictionSlug !== undefined
              ? await ctx.db
                  .query('v3Matters')
                  .withIndex(
                    'by_state_and_jurisdictionSlug_and_latestEventDay',
                    (q) =>
                      q
                        .eq('state', state)
                        .eq('jurisdictionSlug', args.jurisdictionSlug!),
                  )
                  .order('desc')
                  .take(unfilteredScanTake)
              : await ctx.db
                  .query('v3Matters')
                  .withIndex('by_state_and_latestEventDay', (q) =>
                    q.eq('state', state),
                  )
                  .order('desc')
                  .take(unfilteredScanTake)

          for (const row of byRecencyRows) {
            if (row.priorityScore < MIN_FEED_PRIORITY_SCORE) continue
            byId.set(row._id, row)
          }
        }
      }
    }

    return [...byId.values()]
      .filter((doc) => doc.priorityScore >= MIN_FEED_PRIORITY_SCORE)
      .map((doc) => ({
        ...projectMatter(doc),
        effectiveRankScore: computeFeedRankScore(doc, args.today),
      }))
      .sort((a, b) => {
        if (b.effectiveRankScore !== a.effectiveRankScore) {
          return b.effectiveRankScore - a.effectiveRankScore
        }
        if (b.latestEventDay !== a.latestEventDay) {
          return b.latestEventDay > a.latestEventDay ? 1 : -1
        }
        return b.updatedAt - a.updatedAt
      })
      .slice(0, limit)
  },
})

export const listAwaitingResults = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    limit: v.optional(v.number()),
  },
  returns: v.array(matterSummaryValidator),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 25, 50)
    const rows =
      args.jurisdictionSlug !== undefined
        ? await ctx.db
            .query('v3Matters')
            .withIndex(
              'by_state_and_jurisdictionSlug_and_priorityScore',
              (q) =>
                q
                  .eq('state', 'awaiting_record')
                  .eq('jurisdictionSlug', args.jurisdictionSlug!)
                  .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
            )
            .order('desc')
            .take(limit)
        : await ctx.db
            .query('v3Matters')
            .withIndex('by_state_and_priorityScore', (q) =>
              q
                .eq('state', 'awaiting_record')
                .gte('priorityScore', MIN_FEED_PRIORITY_SCORE),
            )
            .order('desc')
            .take(limit)
    return rows.map(projectMatter)
  },
})

export const listMissingRecords = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    matters: v.array(matterSummaryValidator),
    failingBodies: v.array(bodySummaryValidator),
  }),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 25, 50)
    const matters =
      args.jurisdictionSlug !== undefined
        ? await ctx.db
            .query('v3Matters')
            .withIndex(
              'by_state_and_jurisdictionSlug_and_priorityScore',
              (q) =>
                q
                  .eq('state', 'record_missing')
                  .eq('jurisdictionSlug', args.jurisdictionSlug!),
            )
            .order('desc')
            .take(limit)
        : await ctx.db
            .query('v3Matters')
            .withIndex('by_state_and_priorityScore', (q) =>
              q.eq('state', 'record_missing'),
            )
            .order('desc')
            .take(limit)

    const failingBodiesRaw =
      args.jurisdictionSlug !== undefined
        ? await ctx.db
            .query('v3Bodies')
            .withIndex('by_status_and_jurisdictionSlug', (q) =>
              q
                .eq('status', 'failing')
                .eq('jurisdictionSlug', args.jurisdictionSlug!),
            )
            .take(50)
        : await ctx.db
            .query('v3Bodies')
            .withIndex('by_status', (q) => q.eq('status', 'failing'))
            .take(50)

    const failingBodies = failingBodiesRaw.map(projectBody)

    return {
      matters: matters.map(projectMatter),
      failingBodies,
    }
  },
})

export const getMatterBySlug = query({
  args: { slug: v.string() },
  returns: v.union(
    v.object({
      matter: matterSummaryValidator,
      events: v.array(matterEventValidator),
      corrections: v.array(correctionValidator),
      body: v.union(bodySummaryValidator, v.null()),
      linkedTrackers: v.array(linkedTrackerValidator),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const direct = await ctx.db
      .query('v3Matters')
      .withIndex('by_slug', (q) => q.eq('slug', args.slug))
      .unique()

    // Updates may change the slug. Resolve old links by the permanent
    // matter key so a chain of renames still takes one lookup.
    const redirect = direct === null
      ? await ctx.db.query('v3LegacyRedirects')
          .withIndex('by_legacySlug', (q) => q.eq('legacySlug', args.slug))
          .unique()
      : null
    const matter = redirect === null
      ? direct
      : await ctx.db.query('v3Matters')
          .withIndex('by_matterKey', (q) => q.eq('matterKey', redirect.matterKey))
          .unique()
    if (matter === null) return null

    const candidateTrackerSlugs = [...new Set(matter.trackerSlugs)].slice(
      0,
      MAX_LINKED_TRACKERS,
    )

    const [eventsDesc, correctionsDesc, body, trackerDocs] = await Promise.all([
      ctx.db
        .query('v3MatterEvents')
        .withIndex('by_matterId_and_publishedAt', (q) =>
          q.eq('matterId', matter._id),
        )
        .order('desc')
        .take(100),
      ctx.db
        .query('v3Corrections')
        .withIndex('by_matterId_and_createdAt', (q) =>
          q.eq('matterId', matter._id),
        )
        .order('desc')
        .take(50),
      ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', matter.bodySlug))
        .unique(),
      Promise.all(
        candidateTrackerSlugs.map((trackerSlug) =>
          ctx.db
            .query('trackers')
            .withIndex('by_slug', (q) => q.eq('slug', trackerSlug))
            .unique(),
        ),
      ),
    ])

    const events = eventsDesc.reverse()
    const corrections = correctionsDesc.reverse()
    const linkedTrackers = trackerDocs
      .filter((doc): doc is Doc<'trackers'> => doc !== null)
      .map((doc) => ({ slug: doc.slug, title: doc.title }))

    return {
      matter: projectMatter(matter),
      events: events.map(projectEvent),
      corrections: corrections.map(projectCorrection),
      body: body === null ? null : projectBody(body),
      linkedTrackers,
    }
  },
})

export const resolveLegacyReceiptSlug = query({
  args: { legacySlug: v.string() },
  returns: v.union(
    v.object({
      matterSlug: v.string(),
      matterKey: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('v3LegacyRedirects')
      .withIndex('by_legacySlug', (q) => q.eq('legacySlug', args.legacySlug))
      .unique()
    if (row === null) return null
    return {
      matterSlug: row.matterSlug,
      matterKey: row.matterKey,
    }
  },
})

export const listBodies = query({
  args: {
    jurisdictionSlug: v.optional(jurisdictionSlug),
    limit: v.optional(v.number()),
  },
  returns: v.array(bodySummaryValidator),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 100, 200)
    const rows =
      args.jurisdictionSlug !== undefined
        ? await ctx.db
            .query('v3Bodies')
            .withIndex('by_jurisdictionSlug', (q) =>
              q.eq('jurisdictionSlug', args.jurisdictionSlug!),
            )
            .take(limit)
        : await ctx.db.query('v3Bodies').take(limit)
    return rows.map(projectBody)
  },
})

export const listMattersByTracker = query({
  args: {
    trackerSlug: v.string(),
    limit: v.optional(v.number()),
  },
  returns: v.array(matterSummaryValidator),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 25, 100)
    const perStateScan = Math.min(Math.max(limit * 2, 100), 150)
    const recent = await listRecentV3Matters(ctx, perStateScan)
    return recent
      .filter(
        (matter) =>
          matter.priorityScore >= MIN_FEED_PRIORITY_SCORE &&
          matter.trackerSlugs.includes(args.trackerSlug),
      )
      .slice(0, limit)
      .map(projectMatter)
  },
})

export const listCoveredJurisdictions = query({
  args: {},
  returns: v.array(jurisdictionSlug),
  handler: async (ctx) => {
    const [activeBodies, ...matterBuckets] = await Promise.all([
      ctx.db
        .query('v3Bodies')
        .withIndex('by_status', (q) => q.eq('status', 'active'))
        .take(COVERED_BODIES_LIMIT),
      ...V3_MATTER_STATES.map((state) =>
        ctx.db
          .query('v3Matters')
          .withIndex('by_state_and_latestEventDay', (q) => q.eq('state', state))
          .order('desc')
          .take(COVERED_MATTERS_PER_STATE_LIMIT),
      ),
    ])

    const covered = new Set<JurisdictionSlug>()
    for (const body of activeBodies) {
      if (body.lastSuccessAt !== undefined) {
        covered.add(body.jurisdictionSlug)
      }
    }
    for (const bucket of matterBuckets) {
      for (const matter of bucket) {
        covered.add(matter.jurisdictionSlug)
      }
    }
    return [...covered].sort()
  },
})

const statusCountValidator = v.object({
  count: v.number(),
  capped: v.boolean(),
})

export const studioNewsroomStatus = query({
  args: {
    logLimit: v.optional(v.number()),
    draftLimit: v.optional(v.number()),
  },
  returns: v.object({
    queueCounts: v.object({
      queued: statusCountValidator,
      delayed: statusCountValidator,
      leased: statusCountValidator,
      completed: statusCountValidator,
      failed: statusCountValidator,
      dead: statusCountValidator,
    }),
    activeLeases: v.array(
      v.object({
        jobId: v.id('v3WorkQueue'),
        jobType: v3JobType,
        bodySlug: v.string(),
        matterKey: v.optional(v.string()),
        leaseOwner: v.optional(v.string()),
        leaseExpiresAt: v.optional(v.number()),
        attempts: v.number(),
      }),
    ),
    recentGateLogs: v.array(
      v.object({
        _id: v.id('v3GateLogs'),
        matterKey: v.string(),
        payloadHash: v.string(),
        outcome: v3GateOutcome,
        reasons: v.array(v.string()),
        writerModel: v.string(),
        reviewerModel: v.optional(v.string()),
        harnessVersion: v.string(),
        createdAt: v.number(),
      }),
    ),
    cutoverConfig: cutoverConfigResult,
    publicRecordsDrafts: v.array(
      v.object({
        _id: v.id('v3PublicRecordsDrafts'),
        matterId: v.id('v3Matters'),
        matterKey: v.string(),
        bodySlug: v.string(),
        recipientName: v.string(),
        subject: v.string(),
        bodyText: v.string(),
        status: v3PrrStatus,
        createdAt: v.number(),
        updatedAt: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const logLimit = clampLimit(args.logLimit, 30, 100)
    const draftLimit = clampLimit(args.draftLimit, 30, 100)

    const countEntries = await Promise.all(
      V3_QUEUE_STATUSES.map(async (status) => {
        const rows = await ctx.db
          .query('v3WorkQueue')
          .withIndex('by_status_and_priority', (q) => q.eq('status', status))
          .order('desc')
          .take(STATUS_COUNT_CAP + 1)
        return [status, rows] as const
      }),
    )

    const rowsByStatus = new Map<V3QueueStatus, Doc<'v3WorkQueue'>[]>(
      countEntries,
    )
    const countFor = (status: V3QueueStatus) => {
      const rows = rowsByStatus.get(status) ?? []
      return {
        count: Math.min(rows.length, STATUS_COUNT_CAP),
        capped: rows.length > STATUS_COUNT_CAP,
      }
    }

    const leasedRows = rowsByStatus.get('leased') ?? []
    const activeLeases = leasedRows.slice(0, 20).map((job) => ({
      jobId: job._id,
      jobType: job.jobType,
      bodySlug: job.bodySlug,
      ...(job.matterKey === undefined ? {} : { matterKey: job.matterKey }),
      ...(job.leaseOwner === undefined ? {} : { leaseOwner: job.leaseOwner }),
      ...(job.leaseExpiresAt === undefined
        ? {}
        : { leaseExpiresAt: job.leaseExpiresAt }),
      attempts: job.attempts,
    }))

    const [recentGateLogs, cutoverRow, publicRecordsDrafts] = await Promise.all([
      ctx.db
        .query('v3GateLogs')
        .withIndex('by_createdAt')
        .order('desc')
        .take(logLimit),
      ctx.db
        .query('v3CutoverConfig')
        .withIndex('by_key', (q) => q.eq('key', 'default'))
        .unique(),
      ctx.db
        .query('v3PublicRecordsDrafts')
        .withIndex('by_status_and_createdAt', (q) => q.eq('status', 'draft'))
        .order('desc')
        .take(draftLimit),
    ])

    return {
      queueCounts: {
        queued: countFor('queued'),
        delayed: countFor('delayed'),
        leased: countFor('leased'),
        completed: countFor('completed'),
        failed: countFor('failed'),
        dead: countFor('dead'),
      },
      activeLeases,
      recentGateLogs: recentGateLogs.map((log) => ({
        _id: log._id,
        matterKey: log.matterKey,
        payloadHash: log.payloadHash,
        outcome: log.outcome,
        reasons: log.reasons,
        writerModel: log.writerModel,
        ...(log.reviewerModel === undefined
          ? {}
          : { reviewerModel: log.reviewerModel }),
        harnessVersion: log.harnessVersion,
        createdAt: log.createdAt,
      })),
      cutoverConfig:
        cutoverRow === null
          ? {
              readerMode: 'v2' as const,
              alertsMode: 'paused' as const,
              updatedAt: 0,
            }
          : {
              readerMode: cutoverRow.readerMode,
              alertsMode: cutoverRow.alertsMode,
              ...(cutoverRow.alertsEnabledAt === undefined
                ? {}
                : { alertsEnabledAt: cutoverRow.alertsEnabledAt }),
              updatedAt: cutoverRow.updatedAt,
            },
      publicRecordsDrafts: publicRecordsDrafts.map((draft) => ({
        _id: draft._id,
        matterId: draft.matterId,
        matterKey: draft.matterKey,
        bodySlug: draft.bodySlug,
        recipientName: draft.recipientName,
        subject: draft.subject,
        bodyText: draft.bodyText,
        status: draft.status,
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
      })),
    }
  },
})

// Internal read-only lookups for the newsroom HTTP API.

export const lookupMattersForNewsroom = internalQuery({
  args: {
    matterKey: v.optional(v.string()),
    bodySlug: v.optional(v.string()),
    state: v.optional(v3MatterState),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    matters: v.array(newsroomMatterValidator),
    events: v.array(matterEventValidator),
  }),
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, 20, 50)
    let rawMatters: Doc<'v3Matters'>[] = []
    let rawEvents: Doc<'v3MatterEvents'>[] = []

    if (args.matterKey !== undefined) {
      const matter = await ctx.db
        .query('v3Matters')
        .withIndex('by_matterKey', (q) => q.eq('matterKey', args.matterKey!))
        .unique()
      if (matter === null) {
        return { matters: [], events: [] }
      }
      rawMatters = [matter]
      rawEvents = await ctx.db
        .query('v3MatterEvents')
        .withIndex('by_matterId_and_publishedAt', (q) =>
          q.eq('matterId', matter._id),
        )
        .order('desc')
        .take(25)
    } else if (args.bodySlug !== undefined && args.state !== undefined) {
      rawMatters = await ctx.db
        .query('v3Matters')
        .withIndex('by_bodySlug_and_state', (q) =>
          q.eq('bodySlug', args.bodySlug!).eq('state', args.state!),
        )
        .take(limit)
    } else if (args.bodySlug !== undefined) {
      rawMatters = await ctx.db
        .query('v3Matters')
        .withIndex('by_bodySlug_and_state', (q) =>
          q.eq('bodySlug', args.bodySlug!),
        )
        .take(limit)
    } else if (args.state !== undefined) {
      rawMatters = await ctx.db
        .query('v3Matters')
        .withIndex('by_state_and_priorityScore', (q) =>
          q.eq('state', args.state!),
        )
        .order('desc')
        .take(limit)
    } else {
      rawMatters = await ctx.db.query('v3Matters').order('desc').take(limit)
    }

    // Join v3Bodies contract fields onto each returned matter
    const uniqueBodySlugs = [...new Set(rawMatters.map((m) => m.bodySlug))]
    const bodyContractBySlug = new Map<
      string,
      {
        bodyName?: string
        outcomeSources: Doc<'v3Bodies'>['outcomeSources']
        videoSources: string[]
        expectedMinutesLagDays: number
        graceDays: number
        allowedHosts: string[]
        allowedVideoHosts: string[]
      }
    >()

    await Promise.all(
      uniqueBodySlugs.map(async (slug) => {
        const [body, source] = await Promise.all([
          ctx.db
            .query('v3Bodies')
            .withIndex('by_slug', (q) => q.eq('slug', slug))
            .unique(),
          ctx.db
            .query('sources')
            .withIndex('by_slug', (q) => q.eq('slug', slug))
            .unique(),
        ])
        const allowedHosts = resolveBodyAllowedHosts(
          body,
          source,
          sourceConfig(slug),
        )
        const allowedVideoHosts = resolveBodyAllowedVideoHosts(body)
        const outcomeSources = body?.outcomeSources ?? []
        const videoSources = [
          ...new Set(
            outcomeSources
              .filter((s) => s.kind === 'video')
              .map((s) => s.url.trim())
              .filter((url) => url.length > 0),
          ),
        ]
        bodyContractBySlug.set(slug, {
          ...(body?.name === undefined ? {} : { bodyName: body.name }),
          outcomeSources,
          videoSources,
          expectedMinutesLagDays: body?.expectedMinutesLagDays ?? 21,
          graceDays: body?.graceDays ?? 14,
          allowedHosts,
          allowedVideoHosts,
        })
      }),
    )

    const matters = rawMatters.map((matter) => {
      const contract = bodyContractBySlug.get(matter.bodySlug) ?? {
        outcomeSources: [],
        videoSources: [],
        expectedMinutesLagDays: 21,
        graceDays: 14,
        allowedHosts: [],
        allowedVideoHosts: [],
      }
      return {
        ...projectMatter(matter),
        ...(contract.bodyName === undefined
          ? {}
          : { bodyName: contract.bodyName }),
        outcomeSources: contract.outcomeSources,
        videoSources: contract.videoSources,
        expectedMinutesLagDays: contract.expectedMinutesLagDays,
        graceDays: contract.graceDays,
        allowedHosts: contract.allowedHosts,
        allowedVideoHosts: contract.allowedVideoHosts,
      }
    })

    return {
      matters,
      events: rawEvents.map(projectEvent),
    }
  },
})

export const getSourceDocumentForNewsroom = internalQuery({
  args: {
    sourceDocumentId: v.string(),
  },
  returns: v.union(
    v.object({
      sourceDocumentId: v3AnyDocumentId,
      url: v.string(),
      title: v.string(),
      contentHash: v.string(),
      extractedText: v.string(),
      reparsedText: v.optional(v.string()),
      publishedDate: v.optional(v.string()),
      fetchedAt: v.number(),
      bodySlug: v.optional(v.string()),
      jurisdictionSlug: v.optional(jurisdictionSlug),
      docKind: v.optional(v3DocKind),
      provenance: v.optional(v3DocProvenance),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const docId = ctx.db.normalizeId('sourceDocuments', args.sourceDocumentId)
    if (docId !== null) {
      const [doc, meta] = await Promise.all([
        ctx.db.get('sourceDocuments', docId),
        ctx.db
          .query('v3DocumentMeta')
          .withIndex('by_sourceDocumentId', (q) =>
            q.eq('sourceDocumentId', docId),
          )
          .unique(),
      ])
      if (doc === null) return null
      return {
        sourceDocumentId: doc._id as V3AnyDocumentId,
        url: doc.url,
        title: doc.title,
        contentHash: doc.contentHash,
        extractedText: meta?.provenance === 'server_verified' && doc.reparsedText === undefined
          ? locatedRecordText(doc.extractedText) : doc.extractedText,
        ...(doc.reparsedText === undefined
          ? {}
          : { reparsedText: meta?.provenance === 'server_verified' ? locatedRecordText(doc.reparsedText) : doc.reparsedText }),
        ...(doc.publishedDate === undefined
          ? {}
          : { publishedDate: doc.publishedDate }),
        fetchedAt: doc.fetchedAt,
        ...(meta === null
          ? {}
          : {
              bodySlug: meta.bodySlug,
              jurisdictionSlug: meta.jurisdictionSlug,
              docKind: meta.docKind,
              provenance: meta.provenance,
            }),
      }
    }

    const workerDocId = ctx.db.normalizeId(
      'v3WorkerDocuments',
      args.sourceDocumentId,
    )
    if (workerDocId === null) return null
    const [wdoc, meta] = await Promise.all([
      ctx.db.get('v3WorkerDocuments', workerDocId),
      ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_workerDocumentId', (q) =>
          q.eq('workerDocumentId', workerDocId),
        )
        .unique(),
    ])
    if (wdoc === null) return null
    return {
      sourceDocumentId: wdoc._id as V3AnyDocumentId,
      url: wdoc.url,
      title: wdoc.title,
      contentHash: wdoc.contentHash,
      extractedText: wdoc.extractedText,
      ...(wdoc.publishedDate === undefined
        ? {}
        : { publishedDate: wdoc.publishedDate }),
      fetchedAt: wdoc.archivedAt,
      bodySlug: meta?.bodySlug ?? wdoc.bodySlug,
      jurisdictionSlug: meta?.jurisdictionSlug ?? wdoc.jurisdictionSlug,
      docKind: meta?.docKind ?? wdoc.docKind,
      provenance: 'worker_supplied' as const,
    }
  },
})

export const getDevSoakStats = internalQuery({
  args: {
    now: v.optional(v.number()),
  },
  returns: v.object({
    generatedAt: v.number(),
    cutoverConfig: cutoverConfigResult,
    queueCounts: v.object({
      queued: v.number(),
      delayed: v.number(),
      leased: v.number(),
      completed: v.number(),
      failed: v.number(),
      dead: v.number(),
    }),
    matterCountsByState: v.object({
      upcoming: v.number(),
      outcome_verified: v.number(),
      deferred: v.number(),
      withdrawn: v.number(),
      in_committee: v.number(),
      awaiting_record: v.number(),
      record_missing: v.number(),
    }),
    bodyCoverage: v.object({
      totalBodies: v.number(),
      activeBodies: v.number(),
      checkedBodies: v.number(),
      succeededBodies: v.number(),
      coveredParishesCount: v.number(),
      unconfiguredParishesCount: v.number(),
      coveredJurisdictions: v.array(v.string()),
      failingBodies: v.array(
        v.object({
          slug: v.string(),
          jurisdictionSlug: v.string(),
          lastError: v.string(),
        }),
      ),
    }),
    documentStats: v.object({
      v3DocumentMetaTotal: v.number(),
      serverVerifiedDocs: v.number(),
      workerSuppliedDocs: v.number(),
    }),
    gateLogSummary: v.object({
      recentTotal: v.number(),
      accepted: v.number(),
      rejected: v.number(),
      recentRejections: v.array(
        v.object({
          matterKey: v.string(),
          reasons: v.array(v.string()),
          writerModel: v.string(),
          reviewerModel: v.optional(v.string()),
          createdAt: v.number(),
        }),
      ),
    }),
    sampleMatters: v.array(
      v.object({
        slug: v.string(),
        bodySlug: v.string(),
        jurisdictionSlug: v.string(),
        state: v3MatterState,
        title: v.string(),
        latestEventDay: v.string(),
        scheduledDay: v.optional(v.string()),
        sourceBasis: v3SourceBasis,
      }),
    ),
    publicRecordsDraftsCount: v.number(),
    aiAllowances: v.array(
      v.object({
        scope: v.string(),
        allowanceUsd: v.number(),
        chargedUsd: v.number(),
        enabled: v.boolean(),
        expiresAt: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const queueEntries = await Promise.all(
      V3_QUEUE_STATUSES.map(async (status) => {
        const rows = await ctx.db
          .query('v3WorkQueue')
          .withIndex('by_status_and_priority', (q) => q.eq('status', status))
          .take(500)
        return [status, rows.length] as const
      }),
    )
    const queueMap = new Map(queueEntries)

    const stateEntries = await Promise.all(
      V3_MATTER_STATES.map(async (state) => {
        const rows = await ctx.db
          .query('v3Matters')
          .withIndex('by_state_and_priorityScore', (q) => q.eq('state', state))
          .take(500)
        return [state, rows.length] as const
      }),
    )
    const stateMap = new Map(stateEntries)

    const [
      cutoverRow,
      bodies,
      docMetaRows,
      recentGateLogs,
      recentMatters,
      prrDrafts,
      allowances,
    ] = await Promise.all([
      ctx.db
        .query('v3CutoverConfig')
        .withIndex('by_key', (q) => q.eq('key', 'default'))
        .unique(),
      ctx.db.query('v3Bodies').take(200),
      ctx.db.query('v3DocumentMeta').take(500),
      ctx.db.query('v3GateLogs').withIndex('by_createdAt').order('desc').take(100),
      ctx.db.query('v3Matters').order('desc').take(15),
      ctx.db.query('v3PublicRecordsDrafts').take(200),
      ctx.db.query('aiSpendingAllowances').take(20),
    ])

    const coveredJurisdictions = [
      ...new Set(bodies.map((b) => b.jurisdictionSlug)),
    ].sort()
    const coveredParishesCount = coveredJurisdictions.filter(
      (j) => j !== 'louisiana',
    ).length

    const serverVerifiedDocs = docMetaRows.filter(
      (d) => d.provenance === 'server_verified',
    ).length
    const workerSuppliedDocs = docMetaRows.filter(
      (d) => d.provenance === 'worker_supplied',
    ).length

    const accepted = recentGateLogs.filter((l) => l.outcome === 'accepted').length
    const rejectedLogs = recentGateLogs.filter((l) => l.outcome === 'rejected')

    const latestUpdatedAt = Math.max(
      0,
      cutoverRow?.updatedAt ?? 0,
      ...recentMatters.map((m) => m.updatedAt),
      ...recentGateLogs.map((l) => l.createdAt),
      ...bodies.map((b) => b.lastCheckedAt ?? 0),
    )

    return {
      generatedAt: args.now ?? latestUpdatedAt,
      cutoverConfig:
        cutoverRow === null
          ? {
              readerMode: 'v2' as const,
              alertsMode: 'paused' as const,
              updatedAt: 0,
            }
          : {
              readerMode: cutoverRow.readerMode,
              alertsMode: cutoverRow.alertsMode,
              ...(cutoverRow.alertsEnabledAt === undefined
                ? {}
                : { alertsEnabledAt: cutoverRow.alertsEnabledAt }),
              updatedAt: cutoverRow.updatedAt,
            },
      queueCounts: {
        queued: queueMap.get('queued') ?? 0,
        delayed: queueMap.get('delayed') ?? 0,
        leased: queueMap.get('leased') ?? 0,
        completed: queueMap.get('completed') ?? 0,
        failed: queueMap.get('failed') ?? 0,
        dead: queueMap.get('dead') ?? 0,
      },
      matterCountsByState: {
        upcoming: stateMap.get('upcoming') ?? 0,
        outcome_verified: stateMap.get('outcome_verified') ?? 0,
        deferred: stateMap.get('deferred') ?? 0,
        withdrawn: stateMap.get('withdrawn') ?? 0,
        in_committee: stateMap.get('in_committee') ?? 0,
        awaiting_record: stateMap.get('awaiting_record') ?? 0,
        record_missing: stateMap.get('record_missing') ?? 0,
      },
      bodyCoverage: {
        totalBodies: bodies.length,
        activeBodies: bodies.filter((b) => b.status === 'active').length,
        checkedBodies: bodies.filter((b) => b.lastCheckedAt !== undefined).length,
        succeededBodies: bodies.filter((b) => b.lastSuccessAt !== undefined).length,
        coveredParishesCount,
        unconfiguredParishesCount: Math.max(0, 64 - coveredParishesCount),
        coveredJurisdictions,
        failingBodies: bodies
          .filter((b): b is Doc<'v3Bodies'> & { lastError: string } =>
            typeof b.lastError === 'string' && b.lastError.length > 0,
          )
          .map((b) => ({
            slug: b.slug,
            jurisdictionSlug: b.jurisdictionSlug,
            lastError: b.lastError,
          })),
      },
      documentStats: {
        v3DocumentMetaTotal: docMetaRows.length,
        serverVerifiedDocs,
        workerSuppliedDocs,
      },
      gateLogSummary: {
        recentTotal: recentGateLogs.length,
        accepted,
        rejected: rejectedLogs.length,
        recentRejections: rejectedLogs.slice(0, 10).map((l) => ({
          matterKey: l.matterKey,
          reasons: l.reasons,
          writerModel: l.writerModel,
          ...(l.reviewerModel === undefined
            ? {}
            : { reviewerModel: l.reviewerModel }),
          createdAt: l.createdAt,
        })),
      },
      sampleMatters: recentMatters.map((m) => ({
        slug: m.slug,
        bodySlug: m.bodySlug,
        jurisdictionSlug: m.jurisdictionSlug,
        state: m.state,
        title: m.title,
        latestEventDay: m.latestEventDay,
        ...(m.scheduledDay === undefined ? {} : { scheduledDay: m.scheduledDay }),
        sourceBasis: m.sourceBasis,
      })),
      publicRecordsDraftsCount: prrDrafts.length,
      aiAllowances: allowances.map((a) => ({
        scope: a.scope,
        allowanceUsd: Number((a.allowanceMicros / 1_000_000).toFixed(4)),
        chargedUsd: Number((a.chargedMicros / 1_000_000).toFixed(4)),
        enabled: a.enabled,
        expiresAt: a.expiresAt,
      })),
    }
  },
})
