import type { OutboundId } from '@agentmail/convex'
import { isCalendarDay } from '../../src/lib/chicago-day'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { agentmail } from '../email/agentmail'
import { weekKeyFor } from '../email/alertRuns'
import { mapReceiptDeliveries } from './delivery'
import type {
  DeliveryRecord,
  ReceiptMapping,
  SyntheticReader,
} from './delivery'
import {
  deliveryReceiptMapping,
  legacyDeliveryRecord,
  loadVerifiedFollows,
  validTimestamp,
} from './deliveryHistory'
import { canRetire, hasSuppression, STATUS_RETENTION } from './liveDelivery'
import type { Permit } from './liveDelivery'
import { keyFor } from './matterEvidence'
import { SHA256_HEX } from './work'

type Subscriber = Doc<'emailSubscribers'>
type Delivery = Doc<'emailDeliveries'>
type Box = Doc<'pipelineDeliveryOutbox'>
const MAX_HISTORY = 200
const MAX_RECEIPTS = 20
const MAX_STATUS_CHECKS = 40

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
  const [rows, saved] = await Promise.all([
    ctx.db
      .query('emailDeliveries')
      .withIndex('by_subscriberId_and_createdAt', (q) =>
        q.eq('subscriberId', subscriberId),
      )
      .order('desc')
      .take(MAX_HISTORY + 1),
    ctx.db
      .query('pipelineDeliveryLegacy')
      .withIndex('by_subscriberId', (q) => q.eq('subscriberId', subscriberId))
      .take(MAX_HISTORY + 1),
  ])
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
    if (!validTimestamp(row.createdAt, now) || keys.has(row.idempotencyKey))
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
    if (
      row.kind === 'instant_alert' &&
      row.receiptIds.length === 0 &&
      row.idempotencyKey.startsWith('v3:instant:')
    ) {
      continue
    }
    const weeklyPrefix = 'weekly:' + subscriberId + ':'
    if (
      row.kind === 'weekly_roundup' &&
      row.receiptIds.length === 0 &&
      row.idempotencyKey.startsWith(weeklyPrefix)
    ) {
      const weekKey = row.idempotencyKey.slice(weeklyPrefix.length)
      if (
        !isCalendarDay(weekKey) ||
        new Date(weekKey).getUTCDay() !== 1 ||
        weekKey > weekKeyFor(row.createdAt)
      )
        return null
      delivered.push({
        timing: 'weekly',
        weekKey,
        units: [{ eventKey: 'v3:' + row._id, revision: 'v3:' + row._id }],
      })
      continue
    }
    const old = legacyDeliveryRecord(row)
    if (!old) return null
    const linkedReceiptIds: Id<'receipts'>[] = []
    for (const id of row.receiptIds) {
      if (checked.has(id)) {
        if (checked.get(id)?.state === 'linked') linkedReceiptIds.push(id)
        continue
      }
      if (checked.size >= MAX_RECEIPTS) continue
      const match = await deliveryReceiptMapping(ctx, id, [
        permit.shadow,
        permit.generation,
      ])
      checked.set(id, match)
      if (match.state === 'linked') linkedReceiptIds.push(id)
    }
    if (!linkedReceiptIds.length) {
      if (old.timing === 'weekly') {
        if (
          !isCalendarDay(old.weekKey) ||
          new Date(old.weekKey).getUTCDay() !== 1
        )
          return null
        delivered.push({
          timing: 'weekly',
          weekKey: old.weekKey,
          units: [
            { eventKey: 'legacy:' + row._id, revision: 'legacy:' + row._id },
          ],
        })
      }
      continue
    }
    const partial: DeliveryRecord =
      old.timing === 'weekly'
        ? {
            timing: 'weekly',
            weekKey: old.weekKey,
            receiptIds: linkedReceiptIds,
          }
        : { timing: 'instant', receiptIds: linkedReceiptIds }
    const translated = mapReceiptDeliveries(
      { slot: 1, state: 'verified', follows: [], delivered: [partial] },
      [...checked.values()].filter((m) => m.state === 'linked'),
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
    !validTimestamp(account.verifiedAt, now) ||
    !validTimestamp(account.createdAt, account.verifiedAt) ||
    !SHA256_HEX.test(account.addressHash) ||
    !account.encryptedAddress
  )
    return null
  const [accounts, suppressed, loaded] = await Promise.all([
    ctx.db
      .query('emailSubscribers')
      .withIndex('by_addressHash', (q) =>
        q.eq('addressHash', account.addressHash),
      )
      .take(2),
    hasSuppression(ctx, account),
    loadVerifiedFollows(
      ctx,
      subscriberId,
      account.verifiedAt,
      account.verifiedAt,
      now,
    ),
  ])
  if (accounts.length !== 1 || suppressed || !loaded) return null
  const { follows, choices } = loaded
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
    const [row, account, box] = await Promise.all([
      ctx.db.get('emailDeliveries', ack.deliveryId),
      ctx.db.get('emailSubscribers', ack.subscriberId),
      ctx.db
        .query('pipelineDeliveryOutbox')
        .withIndex('by_deliveryId', (q) => q.eq('deliveryId', ack.deliveryId))
        .unique(),
    ])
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
