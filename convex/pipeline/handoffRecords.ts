// Load only a numbered fixture in the offline restore. No caller supplies
// an account ID, address, delivery history, evidence or clock.
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { weekKeyFor } from '../email/alertRuns'
import { MAX_FOLLOWS_PER_SUBSCRIBER } from '../email/subscriptions'
import { mapReceiptDeliveries } from './delivery'
import type {
  DeliveryEvent,
  DeliveryFollow,
  DeliveryRecord,
  ReceiptMapping,
  SyntheticReader,
} from './delivery'
import {
  deliveryEventForDraft,
  deliveryReceiptMapping,
} from './deliveryHistory'

export type Control = Doc<'pipelineHandoffControls'>
export type Intent = Doc<'pipelineHandoffIntents'>
export type Material = Intent['units'][number]
export type Hold = Intent['reason']

export function fixtureMarker(slot: number) {
  if (!Number.isSafeInteger(slot) || slot < 1)
    throw new Error('Use a numbered rehearsal fixture.')
  // A colon can never occur in the digest of a real subscriber.
  return 'handoff:isolated:' + slot
}

export function suppression(ctx: QueryCtx, slot: number) {
  return ctx.db
    .query('pipelineHandoffSuppressions')
    .withIndex('by_slot', (q) => q.eq('slot', slot))
    .unique()
}

function timestamp(value: number | undefined, now: number): value is number {
  return (
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= now
  )
}

export async function fixtureAccount(ctx: QueryCtx, slot: number) {
  const accounts = await ctx.db
    .query('emailSubscribers')
    .withIndex('by_addressHash', (q) =>
      q.eq('addressHash', fixtureMarker(slot)),
    )
    .take(2)
  if (accounts.length !== 1) return null
  const { _id: subscriberId, state, verifiedAt, unsubscribedAt } = accounts[0]
  return { subscriberId, state, verifiedAt, unsubscribedAt }
}

export async function consent(ctx: QueryCtx, slot: number, now: number) {
  const account = await fixtureAccount(ctx, slot)
  if (!account) return null
  const { subscriberId, state, verifiedAt, unsubscribedAt } = account
  if (
    state !== 'verified' ||
    !timestamp(verifiedAt, now) ||
    unsubscribedAt !== undefined
  )
    return null
  const check = await suppression(ctx, slot)
  if (
    check?.status !== 'clear' ||
    check.subscriberId !== subscriberId ||
    !timestamp(check.checkedAt, now)
  )
    return null
  const choices = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .take(MAX_FOLLOWS_PER_SUBSCRIBER + 1)
  if (!choices.length || choices.length > MAX_FOLLOWS_PER_SUBSCRIBER)
    return null
  const seen = new Set<string>()
  const follows: DeliveryFollow[] = []
  for (const row of choices) {
    const { targetType, targetKey, cadence, updatedAt, createdAt } = row
    const key = JSON.stringify([targetType, targetKey])
    if (
      !targetKey.trim() ||
      seen.has(key) ||
      !timestamp(createdAt, now) ||
      !timestamp(updatedAt, now) ||
      updatedAt < createdAt ||
      createdAt < verifiedAt
    )
      return null
    seen.add(key)
    // An edit is new consent. Clearing a suppression cannot replay old mail.
    const since = Math.max(updatedAt, check.checkedAt)
    if (row.targetType === 'matter') {
      if (
        !row.changes.length ||
        new Set(row.changes).size !== row.changes.length ||
        !row.question.trim()
      )
        return null
      follows.push({
        targetType: 'matter',
        targetKey,
        cadence,
        since,
        changes: row.changes,
      })
    } else
      follows.push({ targetType: row.targetType, targetKey, cadence, since })
  }
  return { subscriberId, follows }
}

// Keep transactions bounded. Exceeding the rehearsal bounds blocks the
// reader instead of silently treating an unchecked delivery as unsent.
const MAX_HISTORY = 100
const MAX_RECEIPTS = 20
type Mapping = Doc<'pipelineHandoffMappings'>
type Mapped = Omit<Mapping, '_id' | '_creationTime' | 'checkedAt'>

function edition(row: Doc<'emailDeliveries'>): DeliveryRecord | null {
  const { subscriberId, receiptIds, idempotencyKey } = row
  if (row.kind === 'instant_alert') {
    if (
      receiptIds.length !== 1 ||
      idempotencyKey !== 'instant:' + subscriberId + ':' + receiptIds[0]
    )
      return null
    return { timing: 'instant', receiptIds }
  }
  const prefix = 'weekly:' + subscriberId + ':'
  if (
    row.kind !== 'weekly_roundup' ||
    !idempotencyKey.startsWith(prefix) ||
    idempotencyKey.slice(prefix.length) > weekKeyFor(row.createdAt) ||
    !receiptIds.length ||
    receiptIds.length > 10 ||
    new Set(receiptIds).size !== receiptIds.length
  )
    return null
  return {
    timing: 'weekly',
    weekKey: idempotencyKey.slice(prefix.length),
    receiptIds,
  }
}

function sameMapping(prior: Mapping, record: Mapped) {
  return (
    prior.slot === record.slot &&
    prior.deliveryId === record.deliveryId &&
    prior.timing === record.timing &&
    prior.weekKey === record.weekKey &&
    prior.receiptIds.length === record.receiptIds.length &&
    prior.receiptIds.every((id, i) => id === record.receiptIds[i]) &&
    prior.units.length === record.units.length &&
    prior.units.every(
      (unit, i) =>
        unit.eventKey === record.units[i].eventKey &&
        unit.revision === record.units[i].revision,
    )
  )
}

export async function withLegacyHistory(
  ctx: MutationCtx,
  control: Control,
  slot: number,
  account: NonNullable<Awaited<ReturnType<typeof consent>>>,
  now: number,
): Promise<SyntheticReader | null> {
  const { subscriberId, follows } = account
  const rows = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_subscriberId_and_createdAt', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .take(MAX_HISTORY + 1)
  if (rows.length > MAX_HISTORY) return null
  const prior = await ctx.db
    .query('pipelineHandoffMappings')
    .withIndex('by_slot', (q) => q.eq('slot', slot))
    .take(MAX_HISTORY + 1)
  const saved = new Map(prior.map((m) => [m.deliveryId, m]))
  if (prior.length > MAX_HISTORY || saved.size !== prior.length) return null
  const pending: Mapped[] = []
  const checked = new Map<Id<'receipts'>, ReceiptMapping>()
  const keys = new Set<string>()
  const delivered: DeliveryRecord[] = []
  for (const row of rows) {
    if (row.kind !== 'instant_alert' && row.kind !== 'weekly_roundup') continue
    if (!timestamp(row.createdAt, now) || keys.has(row.idempotencyKey))
      return null
    keys.add(row.idempotencyKey)
    // Include queued and failed attempts. A transport error is not proof
    // that the recipient did not receive the alert.
    const old = edition(row)
    if (!old) return null
    for (const id of row.receiptIds) {
      if (checked.has(id)) continue
      if (checked.size === MAX_RECEIPTS) return null
      const match = await deliveryReceiptMapping(ctx, id, [
        control.previous,
        control.candidate,
      ])
      if (match.state !== 'linked') return null
      checked.set(id, match)
    }
    const reader = mapReceiptDeliveries(
      { slot, state: 'verified', follows, delivered: [old] },
      [...checked.values()],
    )
    const mapped = reader?.delivered.at(0)
    if (!mapped || !('units' in mapped)) return null
    const record: Mapped = {
      slot,
      deliveryId: row._id,
      receiptIds: row.receiptIds,
      timing: mapped.timing,
      ...(mapped.timing === 'weekly' ? { weekKey: mapped.weekKey } : {}),
      units: [...mapped.units].sort((a, b) =>
        a.eventKey.localeCompare(b.eventKey),
      ),
    }
    const previous = saved.get(row._id)
    if (previous && !sameMapping(previous, record)) return null
    if (!previous) {
      // The same old delivery cannot be reattributed to a second reader.
      const assigned = await ctx.db
        .query('pipelineHandoffMappings')
        .withIndex('by_deliveryId', (q) => q.eq('deliveryId', row._id))
        .first()
      if (assigned) return null
      pending.push(record)
    }
    saved.delete(row._id)
    delivered.push(mapped)
  }
  // A vanished or reclassified legacy intent also needs investigation.
  if (saved.size) return null
  for (const record of pending)
    await ctx.db.insert('pipelineHandoffMappings', {
      ...record,
      checkedAt: now,
    })
  return { slot, state: 'verified', follows, delivered }
}

// The caller chooses only sender-side draft IDs. Resolve the peer by
// revision in the database so the caller cannot omit a conflicting copy.
export async function candidates(
  ctx: QueryCtx,
  control: Control,
  ids: Id<'pipelineDrafts'>[],
  now: number,
): Promise<
  { events: DeliveryEvent[]; materials: Map<string, Material> } | Hold
> {
  const peer =
    control.sender === control.candidate ? control.previous : control.candidate
  const events: DeliveryEvent[] = []
  const materials = new Map<string, Material>()
  for (const draftId of new Set(ids)) {
    const source = await deliveryEventForDraft(ctx, draftId, now)
    if (
      !source ||
      source.generation !== control.sender ||
      !source.materialDigest ||
      source.mode !== 'shadow'
    )
      return 'stale_evidence'
    const matches = await ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', peer).eq('eventKey', source.revision),
      )
      .take(5)
    if (!matches.length || matches.length > 4) return 'conflict'
    let peerId: Id<'pipelineDrafts'> | undefined
    for (const row of matches) {
      const other = await deliveryEventForDraft(ctx, row._id, now)
      if (!other || other.mode !== 'shadow') return 'stale_evidence'
      if (
        other.eventKey !== source.eventKey ||
        other.revision !== source.revision ||
        other.matterKey !== source.matterKey ||
        other.change !== source.change ||
        other.materialDigest !== source.materialDigest
      )
        return 'conflict'
      peerId ??= row._id
      events.push(other)
    }
    if (!peerId) return 'conflict'
    const { eventKey, revision, matterKey, change, materialDigest } = source
    const prior = materials.get(eventKey)
    if (
      prior &&
      (prior.revision !== revision || prior.materialDigest !== materialDigest)
    )
      return 'conflict'
    if (!prior)
      materials.set(eventKey, {
        eventKey,
        revision,
        matterKey,
        change,
        materialDigest,
        draftId,
        peerId,
      })
    events.push(source)
  }
  return { events, materials }
}
