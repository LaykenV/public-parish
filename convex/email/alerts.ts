import { isDeliveryHeld } from '../pipeline/liveDelivery'
import { legacySender } from '../pipeline/released'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { PLACE_LABELS } from '../../src/lib/labels'
import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import { receiptDisplay } from '../../src/lib/receipt-display'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { env, internalMutation, internalQuery } from '../_generated/server'
import { ALL_JURISDICTIONS_KEY, JURISDICTION_SLUGS } from '../validators'
import { agentmail, checkedRecipient, updatesInboxId } from './agentmail'
import { instantBatchEmail, weeklyEmail } from './alertEmails'
import { MANAGEMENT_TOKEN_TTL_MS } from './subscriptions'

// Instant alerts for high-heat receipts and a Monday roundup. Both are
// idempotent: emailDeliveries.idempotencyKey is checked and written in the
// same mutation that queues the send, so a rerun never sends twice. An
// instant email can list several receipts but keeps one key per receipt, so
// a receipt never reaches the same subscriber twice.

export const INSTANT_MIN_HEAT = 80
// Wider than the 15-minute cron, so one missed run loses nothing.
export const INSTANT_WINDOW_MS = 2 * 60 * 60 * 1000
// Historical agendas/minutes older than this never trigger instant alert
// bursts when a new source is onboarded; they still appear in feeds, Ask,
// trackers, and the Monday weekly roundup.
export const STALE_INSTANT_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const WEEKLY_MAX_RECEIPTS = 10
const INSTANT_MAX_RECEIPTS = 10
const PLAN_BATCH = 50
const FOLLOWS_PER_TARGET = 500

export const planPhase = v.union(
  v.literal('targeted'),
  v.literal('all_primary'),
  v.literal('all_both'),
)
export type PlanPhase = Infer<typeof planPhase>

const alertReceipt = v.object({
  slug: v.string(),
  headline: v.string(),
  place: v.string(),
  status: v.string(),
  moneySummary: v.string(),
  tldrBullets: v.array(v.string()),
  sourceUrl: v.string(),
})
export type AlertReceipt = Infer<typeof alertReceipt>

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

const planPage = v.object({
  jobs: v.array(job),
  nextPhase: planPhase,
  nextCursor: v.union(v.string(), v.null()),
  done: v.boolean(),
})
export type PlanPage = Infer<typeof planPage>

function eligible(receipt: Doc<'receipts'>, today: string) {
  if (receipt.reviewState !== 'verified' || receipt.publishedAt === undefined)
    return false
  const display = receiptDisplay(receipt, today)
  // Keep a verified decision even when a later step on that receipt expired.
  return !(display.notice && display.inactive)
}

export function toAlertReceipt(
  receipt: Pick<
    Doc<'receipts'>,
    | 'slug'
    | 'headline'
    | 'jurisdictionSlug'
    | 'status'
    | 'nextDeadline'
    | 'publishedAt'
    | 'moneyImpact'
    | 'tldrBullets'
    | 'citations'
  >,
  today: string,
): AlertReceipt {
  const display = receiptDisplay(receipt, today)
  return {
    slug: receipt.slug,
    headline: receipt.headline,
    place: PLACE_LABELS[receipt.jurisdictionSlug],
    status: [display.status, display.note].filter(Boolean).join(' · '),
    moneySummary: display.inactive ? '' : receipt.moneyImpact.summary,
    tldrBullets: display.inactive ? [] : receipt.tldrBullets,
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

async function subscriberFollowsAll(
  ctx: QueryCtx,
  subscriberId: Id<'emailSubscribers'>,
  kind: 'instant' | 'weekly',
): Promise<boolean> {
  const row = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q
        .eq('subscriberId', subscriberId)
        .eq('targetType', 'jurisdiction')
        .eq('targetKey', ALL_JURISDICTIONS_KEY),
    )
    .unique()
  return row !== null && (row.cadence === kind || row.cadence === 'both')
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
  now: number,
  subscriberId: Id<'emailSubscribers'>,
  idempotencyKeys: string[],
): Promise<Doc<'emailSubscribers'> | null> {
  for (const key of idempotencyKeys) {
    if (await wasSent(ctx, key)) return null
  }
  const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
  if (
    subscriber?.state !== 'verified' ||
    subscriber.unsubscribedAt !== undefined ||
    (await isDeliveryHeld(ctx, now, subscriber))
  )
    return null
  return subscriber
}

function byHeat(a: Doc<'receipts'>, b: Doc<'receipts'>) {
  return (
    b.citizenHeatScore - a.citizenHeatScore ||
    (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
  )
}

function isStaleDocumentDate(
  publishedDate: string | undefined,
  cutoffDay: string,
): boolean {
  return isCalendarDay(publishedDate) && publishedDate < cutoffDay
}

async function buildInstantJob(
  ctx: QueryCtx,
  now: number,
  subscriberId: Id<'emailSubscribers'>,
  receipts: ReadonlyArray<Doc<'receipts'>>,
  today: string,
): Promise<{ job: Job; hasMoreReceipts: boolean } | null> {
  const unsent: Array<{ receipt: Doc<'receipts'>; delivery: Delivery }> = []
  let hasMoreReceipts = false
  for (const receipt of receipts) {
    const idempotencyKey = `instant:${subscriberId}:${receipt._id}`
    if (await wasSent(ctx, idempotencyKey)) continue
    if (unsent.length >= INSTANT_MAX_RECEIPTS) {
      hasMoreReceipts = true
      break
    }
    unsent.push({
      receipt,
      delivery: { idempotencyKey, receiptIds: [receipt._id] },
    })
  }
  if (unsent.length === 0) return null
  const subscriber = await openJob(ctx, now, subscriberId, [])
  if (!subscriber) return null
  return {
    job: {
      deliveries: unsent.map((item) => item.delivery),
      subscriberId,
      encryptedAddress: subscriber.encryptedAddress,
      receipts: unsent.map((item) => toAlertReceipt(item.receipt, today)),
    },
    hasMoreReceipts,
  }
}

function instantCutoff(today: string) {
  // Subtract calendar days, including weeks with a clock change.
  return new Date(Date.parse(today) - STALE_INSTANT_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

async function collectFreshHotReceipts(
  ctx: QueryCtx,
  now: number,
  today: string,
) {
  const since = now - INSTANT_WINDOW_MS
  const staleCutoffDay = instantCutoff(today)
  const docDates = new Map<Id<'sourceDocuments'>, string | undefined>()
  const allHot: Doc<'receipts'>[] = []
  for (const jurisdiction of JURISDICTION_SLUGS) {
    for (const receipt of await recentVerified(ctx, jurisdiction, since)) {
      if (
        receipt.citizenHeatScore < INSTANT_MIN_HEAT ||
        !eligible(receipt, today)
      )
        continue
      if (!docDates.has(receipt.documentId)) {
        const doc = await ctx.db.get('sourceDocuments', receipt.documentId)
        docDates.set(receipt.documentId, doc?.publishedDate)
      }
      if (
        isStaleDocumentDate(docDates.get(receipt.documentId), staleCutoffDay)
      ) {
        continue
      }
      allHot.push(receipt)
    }
  }
  allHot.sort(byHeat)
  return allHot
}

// Cursor-paginated instant alert planner:
// 1. 'targeted': place and tracker followers (merging with 'all' if they hold both).
// 2. 'all_primary': native paginated scan of 'all' followers with cadence='instant'.
// 3. 'all_both': native paginated scan of 'all' followers with cadence='both'.
// Every 'all_*' page reads at most PLAN_BATCH follow rows and always advances
// its cursor even when every row on that page was already sent.
export const instantPlan = internalQuery({
  args: {
    now: v.number(),
    asOf: v.optional(v.number()),
    phase: v.optional(planPhase),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: planPage,
  handler: async (ctx, args): Promise<PlanPage> => {
    if (!(await legacySender(ctx)))
      return { jobs: [], nextPhase: 'all_both', nextCursor: null, done: true }
    const phase: PlanPhase = args.phase ?? 'targeted'
    const today = chicagoDay(args.asOf ?? args.now)
    const allHot = await collectFreshHotReceipts(ctx, args.now, today)
    if (allHot.length === 0) {
      return { jobs: [], nextPhase: 'all_both', nextCursor: null, done: true }
    }

    if (phase === 'targeted') {
      const trackerSlugs = new Map<Id<'trackers'>, string | null>()
      const bySubscriber = new Map<
        Id<'emailSubscribers'>,
        Map<Id<'receipts'>, Doc<'receipts'>>
      >()
      for (const receipt of allHot) {
        const targets: Array<['jurisdiction' | 'tracker', string]> = [
          ['jurisdiction', receipt.jurisdictionSlug],
        ]
        for (const trackerId of receipt.trackerIds) {
          let slug = trackerSlugs.get(trackerId)
          if (slug === undefined) {
            slug = (await ctx.db.get('trackers', trackerId))?.slug ?? null
            trackerSlugs.set(trackerId, slug)
          }
          if (slug !== null) targets.push(['tracker', slug])
        }
        for (const [type, key] of targets) {
          for (const follow of await followers(ctx, type, key, 'instant')) {
            const list = bySubscriber.get(follow.subscriberId) ?? new Map()
            list.set(receipt._id, receipt)
            bySubscriber.set(follow.subscriberId, list)
          }
        }
      }
      const jobs: Job[] = []
      let hasMoreTargeted = false
      let anyHasMoreReceipts = false
      for (const [subscriberId, receipts] of bySubscriber) {
        const merged = (await subscriberFollowsAll(
          ctx,
          subscriberId,
          'instant',
        ))
          ? allHot
          : [...receipts.values()].sort(byHeat)
        const built = await buildInstantJob(
          ctx,
          args.now,
          subscriberId,
          merged,
          today,
        )
        if (!built) continue
        if (jobs.length >= PLAN_BATCH) {
          hasMoreTargeted = true
          break
        }
        if (built.hasMoreReceipts) anyHasMoreReceipts = true
        jobs.push(built.job)
      }
      if (hasMoreTargeted || anyHasMoreReceipts) {
        return { jobs, nextPhase: 'targeted', nextCursor: null, done: false }
      }
      return { jobs, nextPhase: 'all_primary', nextCursor: null, done: false }
    }

    const cadence = phase === 'all_primary' ? 'instant' : 'both'
    const page = await ctx.db
      .query('follows')
      .withIndex('by_targetType_and_targetKey_and_cadence', (q) =>
        q
          .eq('targetType', 'jurisdiction')
          .eq('targetKey', ALL_JURISDICTIONS_KEY)
          .eq('cadence', cadence),
      )
      .paginate({ numItems: PLAN_BATCH, cursor: args.cursor ?? null })

    const jobs: Job[] = []
    let anyHasMoreReceipts = false
    for (const follow of page.page) {
      const built = await buildInstantJob(
        ctx,
        args.now,
        follow.subscriberId,
        allHot,
        today,
      )
      if (!built) continue
      if (built.hasMoreReceipts) anyHasMoreReceipts = true
      jobs.push(built.job)
    }

    if (anyHasMoreReceipts) {
      return {
        jobs,
        nextPhase: phase,
        nextCursor: args.cursor ?? null,
        done: false,
      }
    }

    if (!page.isDone) {
      return {
        jobs,
        nextPhase: phase,
        nextCursor: page.continueCursor,
        done: false,
      }
    }
    if (phase === 'all_primary') {
      return { jobs, nextPhase: 'all_both', nextCursor: null, done: false }
    }
    return { jobs, nextPhase: 'all_both', nextCursor: null, done: true }
  },
})

// Cursor-paginated weekly roundup planner. Computes the statewide top 10 once
// per page and paginates 'all' followers with native Convex cursors so
// subscriber 501+ and 1,501+ never get dropped or hit transaction read caps.
export const weeklyPlan = internalQuery({
  args: {
    now: v.number(),
    asOf: v.optional(v.number()),
    weekKey: v.string(),
    phase: v.optional(planPhase),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: planPage,
  handler: async (ctx, args): Promise<PlanPage> => {
    if (!(await legacySender(ctx)))
      return { jobs: [], nextPhase: 'all_both', nextCursor: null, done: true }
    const phase: PlanPhase = args.phase ?? 'targeted'
    const today = chicagoDay(args.asOf ?? args.now)
    const since = args.now - WEEK_MS
    const allWeek = new Map<Id<'receipts'>, Doc<'receipts'>>()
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
      const receipts = (await recentVerified(ctx, jurisdiction, since)).filter(
        (receipt) => eligible(receipt, today),
      )
      for (const receipt of receipts) allWeek.set(receipt._id, receipt)
      if (phase === 'targeted' && receipts.length > 0) {
        const follows = await followers(
          ctx,
          'jurisdiction',
          jurisdiction,
          'weekly',
        )
        if (follows.length > 0) add(follows, receipts)
      }
    }

    if (phase === 'targeted') {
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
          if (receipt && eligible(receipt, today)) {
            receipts.push(receipt)
            allWeek.set(receipt._id, receipt)
          }
        }
        add(follows, receipts)
      }
    }

    const topAll = [...allWeek.values()]
      .sort(byHeat)
      .slice(0, WEEKLY_MAX_RECEIPTS)

    if (topAll.length === 0) {
      return { jobs: [], nextPhase: 'all_both', nextCursor: null, done: true }
    }

    if (phase === 'targeted') {
      const jobs: Job[] = []
      let hasMoreTargeted = false
      for (const [subscriberId, receipts] of bySubscriber) {
        const idempotencyKey = `weekly:${subscriberId}:${args.weekKey}`
        const subscriber = await openJob(ctx, args.now, subscriberId, [
          idempotencyKey,
        ])
        if (!subscriber) continue
        if (jobs.length >= PLAN_BATCH) {
          hasMoreTargeted = true
          break
        }
        const combined = (await subscriberFollowsAll(
          ctx,
          subscriberId,
          'weekly',
        ))
          ? [...receipts, ...topAll]
          : receipts
        const unique = [...new Map(combined.map((r) => [r._id, r])).values()]
        unique.sort(byHeat)
        const listed = unique.slice(0, WEEKLY_MAX_RECEIPTS)
        jobs.push({
          deliveries: [
            {
              idempotencyKey,
              receiptIds: listed.map((receipt) => receipt._id),
            },
          ],
          subscriberId,
          encryptedAddress: subscriber.encryptedAddress,
          receipts: listed.map((receipt) => toAlertReceipt(receipt, today)),
        })
      }
      if (hasMoreTargeted) {
        return { jobs, nextPhase: 'targeted', nextCursor: null, done: false }
      }
      return { jobs, nextPhase: 'all_primary', nextCursor: null, done: false }
    }

    const cadence = phase === 'all_primary' ? 'weekly' : 'both'
    const page = await ctx.db
      .query('follows')
      .withIndex('by_targetType_and_targetKey_and_cadence', (q) =>
        q
          .eq('targetType', 'jurisdiction')
          .eq('targetKey', ALL_JURISDICTIONS_KEY)
          .eq('cadence', cadence),
      )
      .paginate({ numItems: PLAN_BATCH, cursor: args.cursor ?? null })

    const jobs: Job[] = []
    for (const follow of page.page) {
      const idempotencyKey = `weekly:${follow.subscriberId}:${args.weekKey}`
      const subscriber = await openJob(ctx, args.now, follow.subscriberId, [
        idempotencyKey,
      ])
      if (!subscriber) continue
      jobs.push({
        deliveries: [
          {
            idempotencyKey,
            receiptIds: topAll.map((receipt) => receipt._id),
          },
        ],
        subscriberId: follow.subscriberId,
        encryptedAddress: subscriber.encryptedAddress,
        receipts: topAll.map((receipt) => toAlertReceipt(receipt, today)),
      })
    }

    if (!page.isDone) {
      return {
        jobs,
        nextPhase: phase,
        nextCursor: page.continueCursor,
        done: false,
      }
    }
    if (phase === 'all_primary') {
      return { jobs, nextPhase: 'all_both', nextCursor: null, done: false }
    }
    return { jobs, nextPhase: 'all_both', nextCursor: null, done: true }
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
    managementToken: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.deliveries.length === 0 || !(await legacySender(ctx))) return false
    const v3Config = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (v3Config?.readerMode === 'v3') return false
    const now = Date.now()
    const subscriber = await openJob(
      ctx,
      now,
      args.subscriberId,
      args.deliveries.map((item) => item.idempotencyKey),
    )
    if (!subscriber) return false
    // The plan can be held over midnight or outlive a correction. Read the
    // current records in the enqueue transaction. Never update a queued email.
    const today = chicagoDay(now)
    const receipts: AlertReceipt[] = []
    const current: Delivery[] = []
    for (const planned of args.deliveries) {
      const receiptIds: Id<'receipts'>[] = []
      for (const id of planned.receiptIds) {
        const receipt = await ctx.db.get('receipts', id)
        if (!receipt || !eligible(receipt, today)) continue
        if (args.kind === 'instant_alert') {
          if (receipt.citizenHeatScore < INSTANT_MIN_HEAT) continue
          const doc = await ctx.db.get('sourceDocuments', receipt.documentId)
          if (isStaleDocumentDate(doc?.publishedDate, instantCutoff(today)))
            continue
        }
        receiptIds.push(id)
        receipts.push(toAlertReceipt(receipt, today))
      }
      if (receiptIds.length) current.push({ ...planned, receiptIds })
    }
    if (!receipts.length) return false
    const buildEmail =
      args.kind === 'instant_alert' ? instantBatchEmail : weeklyEmail
    const email = buildEmail(
      env.CONVEX_SITE_URL,
      receipts,
      args.managementToken,
    )
    const rows = current.map((item) => ({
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
      ...email,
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
