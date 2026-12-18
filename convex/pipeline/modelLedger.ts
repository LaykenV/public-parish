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
  DEFAULT_MONTHLY_MONITOR_CAP_MICROS,
  lastAttempt,
  matchesJob,
  modelBudget,
  peerAttempt,
  sealedSourceAttempt,
} from './modelCharges'
import { chicagoDay } from './followups'
import type { ModelIntent } from './modelSchema'
import { modelAttemptState, modelIntent } from './modelSchema'
import { clampInt, getGeneration, owns } from './work'

const PILOT_TOTAL = 5 * MICROS_PER_DOLLAR
const PILOT_PACKET = MICROS_PER_DOLLAR / 2
const DAY_MS = 86_400_000
const REFERENCE_RE = /^[a-zA-Z0-9._/-]{4,128}$/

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
    mode: v.optional(literals('pilot', 'backfill', 'monitor')),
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
      mode !== 'pilot' &&
      (run.mode !== (mode === 'monitor' ? 'shadow' : 'backfill') ||
        [
          args.expiresAt,
          args.totalMicros,
          args.packetMicros,
          args.parishMicros,
          args.liveReserveMicros,
        ].includes(undefined))
    )
      throw new Error(
        'A backfill or monitor needs a matching generation, explicit limits and an expiration.',
      )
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
    const [target, source, prior] = await Promise.all([
      getGeneration(ctx, generation),
      getGeneration(ctx, sourceGeneration),
      ctx.db
        .query('pipelineModelReplays')
        .withIndex('by_generation', (q) => q.eq('generation', generation))
        .unique(),
    ])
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

async function lookup(ctx: QueryCtx, intent: ModelIntent) {
  const { generation, callKey } = intent
  const own = await lastAttempt(ctx, generation, callKey)
  if (own && own.state !== 'retry' && own.state !== 'released') return own
  const binding = await ctx.db
    .query('pipelineModelReplays')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
  if (!binding) {
    const now = Date.now()
    const closed = await ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_callKey_and_state', (q) =>
        q.eq('callKey', callKey).eq('state', 'held_closed'),
      )
      .first()
    if (closed) return closed
    return (
      (await peerAttempt(ctx, intent, now)) ??
      (await sealedSourceAttempt(ctx, intent, now)) ??
      own
    )
  }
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
    intent: modelIntent,
    attemptId: v.id('pipelineModelAttempts'),
    responseDigest: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, { intent, attemptId, responseDigest }) => {
    const { generation, jobId, callKey } = intent
    const now = Date.now()
    const active = await owns(ctx, intent, 'model', now)
    if (!active || active.run.generation !== generation) return false
    const [prior, row] = await Promise.all([
      ctx.db
        .query('pipelineModelUses')
        .withIndex('by_jobId_and_callKey', (q) =>
          q.eq('jobId', jobId).eq('callKey', callKey),
        )
        .unique(),
      lookup(ctx, intent),
    ])
    if (
      row?.state !== 'cached' ||
      row._id !== attemptId ||
      row.responseDigest !== responseDigest ||
      row.sourceSlug !== active.job.sourceSlug ||
      !(await matchesJob(ctx, active.job, {
        ...row,
        itemKey: intent.itemKey,
        versionKey: intent.versionKey,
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
    'generation',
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
  args: modelIntent,
  returns: v.union(v.null(), call),
  handler: async (ctx, args) => {
    const row = await lookup(ctx, args)
    return row
      ? {
          _id: row._id,
          generation: row.generation,
          state: row.state,
          detail: row.detail,
          servedModel: row.servedModel,
          route: row.route,
          requestedModel: row.requestedModel,
          wireModel: row.wireModel,
          fingerprint: row.fingerprint,
          evidenceDigest: row.evidenceDigest,
          promptDigest: row.promptDigest,
          responseJson: row.responseJson,
          responseDigest: row.responseDigest,
        }
      : null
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
    const count = clampInt(limit, 1, 25, 10)
    const [attempts, budget, replay, stages, parishes] = await Promise.all([
      ctx.db
        .query('pipelineModelAttempts')
        .withIndex('by_generation_and_state', (q) =>
          q.eq('generation', generation).eq('state', state),
        )
        .paginate({ numItems: count, cursor: cursor ?? null }),
      modelBudget(ctx, generation),
      ctx.db
        .query('pipelineModelReplays')
        .withIndex('by_generation', (q) => q.eq('generation', generation))
        .unique(),
      ctx.db
        .query('pipelineModelSpend')
        .withIndex('by_generation_and_kind_and_key', (q) =>
          q.eq('generation', generation).eq('kind', 'stage'),
        )
        .take(4),
      ctx.db
        .query('pipelineModelSpend')
        .withIndex('by_generation_and_kind_and_key', (q) =>
          q.eq('generation', generation).eq('kind', 'parish'),
        )
        .take(65),
    ])
    return {
      budget,
      replay,
      cursor: attempts.isDone ? null : attempts.continueCursor,
      stages,
      parishes,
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
      .take(clampInt(limit, 1, 50, 25))
    await Promise.all(
      rows.map((attempt) =>
        ctx.db.patch('pipelineModelAttempts', attempt._id, {
          state: 'uncertain',
          detail:
            'The worker stopped before settlement. Check provider usage before retrying.',
        }),
      ),
    )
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
    decision: literals('retry', 'use_reply', 'keep_held'),
    confirmedMicros: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { attemptId, reference, decision, confirmedMicros }) => {
    if (!REFERENCE_RE.test(reference)) {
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
      if (decision === 'keep_held') {
        if (confirmedMicros !== undefined) {
          throw new Error(
            'keep_held preserves the full reservation without an invoice confirmation.',
          )
        }
        if (log.settledAt === undefined) {
          await ctx.runMutation(internal.ai.spendingLedger.settle, {
            logId: row.logId,
            outcome: 'network_error',
            chargedMicros: row.reservedMicros,
            latencyMs: now - row.startedAt,
            errorDetail:
              'Closed conservatively at full reservation without provider invoice.',
          })
        }
        chargedMicros = row.reservedMicros
      } else {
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
        await changeModelSpend(ctx, row, delta, now, undefined, row.budgetMonth)
        chargedMicros = confirmedMicros
      }
    } else if (confirmedMicros !== undefined) {
      throw new Error('This charge was already known.')
    }
    await ctx.db.patch('pipelineModelAttempts', attemptId, {
      chargedMicros,
      resolvedAt: now,
      settledAt: row.settledAt ?? now,
      resolution: decision + '/' + reference,
      state:
        decision === 'retry'
          ? 'released'
          : decision === 'use_reply'
            ? 'cached'
            : 'held_closed',
    })
    return null
  },
})

const MONTH_RE = /^\d{4}-\d{2}$/

export const setMonthlyCap = internalMutation({
  args: {
    limitUsd: v.number(),
    month: v.optional(v.string()),
  },
  returns: v.object({ month: v.string(), limitMicros: v.number() }),
  handler: async (ctx, args) => {
    const now = Date.now()
    const limitMicros = amount(
      Math.floor(args.limitUsd * MICROS_PER_DOLLAR),
      MAX_ALLOWANCE_USD * MICROS_PER_DOLLAR,
    )
    const month = args.month ?? chicagoDay(now).slice(0, 7)
    if (!MONTH_RE.test(month)) throw new Error('Use YYYY-MM month format.')
    const [config, row] = await Promise.all([
      ctx.db
        .query('pipelineMonthlyConfig')
        .withIndex('by_scope', (q) => q.eq('scope', 'monitor'))
        .unique(),
      ctx.db
        .query('pipelineMonthlyCaps')
        .withIndex('by_scope_and_month', (q) =>
          q.eq('scope', 'monitor').eq('month', month),
        )
        .unique(),
    ])
    if (config)
      await ctx.db.patch('pipelineMonthlyConfig', config._id, {
        limitMicros,
        updatedAt: now,
      })
    else
      await ctx.db.insert('pipelineMonthlyConfig', {
        scope: 'monitor',
        limitMicros,
        updatedAt: now,
      })
    if (row)
      await ctx.db.patch('pipelineMonthlyCaps', row._id, {
        limitMicros,
        updatedAt: now,
      })
    else
      await ctx.db.insert('pipelineMonthlyCaps', {
        scope: 'monitor',
        month,
        limitMicros,
        chargedMicros: 0,
        calls: 0,
        updatedAt: now,
      })
    return { month, limitMicros }
  },
})

export const monthlyStatus = internalQuery({
  args: { month: v.optional(v.string()) },
  returns: v.object({
    month: v.string(),
    limitMicros: v.number(),
    chargedMicros: v.number(),
    remainingMicros: v.number(),
    calls: v.number(),
  }),
  handler: async (ctx, args) => {
    const month = args.month ?? chicagoDay(Date.now()).slice(0, 7)
    if (!MONTH_RE.test(month)) throw new Error('Use YYYY-MM month format.')
    const [config, row] = await Promise.all([
      ctx.db
        .query('pipelineMonthlyConfig')
        .withIndex('by_scope', (q) => q.eq('scope', 'monitor'))
        .unique(),
      ctx.db
        .query('pipelineMonthlyCaps')
        .withIndex('by_scope_and_month', (q) =>
          q.eq('scope', 'monitor').eq('month', month),
        )
        .unique(),
    ])
    const limitMicros =
      row?.limitMicros ??
      config?.limitMicros ??
      DEFAULT_MONTHLY_MONITOR_CAP_MICROS
    const chargedMicros = row?.chargedMicros ?? 0
    return {
      month,
      limitMicros,
      chargedMicros,
      remainingMicros: Math.max(0, limitMicros - chargedMicros),
      calls: row?.calls ?? 0,
    }
  },
})
