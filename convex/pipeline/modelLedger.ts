// Operator controls are private. Raising a shadow limit never raises the
// existing sources allowance or enables a paused generation.
import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { MICROS_PER_DOLLAR } from '../ai/spending'
import {
  MAX_ALLOWANCE_USD,
  MAX_ALLOWANCE_WINDOW_DAYS,
} from '../ai/spendingLedger'
import schema from '../schema'
import {
  changeModelSpend,
  lastAttempt,
  matchesJob,
  modelBudget,
} from './modelCharges'
import { modelAttemptState } from './modelSchema'
import { getGeneration, owns } from './work'

const PILOT_TOTAL = 5 * MICROS_PER_DOLLAR
const PILOT_PACKET = MICROS_PER_DOLLAR / 2
const DAY_MS = 86_400_000

function amount(value: number, max: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(
      'Choose a positive whole number of microdollars within the budget.',
    )
  }
  return value
}

export const authorize = internalMutation({
  args: {
    generation: v.string(),
    enabled: v.boolean(),
    mode: v.optional(literals('pilot', 'backfill')),
    expiresAt: v.optional(v.number()),
    totalMicros: v.optional(v.number()),
    packetMicros: v.optional(v.number()),
    parishMicros: v.optional(v.number()),
    liveReserveMicros: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { generation, enabled } = args
    const now = Date.now()
    const prior = await modelBudget(ctx, generation)
    if (!enabled) {
      if (prior)
        await ctx.db.patch('pipelineModelBudgets', prior._id, {
          enabled,
          updatedAt: now,
        })
      return null
    }
    const run = await ctx.db
      .query('pipelineGenerations')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique()
    if (!run || run.mode === 'replay' || run.state === 'sealed') {
      throw new Error('Choose an unsealed shadow or backfill generation.')
    }
    const mode = args.mode ?? 'pilot'
    if (
      mode === 'backfill' &&
      (run.mode !== 'backfill' ||
        [
          args.expiresAt,
          args.totalMicros,
          args.packetMicros,
          args.parishMicros,
          args.liveReserveMicros,
        ].includes(undefined))
    )
      throw new Error('A backfill needs explicit limits and an expiration.')
    const expiresAt = args.expiresAt ?? now + DAY_MS
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      expiresAt > now + MAX_ALLOWANCE_WINDOW_DAYS * DAY_MS
    ) {
      throw new Error('Invalid model budget expiration.')
    }
    const maximum = MAX_ALLOWANCE_USD * MICROS_PER_DOLLAR
    const totalMicros = amount(
      args.totalMicros ?? PILOT_TOTAL,
      mode === 'pilot' ? PILOT_TOTAL : maximum,
    )
    const budget = {
      generation,
      enabled,
      mode,
      expiresAt,
      totalMicros,
      packetMicros: amount(
        args.packetMicros ?? Math.min(PILOT_PACKET, totalMicros),
        mode === 'pilot' ? PILOT_PACKET : totalMicros,
      ),
      parishMicros: amount(args.parishMicros ?? totalMicros, totalMicros),
      liveReserveMicros: amount(
        args.liveReserveMicros ?? PILOT_PACKET,
        maximum,
      ),
      updatedAt: now,
    }
    if (prior) await ctx.db.patch('pipelineModelBudgets', prior._id, budget)
    else
      await ctx.db.insert('pipelineModelBudgets', {
        ...budget,
        chargedMicros: 0,
      })
    return null
  },
})

// An offline replay can use already recorded, successful responses from a
// single generation. It cannot see later settlements or change that binding.
export const bindReplay = internalMutation({
  args: { generation: v.string(), sourceGeneration: v.string() },
  returns: v.number(),
  handler: async (ctx, { generation, sourceGeneration }) => {
    const target = await getGeneration(ctx, generation)
    const source = await getGeneration(ctx, sourceGeneration)
    if (
      target?.mode !== 'replay' ||
      target.state === 'sealed' ||
      target.allowPaid ||
      !source ||
      source.mode === 'replay' ||
      source.state === 'running'
    ) {
      throw new Error(
        'Choose an offline replay and a paused or sealed comparison.',
      )
    }
    const prior = await ctx.db
      .query('pipelineModelReplays')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique()
    if (prior && prior.sourceGeneration !== sourceGeneration)
      throw new Error('Replay is already bound.')
    if (prior) return prior.through
    const through = Date.now()
    await ctx.db.insert('pipelineModelReplays', {
      generation,
      sourceGeneration,
      through,
    })
    return through
  },
})

async function lookup(ctx: QueryCtx, generation: string, callKey: string) {
  const own = await lastAttempt(ctx, generation, callKey)
  if (own) return own
  const binding = await ctx.db
    .query('pipelineModelReplays')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
  if (!binding) return null
  const original = await lastAttempt(ctx, binding.sourceGeneration, callKey)
  if (
    original?.state !== 'cached' ||
    original.settledAt === undefined ||
    (original.resolvedAt ?? original.settledAt) > binding.through
  )
    return null
  return original
}

// A repeated completion or a retry of the same job counts once per call.
export const recordReuse = internalMutation({
  args: {
    generation: v.string(),
    jobId: v.id('pipelineJobs'),
    claimToken: v.string(),
    callKey: v.string(),
    itemKey: v.string(),
    versionKey: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { generation, jobId, callKey } = args
    const now = Date.now()
    const active = await owns(ctx, args, 'model', now)
    if (!active || active.run.generation !== generation) return false
    const prior = await ctx.db
      .query('pipelineModelUses')
      .withIndex('by_jobId_and_callKey', (q) =>
        q.eq('jobId', jobId).eq('callKey', callKey),
      )
      .unique()
    const row = await lookup(ctx, generation, callKey)
    if (
      row?.state !== 'cached' ||
      row.sourceSlug !== active.job.sourceSlug ||
      !(await matchesJob(ctx, active.job, {
        ...row,
        itemKey: args.itemKey,
        versionKey: args.versionKey,
      }))
    )
      return false
    if (prior) return prior.attemptId === row._id
    await ctx.db.insert('pipelineModelUses', {
      generation,
      jobId,
      callKey,
      attemptId: row._id,
      reusedAt: now,
    })
    const bucket = await ctx.db
      .query('pipelineModelSpend')
      .withIndex('by_generation_and_kind_and_key', (q) =>
        q.eq('generation', generation).eq('kind', 'stage').eq('key', row.stage),
      )
      .unique()
    if (bucket)
      await ctx.db.patch('pipelineModelSpend', bucket._id, {
        cacheReuses: bucket.cacheReuses + 1,
        updatedAt: now,
      })
    else
      await ctx.db.insert('pipelineModelSpend', {
        generation,
        kind: 'stage',
        key: row.stage,
        chargedMicros: 0,
        calls: 0,
        cacheReuses: 1,
        updatedAt: now,
      })
    return true
  },
})

// Only the worker needs the response. Never include claims or raw replies in
// the operator's summary below.
const call = schema
  .doc('pipelineModelAttempts')
  .pick(
    '_id',
    'state',
    'detail',
    'servedModel',
    'route',
    'requestedModel',
    'wireModel',
    'fingerprint',
    'evidenceDigest',
    'promptDigest',
    'responseJson',
    'responseDigest',
  )
export const latest = internalQuery({
  args: { generation: v.string(), callKey: v.string() },
  returns: v.union(v.null(), call),
  handler: async (ctx, args) => {
    const row = await lookup(ctx, args.generation, args.callKey)
    if (!row) return null
    const {
      _id,
      state,
      detail,
      servedModel,
      route,
      requestedModel,
      wireModel,
      fingerprint,
      evidenceDigest,
      promptDigest,
      responseJson,
      responseDigest,
    } = row
    return {
      _id,
      state,
      detail,
      servedModel,
      route,
      requestedModel,
      wireModel,
      fingerprint,
      evidenceDigest,
      promptDigest,
      responseJson,
      responseDigest,
    }
  },
})

const attemptSummary = schema
  .doc('pipelineModelAttempts')
  .omit('claimToken', 'responseJson')
export const status = internalQuery({
  args: {
    generation: v.string(),
    state: modelAttemptState,
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  returns: v.object({
    budget: v.union(v.null(), schema.doc('pipelineModelBudgets')),
    replay: v.union(v.null(), schema.doc('pipelineModelReplays')),
    cursor: v.union(v.null(), v.string()),
    parishes: v.array(schema.doc('pipelineModelSpend')),
    stages: v.array(schema.doc('pipelineModelSpend')),
    attempts: v.array(attemptSummary),
    more: v.boolean(),
  }),
  handler: async (ctx, { generation, state, limit = 10, cursor }) => {
    const count = Math.min(25, Math.max(1, Math.floor(limit)))
    const attempts = await ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_generation_and_state', (q) =>
        q.eq('generation', generation).eq('state', state),
      )
      .paginate({ numItems: count, cursor: cursor ?? null })
    return {
      budget: await modelBudget(ctx, generation),
      replay: await ctx.db
        .query('pipelineModelReplays')
        .withIndex('by_generation', (q) => q.eq('generation', generation))
        .unique(),
      cursor: attempts.isDone ? null : attempts.continueCursor,
      stages: await ctx.db
        .query('pipelineModelSpend')
        .withIndex('by_generation_and_kind_and_key', (q) =>
          q.eq('generation', generation).eq('kind', 'stage'),
        )
        .take(4),
      parishes: await ctx.db
        .query('pipelineModelSpend')
        .withIndex('by_generation_and_kind_and_key', (q) =>
          q.eq('generation', generation).eq('kind', 'parish'),
        )
        .take(65),
      attempts: attempts.page.map(
        ({ claimToken: _token, responseJson: _json, ...summary }) => summary,
      ),
      more: !attempts.isDone,
    }
  },
})

export const holdExpired = internalMutation({
  args: { limit: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, { limit = 25 }) => {
    const now = Date.now()
    const rows = await ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_state_and_expiresAt', (q) =>
        q.eq('state', 'in_flight').lte('expiresAt', now),
      )
      .take(Math.min(50, Math.max(1, Math.floor(limit))))
    for (const attempt of rows) {
      await ctx.db.patch('pipelineModelAttempts', attempt._id, {
        state: 'uncertain',
        detail:
          'The worker stopped before settlement. Check provider usage before retrying.',
      })
    }
    return rows.length
  },
})

// Resolving never schedules a retry. The operator must also resume the
// affected job. An invoice can release the difference from an uncertain
// reservation once. An already known charge cannot be rewritten here.
export const resolve = internalMutation({
  args: {
    attemptId: v.id('pipelineModelAttempts'),
    reference: v.string(),
    decision: literals('retry', 'use_reply'),
    confirmedMicros: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { attemptId, reference, decision, confirmedMicros }) => {
    if (!/^[a-zA-Z0-9._/-]{4,128}$/.test(reference)) {
      throw new Error(
        'Use an invoice or incident reference without personal data.',
      )
    }
    const row = await ctx.db.get('pipelineModelAttempts', attemptId)
    if (
      !row ||
      !['uncertain', 'held', 'blocked'].includes(row.state) ||
      row.resolvedAt !== undefined
    ) {
      throw new Error('Only a pending hold can be resolved.')
    }
    if (decision === 'use_reply' && !row.responseJson) {
      throw new Error(
        'No response was recorded while the worker owned this claim.',
      )
    }
    const log: Doc<'aiUsageLogs'> | null = await ctx.db.get(
      'aiUsageLogs',
      row.logId,
    )
    if (!log) throw new Error('Missing usage log.')
    const now = Date.now()
    let chargedMicros = row.chargedMicros
    if (row.state === 'uncertain') {
      if (
        confirmedMicros === undefined ||
        !Number.isSafeInteger(confirmedMicros) ||
        confirmedMicros < 0
      ) {
        throw new Error(
          'Check the provider invoice and supply the confirmed charge.',
        )
      }
      const delta = confirmedMicros - chargedMicros
      if (log.settledAt === undefined) {
        // A crash after reservation left no settlement at all.
        await ctx.runMutation(internal.ai.spendingLedger.settle, {
          logId: row.logId,
          outcome: 'network_error',
          chargedMicros: confirmedMicros,
          latencyMs: now - row.startedAt,
          errorDetail: 'Cost confirmed after worker timeout.',
        })
      } else {
        // A timeout settled at the full reservation. Record the invoice
        // adjustment without changing the original outcome or settlement.
        const allowance = await ctx.db.get(
          'aiSpendingAllowances',
          log.allowanceId,
        )
        if (!allowance) throw new Error('Missing spending allowance.')
        await ctx.db.patch('aiSpendingAllowances', allowance._id, {
          chargedMicros: allowance.chargedMicros + delta,
          updatedAt: now,
        })
        await ctx.db.patch('aiUsageLogs', row.logId, {
          chargedMicros: confirmedMicros,
        })
      }
      await changeModelSpend(ctx, row, delta, now)
      chargedMicros = confirmedMicros
    } else if (confirmedMicros !== undefined) {
      throw new Error('This charge was already known.')
    }
    await ctx.db.patch('pipelineModelAttempts', attemptId, {
      chargedMicros,
      resolvedAt: now,
      settledAt: row.settledAt ?? now,
      resolution: decision + '/' + reference,
      state: decision === 'retry' ? 'released' : 'cached',
    })
    return null
  },
})
