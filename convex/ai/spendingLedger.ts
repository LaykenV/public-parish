import { ConvexError, v } from 'convex/values'

import type { MutationCtx } from '../_generated/server'
import { env, internalMutation, mutation, query } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import {
  recordModelIntent,
  recordModelSettlement,
} from '../pipeline/modelCharges'
import { modelIntent } from '../pipeline/modelSchema'
import schema from '../schema'
import {
  aiCallOutcome,
  aiPurpose,
  aiRoute,
  modelRole,
  spendingScope,
} from '../validators'
import type { SpendingScope } from '../validators'
import { MICROS_PER_DOLLAR } from './spending'

const DAY_MS = 86_400_000
export const MAX_ALLOWANCE_WINDOW_DAYS = 90
export const MAX_ALLOWANCE_USD = 100

const allowanceView = v.object({
  scope: spendingScope,
  allowanceUsd: v.number(),
  chargedUsd: v.number(),
  enabled: v.boolean(),
  expiresAt: v.number(),
})

function checkWindow(allowanceUsd: number, expiresAt: number, now: number) {
  if (
    !Number.isFinite(allowanceUsd) ||
    allowanceUsd < 0 ||
    allowanceUsd > MAX_ALLOWANCE_USD ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + MAX_ALLOWANCE_WINDOW_DAYS * DAY_MS
  ) {
    throw new ConvexError({
      code: 'INVALID_ALLOWANCE',
      message: `Choose an allowance up to $${MAX_ALLOWANCE_USD} that expires within ${MAX_ALLOWANCE_WINDOW_DAYS} days.`,
    })
  }
}

// Dates and amounts, not clock-derived status. The owner screen keeps its
// own clock so an open page notices expiry without a database change.
export const overview = query({
  args: {},
  returns: v.object({
    guardEnabled: v.boolean(),
    allowances: v.array(allowanceView),
  }),
  handler: async (ctx) => {
    await requireOwner(ctx)
    const rows = await ctx.db
      .query('aiSpendingAllowances')
      .withIndex('by_scope')
      .take(2)
    return {
      guardEnabled: env.AI_SPENDING_GUARD_ENABLED === 'true',
      allowances: rows.map((row) => ({
        scope: row.scope,
        allowanceUsd: row.allowanceMicros / MICROS_PER_DOLLAR,
        chargedUsd: row.chargedMicros / MICROS_PER_DOLLAR,
        enabled: row.enabled,
        expiresAt: row.expiresAt,
      })),
    }
  },
})

// A prepaid ledger of estimated cost, not the provider invoice. Setting a
// new ceiling never erases what was already charged.
export const configure = mutation({
  args: {
    scope: spendingScope,
    allowanceUsd: v.number(),
    expiresAt: v.number(),
    enabled: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const now = Date.now()
    checkWindow(args.allowanceUsd, args.expiresAt, now)
    const existing = await ctx.db
      .query('aiSpendingAllowances')
      .withIndex('by_scope', (q) => q.eq('scope', args.scope))
      .unique()
    const fields = {
      allowanceMicros: Math.floor(args.allowanceUsd * MICROS_PER_DOLLAR),
      expiresAt: args.expiresAt,
      enabled: args.enabled,
      updatedAt: now,
    }
    if (existing)
      await ctx.db.patch('aiSpendingAllowances', existing._id, fields)
    else {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: args.scope,
        chargedMicros: 0,
        ...fields,
      })
    }
    return null
  },
})

// Sets the ceiling to what is already charged plus up to $100 of new
// headroom, and starts a fresh 90-day window. Charges stay on the books, so
// the stored ceiling can pass $100.
async function renewAllowance(
  ctx: MutationCtx,
  scope: SpendingScope,
  addUsd: number,
): Promise<null> {
  const now = Date.now()
  const expiresAt = now + MAX_ALLOWANCE_WINDOW_DAYS * DAY_MS
  checkWindow(addUsd, expiresAt, now)
  const existing = await ctx.db
    .query('aiSpendingAllowances')
    .withIndex('by_scope', (q) => q.eq('scope', scope))
    .unique()
  const addMicros = Math.floor(addUsd * MICROS_PER_DOLLAR)
  if (!existing) {
    await ctx.db.insert('aiSpendingAllowances', {
      scope,
      allowanceMicros: addMicros,
      chargedMicros: 0,
      enabled: true,
      expiresAt,
      updatedAt: now,
    })
    return null
  }
  await ctx.db.patch('aiSpendingAllowances', existing._id, {
    allowanceMicros: existing.chargedMicros + addMicros,
    enabled: true,
    expiresAt,
    updatedAt: now,
  })
  return null
}

// The one-click renewal for /studio.
export const renew = mutation({
  args: { scope: spendingScope, addUsd: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    return await renewAllowance(ctx, args.scope, args.addUsd)
  },
})

// The same renewal for the deploy key holder, before the owner screen
// exists. Internal, so only the CLI or the dashboard can run it:
//   npx convex run ai/spendingLedger:renewFromCli '{"scope":"sources","addUsd":5}'
export const renewFromCli = internalMutation({
  args: { scope: spendingScope, addUsd: v.number() },
  returns: v.null(),
  handler: async (ctx, args) =>
    await renewAllowance(ctx, args.scope, args.addUsd),
})

export const recentUsage = query({
  args: { limit: v.number() },
  returns: v.array(schema.doc('aiUsageLogs')),
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    const limit = Math.min(Math.max(Math.floor(args.limit), 1), 100)
    return await ctx.db
      .query('aiUsageLogs')
      .withIndex('by_createdAt')
      .order('desc')
      .take(limit)
  },
})

export const reserve = internalMutation({
  args: {
    scope: spendingScope,
    role: modelRole,
    purpose: aiPurpose,
    route: aiRoute,
    requestedModel: v.string(),
    documentId: v.optional(v.id('sourceDocuments')),
    pipeline: v.optional(modelIntent),
    micros: v.number(),
  },
  returns: v.union(v.id('aiUsageLogs'), v.null()),
  handler: async (ctx, args) => {
    if (!Number.isSafeInteger(args.micros) || args.micros <= 0) {
      throw new Error('Invalid estimated-cost reservation.')
    }
    const now = Date.now()
    const allowance = await ctx.db
      .query('aiSpendingAllowances')
      .withIndex('by_scope', (q) => q.eq('scope', args.scope))
      .unique()
    if (
      !allowance?.enabled ||
      allowance.expiresAt <= now ||
      allowance.chargedMicros + args.micros > allowance.allowanceMicros
    ) {
      return null
    }
    await ctx.db.patch('aiSpendingAllowances', allowance._id, {
      chargedMicros: allowance.chargedMicros + args.micros,
      updatedAt: now,
    })
    const { micros, pipeline, ...label } = args
    const logId = await ctx.db.insert('aiUsageLogs', {
      ...label,
      allowanceId: allowance._id,
      reservedMicros: micros,
      outcome: 'reserved',
      createdAt: now,
    })
    if (pipeline) {
      // Refusing the private attempt rolls back this reservation too.
      await recordModelIntent(ctx, pipeline, {
        ...label,
        logId,
        micros,
        now,
        remaining: allowance.allowanceMicros - allowance.chargedMicros - micros,
      })
    }
    return logId
  },
})

export const settle = internalMutation({
  args: {
    logId: v.id('aiUsageLogs'),
    // null keeps the whole reservation charged.
    chargedMicros: v.union(v.number(), v.null()),
    pipelineReply: v.optional(v.union(v.string(), v.null())),
    outcome: aiCallOutcome,
    servedModel: v.optional(v.string()),
    pricedModel: v.optional(v.string()),
    estimatedUsd: v.optional(v.number()),
    gatewayReportedUsd: v.optional(v.number()),
    promptTokens: v.optional(v.number()),
    cachedPromptTokens: v.optional(v.number()),
    cacheWritePromptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),
    latencyMs: v.number(),
    requestId: v.optional(v.string()),
    httpStatus: v.optional(v.number()),
    errorDetail: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const log = await ctx.db.get('aiUsageLogs', args.logId)
    if (!log || log.settledAt !== undefined) return null
    if (
      args.chargedMicros !== null &&
      (!Number.isSafeInteger(args.chargedMicros) || args.chargedMicros < 0)
    ) {
      throw new Error('Invalid estimated cost.')
    }
    const chargedMicros = args.chargedMicros ?? log.reservedMicros
    const allowance = await ctx.db.get('aiSpendingAllowances', log.allowanceId)
    if (!allowance) throw new Error('Spending allowance is missing.')
    const now = Date.now()
    await ctx.db.patch('aiSpendingAllowances', allowance._id, {
      chargedMicros:
        allowance.chargedMicros + chargedMicros - log.reservedMicros,
      updatedAt: now,
    })
    const { logId, pipelineReply, ...fields } = args
    if (pipelineReply !== undefined) {
      await recordModelSettlement(ctx, {
        logId,
        now,
        chargedMicros: args.chargedMicros,
        outcome: args.outcome,
        servedModel: args.servedModel,
        reply: pipelineReply,
      })
    }
    await ctx.db.patch('aiUsageLogs', logId, {
      ...fields,
      chargedMicros,
      settledAt: now,
    })
    return null
  },
})
