// Called inside the same transactions as aiUsageLogs.reserve and .settle.
// Never start an inference between a budget check and a separate write.
import { ConvexError } from 'convex/values'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { env } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { MICROS_PER_DOLLAR } from '../ai/spending'
import type { AiCallOutcome } from '../validators'
import { chicagoDay } from './followups'
import type { ModelInput, ModelIntent } from './modelSchema'
import { activePermit } from './liveDelivery'
import { activeUpdates } from './updatePermit'
import { getGeneration, owns } from './work'
import { paidEligibilityHold, shouldForceExtract } from './policy'

export const MODEL_TIMEOUT_MS = 75_000
export const DEFAULT_MONTHLY_MONITOR_CAP_MICROS = 30 * MICROS_PER_DOLLAR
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
  if (job.versionId) {
    const [version, target] = await Promise.all([
      ctx.db.get('pipelineVersions', job.versionId),
      job.targetId ? ctx.db.get('pipelineTargets', job.targetId) : null,
    ])
    const today = chicagoDay(now)
    const asOfDay =
      generation.mode === 'shadow' || today > generation.asOfDay
        ? today
        : generation.asOfDay
    if (
      !version ||
      paidEligibilityHold(
        version,
        {
          includeUndated: generation.includeUndatedPaid,
          includeContext: generation.includeContextPaid,
          paidUpcomingOnly: generation.paidUpcomingOnly,
          paidSinceDay: generation.paidSinceDay,
        },
        {
          unresolved: target?.unresolved,
          isFollowup: job.lane === 'followup',
          asOfDay,
        },
      ) !== null
    )
      return false
  }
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
  sharing?: 'source' | 'recipient',
) {
  if (!job.itemId || !job.targetId || !job.versionId) return false
  const [item, target, version] = await Promise.all([
    ctx.db.get('pipelineItems', job.itemId),
    ctx.db.get('pipelineTargets', job.targetId),
    ctx.db.get('pipelineVersions', job.versionId),
  ])
  if (
    !item ||
    item.generation !== job.generation ||
    item.itemKey !== intent.itemKey ||
    item.status !== 'ready' ||
    (item.disposition !== 'pending' &&
      !(
        sharing === 'source' &&
        (item.disposition === 'verified' || item.disposition === 'archived')
      )) ||
    item.digest !== intent.evidenceDigest ||
    !target ||
    target.generation !== job.generation ||
    target.currentVersionId !== job.versionId ||
    target.currentReadingId !== item.readingId ||
    !version ||
    version.generation !== job.generation ||
    version.sourceSlug !== job.sourceSlug ||
    version.targetId !== job.targetId ||
    version.versionKey !== intent.versionKey
  )
    return false
  const [run, reading, evidenceHash, packetHash] = await Promise.all([
    getGeneration(ctx, job.generation),
    ctx.db.get('pipelineReadings', item.readingId),
    sha256HexOfText(item.evidence),
    sha256HexOfText(JSON.stringify([version.sourceSlug, version.url])),
  ])
  const bindHash = await bindingDigest({
    ...version,
    publishedDate: version.postedDay ?? version.publishedDate,
    itemText: item.itemText,
    itemFingerprint: item.fingerprint,
    text: item.evidence,
    forceExtract: shouldForceExtract(
      version.selection,
      target.unresolved,
      job.lane === 'followup',
      {
        paidUpcomingOnly: run?.paidUpcomingOnly,
        paidSinceDay: run?.paidSinceDay,
      },
    ),
  })
  return (
    evidenceHash === intent.evidenceDigest &&
    !!reading?.sealedAt &&
    (!sharing ||
      (reading.complete && !reading.issues.length && !item.issues.length)) &&
    reading.generation === job.generation &&
    reading.versionId === job.versionId &&
    reading.readerVersion === intent.readerVersion &&
    bindHash === intent.bindingDigest &&
    packetHash === intent.packetKey
  )
}

// Only the live publisher and its independent listing monitor can share a
// request. They still read their own originals and run all validation locally.
// The switch, both approvals and both jobs are rechecked inside recordReuse.
export async function peerAttempt(
  ctx: QueryCtx,
  intent: ModelIntent,
  now: number,
): Promise<Doc<'pipelineModelAttempts'> | null> {
  if (env.PIPELINE_SHADOW_ENABLED !== 'true') return null
  const [permit, updates] = await Promise.all([
    activePermit(ctx),
    activeUpdates(ctx, now),
  ])
  if (!permit || !updates || permit.generation !== updates.row.generation)
    return null
  const { publisher } = updates.grant
  const peer =
    intent.generation === publisher
      ? permit.shadow
      : intent.generation === permit.shadow
        ? publisher
        : null
  if (!peer || peer === intent.generation) return null
  const [row, source, active] = await Promise.all([
    lastAttempt(ctx, peer, intent.callKey),
    getGeneration(ctx, peer),
    owns(ctx, intent, 'model', now),
  ])
  if (
    !row ||
    row.state === 'retry' ||
    row.state === 'released' ||
    !active ||
    active.run.generation !== intent.generation ||
    active.run.mode !== 'shadow' ||
    source?.mode !== 'shadow' ||
    source.state !== 'running'
  )
    return null
  const stop = {
    ...row,
    state: 'blocked' as const,
    detail: 'Check the paired monitor request and its charge.',
    responseJson: undefined,
    responseDigest: undefined,
  }
  if (
    row.sourceSlug !== intent.sourceSlug ||
    active.job.sourceSlug !== row.sourceSlug ||
    !active.run.sourceSlugs.includes(row.sourceSlug) ||
    !source.sourceSlugs.includes(row.sourceSlug) ||
    row.jurisdictionSlug !== intent.jurisdictionSlug ||
    row.versionKey !== intent.versionKey ||
    row.stage !== intent.stage ||
    row.wireModel !== intent.wireModel ||
    row.readerVersion !== intent.readerVersion ||
    row.packetKey !== intent.packetKey ||
    row.evidenceDigest !== intent.evidenceDigest ||
    row.bindingDigest !== intent.bindingDigest ||
    row.promptDigest !== intent.promptDigest ||
    row.fingerprint !== intent.fingerprint ||
    !(await matchesJob(ctx, active.job, intent, 'recipient'))
  )
    return stop
  if (row.state === 'in_flight' && row.expiresAt > now)
    return {
      ...stop,
      state: 'in_flight',
      detail: 'Waiting for the paired monitor request.',
    }
  if (
    row.state !== 'cached' ||
    !row.responseJson ||
    !row.settledAt ||
    row.settledAt > now
  )
    return stop
  const [job, usage, responseDigest] = await Promise.all([
    ctx.db.get('pipelineJobs', row.jobId),
    ctx.db.get('aiUsageLogs', row.logId),
    sha256HexOfText(row.responseJson),
  ])
  if (
    !job ||
    job.generation !== peer ||
    job.sourceSlug !== row.sourceSlug ||
    job.stage !== 'model' ||
    !(await matchesJob(ctx, job, row, 'source')) ||
    usage?.scope !== 'sources' ||
    usage.outcome !== 'success' ||
    usage.settledAt !== row.settledAt ||
    usage.chargedMicros !== row.chargedMicros ||
    usage.route !== row.route ||
    usage.role !== row.role ||
    usage.requestedModel !== row.requestedModel ||
    usage.servedModel !== row.servedModel ||
    responseDigest !== row.responseDigest
  )
    return stop
  return row
}

// Reuse an identical settled reply from a sealed prior generation (such as the
// sealed backfill at cutover) or an explicitly bound prior generation so live
// monitoring never pays twice for unchanged evidence while still validating
// every citation, evidence digest and review locally.
export async function sealedSourceAttempt(
  ctx: QueryCtx,
  intent: ModelIntent,
  now: number,
): Promise<Doc<'pipelineModelAttempts'> | null> {
  const active = await owns(ctx, intent, 'model', now)
  if (!active || active.run.generation !== intent.generation) return null
  if (active.run.mode === 'replay') return null
  // Prefer explicit generation lookup (reuseFromGeneration, active release)
  // before falling back to newest cached attempts across sealed generations.
  const explicitGens: string[] = []
  if (
    active.run.reuseFromGeneration &&
    active.run.reuseFromGeneration !== intent.generation
  ) {
    explicitGens.push(active.run.reuseFromGeneration)
  }
  const activeSwitch = await ctx.db
    .query('pipelineSwitch')
    .withIndex('by_key', (q) => q.eq('key', 'read'))
    .unique()
  if (
    activeSwitch?.generation &&
    activeSwitch.generation !== intent.generation &&
    !explicitGens.includes(activeSwitch.generation)
  ) {
    explicitGens.push(activeSwitch.generation)
  }
  const seenIds = new Set<string>()
  const candidates: Doc<'pipelineModelAttempts'>[] = []
  for (const gen of explicitGens) {
    const row = await lastAttempt(ctx, gen, intent.callKey)
    if (row?.state === 'cached' && !seenIds.has(row._id)) {
      seenIds.add(row._id)
      candidates.push(row)
    }
  }
  const fallback = await ctx.db
    .query('pipelineModelAttempts')
    .withIndex('by_callKey_and_state', (q) =>
      q.eq('callKey', intent.callKey).eq('state', 'cached'),
    )
    .order('desc')
    .take(12)
  for (const row of fallback) {
    if (!seenIds.has(row._id)) {
      seenIds.add(row._id)
      candidates.push(row)
    }
  }
  if (!candidates.length) return null
  let recipientChecked: boolean | undefined
  for (const row of candidates) {
    if (
      row.generation === intent.generation ||
      row.sourceSlug !== intent.sourceSlug ||
      active.job.sourceSlug !== row.sourceSlug ||
      row.jurisdictionSlug !== intent.jurisdictionSlug ||
      row.stage !== intent.stage ||
      row.wireModel !== intent.wireModel ||
      row.readerVersion !== intent.readerVersion ||
      row.packetKey !== intent.packetKey ||
      row.evidenceDigest !== intent.evidenceDigest ||
      row.bindingDigest !== intent.bindingDigest ||
      row.promptDigest !== intent.promptDigest ||
      row.fingerprint !== intent.fingerprint ||
      !row.responseJson ||
      !row.responseDigest ||
      row.settledAt === undefined ||
      row.settledAt > now
    )
      continue
    const source = await getGeneration(ctx, row.generation)
    if (
      !source ||
      source.mode === 'replay' ||
      (source.state !== 'sealed' &&
        active.run.reuseFromGeneration !== row.generation)
    )
      continue
    recipientChecked ??= await matchesJob(ctx, active.job, intent, 'recipient')
    if (!recipientChecked) return null
    const [usage, responseDigest] = await Promise.all([
      ctx.db.get('aiUsageLogs', row.logId),
      sha256HexOfText(row.responseJson),
    ])
    if (
      usage?.scope !== 'sources' ||
      usage.outcome !== 'success' ||
      usage.settledAt !== row.settledAt ||
      usage.chargedMicros !== row.chargedMicros ||
      usage.route !== row.route ||
      usage.role !== row.role ||
      usage.requestedModel !== row.requestedModel ||
      usage.servedModel !== row.servedModel ||
      responseDigest !== row.responseDigest
    )
      continue
    return row
  }
  return null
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
  budgetMonth?: string,
) {
  const [budget, run] = await Promise.all([
    modelBudget(ctx, generation),
    getGeneration(ctx, generation),
  ])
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
  const trackMonthly = reserving
    ? budgetMonth !== undefined ||
      budget.mode === 'monitor' ||
      run?.mode === 'shadow'
    : budgetMonth !== undefined
  const month = trackMonthly
    ? (budgetMonth ?? chicagoDay(now).slice(0, 7))
    : undefined
  if (month) {
    const [monthlyRow, monthlyConfig] = await Promise.all([
      ctx.db
        .query('pipelineMonthlyCaps')
        .withIndex('by_scope_and_month', (q) =>
          q.eq('scope', 'monitor').eq('month', month),
        )
        .unique(),
      ctx.db
        .query('pipelineMonthlyConfig')
        .withIndex('by_scope', (q) => q.eq('scope', 'monitor'))
        .unique(),
    ])
    const limitMicros =
      monthlyRow?.limitMicros ??
      monthlyConfig?.limitMicros ??
      DEFAULT_MONTHLY_MONITOR_CAP_MICROS
    const nextMonthly = (monthlyRow?.chargedMicros ?? 0) + delta
    if (reserving && nextMonthly > limitMicros) {
      reject('Monthly monitoring AI limit reached.')
    }
    if (monthlyRow) {
      await ctx.db.patch('pipelineMonthlyCaps', monthlyRow._id, {
        chargedMicros: Math.max(0, nextMonthly),
        calls: monthlyRow.calls + Number(reserving),
        updatedAt: now,
      })
    } else if (reserving) {
      await ctx.db.insert('pipelineMonthlyCaps', {
        scope: 'monitor',
        month,
        limitMicros,
        chargedMicros: Math.max(0, nextMonthly),
        calls: 1,
        updatedAt: now,
      })
    }
  }
  const buckets = [
    ['packet', packetKey, budget.packetMicros],
    ['parish', jurisdictionSlug, budget.parishMicros],
    ['stage', stage, budget.totalMicros],
  ] as const
  const rows = await Promise.all(
    buckets.map(([kind, key]) =>
      ctx.db
        .query('pipelineModelSpend')
        .withIndex('by_generation_and_kind_and_key', (q) =>
          q.eq('generation', generation).eq('kind', kind).eq('key', key),
        )
        .unique(),
    ),
  )
  for (let i = 0; i < buckets.length; i++) {
    const [kind, key, limit] = buckets[i]
    const row = rows[i]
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
  const [prior, inFlight, uncertain, heldClosed, reuse] = await Promise.all([
    lastAttempt(ctx, intent.generation, intent.callKey),
    ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_callKey_and_state', (q) =>
        q.eq('callKey', intent.callKey).eq('state', 'in_flight'),
      )
      .first(),
    ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_callKey_and_state', (q) =>
        q.eq('callKey', intent.callKey).eq('state', 'uncertain'),
      )
      .first(),
    ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_callKey_and_state', (q) =>
        q.eq('callKey', intent.callKey).eq('state', 'held_closed'),
      )
      .first(),
    ctx.db
      .query('pipelineModelUses')
      .withIndex('by_jobId_and_callKey', (q) =>
        q.eq('jobId', intent.jobId).eq('callKey', intent.callKey),
      )
      .unique(),
  ])
  if (reuse && !prior)
    reject('Recheck the approval for the previously reused request.')
  if (prior && prior.state !== 'retry' && prior.state !== 'released')
    reject('This call already has a result, hold or reservation.')
  // Starting another generation must not bypass a pending, uncertain or
  // conservatively closed bill.
  if (inFlight || uncertain || heldClosed)
    reject('An earlier charge still needs reconciliation.')
  // The other worker or a sealed prior generation may have settled after our
  // last query. Checking both inside the reservation keeps commits serializable.
  if (await peerAttempt(ctx, intent, now))
    reject('A paired monitor already recorded this request.')
  if (await sealedSourceAttempt(ctx, intent, now))
    reject('A sealed or prior generation already recorded this request.')
  const [run, budget] = await Promise.all([
    getGeneration(ctx, intent.generation),
    modelBudget(ctx, intent.generation),
  ])
  const budgetMonth =
    run?.mode === 'shadow' || budget?.mode === 'monitor'
      ? chicagoDay(now).slice(0, 7)
      : undefined
  await changeModelSpend(ctx, intent, micros, now, charge.remaining, budgetMonth)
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
    ...(budgetMonth !== undefined && { budgetMonth }),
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
    undefined,
    attempt.budgetMonth,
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
