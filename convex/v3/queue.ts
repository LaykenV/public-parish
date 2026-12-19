import { v } from 'convex/values'
import { locatedRecordText } from './recordText'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { jurisdictionSlug } from '../validators'
import { computeEvidenceHash, computePayloadHash } from './hash'
import { chicagoTodayFromMs, isValidIsoDay } from './time'
import type {
  V3AnyDocumentId,
  V3CandidatePayload,
  V3JobType,
} from './validators'
import {
  v3AnchorType,
  v3AnyDocumentId,
  v3CandidatePayload,
  v3DocKind,
  v3DocProvenance,
  v3JobType,
  v3MatterState,
  v3PendingReviewStatus,
  v3QueueStatus,
  v3ReviewVerdict,
} from './validators'

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_PRIORITY = 50
const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_LEASE_MS = 5 * 60 * 1000
const MIN_LEASE_MS = 1_000
const MAX_LEASE_MS = 60 * 60 * 1000
const DEFAULT_BASE_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function computeEffectivePriority(params: {
  basePriority?: number
  jobType: V3JobType
  meetingDay?: string
  today: string
}): number {
  let priority = params.basePriority ?? DEFAULT_PRIORITY
  if (
    params.meetingDay !== undefined &&
    isValidIsoDay(params.meetingDay) &&
    isValidIsoDay(params.today)
  ) {
    const meetingMs = Date.parse(`${params.meetingDay}T00:00:00Z`)
    const todayMs = Date.parse(`${params.today}T00:00:00Z`)
    const diffDays = Math.round((meetingMs - todayMs) / DAY_MS)
    if (diffDays >= 0 && diffDays <= 7) {
      priority = Math.max(priority + 25, 85)
    } else if (params.jobType === 'hunt_outcome' && diffDays < 0) {
      priority = Math.max(priority + 20, 80)
    }
  }
  return clamp(Math.round(priority), 1, 100)
}

export type EnqueueSignalArgs = {
  dedupeKey: string
  jobType: V3JobType
  bodySlug: string
  meetingDay?: string
  matterKey?: string
  sourceDocumentId?: V3AnyDocumentId
  priority?: number
  maxAttempts?: number
  availableAt?: number
  harnessVersion: string
  payloadJson: string
  today?: string
  now?: number
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed JSON when merging queue payloads.
  }
  return {}
}

function stringListFromUnknown(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function mergeHuntOutcomePayloads(
  existingJson: string,
  incomingJson: string,
  existingMatterKey: string | undefined,
  incomingMatterKey: string | undefined,
): string {
  const existingObj = parseJsonObjectSafe(existingJson)
  const incomingObj = parseJsonObjectSafe(incomingJson)

  const existingMatterKeys = [
    ...stringListFromUnknown(existingObj.matterKeys),
    ...(typeof existingObj.matterKey === 'string' ? [existingObj.matterKey] : []),
    ...(existingMatterKey !== undefined ? [existingMatterKey] : []),
  ]
  const incomingMatterKeys = [
    ...stringListFromUnknown(incomingObj.matterKeys),
    ...(typeof incomingObj.matterKey === 'string' ? [incomingObj.matterKey] : []),
    ...(incomingMatterKey !== undefined ? [incomingMatterKey] : []),
  ]
  const mergedMatterKeys = [...new Set([...existingMatterKeys, ...incomingMatterKeys])]

  const mergedPastGraceMatterKeys = [
    ...new Set([
      ...stringListFromUnknown(existingObj.pastGraceMatterKeys),
      ...stringListFromUnknown(incomingObj.pastGraceMatterKeys),
    ]),
  ]
  const mergedTriggers = [
    ...new Set([
      ...stringListFromUnknown(existingObj.triggers),
      ...stringListFromUnknown(incomingObj.triggers),
    ]),
  ]
  const hasPastGrace =
    'pastGrace' in existingObj || 'pastGrace' in incomingObj

  const merged: Record<string, unknown> = {
    ...existingObj,
    ...incomingObj,
    ...(mergedMatterKeys.length > 0
      ? {
          matterKey:
            typeof existingObj.matterKey === 'string'
              ? existingObj.matterKey
              : mergedMatterKeys[0],
          matterKeys: mergedMatterKeys,
        }
      : {}),
    ...(mergedPastGraceMatterKeys.length > 0 ||
    'pastGraceMatterKeys' in existingObj ||
    'pastGraceMatterKeys' in incomingObj
      ? { pastGraceMatterKeys: mergedPastGraceMatterKeys }
      : {}),
    ...(mergedTriggers.length > 0 ? { triggers: mergedTriggers } : {}),
    ...(hasPastGrace
      ? {
          pastGrace:
            Boolean(existingObj.pastGrace) || Boolean(incomingObj.pastGrace),
        }
      : {}),
  }

  return JSON.stringify(merged)
}

export async function enqueueSignalInDb(
  ctx: MutationCtx,
  args: EnqueueSignalArgs,
): Promise<{
  jobId: Id<'v3WorkQueue'>
  enqueued: boolean
  deduped: boolean
  effectivePriority: number
}> {
  const now = args.now ?? Date.now()
  const today = args.today ?? chicagoTodayFromMs(now)
  const effectivePriority = computeEffectivePriority({
    basePriority: args.priority,
    jobType: args.jobType,
    meetingDay: args.meetingDay,
    today,
  })

  const existing = await ctx.db
    .query('v3WorkQueue')
    .withIndex('by_dedupeKey', (q) => q.eq('dedupeKey', args.dedupeKey))
    .unique()

  if (existing !== null) {
    if (existing.status === 'queued' || existing.status === 'delayed') {
      const patch: Partial<Doc<'v3WorkQueue'>> = {}
      if (effectivePriority > existing.priority) {
        patch.priority = effectivePriority
      }
      if (
        args.jobType === 'hunt_outcome' &&
        existing.jobType === 'hunt_outcome'
      ) {
        const mergedPayloadJson = mergeHuntOutcomePayloads(
          existing.payloadJson,
          args.payloadJson,
          existing.matterKey,
          args.matterKey,
        )
        if (mergedPayloadJson !== existing.payloadJson) {
          patch.payloadJson = mergedPayloadJson
        }
      }
      if (Object.keys(patch).length > 0) {
        await ctx.db.patch('v3WorkQueue', existing._id, {
          ...patch,
          updatedAt: now,
        })
      }
    }
    return {
      jobId: existing._id,
      enqueued: false,
      deduped: true,
      effectivePriority: Math.max(existing.priority, effectivePriority),
    }
  }

  const maxAttempts = clamp(
    Math.round(args.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
    1,
    20,
  )
  const availableAt = args.availableAt ?? now
  const initialStatus = availableAt > now ? ('delayed' as const) : ('queued' as const)

  const jobId = await ctx.db.insert('v3WorkQueue', {
    dedupeKey: args.dedupeKey,
    jobType: args.jobType,
    bodySlug: args.bodySlug,
    ...(args.meetingDay === undefined ? {} : { meetingDay: args.meetingDay }),
    ...(args.matterKey === undefined ? {} : { matterKey: args.matterKey }),
    ...(args.sourceDocumentId === undefined
      ? {}
      : { sourceDocumentId: args.sourceDocumentId }),
    priority: effectivePriority,
    status: initialStatus,
    attempts: 0,
    maxAttempts,
    availableAt,
    harnessVersion: args.harnessVersion,
    payloadJson: args.payloadJson,
    createdAt: now,
    updatedAt: now,
  })

  return {
    jobId,
    enqueued: true,
    deduped: false,
    effectivePriority,
  }
}

export const enqueueSignal = internalMutation({
  args: {
    dedupeKey: v.string(),
    jobType: v3JobType,
    bodySlug: v.string(),
    meetingDay: v.optional(v.string()),
    matterKey: v.optional(v.string()),
    sourceDocumentId: v.optional(v3AnyDocumentId),
    priority: v.optional(v.number()),
    maxAttempts: v.optional(v.number()),
    availableAt: v.optional(v.number()),
    harnessVersion: v.string(),
    payloadJson: v.string(),
    today: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  returns: v.object({
    jobId: v.id('v3WorkQueue'),
    enqueued: v.boolean(),
    deduped: v.boolean(),
    effectivePriority: v.number(),
  }),
  handler: async (ctx, args) => {
    return await enqueueSignalInDb(ctx, args)
  },
})

const claimedJobValidator = v.object({
  jobId: v.id('v3WorkQueue'),
  dedupeKey: v.string(),
  jobType: v3JobType,
  bodySlug: v.string(),
  meetingDay: v.optional(v.string()),
  matterKey: v.optional(v.string()),
  sourceDocumentId: v.optional(v3AnyDocumentId),
  priority: v.number(),
  attempts: v.number(),
  maxAttempts: v.number(),
  harnessVersion: v.string(),
  payloadJson: v.string(),
  leaseOwner: v.string(),
  leaseToken: v.string(),
  leaseExpiresAt: v.number(),
})

export const claimLease = internalMutation({
  args: {
    leaseOwner: v.string(),
    limit: v.optional(v.number()),
    leaseMs: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.array(claimedJobValidator),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const limit = clamp(Math.round(args.limit ?? 5), 1, 10)
    const leaseMs = clamp(
      Math.round(args.leaseMs ?? DEFAULT_LEASE_MS),
      MIN_LEASE_MS,
      MAX_LEASE_MS,
    )

    const candidates = await ctx.db
      .query('v3WorkQueue')
      .withIndex('by_status_and_priority', (q) => q.eq('status', 'queued'))
      .order('desc')
      .take(50)

    const claimed = []
    for (const job of candidates) {
      if (claimed.length >= limit) break
      if (job.availableAt > now) continue

      const leaseToken = crypto.randomUUID()
      const leaseExpiresAt = now + leaseMs

      await ctx.db.patch('v3WorkQueue', job._id, {
        status: 'leased',
        leaseOwner: args.leaseOwner,
        leaseToken,
        leaseExpiresAt,
        updatedAt: now,
      })

      claimed.push({
        jobId: job._id,
        dedupeKey: job.dedupeKey,
        jobType: job.jobType,
        bodySlug: job.bodySlug,
        ...(job.meetingDay === undefined ? {} : { meetingDay: job.meetingDay }),
        ...(job.matterKey === undefined ? {} : { matterKey: job.matterKey }),
        ...(job.sourceDocumentId === undefined
          ? {}
          : { sourceDocumentId: job.sourceDocumentId }),
        priority: job.priority,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        harnessVersion: job.harnessVersion,
        payloadJson: job.payloadJson,
        leaseOwner: args.leaseOwner,
        leaseToken,
        leaseExpiresAt,
      })
    }

    return claimed
  },
})

export const heartbeatLease = internalMutation({
  args: {
    jobId: v.id('v3WorkQueue'),
    leaseToken: v.string(),
    leaseMs: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.object({
    ok: v.boolean(),
    leaseExpiresAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const leaseMs = clamp(
      Math.round(args.leaseMs ?? DEFAULT_LEASE_MS),
      MIN_LEASE_MS,
      MAX_LEASE_MS,
    )

    const job = await ctx.db.get('v3WorkQueue', args.jobId)
    if (job === null) {
      return { ok: false, reason: 'job_not_found' }
    }
    if (job.status !== 'leased' || job.leaseToken !== args.leaseToken) {
      return { ok: false, reason: 'invalid_lease_token' }
    }
    if ((job.leaseExpiresAt ?? 0) < now) {
      return { ok: false, reason: 'lease_expired' }
    }

    const leaseExpiresAt = now + leaseMs
    await ctx.db.patch('v3WorkQueue', job._id, {
      leaseExpiresAt,
      updatedAt: now,
    })

    return { ok: true, leaseExpiresAt }
  },
})

export const completeJob = internalMutation({
  args: {
    jobId: v.id('v3WorkQueue'),
    leaseToken: v.string(),
    now: v.optional(v.number()),
  },
  returns: v.object({
    ok: v.boolean(),
    reason: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const job = await ctx.db.get('v3WorkQueue', args.jobId)
    if (job === null) {
      return { ok: false, reason: 'job_not_found' }
    }
    if (job.status !== 'leased' || job.leaseToken !== args.leaseToken) {
      return { ok: false, reason: 'invalid_lease_token' }
    }
    if ((job.leaseExpiresAt ?? 0) < now) {
      return { ok: false, reason: 'lease_expired' }
    }

    await ctx.db.patch('v3WorkQueue', job._id, {
      status: 'completed',
      leaseOwner: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      updatedAt: now,
    })
    return { ok: true }
  },
})

export const failJob = internalMutation({
  args: {
    jobId: v.id('v3WorkQueue'),
    leaseToken: v.string(),
    error: v.string(),
    baseBackoffMs: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.object({
    ok: v.boolean(),
    status: v.optional(v3QueueStatus),
    attempts: v.optional(v.number()),
    availableAt: v.optional(v.number()),
    reason: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const job = await ctx.db.get('v3WorkQueue', args.jobId)
    if (job === null) {
      return { ok: false, reason: 'job_not_found' }
    }
    if (job.status !== 'leased' || job.leaseToken !== args.leaseToken) {
      return { ok: false, reason: 'invalid_lease_token' }
    }
    if ((job.leaseExpiresAt ?? 0) < now) {
      return { ok: false, reason: 'lease_expired' }
    }

    const nextAttempts = job.attempts + 1
    if (nextAttempts >= job.maxAttempts) {
      await ctx.db.patch('v3WorkQueue', job._id, {
        status: 'dead',
        attempts: nextAttempts,
        leaseOwner: undefined,
        leaseToken: undefined,
        leaseExpiresAt: undefined,
        lastError: args.error,
        updatedAt: now,
      })
      return {
        ok: true,
        status: 'dead' as const,
        attempts: nextAttempts,
      }
    }

    const baseBackoff = Math.max(
      1_000,
      Math.round(args.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS),
    )
    const backoffMs = Math.min(
      MAX_BACKOFF_MS,
      baseBackoff * 2 ** (nextAttempts - 1),
    )
    const availableAt = now + backoffMs
    const nextStatus = availableAt > now ? ('delayed' as const) : ('queued' as const)

    await ctx.db.patch('v3WorkQueue', job._id, {
      status: nextStatus,
      attempts: nextAttempts,
      availableAt,
      leaseOwner: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      lastError: args.error,
      updatedAt: now,
    })

    return {
      ok: true,
      status: nextStatus,
      attempts: nextAttempts,
      availableAt,
    }
  },
})

export const promoteDelayedJobs = internalMutation({
  args: {
    now: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    promoted: v.number(),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const limit = clamp(Math.round(args.limit ?? 50), 1, 100)

    const ready = await ctx.db
      .query('v3WorkQueue')
      .withIndex('by_status_and_availableAt', (q) =>
        q.eq('status', 'delayed').lte('availableAt', now),
      )
      .take(limit)

    let promoted = 0
    for (const job of ready) {
      await ctx.db.patch('v3WorkQueue', job._id, {
        status: 'queued',
        updatedAt: now,
      })
      promoted += 1
    }

    return { promoted }
  },
})

export const reclaimExpiredLeases = internalMutation({
  args: {
    now: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    reclaimed: v.number(),
    dead: v.number(),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const limit = clamp(Math.round(args.limit ?? 50), 1, 100)

    const expired = await ctx.db
      .query('v3WorkQueue')
      .withIndex('by_status_and_leaseExpiresAt', (q) =>
        q.eq('status', 'leased').lt('leaseExpiresAt', now),
      )
      .take(limit)

    let reclaimed = 0
    let dead = 0

    for (const job of expired) {
      const nextAttempts = job.attempts + 1
      if (nextAttempts >= job.maxAttempts) {
        await ctx.db.patch('v3WorkQueue', job._id, {
          status: 'dead',
          attempts: nextAttempts,
          leaseOwner: undefined,
          leaseToken: undefined,
          leaseExpiresAt: undefined,
          lastError: 'lease_expired',
          updatedAt: now,
        })
        dead += 1
      } else {
        await ctx.db.patch('v3WorkQueue', job._id, {
          status: 'queued',
          attempts: nextAttempts,
          availableAt: now,
          leaseOwner: undefined,
          leaseToken: undefined,
          leaseExpiresAt: undefined,
          lastError: 'lease_expired',
          updatedAt: now,
        })
        reclaimed += 1
      }
    }

    return { reclaimed, dead }
  },
})

export const getQueueJob = internalQuery({
  args: { jobId: v.id('v3WorkQueue') },
  returns: v.union(
    v.object({
      _id: v.id('v3WorkQueue'),
      dedupeKey: v.string(),
      jobType: v3JobType,
      bodySlug: v.string(),
      priority: v.number(),
      status: v3QueueStatus,
      attempts: v.number(),
      maxAttempts: v.number(),
      availableAt: v.number(),
      leaseOwner: v.optional(v.string()),
      leaseExpiresAt: v.optional(v.number()),
      lastError: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get('v3WorkQueue', args.jobId)
    if (job === null) return null
    return {
      _id: job._id,
      dedupeKey: job.dedupeKey,
      jobType: job.jobType,
      bodySlug: job.bodySlug,
      priority: job.priority,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      availableAt: job.availableAt,
      ...(job.leaseOwner === undefined ? {} : { leaseOwner: job.leaseOwner }),
      ...(job.leaseExpiresAt === undefined
        ? {}
        : { leaseExpiresAt: job.leaseExpiresAt }),
      ...(job.lastError === undefined ? {} : { lastError: job.lastError }),
    }
  },
})

// Independent Reviewer Staging Queue (strict token boundary between writer & reviewer)

const reviewEvidenceDocValidator = v.object({
  sourceDocumentId: v3AnyDocumentId,
  url: v.string(),
  title: v.string(),
  contentHash: v.string(),
  extractedText: v.string(),
  reparsedText: v.optional(v.string()),
  publishedDate: v.optional(v.string()),
  bodySlug: v.optional(v.string()),
  jurisdictionSlug: v.optional(jurisdictionSlug),
  docKind: v.optional(v3DocKind),
  provenance: v.optional(v3DocProvenance),
})

const claimedPendingReviewValidator = v.object({
  reviewId: v.id('v3PendingReviews'),
  payloadHash: v.string(),
  evidenceHash: v.string(),
  bodySlug: v.string(),
  jobId: v.optional(v.id('v3WorkQueue')),
  candidateJson: v.string(),
  claimedBy: v.string(),
  claimExpiresAt: v.number(),
  evidenceDocs: v.array(reviewEvidenceDocValidator),
  existingMatter: v.union(
    v.object({
      matterKey: v.string(),
      slug: v.string(),
      bodySlug: v.string(),
      state: v3MatterState,
      anchorType: v3AnchorType,
      anchorValue: v.optional(v.string()),
      title: v.string(),
    }),
    v.null(),
  ),
})

export const stagePendingReview = internalMutation({
  args: {
    candidate: v3CandidatePayload,
    payloadHash: v.optional(v.string()),
    evidenceHash: v.optional(v.string()),
    jobId: v.optional(v.id('v3WorkQueue')),
    now: v.optional(v.number()),
  },
  returns: v.object({
    reviewId: v.id('v3PendingReviews'),
    payloadHash: v.string(),
    evidenceHash: v.string(),
    status: v3PendingReviewStatus,
    staged: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const payloadHash = await computePayloadHash(args.candidate)
    const evidenceHash = await computeEvidenceHash(
      args.candidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )

    if (
      (args.payloadHash !== undefined && args.payloadHash !== payloadHash) ||
      (args.evidenceHash !== undefined && args.evidenceHash !== evidenceHash)
    ) {
      throw new Error(
        'Hash mismatch between candidate payload and supplied payloadHash/evidenceHash.',
      )
    }

    const existing = await ctx.db
      .query('v3PendingReviews')
      .withIndex('by_payloadHash_and_evidenceHash', (q) =>
        q.eq('payloadHash', payloadHash).eq('evidenceHash', evidenceHash),
      )
      .first()

    if (existing !== null) {
      return {
        reviewId: existing._id,
        payloadHash,
        evidenceHash,
        status: existing.status,
        staged: false,
      }
    }

    const reviewId = await ctx.db.insert('v3PendingReviews', {
      payloadHash,
      evidenceHash,
      candidateJson: JSON.stringify(args.candidate),
      ...(args.jobId === undefined ? {} : { jobId: args.jobId }),
      bodySlug: args.candidate.bodySlug,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    })

    return {
      reviewId,
      payloadHash,
      evidenceHash,
      status: 'pending' as const,
      staged: true,
    }
  },
})

export const claimPendingReviews = internalMutation({
  args: {
    claimedBy: v.string(),
    limit: v.optional(v.number()),
    leaseMs: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  returns: v.array(claimedPendingReviewValidator),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const limit = clamp(Math.round(args.limit ?? 5), 1, 10)
    const leaseMs = clamp(
      Math.round(args.leaseMs ?? DEFAULT_LEASE_MS),
      MIN_LEASE_MS,
      MAX_LEASE_MS,
    )

    const pendingRows = await ctx.db
      .query('v3PendingReviews')
      .withIndex('by_status_and_createdAt', (q) => q.eq('status', 'pending'))
      .order('asc')
      .take(limit)

    const claimTargets: Doc<'v3PendingReviews'>[] = [...pendingRows]

    if (claimTargets.length < limit) {
      const claimedRows = await ctx.db
        .query('v3PendingReviews')
        .withIndex('by_status_and_createdAt', (q) => q.eq('status', 'claimed'))
        .order('asc')
        .take(25)
      for (const row of claimedRows) {
        if (claimTargets.length >= limit) break
        if ((row.claimExpiresAt ?? 0) < now) {
          claimTargets.push(row)
        }
      }
    }

    const results = []
    for (const row of claimTargets) {
      const claimExpiresAt = now + leaseMs
      await ctx.db.patch('v3PendingReviews', row._id, {
        status: 'claimed',
        claimedBy: args.claimedBy,
        claimExpiresAt,
        updatedAt: now,
      })

      let parsedCandidate: V3CandidatePayload | null = null
      try {
        parsedCandidate = JSON.parse(row.candidateJson) as V3CandidatePayload
      } catch {
        parsedCandidate = null
      }

      const uniqueDocIds = [
        ...new Set(
          (parsedCandidate?.citations ?? []).map((c) => c.sourceDocumentId),
        ),
      ]

      const evidenceDocs = []
      for (const rawId of uniqueDocIds) {
        const sourceId = ctx.db.normalizeId('sourceDocuments', rawId)
        if (sourceId !== null) {
          const [doc, meta] = await Promise.all([
            ctx.db.get('sourceDocuments', sourceId),
            ctx.db
              .query('v3DocumentMeta')
              .withIndex('by_sourceDocumentId', (q) =>
                q.eq('sourceDocumentId', sourceId),
              )
              .unique(),
          ])
          if (doc !== null) {
            evidenceDocs.push({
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
              ...(meta === null
                ? {}
                : {
                    bodySlug: meta.bodySlug,
                    jurisdictionSlug: meta.jurisdictionSlug,
                    docKind: meta.docKind,
                    provenance: meta.provenance,
                  }),
            })
          }
          continue
        }

        const workerId = ctx.db.normalizeId('v3WorkerDocuments', rawId)
        if (workerId !== null) {
          const [wdoc, meta] = await Promise.all([
            ctx.db.get('v3WorkerDocuments', workerId),
            ctx.db
              .query('v3DocumentMeta')
              .withIndex('by_workerDocumentId', (q) =>
                q.eq('workerDocumentId', workerId),
              )
              .unique(),
          ])
          if (wdoc !== null) {
            evidenceDocs.push({
              sourceDocumentId: wdoc._id as V3AnyDocumentId,
              url: wdoc.url,
              title: wdoc.title,
              contentHash: wdoc.contentHash,
              extractedText: wdoc.extractedText,
              ...(wdoc.publishedDate === undefined
                ? {}
                : { publishedDate: wdoc.publishedDate }),
              bodySlug: meta?.bodySlug ?? wdoc.bodySlug,
              jurisdictionSlug: meta?.jurisdictionSlug ?? wdoc.jurisdictionSlug,
              docKind: meta?.docKind ?? wdoc.docKind,
              provenance: 'worker_supplied' as const,
            })
          }
        }
      }

      const candidateMatterKey = parsedCandidate?.matterKey
      const existingMatterDoc =
        candidateMatterKey !== undefined
          ? await ctx.db
              .query('v3Matters')
              .withIndex('by_matterKey', (q) =>
                q.eq('matterKey', candidateMatterKey),
              )
              .unique()
          : null

      results.push({
        reviewId: row._id,
        payloadHash: row.payloadHash,
        evidenceHash: row.evidenceHash,
        bodySlug: row.bodySlug,
        ...(row.jobId === undefined ? {} : { jobId: row.jobId }),
        candidateJson: row.candidateJson,
        claimedBy: args.claimedBy,
        claimExpiresAt,
        evidenceDocs,
        existingMatter:
          existingMatterDoc === null
            ? null
            : {
                matterKey: existingMatterDoc.matterKey,
                slug: existingMatterDoc.slug,
                bodySlug: existingMatterDoc.bodySlug,
                state: existingMatterDoc.state,
                anchorType: existingMatterDoc.anchorType,
                ...(existingMatterDoc.anchorValue === undefined
                  ? {}
                  : { anchorValue: existingMatterDoc.anchorValue }),
                title: existingMatterDoc.title,
              },
      })
    }

    return results
  },
})

export const getReviewStatus = internalQuery({
  args: {
    payloadHash: v.string(),
    evidenceHash: v.string(),
  },
  returns: v.object({
    found: v.boolean(),
    status: v.union(v3PendingReviewStatus, v.null()),
    verdict: v.union(v3ReviewVerdict, v.null()),
    attestationId: v.union(v.id('v3ReviewAttestations'), v.null()),
    reviewerProvider: v.union(v.string(), v.null()),
    reviewerModel: v.union(v.string(), v.null()),
    matterLinkConfirmed: v.union(v.boolean(), v.null()),
    notes: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const [pending, attestation] = await Promise.all([
      ctx.db
        .query('v3PendingReviews')
        .withIndex('by_payloadHash_and_evidenceHash', (q) =>
          q
            .eq('payloadHash', args.payloadHash)
            .eq('evidenceHash', args.evidenceHash),
        )
        .first(),
      ctx.db
        .query('v3ReviewAttestations')
        .withIndex('by_payloadHash_and_evidenceHash', (q) =>
          q
            .eq('payloadHash', args.payloadHash)
            .eq('evidenceHash', args.evidenceHash),
        )
        .order('desc')
        .first(),
    ])

    const resolvedStatus =
      attestation !== null
        ? attestation.verdict === 'approved'
          ? ('attested' as const)
          : ('rejected' as const)
        : pending?.status ?? null

    return {
      found: pending !== null || attestation !== null,
      status: resolvedStatus,
      verdict: attestation?.verdict ?? null,
      attestationId: attestation?._id ?? null,
      reviewerProvider: attestation?.reviewerProvider ?? null,
      reviewerModel: attestation?.reviewerModel ?? null,
      matterLinkConfirmed: attestation?.matterLinkConfirmed ?? null,
      notes: attestation?.notes ?? null,
    }
  },
})
