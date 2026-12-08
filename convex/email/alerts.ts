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
// same mutation that queues the send, so a rerun never sends twice. An
// instant email can list several receipts but keeps one key per receipt, so
// a receipt never reaches the same subscriber twice.

export const INSTANT_MIN_HEAT = 80
// Wider than the 15-minute cron, so one missed run loses nothing.
export const INSTANT_WINDOW_MS = 2 * 60 * 60 * 1000
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const WEEKLY_MAX_RECEIPTS = 10
const INSTANT_MAX_RECEIPTS = 10
const PLAN_BATCH = 50
const FOLLOWS_PER_TARGET = 500

const alertReceipt = v.object({
  slug: v.string(),
  headline: v.string(),
  moneySummary: v.string(),
  tldrBullets: v.array(v.string()),
  sourceUrl: v.string(),
})
type AlertReceiptRow = Infer<typeof alertReceipt>

// One delivery row: its key and the receipts it covers.
const delivery = v.object({
  idempotencyKey: v.string(),
  receiptIds: v.array(v.id('receipts')),
})
type Delivery = Infer<typeof delivery>

const job = v.object({
  deliveries: v.array(delivery),
  subscriberId: v.id('emailSubscribers'),
  encryptedAddress: v.string(),
  receipts: v.array(alertReceipt),
})
export type Job = Infer<typeof job>

function toAlertReceipt(receipt: Doc<'receipts'>): AlertReceiptRow {
  return {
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

async function wasSent(ctx: QueryCtx, idempotencyKey: string) {
  const sent = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_idempotencyKey', (q) =>
      q.eq('idempotencyKey', idempotencyKey),
    )
    .first()
  return sent !== null
}

// Returns the subscriber, or null when they should get no mail or already
// got any of these.
async function openJob(
  ctx: QueryCtx,
  subscriberId: Id<'emailSubscribers'>,
  idempotencyKeys: string[],
): Promise<Doc<'emailSubscribers'> | null> {
  for (const key of idempotencyKeys) {
    if (await wasSent(ctx, key)) return null
  }
  const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
  return subscriber?.state === 'verified' ? subscriber : null
}

function byHeat(a: Doc<'receipts'>, b: Doc<'receipts'>) {
  return (
    b.citizenHeatScore - a.citizenHeatScore ||
    (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
  )
}

// One job per subscriber, listing the hot receipts they follow by place or
// tracker that they have not been sent yet.
export const instantPlan = internalQuery({
  args: { now: v.number() },
  returns: v.array(job),
  handler: async (ctx, args) => {
    const since = args.now - INSTANT_WINDOW_MS
    // Group first, so one subscriber's receipts are never split across jobs.
    const bySubscriber = new Map<
      Id<'emailSubscribers'>,
      Map<Id<'receipts'>, Doc<'receipts'>>
    >()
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
        for (const [type, key] of targets) {
          for (const follow of await followers(ctx, type, key, 'instant')) {
            const list = bySubscriber.get(follow.subscriberId) ?? new Map()
            list.set(receipt._id, receipt)
            bySubscriber.set(follow.subscriberId, list)
          }
        }
      }
    }
    const jobs: Job[] = []
    for (const [subscriberId, receipts] of bySubscriber) {
      // The key stays per receipt, so rows sent before batching still count.
      const unsent: Array<{ receipt: Doc<'receipts'>; delivery: Delivery }> = []
      for (const receipt of [...receipts.values()].sort(byHeat)) {
        const idempotencyKey = `instant:${subscriberId}:${receipt._id}`
        if (await wasSent(ctx, idempotencyKey)) continue
        unsent.push({
          receipt,
          delivery: { idempotencyKey, receiptIds: [receipt._id] },
        })
        // The rest waits for a later email.
        if (unsent.length >= INSTANT_MAX_RECEIPTS) break
      }
      if (unsent.length === 0) continue
      const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
      if (subscriber?.state !== 'verified') continue
      jobs.push({
        deliveries: unsent.map((item) => item.delivery),
        subscriberId,
        encryptedAddress: subscriber.encryptedAddress,
        receipts: unsent.map((item) => toAlertReceipt(item.receipt)),
      })
      if (jobs.length >= PLAN_BATCH) break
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
      const subscriber = await openJob(ctx, subscriberId, [idempotencyKey])
      if (!subscriber) continue
      const unique = [...new Map(receipts.map((r) => [r._id, r])).values()]
      unique.sort(byHeat)
      const listed = unique.slice(0, WEEKLY_MAX_RECEIPTS)
      jobs.push({
        deliveries: [
          { idempotencyKey, receiptIds: listed.map((receipt) => receipt._id) },
        ],
        subscriberId,
        encryptedAddress: subscriber.encryptedAddress,
        receipts: listed.map(toAlertReceipt),
      })
      if (jobs.length >= PLAN_BATCH) break
    }
    return jobs
  },
})

// Checks every key and the subscriber again, rotates the manage link, queues
// the email, and writes the delivery rows, all in one transaction. If any key
// is already sent it sends nothing, and the next plan leaves that receipt out.
export const deliver = internalMutation({
  args: {
    deliveries: v.array(delivery),
    subscriberId: v.id('emailSubscribers'),
    kind: v.union(v.literal('instant_alert'), v.literal('weekly_roundup')),
    recipient: v.string(),
    managementTokenHash: v.string(),
    subject: v.string(),
    text: v.string(),
    html: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.deliveries.length === 0) return false
    const subscriber = await openJob(
      ctx,
      args.subscriberId,
      args.deliveries.map((item) => item.idempotencyKey),
    )
    if (!subscriber) return false
    const now = Date.now()
    const rows = args.deliveries.map((item) => ({
      idempotencyKey: item.idempotencyKey,
      subscriberId: subscriber._id,
      kind: args.kind,
      receiptIds: item.receiptIds,
      createdAt: now,
      updatedAt: now,
    }))
    let to: string
    try {
      to = checkedRecipient(args.recipient)
    } catch {
      // Dev only mails its test inbox. Record the skip so it is not retried.
      for (const row of rows) {
        await ctx.db.insert('emailDeliveries', {
          ...row,
          status: 'failed',
          error: 'This deployment does not mail that recipient.',
        })
      }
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
    for (const row of rows) {
      await ctx.db.insert('emailDeliveries', {
        ...row,
        outboundId,
        status: 'queued',
      })
    }
    return true
  },
})
