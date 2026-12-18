// No-send rehearsal in a throwaway restore. This module never changes the
// production sender, subscriptions, legacy delivery rows, or scheduled jobs.
import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import { internalMutation, internalQuery } from '../_generated/server'
import type { QueryCtx, MutationCtx } from '../_generated/server'
import { weekKeyFor } from '../email/alertRuns'
import { deliveryEligibility, planDelivery } from './delivery'
import type { DeliveryTiming, DeliveryUnit, DeliveryRecord } from './delivery'
import {
  candidates,
  consent,
  fixtureAccount,
  fixtureMarker,
  suppression,
  withLegacyHistory,
} from './handoffRecords'
import type { Control, Intent, Material, Hold } from './handoffRecords'
import { handoffReason, handoffTiming, rehearsalState } from './handoffSchema'
import { isolated } from './releaseBuild'
import { releaseRow, switchRow } from './released'
import { getGeneration } from './work'

const MAX_BATCH = 10
const EXPIRY_MS = 5 * 60_000
const intentId = v.id('pipelineHandoffIntents')
const outcome = v.object({
  state: v.union(rehearsalState, v.literal('held')),
  reason: handoffReason,
  count: v.number(),
  intentId: v.optional(intentId),
})
type Outcome = Infer<typeof outcome>
const held = (reason: Hold): Outcome => ({ state: 'held', reason, count: 0 })
const report = (intent: Intent): Outcome => ({
  intentId: intent._id,
  state: intent.state,
  reason: intent.reason,
  count: 0,
})
function requireRestore() {
  if (!isolated())
    throw new Error('Handoff rehearsal requires an isolated restore.')
}
function controls(ctx: QueryCtx) {
  return ctx.db
    .query('pipelineHandoffControls')
    .withIndex('by_key', (q) => q.eq('key', 'rehearsal'))
    .unique()
}
async function pausedSwitch(ctx: QueryCtx) {
  const row = await switchRow(ctx)
  if (row?.sender !== 'paused') return null
  if (row.generation) {
    const release = await releaseRow(ctx, row.generation)
    if (!release?.rehearsal || release.state !== 'active') return null
  }
  return row
}
async function runningPair(ctx: QueryCtx, previous: string, candidate: string) {
  if (previous === candidate) return false
  const runs = await Promise.all([
    getGeneration(ctx, previous),
    getGeneration(ctx, candidate),
  ])
  return runs.every(
    (run) =>
      run?.mode === 'shadow' &&
      run.state === 'running' &&
      !run.allowPaid &&
      !run.automatic,
  )
}

// The watermark and the pair survive rollback. Old plans are fenced by
// both epochs even when the same sender comes back before the lease ends.
export const setSender = internalMutation({
  args: {
    epoch: v.number(),
    switchEpoch: v.number(),
    previous: v.string(),
    candidate: v.string(),
    sender: v.union(v.string(), v.null()),
  },
  returns: v.number(),
  handler: async (ctx, { epoch, switchEpoch, previous, candidate, sender }) => {
    requireRestore()
    const [current, gate] = await Promise.all([
      controls(ctx),
      pausedSwitch(ctx),
    ])
    if (!gate || gate.epoch !== switchEpoch || (current?.epoch ?? 0) !== epoch)
      throw new Error(
        'Pause the real sender and use the current switch and rehearsal epochs.',
      )
    if (
      current &&
      (current.previous !== previous || current.candidate !== candidate)
    )
      throw new Error('The rehearsal history pair cannot change.')
    if (sender !== null) {
      if (current?.sender)
        throw new Error('Pause the rehearsal before resuming either history.')
      if (
        ![previous, candidate].includes(sender) ||
        !(await runningPair(ctx, previous, candidate))
      )
        throw new Error('Choose one of two running offline shadow histories.')
      if (
        await ctx.db
          .query('pipelineHandoffIntents')
          .withIndex('by_state', (q) => q.eq('state', 'uncertain'))
          .first()
      )
        throw new Error('Resolve the uncertain rehearsal before resuming.')
    } else if (!current) throw new Error('Start a rehearsal before pausing it.')
    const now = Date.now()
    const value = {
      key: 'rehearsal' as const,
      epoch: epoch + 1,
      switchEpoch,
      previous,
      candidate,
      sender,
      liveFrom: current?.liveFrom ?? now,
      changedAt: now,
    }
    if (current)
      await ctx.db.replace('pipelineHandoffControls', current._id, value)
    else await ctx.db.insert('pipelineHandoffControls', value)
    return value.epoch
  },
})

export const setSuppression = internalMutation({
  args: {
    slot: v.number(),
    status: literals('clear', 'unknown', 'suppressed'),
  },
  returns: v.null(),
  handler: async (ctx, { slot, status }) => {
    requireRestore()
    if (!(await pausedSwitch(ctx)))
      throw new Error('Pause the real sender first.')
    const account = await fixtureAccount(ctx, slot)
    if (!account)
      throw new Error('The rehearsal needs one unambiguous fixture account.')
    const old = await suppression(ctx, slot)
    if (old && old.subscriberId !== account.subscriberId)
      throw new Error('Do not reuse a rehearsal slot for another account.')
    if (old?.status === status) return null
    const fields = {
      slot,
      subscriberId: account.subscriberId,
      status,
      checkedAt: Date.now(),
    }
    if (old)
      await ctx.db.replace('pipelineHandoffSuppressions', old._id, fields)
    else await ctx.db.insert('pipelineHandoffSuppressions', fields)
    return null
  },
})

function key(unit: DeliveryUnit) {
  return JSON.stringify(['event', unit.eventKey, unit.revision])
}
function editionKey(weekKey: string) {
  return JSON.stringify(['weekly', weekKey])
}
function keys(units: DeliveryUnit[], weekKey?: string) {
  const result = units.map(key)
  if (weekKey) result.push(editionKey(weekKey))
  return result
}

async function releaseClaims(
  ctx: MutationCtx,
  intent: Intent,
  reason: Hold,
): Promise<Outcome> {
  // Only a never-dispatched plan or an explicit negative transport
  // resolution can release claims. A timeout is not a resolution.
  if (
    intent.state !== 'planned' &&
    !(intent.state === 'uncertain' && reason === 'not_dispatched')
  )
    return report(intent)
  const rows = await ctx.db
    .query('pipelineHandoffClaims')
    .withIndex('by_intentId', (q) => q.eq('intentId', intent._id))
    .take(MAX_BATCH + 2)
  if (rows.length > MAX_BATCH + 1)
    throw new Error('Inconsistent rehearsal claims.')
  await Promise.all(
    rows.map((row) => ctx.db.delete('pipelineHandoffClaims', row._id)),
  )
  await ctx.db.patch('pipelineHandoffIntents', intent._id, {
    state: 'cancelled',
    reason,
    updatedAt: Date.now(),
  })
  return { state: 'cancelled', reason, count: 0, intentId: intent._id }
}

async function available(
  ctx: MutationCtx,
  control: Control,
  slot: number,
  timing: DeliveryTiming,
  required: string[],
  now: number,
  own?: Intent,
): Promise<{ prior: DeliveryRecord[]; reserved: boolean } | Hold> {
  const locks = await Promise.all(
    required.map((identity) =>
      ctx.db
        .query('pipelineHandoffClaims')
        .withIndex('by_slot_and_timing_and_key', (q) =>
          q.eq('slot', slot).eq('timing', timing).eq('key', identity),
        )
        .unique(),
    ),
  )
  if (own) {
    return locks.every((lock) => lock?.intentId === own._id)
      ? { prior: [], reserved: false }
      : 'conflict'
  }
  const prior: DeliveryRecord[] = []
  let reserved = false
  const seen = new Set<string>()
  for (let i = 0; i < required.length; i++) {
    const lock = locks[i]
    if (!lock) continue
    const intent = await ctx.db.get('pipelineHandoffIntents', lock.intentId)
    if (
      !intent ||
      intent.slot !== slot ||
      intent.timing !== timing ||
      !keys(intent.units, intent.weekKey).includes(required[i])
    )
      return 'conflict'
    if (seen.has(lock.intentId)) continue
    if (intent.state === 'uncertain') return 'ambiguous'
    if (intent.state === 'cancelled') return 'conflict'
    if (intent.state === 'planned') {
      if (
        intent.epoch !== control.epoch ||
        intent.switchEpoch !== control.switchEpoch ||
        intent.expiresAt <= now
      ) {
        await releaseClaims(
          ctx,
          intent,
          intent.expiresAt <= now ? 'expired' : 'sender_changed',
        )
        continue
      }
      reserved = true
    }
    seen.add(lock.intentId)
    if (timing === 'weekly') {
      if (!intent.weekKey) return 'conflict'
      prior.push({ timing, weekKey: intent.weekKey, units: intent.units })
    } else prior.push({ timing, units: intent.units })
  }
  return { prior, reserved }
}

async function active(ctx: QueryCtx, epoch: number): Promise<Control | Hold> {
  const [control, gate] = await Promise.all([controls(ctx), pausedSwitch(ctx)])
  if (!gate || !control?.sender) return 'paused'
  if (control.epoch !== epoch || control.switchEpoch !== gate.epoch)
    return 'sender_changed'
  return (await runningPair(ctx, control.previous, control.candidate))
    ? control
    : 'paused'
}

type Batch = {
  slot: number
  timing: DeliveryTiming
  draftIds: Id<'pipelineDrafts'>[]
  epoch: number
}
async function check(
  ctx: MutationCtx,
  input: Batch,
  own?: Intent,
): Promise<
  | Hold
  | {
      subscriberId: Id<'emailSubscribers'>
      sender: string
      switchEpoch: number
      units: Material[]
      weekKey?: string
    }
> {
  const { slot, timing, draftIds, epoch } = input
  const now = Date.now()
  const control = await active(ctx, epoch)
  if (typeof control === 'string') return control
  const sender = control.sender
  if (
    !sender ||
    (own && (own.sender !== sender || own.switchEpoch !== control.switchEpoch))
  )
    return 'sender_changed'
  const weekKey = timing === 'weekly' ? weekKeyFor(now) : undefined
  if (own && own.weekKey !== weekKey) return 'expired'
  const account = await consent(ctx, slot, now)
  if (!account || (own && own.subscriberId !== account.subscriberId))
    return 'suppressed'
  const reader = await withLegacyHistory(ctx, control, slot, account, now)
  if (!reader) return 'unresolved_delivery'
  const selected = await candidates(ctx, control, draftIds, now)
  if (typeof selected === 'string') return selected
  const { events, materials } = selected
  const locks = await available(
    ctx,
    control,
    slot,
    timing,
    keys([...materials.values()], weekKey),
    now,
    own,
  )
  if (typeof locks === 'string') return locks
  const context = {
    reader: { ...reader, delivered: [...reader.delivered, ...locks.prior] },
    sender,
    timing,
    liveFrom: control.liveFrom,
    asOf: now,
    mappings: [],
  }
  const planned = planDelivery(events, context)
  if (planned.conflicts) return 'conflict'
  if (!planned.units.length) {
    if (locks.reserved) return 'already_reserved'
    const reason = deliveryEligibility(
      events.find((e) => e.generation === sender) ?? null,
      context,
    ).reason
    return reason === 'duplicate' ||
      reason === 'edition_used' ||
      reason === 'unresolved_delivery'
      ? reason
      : own
        ? 'consent_changed'
        : 'ineligible'
  }
  const units = planned.units.map((u) => materials.get(u.eventKey)!)
  // A stale plan cannot gain a new event or acquire a different revision.
  // Cancel the batch and plan again if even one original member changed.
  if (own) {
    if (units.length !== own.units.length) return 'stale_evidence'
    const priorByKey = new Map(own.units.map((old) => [old.eventKey, old]))
    for (const u of units) {
      const old = priorByKey.get(u.eventKey)
      if (
        !old ||
        old.revision !== u.revision ||
        old.materialDigest !== u.materialDigest ||
        old.change !== u.change ||
        old.matterKey !== u.matterKey ||
        old.draftId !== u.draftId ||
        old.peerId !== u.peerId
      )
        return 'stale_evidence'
    }
  }
  return {
    sender,
    switchEpoch: control.switchEpoch,
    subscriberId: account.subscriberId,
    units,
    ...(weekKey && { weekKey }),
  }
}

export const plan = internalMutation({
  args: {
    slot: v.number(),
    epoch: v.number(),
    timing: handoffTiming,
    draftIds: v.array(v.id('pipelineDrafts')),
  },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    requireRestore()
    if (!args.draftIds.length || args.draftIds.length > MAX_BATCH)
      throw new Error('Choose one to ten sender drafts.')
    const batch = await check(ctx, args)
    if (typeof batch === 'string') return held(batch)
    const { timing, slot, epoch } = args
    const now = Date.now()
    const id = await ctx.db.insert('pipelineHandoffIntents', {
      ...batch,
      slot,
      timing,
      epoch,
      state: 'planned',
      reason: 'reserved',
      plannedAt: now,
      expiresAt: now + EXPIRY_MS,
      updatedAt: now,
    })
    await Promise.all(
      keys(batch.units, batch.weekKey).map((identity) =>
        ctx.db.insert('pipelineHandoffClaims', {
          slot,
          timing,
          key: identity,
          intentId: id,
        }),
      ),
    )
    return {
      intentId: id,
      state: 'planned',
      reason: 'reserved',
      count: batch.units.length,
    }
  },
})

export const simulate = internalMutation({
  args: { intentId, transport: literals('accepted', 'unknown') },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    requireRestore()
    const intent = await ctx.db.get('pipelineHandoffIntents', args.intentId)
    if (!intent) return held('conflict')
    if (intent.state !== 'planned') return report(intent)
    const now = Date.now()
    if (intent.expiresAt <= now) return releaseClaims(ctx, intent, 'expired')
    const current = await check(
      ctx,
      {
        slot: intent.slot,
        epoch: intent.epoch,
        timing: intent.timing,
        draftIds: intent.units.map((u) => u.draftId),
      },
      intent,
    )
    if (typeof current === 'string') return releaseClaims(ctx, intent, current)
    const unknown = args.transport === 'unknown'
    const state = unknown ? 'uncertain' : 'rehearsed'
    const reason = unknown ? 'ambiguous' : 'rehearsed'
    await ctx.db.patch('pipelineHandoffIntents', intent._id, {
      state,
      reason,
      updatedAt: now,
    })
    if (unknown) {
      const control = await controls(ctx)
      if (!control) throw new Error('Missing rehearsal state.')
      await ctx.db.patch('pipelineHandoffControls', control._id, {
        epoch: control.epoch + 1,
        sender: null,
        changedAt: now,
      })
    }
    return {
      state,
      reason,
      count: unknown ? 0 : current.units.length,
      intentId: intent._id,
    }
  },
})
export const cancel = internalMutation({
  args: { intentId },
  returns: outcome,
  handler: async (ctx, args) => {
    requireRestore()
    const intent = await ctx.db.get('pipelineHandoffIntents', args.intentId)
    return intent ? releaseClaims(ctx, intent, 'cancelled') : held('conflict')
  },
})
export const resolve = internalMutation({
  args: { intentId, decision: literals('confirmed', 'not_dispatched') },
  returns: outcome,
  handler: async (ctx, args): Promise<Outcome> => {
    requireRestore()
    const [paused, current, intent] = await Promise.all([
      pausedSwitch(ctx),
      controls(ctx),
      ctx.db.get('pipelineHandoffIntents', args.intentId),
    ])
    if (!paused || current?.sender !== null)
      throw new Error('Only reconcile transport while both senders are paused.')
    if (!intent) return held('conflict')
    if (intent.state !== 'uncertain') return report(intent)
    if (args.decision === 'not_dispatched')
      return releaseClaims(ctx, intent, args.decision)
    await ctx.db.patch('pipelineHandoffIntents', intent._id, {
      state: 'rehearsed',
      reason: 'confirmed',
      updatedAt: Date.now(),
    })
    return {
      state: 'rehearsed',
      reason: 'confirmed',
      count: 0,
      intentId: intent._id,
    }
  },
})
export const inspect = internalQuery({
  args: { slot: v.number() },
  returns: v.object({
    epoch: v.number(),
    switchEpoch: v.number(),
    active: v.boolean(),
    uncertainId: v.optional(intentId),
    intents: v.array(outcome),
  }),
  handler: async (ctx, { slot }) => {
    requireRestore()
    fixtureMarker(slot)
    const [current, gate, uncertain, rows] = await Promise.all([
      controls(ctx),
      switchRow(ctx),
      ctx.db
        .query('pipelineHandoffIntents')
        .withIndex('by_state', (q) => q.eq('state', 'uncertain'))
        .first(),
      ctx.db
        .query('pipelineHandoffIntents')
        .withIndex('by_slot_and_plannedAt', (q) => q.eq('slot', slot))
        .order('desc')
        .take(20),
    ])
    const epoch = current?.epoch ?? 0
    return {
      epoch,
      switchEpoch: gate?.epoch ?? 0,
      active: typeof (await active(ctx, epoch)) !== 'string',
      uncertainId: uncertain?._id,
      intents: rows.map(report),
    }
  },
})
