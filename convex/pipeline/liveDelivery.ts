// Authorization is independent of publishing. A release may have a perfectly
// useful website and no delivery permit, including every offline restore.
import type { OutboundId } from '@agentmail/convex'
import { agentmail } from '../email/agentmail'
import { env } from '../_generated/server'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { keyFor } from './matterEvidence'
import { releaseRow, switchRow } from './released'
import { getGeneration } from './work'

export type Permit = Doc<'pipelineDeliveryPermits'>
type Authorization = Pick<
  Permit,
  'epoch' | 'generation' | 'shadow' | 'liveFrom'
>

export function productionMailSite() {
  return (
    env.CONVEX_SITE_URL === 'https://befitting-flamingo-587.convex.site' &&
    env.CONVEX_CLOUD_URL === 'https://befitting-flamingo-587.convex.cloud' &&
    env.PUBLIC_SITE_URL?.replace(/\/$/, '') === 'https://www.publicparish.com'
  )
}

function configured() {
  return (
    productionMailSite() &&
    !!env.AGENTMAIL_API_KEY.trim() &&
    env.AGENTMAIL_API_KEY !== 'no-sends' &&
    !!env.AGENTMAIL_WEBHOOK_SECRET?.trim() &&
    !!env.AGENTMAIL_UPDATES_INBOX_ID?.trim() &&
    !!env.EMAIL_ADDRESS_HMAC_KEY?.trim() &&
    !!env.EMAIL_ENCRYPTION_KEY?.trim()
  )
}

// The digest uses the epoch BEFORE resume. Even pausing and resuming the
// same generation requires fresh approval. No config or secret enters it.
export function senderHash(args: Authorization, releaseApprovalHash: string) {
  return keyFor(
    'public-parish-delivery-v2',
    args.epoch,
    args.generation,
    args.shadow,
    args.liveFrom,
    releaseApprovalHash,
  )
}

function history(ctx: QueryCtx, epoch: number) {
  return ctx.db
    .query('pipelineSwitchHistory')
    .withIndex('by_epoch', (q) => q.eq('epoch', epoch))
    .unique()
}

async function reviewed(ctx: QueryCtx, args: Authorization, now: number) {
  const { generation, shadow, liveFrom } = args
  if (
    !configured() ||
    !Number.isSafeInteger(liveFrom) ||
    liveFrom <= 0 ||
    liveFrom > now ||
    !Number.isSafeInteger(args.epoch) ||
    args.epoch < 1 ||
    generation === shadow
  )
    return null
  const row = await releaseRow(ctx, generation)
  if (
    !row ||
    row.state !== 'active' ||
    row.rehearsal ||
    !row.activatedAt ||
    row.activatedAt > now ||
    row.phase !== 'done' ||
    row.problems.length ||
    !row.visible
  )
    return null
  const releaseApproval = row.approvalHash ?? row.digest
  const [approval, book, monitor, mark] = await Promise.all([
    senderHash(args, releaseApproval),
    getGeneration(ctx, generation),
    getGeneration(ctx, shadow),
    ctx.db
      .query('pipelineWatermarks')
      .withIndex('by_generation', (q) => q.eq('generation', shadow))
      .unique(),
  ])
  if (
    book?.mode !== 'backfill' ||
    book.state !== 'sealed' ||
    monitor?.mode !== 'shadow' ||
    monitor.state === 'paused' ||
    monitor.startedAt > liveFrom
  )
    return null
  return {
    approval,
    releaseApproval,
    shadowThrough: mark?.through ?? 0,
    shadowPass: mark?.pass ?? 0,
  }
}

export async function authorizeSender(
  ctx: MutationCtx,
  args: Authorization,
): Promise<string> {
  const now = Date.now()
  const [live, proof] = await Promise.all([
    switchRow(ctx),
    reviewed(ctx, args, now),
  ])
  if (
    !proof ||
    !live ||
    live.sender !== 'paused' ||
    live.generation !== args.generation ||
    live.epoch !== args.epoch ||
    live.changedAt > now
  )
    throw new Error(
      'The approved released sender, monitor or switch position is unavailable.',
    )
  const transition = await history(ctx, live.epoch)
  if (
    !transition ||
    transition.sender !== 'paused' ||
    transition.to !== live.generation ||
    transition.at !== live.changedAt
  )
    throw new Error('The sender has no matching paused transition.')
  const prior = await ctx.db
    .query('pipelineDeliveryPermits')
    .withIndex('by_epoch')
    .order('desc')
    .first()
  if (prior && prior.epoch >= live.epoch)
    throw new Error('Sender epoch already used.')
  // Only a direct, newly approved successor may retain the old clock. A
  // rollback, stop, gap in coverage or monitor replacement starts afresh.
  if (
    args.liveFrom < live.changedAt &&
    (!prior ||
      transition.action !== 'activate' ||
      transition.reviewHash !== proof.releaseApproval ||
      transition.from !== prior.generation ||
      live.previous !== prior.generation ||
      prior.epoch + 1 !== live.epoch ||
      prior.shadow !== args.shadow ||
      prior.shadowThrough !== proof.shadowThrough ||
      prior.shadowPass !== proof.shadowPass ||
      args.liveFrom !== prior.liveFrom)
  )
    throw new Error(
      'Earlier observations need an explicitly carried, uninterrupted live cutoff.',
    )
  await ctx.db.insert('pipelineDeliveryPermits', {
    generation: args.generation,
    shadow: args.shadow,
    liveFrom: args.liveFrom,
    epoch: live.epoch + 1,
    authorizedAt: now,
    previous: live.previous,
    ...proof,
  })
  return proof.approval
}

export async function activePermit(
  ctx: QueryCtx,
  epoch?: number,
): Promise<Permit | null> {
  if (!configured()) return null
  const live = await switchRow(ctx)
  if (
    !live?.generation ||
    live.sender !== 'released' ||
    (epoch !== undefined && live.epoch !== epoch)
  )
    return null
  const [permit, audit] = await Promise.all([
    ctx.db
      .query('pipelineDeliveryPermits')
      .withIndex('by_epoch', (q) => q.eq('epoch', live.epoch))
      .unique(),
    history(ctx, live.epoch),
  ])
  if (
    !permit ||
    permit.generation !== live.generation ||
    permit.previous !== live.previous ||
    permit.authorizedAt !== live.changedAt ||
    permit.liveFrom > permit.authorizedAt ||
    audit?.action !== 'resume' ||
    audit.to !== live.generation ||
    audit.from !== live.generation ||
    audit.sender !== 'released' ||
    audit.reviewHash !== permit.approval ||
    audit.at !== live.changedAt
  )
    return null
  const proof = await reviewed(
    ctx,
    { ...permit, epoch: live.epoch - 1 },
    Date.now(),
  )
  return proof &&
    proof.approval === permit.approval &&
    proof.releaseApproval === permit.releaseApproval &&
    proof.shadowPass === permit.shadowPass &&
    proof.shadowThrough === permit.shadowThrough
    ? permit
    : null
}

// Legacy instant keys name receipt IDs. Never turn that sender back on with
// in-flight mail, or while a released alert might reappear in its time window.
// Weekly uses the existing subscriber + Chicago Monday key in both senders.
export async function assertLegacyResume(ctx: QueryCtx) {
  const [queued, uncertain, recent] = await Promise.all([
    ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_state_and_updatedAt', (q) => q.eq('state', 'queued'))
      .first(),
    ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_state_and_updatedAt', (q) => q.eq('state', 'uncertain'))
      .first(),
    ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_timing_and_createdAt', (q) =>
        q.eq('timing', 'instant').gte('createdAt', Date.now() - 7 * 86_400_000),
      )
      .take(51),
  ])
  if (queued || uncertain)
    throw new Error(
      'Reconcile outstanding released mail before restoring the legacy sender.',
    )
  if (recent.length > 50 || recent.some((r) => r.outboundId))
    throw new Error(
      'The previous sender can still select a released instant alert.',
    )
}

export async function hasSuppression(
  ctx: QueryCtx,
  subscriber: Pick<Doc<'emailSubscribers'>, 'addressHash'>,
) {
  return !!(await ctx.db
    .query('pipelineDeliveryHolds')
    .withIndex('by_addressHash', (q) =>
      q.eq('addressHash', subscriber.addressHash),
    )
    .first())
}

// The component clears bodies after an hour and retains status for another
// 30 days. Successful delivery must actually have been seen near that date.
export const STATUS_RETENTION = 30 * 86_400_000 + 3_600_000
export function canRetire(
  acceptedAt: number | undefined,
  createdAt: number,
  now: number,
) {
  return (
    !!acceptedAt &&
    acceptedAt >= createdAt + STATUS_RETENTION - 2 * 86_400_000 &&
    acceptedAt <= now &&
    createdAt < now - STATUS_RETENTION
  )
}

// The legacy sender may take over while released mail is still in the
// webhook window. Check that same outbound status here, even if its last
// recorded observation was successful. Never enqueue just because the
// released reconciliation worker has been paused.
export async function isDeliveryHeld(
  ctx: QueryCtx,
  now: number,
  subscriber: Pick<Doc<'emailSubscribers'>, '_id' | 'addressHash'>,
) {
  const [suppressed, recent] = await Promise.all([
    hasSuppression(ctx, subscriber),
    ctx.db
      .query('pipelineDeliveryAcknowledgements')
      .withIndex('by_subscriberId_and_retired', (q) =>
        q.eq('subscriberId', subscriber._id).eq('retired', false),
      )
      .take(41),
  ])
  if (suppressed || recent.length > 40) return true
  const rows = await Promise.all(
    recent.map((ack) => ctx.db.get('emailDeliveries', ack.deliveryId)),
  )
  for (let i = 0; i < recent.length; i++) {
    const ack = recent[i]
    const row = rows[i]
    if (
      !row ||
      row.outboundId !== ack.outboundId ||
      row.subscriberId !== subscriber._id ||
      row.status === 'failed' ||
      ack.addressHash !== subscriber.addressHash
    )
      return true
    const status = await agentmail.status(ctx, ack.outboundId as OutboundId)
    if (!status && canRetire(ack.acceptedAt, row.createdAt, now)) continue
    if (status?.status !== 'sent' && status?.status !== 'delivered') return true
  }
  return false
}
