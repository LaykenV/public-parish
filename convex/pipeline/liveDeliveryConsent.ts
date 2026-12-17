import type { OutboundId } from '@agentmail/convex'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { agentmail } from '../email/agentmail'
import { weekKeyFor } from '../email/alertRuns'
import { MAX_FOLLOWS_PER_SUBSCRIBER } from '../email/subscriptions'
import { mapReceiptDeliveries } from './delivery'
import type {
  DeliveryFollow,
  DeliveryRecord,
  ReceiptMapping,
  SyntheticReader,
} from './delivery'
import { deliveryReceiptMapping } from './deliveryHistory'
import { canRetire, hasSuppression, STATUS_RETENTION } from './liveDelivery'
import type { Permit } from './liveDelivery'
import { keyFor } from './matterEvidence'

type Subscriber = Doc<'emailSubscribers'>
type Delivery = Doc<'emailDeliveries'>
type Box = Doc<'pipelineDeliveryOutbox'>
const MAX_HISTORY = 200
const MAX_RECEIPTS = 20
const MAX_STATUS_CHECKS = 40

function timestamp(value: number | undefined, now: number): value is number {
  return (
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= now
  )
}

export async function suppress(
  ctx: MutationCtx,
  account: Subscriber,
  reason: Doc<'pipelineDeliveryHolds'>['reason'],
) {
  const { addressHash, _id: subscriberId } = account
  const prior = await ctx.db
    .query('pipelineDeliveryHolds')
    .withIndex('by_addressHash', (q) => q.eq('addressHash', addressHash))
    .first()
  if (!prior)
    await ctx.db.insert('pipelineDeliveryHolds', {
      subscriberId,
      addressHash,
      reason,
      heldAt: Date.now(),
    })
}

// The component owns the signed webhook state, including failures that arrive
// after "sent". Never infer success from the absence of an outbound row.
export async function refreshStatus(
  ctx: MutationCtx,
  account: Subscriber,
  row: Delivery,
  box: Box | null,
  now: number,
) {
  if (
    row.subscriberId !== account._id ||
    (box &&
      (box.deliveryId !== row._id ||
        box.subscriberId !== row.subscriberId ||
        !box.outboundId ||
        box.outboundId !== row.outboundId))
  )
    return false
  if (row.status === 'failed' || box?.state === 'failed') {
    await suppress(ctx, account, 'failed')
    return false
  }
  if (!row.outboundId) return !box && row.status === 'sent'
  const ack = await ctx.db
    .query('pipelineDeliveryAcknowledgements')
    .withIndex('by_deliveryId', (q) => q.eq('deliveryId', row._id))
    .unique()
  if (
    ack &&
    (ack.subscriberId !== account._id ||
      ack.addressHash !== account.addressHash ||
      ack.outboundId !== row.outboundId)
  )
    return false
  if (ack?.retired)
    return !!ack.acceptedAt && row.createdAt < now - STATUS_RETENTION
  const outbound = await agentmail.status(ctx, row.outboundId as OutboundId)
  const status = outbound?.status
  if (!status || status === 'pending') {
    // This is the first check after the component has removed a known,
    // acknowledged ID. A missed month or an unconfirmed send cannot retire.
    if (!status && ack && canRetire(ack.acceptedAt, row.createdAt, now)) {
      await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
        retired: true,
        checkedAt: now,
        nextAt: undefined,
      })
      return true
    }
    if (ack)
      await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
        checkedAt: now,
        nextAt: now + 60 * 60_000,
      })
    if (
      box &&
      box.state !== 'uncertain' &&
      (!status || now - row.createdAt > 30 * 60_000)
    )
      await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
        state: 'uncertain',
        updatedAt: now,
      })
    return false
  }
  if (status !== 'sent' && status !== 'delivered') {
    await suppress(ctx, account, status)
    if (ack)
      await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
        checkedAt: now,
        nextAt: undefined,
      })
    if (box) {
      await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
        state: 'failed',
        updatedAt: now,
      })
      await ctx.db.patch('emailDeliveries', row._id, {
        status: 'failed',
        updatedAt: now,
      })
    }
    return false
  }
  if (!ack || !ack.acceptedAt || !ack.nextAt || ack.nextAt <= now) {
    const values = {
      subscriberId: account._id,
      addressHash: account.addressHash,
      deliveryId: row._id,
      outboundId: row.outboundId,
      checkedAt: now,
      acceptedAt: now,
      nextAt: now + 12 * 60 * 60_000,
      retired: false,
    }
    if (ack)
      await ctx.db.replace('pipelineDeliveryAcknowledgements', ack._id, values)
    else await ctx.db.insert('pipelineDeliveryAcknowledgements', values)
  }
  if (box && (box.state !== 'sent' || row.status !== 'sent')) {
    await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
      state: 'sent',
      updatedAt: now,
    })
    await ctx.db.patch('emailDeliveries', row._id, {
      status: 'sent',
      updatedAt: now,
    })
  }
  return true
}

function asLegacy(row: Delivery): DeliveryRecord | null {
  const { receiptIds, subscriberId, idempotencyKey } = row
  if (row.kind === 'instant_alert')
    return receiptIds.length === 1 &&
      idempotencyKey === 'instant:' + subscriberId + ':' + receiptIds[0]
      ? { timing: 'instant', receiptIds }
      : null
  const prefix = 'weekly:' + subscriberId + ':'
  const weekKey = idempotencyKey.slice(prefix.length)
  return row.kind === 'weekly_roundup' &&
    idempotencyKey.startsWith(prefix) &&
    weekKey <= weekKeyFor(row.createdAt) &&
    receiptIds.length > 0 &&
    receiptIds.length <= 10 &&
    new Set(receiptIds).size === receiptIds.length
    ? { timing: 'weekly', weekKey, receiptIds }
    : null
}

function unitKeys(units: readonly { eventKey: string; revision: string }[]) {
  return JSON.stringify(units.map((u) => [u.eventKey, u.revision]).sort())
}

// Check past editions in both histories. An edited/deleted receipt, a changed
// mapping, an incomplete page or any uncertain transport blocks the account.
async function history(
  ctx: MutationCtx,
  permit: Permit,
  account: Subscriber,
  now: number,
) {
  const subscriberId = account._id
  const rows = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_subscriberId_and_createdAt', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .take(MAX_HISTORY + 1)
  const saved = await ctx.db
    .query('pipelineDeliveryLegacy')
    .withIndex('by_subscriberId', (q) => q.eq('subscriberId', subscriberId))
    .take(MAX_HISTORY + 1)
  const previous = new Map(saved.map((v) => [v.deliveryId, v]))
  if (
    rows.length > MAX_HISTORY ||
    saved.length > MAX_HISTORY ||
    saved.length !== previous.size
  )
    return null
  const keys = new Set<string>()
  const checked = new Map<Id<'receipts'>, ReceiptMapping>()
  const delivered: DeliveryRecord[] = []
  const pending: Omit<
    Doc<'pipelineDeliveryLegacy'>,
    '_id' | '_creationTime'
  >[] = []
  let checks = 0
  for (const row of rows) {
    if (!timestamp(row.createdAt, now) || keys.has(row.idempotencyKey))
      return null
    keys.add(row.idempotencyKey)
    const box = await ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_deliveryId', (q) => q.eq('deliveryId', row._id))
      .unique()
    if (
      row.outboundId &&
      (row.createdAt >= now - STATUS_RETENTION || row.status !== 'sent') &&
      ++checks > MAX_STATUS_CHECKS
    )
      return null
    if (!(await refreshStatus(ctx, account, row, box, now))) return null
    if (box) {
      if (
        box.timing === 'weekly' &&
        row.idempotencyKey !== 'weekly:' + subscriberId + ':' + box.edition
      )
        return null
      continue
    }
    if (row.kind !== 'instant_alert' && row.kind !== 'weekly_roundup') continue
    const old = asLegacy(row)
    if (!old) return null
    for (const id of row.receiptIds) {
      if (checked.has(id)) continue
      if (checked.size >= MAX_RECEIPTS) return null
      const match = await deliveryReceiptMapping(ctx, id, [
        permit.shadow,
        permit.generation,
      ])
      if (match.state !== 'linked') return null
      checked.set(id, match)
    }
    const translated = mapReceiptDeliveries(
      { slot: 1, state: 'verified', follows: [], delivered: [old] },
      [...checked.values()],
    )
    const mapped = translated?.delivered[0]
    if (!mapped || !('units' in mapped)) return null
    const prior = previous.get(row._id)
    const weekKey = mapped.timing === 'weekly' ? mapped.weekKey : undefined
    if (prior) {
      if (
        prior.timing !== mapped.timing ||
        prior.weekKey !== weekKey ||
        JSON.stringify(prior.receiptIds) !== JSON.stringify(row.receiptIds) ||
        unitKeys(prior.units) !== unitKeys(mapped.units)
      )
        return null
      previous.delete(row._id)
    } else
      pending.push({
        subscriberId,
        deliveryId: row._id,
        timing: mapped.timing,
        weekKey,
        receiptIds: row.receiptIds,
        units: [...mapped.units],
      })
    delivered.push(mapped)
  }
  if (previous.size) return null
  for (const link of pending)
    await ctx.db.insert('pipelineDeliveryLegacy', link)
  return delivered
}

export async function consent(
  ctx: MutationCtx,
  permit: Permit,
  subscriberId: Id<'emailSubscribers'>,
  now: number,
) {
  const account = await ctx.db.get('emailSubscribers', subscriberId)
  if (
    !account ||
    account.state !== 'verified' ||
    account.unsubscribedAt !== undefined ||
    !timestamp(account.verifiedAt, now) ||
    !timestamp(account.createdAt, account.verifiedAt) ||
    !/^[a-f0-9]{64}$/.test(account.addressHash) ||
    !account.encryptedAddress
  )
    return null
  const accounts = await ctx.db
    .query('emailSubscribers')
    .withIndex('by_addressHash', (q) =>
      q.eq('addressHash', account.addressHash),
    )
    .take(2)
  if (accounts.length !== 1) return null
  if (await hasSuppression(ctx, account)) return null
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
      createdAt < account.verifiedAt
    )
      return null
    seen.add(key)
    const since = Math.max(account.verifiedAt, updatedAt)
    if (row.targetType === 'matter') {
      if (
        !row.changes.length ||
        !row.question.trim() ||
        new Set(row.changes).size !== row.changes.length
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
  const delivered = await history(ctx, permit, account, now)
  if (!delivered) return null
  // One reader per planning transaction. Subscriber IDs never become part
  // of the pure eligibility function, or of any digest in a public payload.
  const reader: SyntheticReader = {
    slot: 1,
    state: 'verified',
    follows,
    delivered,
  }
  const consentHash = await keyFor(
    subscriberId,
    account.addressHash,
    account.encryptedAddress,
    account.verifiedAt,
    choices,
  )
  return { reader, consentHash, account }
}

// Follow pending IDs and late failures through the component's retention
// window. A paused sender never queues new mail during reconciliation.
export async function observeDue(ctx: MutationCtx, now: number) {
  const due = await ctx.db
    .query('pipelineDeliveryAcknowledgements')
    .withIndex('by_nextAt', (q) => q.gte('nextAt', 0).lte('nextAt', now))
    .take(12)
  for (const ack of due) {
    const row = await ctx.db.get('emailDeliveries', ack.deliveryId)
    const account = await ctx.db.get('emailSubscribers', ack.subscriberId)
    const box = await ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_deliveryId', (q) => q.eq('deliveryId', ack.deliveryId))
      .unique()
    if (
      !row ||
      !account ||
      account.addressHash !== ack.addressHash ||
      row.subscriberId !== account._id ||
      row.outboundId !== ack.outboundId ||
      row.status === 'failed' ||
      box?.state === 'failed'
    ) {
      await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
        nextAt: undefined,
      })
      if (account && account.addressHash === ack.addressHash)
        await suppress(ctx, account, 'unknown')
      continue
    }
    await refreshStatus(ctx, account, row, box, now)
  }
}
