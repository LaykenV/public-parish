import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import { chicagoDay } from '../../src/lib/chicago-day'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { ActionCtx, MutationCtx } from '../_generated/server'
import { internalAction, internalMutation } from '../_generated/server'
import { activePermit, productionMailSite } from '../pipeline/liveDelivery'
import {
  consent,
  refreshStatus,
  observeDue,
  suppress,
} from '../pipeline/liveDeliveryConsent'
import {
  claimKey,
  editionFor,
  loadSelected,
  nextPage,
  PLAN_TTL,
  select,
} from '../pipeline/liveDeliveryPlan'
import type { Box, Progress } from '../pipeline/liveDeliveryPlan'
import { prove } from '../pipeline/liveDeliveryProof'
import { liveTiming } from '../pipeline/liveDeliverySchema'
import { agentmail, checkedRecipient, updatesInboxId } from './agentmail'
import { toAlertReceipt } from './alerts'
import { releasedTemplate } from './releasedTemplate'
import {
  createOpaqueToken,
  decryptAddress,
  hashAccessToken,
  hashAddress,
  normalizeEmail,
} from './secrets'
import { MANAGEMENT_TOKEN_TTL_MS } from './subscriptions'

const epochArg = v.optional(v.number())
const outboxArg = v.id('pipelineDeliveryOutbox')
export const advance = internalMutation({
  args: { timing: liveTiming, epoch: epochArg },
  returns: v.object({
    state: literals('off', 'next', 'ready', 'done'),
    epoch: epochArg,
    outboxId: v.optional(outboxArg),
  }),
  handler: async (ctx, args): Promise<Progress> => {
    const v3Config = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (v3Config?.readerMode === 'v3') return { state: 'off' }
    const permit = await activePermit(ctx, args.epoch)
    if (!permit) return { state: 'off' }
    if (args.epoch === undefined) await observeDue(ctx, Date.now())
    return nextPage(ctx, permit, args.timing)
  },
})

async function handoff(ctx: MutationCtx, box: Box, now: number) {
  const permit = await activePermit(ctx, box.epoch)
  if (
    !permit ||
    box.createdAt < permit.authorizedAt ||
    box.createdAt > now ||
    box.createdAt + PLAN_TTL <= now ||
    box.edition !== editionFor(box.timing, now) ||
    !box.selected.length ||
    box.outboundId ||
    box.deliveryId
  )
    return null
  const sweep = await ctx.db.get('pipelineDeliverySweeps', box.sweepId)
  if (
    !sweep ||
    sweep.epoch !== box.epoch ||
    sweep.edition !== box.edition ||
    sweep.timing !== box.timing ||
    sweep.asOf > box.createdAt
  )
    return null
  const access = await consent(ctx, permit, box.subscriberId, now)
  if (!access || access.consentHash !== box.consentHash) return null
  const candidates = await loadSelected(ctx, sweep, box.selected)
  if (!candidates) return null
  const fresh = []
  const alerts = []
  for (const saved of candidates) {
    const proof = await prove(ctx, permit, saved.publicationId, now)
    if (
      !proof ||
      proof.candidate.proofHash !== saved.proofHash ||
      proof.candidate.shadowDraftId !== saved.shadowDraftId ||
      claimKey(proof.candidate) !== claimKey(saved) ||
      proof.candidate.materialDigest !== saved.materialDigest
    )
      return null
    fresh.push({ ...saved, ...proof.candidate })
    alerts.push({
      receipt: toAlertReceipt(proof.pub, chicagoDay(now)),
      correction: proof.candidate.change === 'correction',
    })
  }
  const matches = await select(
    ctx,
    permit,
    sweep,
    box.subscriberId,
    access.reader,
    fresh,
    now,
  )
  if (JSON.stringify(matches) !== JSON.stringify(box.selected)) return null
  return { account: access.account, alerts, keys: fresh.map(claimKey) }
}

async function checkedAddress(account: Doc<'emailSubscribers'>) {
  try {
    const recipient = normalizeEmail(
      await decryptAddress(account.encryptedAddress),
    )
    if ((await hashAddress(recipient)) !== account.addressHash) return null
    return checkedRecipient(recipient)
  } catch {
    return null
  }
}

// A component enqueue and the send-once keys share one Convex transaction.
// Never catch and commit around sendMessage. A lost response after commit
// finds a non-planned outbox row and cannot call AgentMail a second time.
export const enqueue = internalMutation({
  args: { outboxId: outboxArg, manage: v.string(), unsubscribe: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const v3Config = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (v3Config?.readerMode === 'v3') return false
    const now = Date.now()
    const box = await ctx.db.get('pipelineDeliveryOutbox', args.outboxId)
    if (!box || box.state !== 'planned') return false
    const current = await handoff(ctx, box, now)
    const to = current && (await checkedAddress(current.account))
    if (!current || !to) {
      await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
        state: 'cancelled',
        updatedAt: now,
      })
      return false
    }
    if (
      args.manage === args.unsubscribe ||
      ![args.manage, args.unsubscribe].every((t) =>
        /^[A-Za-z0-9_-]{43}$/.test(t),
      )
    )
      throw new Error('Two separate secure email tokens are required.')
    const { subscriberId, timing, edition } = box
    const weekly = timing === 'weekly'
    const kind = weekly ? 'weekly_roundup' : 'instant_alert'
    const idempotencyKey = weekly
      ? 'weekly:' + subscriberId + ':' + edition
      : 'released:instant:' + box._id
    const existing = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_idempotencyKey', (q) =>
        q.eq('idempotencyKey', idempotencyKey),
      )
      .first()
    if (existing) {
      await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
        state: 'cancelled',
        updatedAt: now,
      })
      return false
    }
    const managementTokenHash = await hashAccessToken(args.manage)
    const unsubscribeTokenHash = await hashAccessToken(args.unsubscribe)
    for (const hash of [managementTokenHash, unsubscribeTokenHash]) {
      const account = await ctx.db
        .query('emailSubscribers')
        .withIndex('by_managementTokenHash', (q) =>
          q.eq('managementTokenHash', hash),
        )
        .first()
      const link = await ctx.db
        .query('emailDeliveries')
        .withIndex('by_unsubscribeTokenHash', (q) =>
          q.eq('unsubscribeTokenHash', hash),
        )
        .first()
      if (account || link) throw new Error('Use fresh email tokens.')
    }
    const email = releasedTemplate(
      current.alerts,
      weekly,
      args.manage,
      args.unsubscribe,
    )
    const outboundId = await agentmail.sendMessage(ctx, updatesInboxId(), {
      to,
      ...email,
      labels: ['public-parish', kind, 'released'],
    })
    if (!outboundId)
      throw new Error('Missing component enqueue acknowledgement.')
    const deliveryId = await ctx.db.insert('emailDeliveries', {
      subscriberId,
      kind,
      idempotencyKey,
      receiptIds: [],
      outboundId,
      unsubscribeTokenHash,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.insert('pipelineDeliveryAcknowledgements', {
      subscriberId,
      addressHash: current.account.addressHash,
      deliveryId,
      outboundId,
      nextAt: now + 60_000,
      retired: false,
    })
    await ctx.db.patch('emailSubscribers', subscriberId, {
      managementTokenHash,
      managementTokenExpiresAt: now + MANAGEMENT_TOKEN_TTL_MS,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(
      MANAGEMENT_TOKEN_TTL_MS,
      internal.email.management.expireManagementToken,
      { subscriberId, managementTokenHash },
    )
    if (weekly) current.keys.push(edition)
    for (const key of current.keys)
      await ctx.db.insert('pipelineDeliveryClaims', {
        subscriberId,
        timing,
        key,
        outboxId: box._id,
        createdAt: now,
      })
    await ctx.db.patch('pipelineDeliveryOutbox', box._id, {
      state: 'queued',
      updatedAt: now,
      outboundId,
      deliveryId,
    })
    return true
  },
})

export const hold = internalMutation({
  args: { subscriberId: v.id('emailSubscribers') },
  returns: v.null(),
  handler: async (ctx, { subscriberId }) => {
    if (!productionMailSite()) return null
    const account = await ctx.db.get('emailSubscribers', subscriberId)
    if (account) await suppress(ctx, account, 'manual')
    return null
  },
})

// Reconciliation only observes an existing outbound. It is safe to run after
// a pause or rollback. There is deliberately no resend-on-failure transition.
export const reconcile = internalMutation({
  args: { outboxId: outboxArg },
  returns: v.boolean(),
  handler: async (ctx, { outboxId }) => {
    if (!productionMailSite()) return false
    const box = await ctx.db.get('pipelineDeliveryOutbox', outboxId)
    if (!box?.deliveryId || !box.outboundId) return false
    const row = await ctx.db.get('emailDeliveries', box.deliveryId)
    const account = await ctx.db.get('emailSubscribers', box.subscriberId)
    if (!row || !account) return false
    return await refreshStatus(ctx, account, row, box, Date.now())
  },
})

type Counts = { queued: number; cancelled: number; continued: boolean }
type Dispatch = {
  timing: 'instant' | 'weekly'
  epoch?: number
  continuation?: number
}
const PAGE_LIMIT = 80
const MAX_CONTINUATIONS = 40
async function processPages(ctx: ActionCtx, args: Dispatch): Promise<Counts> {
  let epoch = args.epoch
  const result = { queued: 0, cancelled: 0, continued: false }
  const continuation = args.continuation ?? 0
  if (
    !Number.isSafeInteger(continuation) ||
    continuation < 0 ||
    continuation > MAX_CONTINUATIONS
  )
    return result
  for (let i = 0; i < PAGE_LIMIT; i++) {
    const next: Progress = await ctx.runMutation(
      internal.email.released.advance,
      { timing: args.timing, epoch },
    )
    if (next.state === 'off' || next.state === 'done' || !next.epoch)
      return result
    epoch = next.epoch
    if (next.state === 'ready' && next.outboxId) {
      const queued: boolean = await ctx.runMutation(
        internal.email.released.enqueue,
        {
          outboxId: next.outboxId,
          manage: createOpaqueToken(),
          unsubscribe: createOpaqueToken(),
        },
      )
      if (queued) result.queued++
      else result.cancelled++
    }
  }
  if (continuation < MAX_CONTINUATIONS && epoch) {
    await ctx.scheduler.runAfter(0, internal.email.released.dispatch, {
      timing: args.timing,
      epoch,
      continuation: continuation + 1,
    })
    result.continued = true
  }
  return result
}
export const dispatch = internalAction({
  args: {
    timing: liveTiming,
    epoch: epochArg,
    continuation: v.optional(v.number()),
  },
  returns: v.object({
    queued: v.number(),
    cancelled: v.number(),
    continued: v.boolean(),
  }),
  handler: processPages,
})
