import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import { JURISDICTION_SLUGS } from '../validators'
import { agentmail, checkedRecipient, updatesInboxId } from './agentmail'
import { MANAGEMENT_TOKEN_TTL_MS } from './subscriptions'

// Instant alerts for high-heat receipts and a Monday roundup. Both are
// idempotent: emailDeliveries.idempotencyKey is checked and written in the
// same mutation that queues the send, so a rerun never sends twice.

export const INSTANT_MIN_HEAT = 80
// Wider than the 15-minute cron, so one missed run loses nothing.
export const INSTANT_WINDOW_MS = 2 * 60 * 60 * 1000
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const WEEKLY_MAX_RECEIPTS = 10
const PLAN_BATCH = 50
const FOLLOWS_PER_TARGET = 500

const alertReceipt = v.object({
  receiptId: v.id('receipts'),
  slug: v.string(),
  headline: v.string(),
  moneySummary: v.string(),
  tldrBullets: v.array(v.string()),
  sourceUrl: v.string(),
})
type AlertReceiptRow = Infer<typeof alertReceipt>

const job = v.object({
  idempotencyKey: v.string(),
  subscriberId: v.id('emailSubscribers'),
  encryptedAddress: v.string(),
  receipts: v.array(alertReceipt),
})
export type Job = Infer<typeof job>

function toAlertReceipt(receipt: Doc<'receipts'>): AlertReceiptRow {
  return {
    receiptId: receipt._id,
    slug: receipt.slug,
    headline: receipt.headline,
    moneySummary: receipt.moneyImpact.summary,
    tldrBullets: receipt.tldrBullets,
    sourceUrl: receipt.citations[0]?.url ?? '',
  }
}

async function recentVerified(
  ctx: QueryCtx,
  jurisdiction: (typeof JURISDICTION_SLUGS)[number],
  since: number,
) {
  return await ctx.db
    .query('receipts')
    .withIndex('by_reviewState_and_jurisdictionSlug_and_publishedAt', (q) =>
      q
        .eq('reviewState', 'verified')
        .eq('jurisdictionSlug', jurisdiction)
        .gte('publishedAt', since),
    )
    .order('desc')
    .take(50)
}

// Follows that get this kind of email. A 'both' follow gets each one.
async function followers(
  ctx: QueryCtx,
  targetType: 'jurisdiction' | 'tracker',
  targetKey: string,
  kind: 'instant' | 'weekly',
) {
  const rows: Doc<'follows'>[] = []
  for (const cadence of [kind, 'both'] as const) {
    rows.push(
      ...(await ctx.db
        .query('follows')
        .withIndex('by_targetType_and_targetKey_and_cadence', (q) =>
          q
            .eq('targetType', targetType)
            .eq('targetKey', targetKey)
            .eq('cadence', cadence),
        )
        .take(FOLLOWS_PER_TARGET)),
    )
  }
  return rows
}

// Returns the subscriber, or null when they should get no mail or already
// got this one.
async function openJob(
  ctx: QueryCtx,
  subscriberId: Id<'emailSubscribers'>,
  idempotencyKey: string,
): Promise<Doc<'emailSubscribers'> | null> {
  const sent = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_idempotencyKey', (q) =>
      q.eq('idempotencyKey', idempotencyKey),
    )
    .first()
  if (sent) return null
  const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
  return subscriber?.state === 'verified' ? subscriber : null
}

// One job per subscriber per hot receipt they follow, by place or tracker.
export const instantPlan = internalQuery({
  args: { now: v.number() },
  returns: v.array(job),
  handler: async (ctx, args) => {
    const since = args.now - INSTANT_WINDOW_MS
    const jobs: Job[] = []
    for (const jurisdiction of JURISDICTION_SLUGS) {
      for (const receipt of await recentVerified(ctx, jurisdiction, since)) {
        if (receipt.citizenHeatScore < INSTANT_MIN_HEAT) continue
        const targets: Array<['jurisdiction' | 'tracker', string]> = [
          ['jurisdiction', receipt.jurisdictionSlug],
        ]
        for (const trackerId of receipt.trackerIds) {
          const tracker = await ctx.db.get('trackers', trackerId)
          if (tracker) targets.push(['tracker', tracker.slug])
        }
        const subscriberIds = new Set<Id<'emailSubscribers'>>()
        for (const [type, key] of targets) {
          for (const follow of await followers(ctx, type, key, 'instant')) {
            subscriberIds.add(follow.subscriberId)
          }
        }
        for (const subscriberId of subscriberIds) {
          const idempotencyKey = `instant:${subscriberId}:${receipt._id}`
          const subscriber = await openJob(ctx, subscriberId, idempotencyKey)
          if (!subscriber) continue
          jobs.push({
            idempotencyKey,
            subscriberId,
            encryptedAddress: subscriber.encryptedAddress,
            receipts: [toAlertReceipt(receipt)],
          })
          if (jobs.length >= PLAN_BATCH) return jobs
        }
      }
    }
    return jobs
  },
})

// One job per subscriber with weekly or both follows and something new to
// read.
export const weeklyPlan = internalQuery({
  args: { now: v.number(), weekKey: v.string() },
  returns: v.array(job),
  handler: async (ctx, args) => {
    const since = args.now - WEEK_MS
    const bySubscriber = new Map<Id<'emailSubscribers'>, Doc<'receipts'>[]>()
    const add = (follows: Doc<'follows'>[], receipts: Doc<'receipts'>[]) => {
      if (receipts.length === 0) return
      for (const follow of follows) {
        const list = bySubscriber.get(follow.subscriberId) ?? []
        list.push(...receipts)
        bySubscriber.set(follow.subscriberId, list)
      }
    }
    for (const jurisdiction of JURISDICTION_SLUGS) {
      const follows = await followers(
        ctx,
        'jurisdiction',
        jurisdiction,
        'weekly',
      )
      if (follows.length === 0) continue
      add(follows, await recentVerified(ctx, jurisdiction, since))
    }
    for (const tracker of await ctx.db.query('trackers').take(50)) {
      const follows = await followers(ctx, 'tracker', tracker.slug, 'weekly')
      if (follows.length === 0) continue
      const links = await ctx.db
        .query('trackerReceipts')
        .withIndex('by_trackerId_and_publishedAt', (q) =>
          q.eq('trackerId', tracker._id).gte('publishedAt', since),
        )
        .order('desc')
        .take(50)
      const receipts = []
      for (const link of links) {
        const receipt = await ctx.db.get('receipts', link.receiptId)
        if (receipt?.reviewState === 'verified') receipts.push(receipt)
      }
      add(follows, receipts)
    }
    const jobs: Job[] = []
    for (const [subscriberId, receipts] of bySubscriber) {
      const idempotencyKey = `weekly:${subscriberId}:${args.weekKey}`
      const subscriber = await openJob(ctx, subscriberId, idempotencyKey)
      if (!subscriber) continue
      const unique = [...new Map(receipts.map((r) => [r._id, r])).values()]
      unique.sort(
        (a, b) =>
          b.citizenHeatScore - a.citizenHeatScore ||
          (b.publishedAt ?? 0) - (a.publishedAt ?? 0),
      )
      jobs.push({
        idempotencyKey,
        subscriberId,
        encryptedAddress: subscriber.encryptedAddress,
        receipts: unique.slice(0, WEEKLY_MAX_RECEIPTS).map(toAlertReceipt),
      })
      if (jobs.length >= PLAN_BATCH) break
    }
    return jobs
  },
})

// Checks the key and the subscriber again, rotates the manage link, queues
// the email, and writes the delivery row, all in one transaction.
export const deliver = internalMutation({
  args: {
    idempotencyKey: v.string(),
    subscriberId: v.id('emailSubscribers'),
    kind: v.union(v.literal('instant_alert'), v.literal('weekly_roundup')),
    receiptIds: v.array(v.id('receipts')),
    recipient: v.string(),
    managementTokenHash: v.string(),
    subject: v.string(),
    text: v.string(),
    html: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const subscriber = await openJob(
      ctx,
      args.subscriberId,
      args.idempotencyKey,
    )
    if (!subscriber) return false
    const now = Date.now()
    const row = {
      idempotencyKey: args.idempotencyKey,
      subscriberId: subscriber._id,
      kind: args.kind,
      receiptIds: args.receiptIds,
      createdAt: now,
      updatedAt: now,
    }
    let to: string
    try {
      to = checkedRecipient(args.recipient)
    } catch {
      // Dev only mails its test inbox. Record the skip so it is not retried.
      await ctx.db.insert('emailDeliveries', {
        ...row,
        status: 'failed',
        error: 'This deployment does not mail that recipient.',
      })
      return false
    }
    const outboundId = await agentmail.sendMessage(ctx, updatesInboxId(), {
      to,
      subject: args.subject,
      text: args.text,
      html: args.html,
      labels: ['public-parish', args.kind],
    })
    // Rotate the manage token only after AgentMail accepts the message so a
    // failed enqueue cannot invalidate an earlier working opt-out link.
    await ctx.db.patch('emailSubscribers', subscriber._id, {
      managementTokenHash: args.managementTokenHash,
      managementTokenExpiresAt: now + MANAGEMENT_TOKEN_TTL_MS,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(
      MANAGEMENT_TOKEN_TTL_MS,
      internal.email.management.expireManagementToken,
      {
        subscriberId: subscriber._id,
        managementTokenHash: args.managementTokenHash,
      },
    )
    await ctx.db.insert('emailDeliveries', {
      ...row,
      outboundId,
      status: 'queued',
    })
    return true
  },
})
