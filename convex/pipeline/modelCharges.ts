// Called inside the same transactions as aiUsageLogs.reserve and .settle.
// Never start an inference between a budget check and a separate write.
import { ConvexError } from 'convex/values'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { env } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import type { AiCallOutcome } from '../validators'
import type { ModelInput, ModelIntent } from './modelSchema'

export const MODEL_TIMEOUT_MS = 75_000
const MAX_ATTEMPTS = 3

export function modelBudget(ctx: QueryCtx, generation: string) {
  return ctx.db
    .query('pipelineModelBudgets')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
}

export function lastAttempt(
  ctx: QueryCtx,
  generation: string,
  callKey: string,
) {
  return ctx.db
    .query('pipelineModelAttempts')
    .withIndex('by_generation_and_callKey', (q) =>
      q.eq('generation', generation).eq('callKey', callKey),
    )
    .order('desc')
    .first()
}

async function liveClaim(ctx: MutationCtx, intent: ModelIntent, now: number) {
  const job = await ctx.db.get('pipelineJobs', intent.jobId)
  if (
    !job ||
    job.generation !== intent.generation ||
    job.sourceSlug !== intent.sourceSlug ||
    job.stage !== 'model' ||
    job.state !== 'running' ||
    !intent.claimToken ||
    job.claimToken !== intent.claimToken ||
    !job.expiresAt ||
    job.expiresAt <= now
  )
    return false
  const generation = await ctx.db
    .query('pipelineGenerations')
    .withIndex('by_generation', (q) => q.eq('generation', intent.generation))
    .unique()
  if (
    generation?.state !== 'running' ||
    generation.mode === 'replay' ||
    (generation.automatic && env.PIPELINE_SHADOW_ENABLED !== 'true') ||
    !generation.allowPaid ||
    !generation.sourceSlugs.includes(job.sourceSlug)
  )
    return false
  return matchesJob(ctx, job, intent)
}

// Check the primary span and version-specific context independently of the
// full evidence hash. A worker cannot replace primary evidence with a header.
export function bindingDigest(
  input: Pick<
    ModelInput,
    | 'title'
    | 'url'
    | 'publishedDate'
    | 'recordKind'
    | 'itemText'
    | 'itemFingerprint'
    | 'forceExtract'
    | 'text'
  >,
) {
  return sha256HexOfText(
    JSON.stringify([
      input.title,
      input.url,
      input.publishedDate ?? null,
      input.recordKind ?? null,
      input.itemText ?? input.text,
      input.itemFingerprint ?? '',
      input.forceExtract === true,
    ]),
  )
}

// A queued archive job must point to one sealed reading of the same version.
export async function matchesJob(
  ctx: QueryCtx,
  job: Doc<'pipelineJobs'>,
  intent: Pick<
    ModelIntent,
    | 'itemKey'
    | 'versionKey'
    | 'evidenceDigest'
    | 'readerVersion'
    | 'packetKey'
    | 'bindingDigest'
  >,
) {
  if (!job.itemId || !job.targetId || !job.versionId) return false
  const item = await ctx.db.get('pipelineItems', job.itemId)
  if (
    !item ||
    item.generation !== job.generation ||
    item.itemKey !== intent.itemKey ||
    item.status !== 'ready' ||
    item.disposition !== 'pending' ||
    item.digest !== intent.evidenceDigest ||
    (await sha256HexOfText(item.evidence)) !== intent.evidenceDigest
  )
    return false
  const reading = await ctx.db.get('pipelineReadings', item.readingId)
  if (
    !reading?.sealedAt ||
    reading.generation !== job.generation ||
    reading.versionId !== job.versionId ||
    reading.readerVersion !== intent.readerVersion
  )
    return false
  const target = await ctx.db.get('pipelineTargets', job.targetId)
  if (
    !target ||
    target.generation !== job.generation ||
    target.currentVersionId !== job.versionId ||
    target.currentReadingId !== item.readingId
  )
    return false
  const version = await ctx.db.get('pipelineVersions', job.versionId)
  return (
    !!version &&
    version.generation === job.generation &&
    version.sourceSlug === job.sourceSlug &&
    version.targetId === job.targetId &&
    version.versionKey === intent.versionKey &&
    (await bindingDigest({
      ...version,
      publishedDate: version.postedDay ?? version.publishedDate,
      itemText: item.itemText,
      itemFingerprint: item.fingerprint,
      text: item.evidence,
      forceExtract: version.selection === 'unresolved',
    })) === intent.bindingDigest &&
    (await sha256HexOfText(
      JSON.stringify([version.sourceSlug, version.url]),
    )) === intent.packetKey
  )
}

function reject(reason: string): never {
  throw new ConvexError({ code: 'MODEL_STOP', reason })
}

// A reservation checks the cutoffs. A later invoice, even one which exceeds
// our estimate, always settles. It can stop the next call.
export async function changeModelSpend(
  ctx: MutationCtx,
  {
    generation,
    jurisdictionSlug,
    packetKey,
    stage,
  }: Pick<
    ModelIntent,
    'generation' | 'jurisdictionSlug' | 'packetKey' | 'stage'
  >,
  delta: number,
  now: number,
  remaining?: number,
) {
  const budget = await modelBudget(ctx, generation)
  if (!budget) reject('No model budget for this generation.')
  const reserving = remaining !== undefined
  if (reserving) {
    if (!budget.enabled || budget.expiresAt <= now)
      reject('Model budget is paused or expired.')
    if (remaining < budget.liveReserveMicros)
      reject('Reserved for routine monitoring.')
    if (budget.chargedMicros + delta > budget.totalMicros)
      reject('Generation model limit reached.')
  }
  const buckets = [
    ['packet', packetKey, budget.packetMicros],
    ['parish', jurisdictionSlug, budget.parishMicros],
    ['stage', stage, budget.totalMicros],
  ] as const
  for (const [kind, key, limit] of buckets) {
    const row = await ctx.db
      .query('pipelineModelSpend')
      .withIndex('by_generation_and_kind_and_key', (q) =>
        q.eq('generation', generation).eq('kind', kind).eq('key', key),
      )
      .unique()
    const chargedMicros = (row?.chargedMicros ?? 0) + delta
    if (reserving && chargedMicros > limit) {
      reject(
        kind === 'packet'
          ? 'Packet model limit reached.'
          : 'Parish model limit reached.',
      )
    }
    if (chargedMicros < 0 || (!reserving && !row)) {
      throw new Error('Model spend does not match its reservation.')
    }
    if (row) {
      await ctx.db.patch('pipelineModelSpend', row._id, {
        chargedMicros,
        calls: row.calls + Number(reserving),
        updatedAt: now,
      })
    } else {
      await ctx.db.insert('pipelineModelSpend', {
        generation,
        kind,
        key,
        calls: 1,
        cacheReuses: 0,
        chargedMicros,
        updatedAt: now,
      })
    }
  }
  await ctx.db.patch('pipelineModelBudgets', budget._id, {
    chargedMicros: budget.chargedMicros + delta,
    updatedAt: now,
  })
}

export async function recordModelIntent(
  ctx: MutationCtx,
  intent: ModelIntent,
  charge: Pick<
    Doc<'aiUsageLogs'>,
    'scope' | 'role' | 'route' | 'requestedModel'
  > & {
    logId: Id<'aiUsageLogs'>
    micros: number
    now: number
    remaining: number
  },
) {
  const { micros, now, logId, role, route, requestedModel } = charge
  if (
    charge.scope !== 'sources' ||
    env.AI_SPENDING_GUARD_ENABLED !== 'true' ||
    !(await liveClaim(ctx, intent, now))
  )
    reject('Paid processing is off or the worker lost its claim.')
  const prior = await lastAttempt(ctx, intent.generation, intent.callKey)
  if (prior && prior.state !== 'retry' && prior.state !== 'released') {
    reject('This call already has a result, hold or reservation.')
  }
  // Starting another generation must not bypass a pending or uncertain bill.
  for (const state of ['in_flight', 'uncertain'] as const) {
    const unresolved = await ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_callKey_and_state', (q) =>
        q.eq('callKey', intent.callKey).eq('state', state),
      )
      .first()
    if (unresolved) reject('An earlier charge still needs reconciliation.')
  }
  await changeModelSpend(ctx, intent, micros, now, charge.remaining)
  await ctx.db.insert('pipelineModelAttempts', {
    ...intent,
    logId,
    role,
    route,
    requestedModel,
    state: 'in_flight',
    detail: 'Reserved before calling the provider.',
    attempt: prior?.state === 'retry' ? prior.attempt + 1 : 1,
    reservedMicros: micros,
    chargedMicros: micros,
    startedAt: now,
    expiresAt: now + MODEL_TIMEOUT_MS + 30_000,
  })
}

type Settlement = {
  logId: Id<'aiUsageLogs'>
  chargedMicros: number | null
  outcome: AiCallOutcome
  servedModel?: string
  reply: string | null
  now: number
}

export async function recordModelSettlement(
  ctx: MutationCtx,
  settlement: Settlement,
) {
  const { logId, outcome, reply, now } = settlement
  const attempt = await ctx.db
    .query('pipelineModelAttempts')
    .withIndex('by_logId', (q) => q.eq('logId', logId))
    .unique()
  if (!attempt) throw new Error('Missing model reservation.')
  if (attempt.settledAt !== undefined) return

  const chargedMicros = settlement.chargedMicros ?? attempt.reservedMicros
  await changeModelSpend(
    ctx,
    attempt,
    chargedMicros - attempt.reservedMicros,
    now,
  )

  // Losing a claim prevents saving a result, never recording the charge.
  const active = attempt.expiresAt > now && (await liveClaim(ctx, attempt, now))
  const keepReply = active && outcome === 'success' && !!reply
  const { state, detail } = outcomeState(attempt, settlement, active)
  await ctx.db.patch('pipelineModelAttempts', attempt._id, {
    state,
    detail,
    servedModel: settlement.servedModel,
    chargedMicros,
    settledAt: now,
    ...(keepReply
      ? { responseJson: reply, responseDigest: await sha256HexOfText(reply) }
      : {}),
  })
}

function outcomeState(
  attempt: Doc<'pipelineModelAttempts'>,
  { chargedMicros, outcome, reply }: Settlement,
  active: boolean,
): Pick<Doc<'pipelineModelAttempts'>, 'state' | 'detail'> {
  if (chargedMicros === null)
    return {
      state: 'uncertain',
      detail:
        'No confirmed cost. The full reservation stays charged until reconciliation.',
    }
  if (!active)
    return {
      state: 'held',
      detail: 'The worker lost its claim. Discarded the response.',
    }
  if (outcome === 'success' && reply)
    return { state: 'cached', detail: 'Response recorded.' }
  if (
    outcome === 'http_transient' &&
    chargedMicros === 0 &&
    attempt.attempt < MAX_ATTEMPTS
  ) {
    return {
      state: 'retry',
      detail: 'Provider refused the request before inference.',
    }
  }
  if (outcome === 'http_permanent' || outcome === 'unexpected_model') {
    return {
      state: 'blocked',
      detail: 'Check provider credentials, model settings and usage.',
    }
  }
  return {
    state: 'held',
    detail:
      outcome === 'success'
        ? 'Response exceeded the cache limit.'
        : 'Provider response needs review (' + outcome + ').',
  }
}
