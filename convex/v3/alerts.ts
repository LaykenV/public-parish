import type { OutboundId } from '@agentmail/convex'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { PLACE_LABELS } from '../../src/lib/labels'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
} from '../_generated/server'
import {
  DEVELOPMENT_RECIPIENT,
  agentmail,
  checkedRecipient,
  updatesInboxId,
} from '../email/agentmail'
import {
  INSTANT_REPLY_LINE,
  manageUrl,
  publicSiteBase,
} from '../email/alertEmails'
import type { BuiltEmail } from '../email/alertEmails'
import {
  createOpaqueToken,
  decryptAddress,
  encryptAddress,
  hashAccessToken,
  hashAddress,
  normalizeEmail,
} from '../email/secrets'
import {
  MANAGEMENT_TOKEN_TTL_MS,
  MAX_FOLLOWS_PER_SUBSCRIBER,
} from '../email/subscriptions'
import { renderEmail, safeUrl } from '../email/templates'
import { isDeliveryHeld } from '../pipeline/liveDelivery'
import { refreshStatus, suppress } from '../pipeline/liveDeliveryConsent'
import type { MatterChange } from '../validators'
import { ALL_JURISDICTIONS_KEY } from '../validators'
import { addDaysIso, chicagoTodayFromMs } from './time'
import {
  MIN_INSTANT_ALERT_PRIORITY_SCORE,
  MIN_WEEKLY_ALERT_PRIORITY_SCORE,
} from './validators'

const MAX_FOLLOWS_PER_TARGET = 500
const MAX_MATTERS_PER_EMAIL = 10
const MAX_JOBS_PER_RUN = 200
const DEFAULT_JOBS_LIMIT = 100
const MAX_CONTINUATIONS = 20
const MAX_WEEKLY_RETRIES = 2
const WEEKLY_RETRY_DELAY_MS = 60 * 60 * 1000
const RECONCILE_BATCH_SIZE = 40
const MAX_RECONCILE_CONTINUATIONS = 10
const INSTANT_WINDOW_MS = 2 * 60 * 60 * 1000
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const STALE_INSTANT_DAYS = 14
const RECENT_CORRECTION_MS = 7 * 24 * 60 * 60 * 1000
const ACK_INITIAL_NEXT_MS = 60_000
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

const DIGEST_REPLY_LINE =
  'Reply with your question and the headline of the record you mean.'
const INSTANT_WHY =
  'You chose instant alerts for the places, trackers or questions you follow.'
const WEEKLY_WHY =
  'You chose the Monday roundup for the places, trackers or questions you follow.'

const PUBLIC_ALERT_STATES = [
  'upcoming',
  'outcome_verified',
  'deferred',
  'withdrawn',
] as const

const alertCadence = v.union(v.literal('instant'), v.literal('weekly'))
type AlertCadence = Infer<typeof alertCadence>

const plannedJob = v.object({
  subscriberId: v.id('emailSubscribers'),
  encryptedAddress: v.string(),
  addressHash: v.string(),
  matterIds: v.array(v.id('v3Matters')),
  deliveryKeys: v.array(v.string()),
})

const planResult = v.object({
  skippedReason: v.optional(v.string()),
  eligibleMatters: v.number(),
  jobs: v.array(plannedJob),
  hasMore: v.boolean(),
})
type PlanResult = Infer<typeof planResult>

const deliverResult = v.object({
  status: v.union(
    v.literal('queued'),
    v.literal('skipped'),
    v.literal('failed'),
  ),
  outboundId: v.optional(v.string()),
  reason: v.optional(v.string()),
})
type DeliverResult = Infer<typeof deliverResult>

const dispatchResult = v.object({
  queued: v.number(),
  skipped: v.number(),
  failed: v.number(),
  eligibleMatters: v.number(),
  skippedReason: v.optional(v.string()),
})
type DispatchResult = Infer<typeof dispatchResult>

export function weekKeyForDay(chicagoToday: string): string {
  const date = new Date(`${chicagoToday}T00:00:00Z`)
  const daysSinceMonday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - daysSinceMonday)
  return date.toISOString().slice(0, 10)
}

function isEligibleMatter(
  matter: Doc<'v3Matters'>,
  today: string,
  horizonDay: string,
  cadence: AlertCadence = 'instant',
): boolean {
  if (
    matter.state === 'awaiting_record' ||
    matter.state === 'record_missing' ||
    matter.state === 'in_committee'
  ) {
    return false
  }
  const minPriorityScore =
    cadence === 'instant'
      ? MIN_INSTANT_ALERT_PRIORITY_SCORE
      : MIN_WEEKLY_ALERT_PRIORITY_SCORE
  if (matter.priorityScore < minPriorityScore) {
    return false
  }
  if (matter.state === 'upcoming') {
    if (matter.scheduledDay === undefined || matter.scheduledDay < today) {
      return false
    }
    if (cadence === 'instant') {
      return matter.alertEligible
    }
    return matter.scheduledDay <= horizonDay || matter.alertEligible
  }
  // Weekly roundups include verified public outcomes (outcome_verified,
  // deferred, withdrawn) meeting the quality floor even when alertEligible is
  // false; instant alerts always require both alertEligible and >= 80 priorityScore.
  if (cadence === 'weekly') {
    return true
  }
  return matter.alertEligible
}

function byPriority(a: Doc<'v3Matters'>, b: Doc<'v3Matters'>): number {
  return b.priorityScore - a.priorityScore || b.updatedAt - a.updatedAt
}

function instantDeliveryKey(
  subscriberId: Id<'emailSubscribers'>,
  matter: Pick<Doc<'v3Matters'>, 'matterKey' | 'latestEventId' | 'latestEventDay'>,
): string {
  const eventToken = matter.latestEventId ?? matter.latestEventDay
  return `v3:instant:${subscriberId}:${matter.matterKey}:${eventToken}`
}

function weeklyDeliveryKey(
  subscriberId: Id<'emailSubscribers'>,
  weekKey: string,
): string {
  return `weekly:${subscriberId}:${weekKey}`
}

async function isAlertsLive(
  ctx: QueryCtx,
): Promise<Doc<'v3CutoverConfig'> | null> {
  const config = await ctx.db
    .query('v3CutoverConfig')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()
  if (
    config === null ||
    config.readerMode !== 'v3' ||
    config.alertsMode !== 'v3_live'
  ) {
    return null
  }
  return config
}

function isUpcomingWithinHorizon(
  matter: Doc<'v3Matters'>,
  today: string,
  horizonDay: string,
): boolean {
  return (
    matter.state === 'upcoming' &&
    matter.scheduledDay !== undefined &&
    matter.scheduledDay >= today &&
    matter.scheduledDay <= horizonDay
  )
}

function isFreshForCadence(
  matter: Doc<'v3Matters'>,
  latestEvent: Doc<'v3MatterEvents'> | null,
  cadence: AlertCadence,
  today: string,
  horizonDay: string,
  now: number,
  alertsEnabledAt: number | undefined,
): boolean {
  const upcomingSoon = isUpcomingWithinHorizon(matter, today, horizonDay)
  if (cadence === 'weekly') {
    if (upcomingSoon) return true
    return latestEvent !== null && latestEvent.publishedAt >= now - WEEK_MS
  }

  const staleCutoffDay = addDaysIso(today, -STALE_INSTANT_DAYS)
  if (!upcomingSoon && matter.latestEventDay < staleCutoffDay) {
    return false
  }
  if (latestEvent === null) {
    return false
  }
  const instantFloor = Math.max(now - INSTANT_WINDOW_MS, alertsEnabledAt ?? 0)
  return latestEvent.publishedAt >= instantFloor
}

async function hasRecentMatterCorrection(
  ctx: QueryCtx,
  matter: Doc<'v3Matters'>,
  now: number,
): Promise<boolean> {
  const latestCorrection = await ctx.db
    .query('v3Corrections')
    .withIndex('by_matterId_and_createdAt', (q) => q.eq('matterId', matter._id))
    .order('desc')
    .first()
  return (
    latestCorrection !== null &&
    (latestCorrection.newEventId === matter.latestEventId ||
      latestCorrection.createdAt >= now - RECENT_CORRECTION_MS)
  )
}

async function matchesAnyFollow(
  ctx: QueryCtx,
  follows: ReadonlyArray<Doc<'follows'>>,
  matter: Doc<'v3Matters'>,
  latestEvent: Doc<'v3MatterEvents'> | null,
  now: number,
): Promise<boolean> {
  let matterFollows: Array<
    Extract<Doc<'follows'>, { targetType: 'matter' }>
  > | null = null
  for (const follow of follows) {
    if (
      follow.targetType === 'jurisdiction' &&
      (follow.targetKey === ALL_JURISDICTIONS_KEY ||
        follow.targetKey === matter.jurisdictionSlug)
    ) {
      return true
    }
    if (
      follow.targetType === 'tracker' &&
      matter.trackerSlugs.includes(follow.targetKey)
    ) {
      return true
    }
    if (
      follow.targetType === 'matter' &&
      follow.targetKey === matter.matterKey
    ) {
      matterFollows ??= []
      matterFollows.push(follow)
    }
  }
  if (!matterFollows || matterFollows.length === 0) {
    return false
  }
  const hasRecentCorrection = await hasRecentMatterCorrection(ctx, matter, now)
  return matterFollows.some((follow) =>
    matchesMatterFollowChanges(
      matter,
      latestEvent,
      hasRecentCorrection,
      follow.changes,
    ),
  )
}

async function hasDeliveryKey(
  ctx: QueryCtx,
  idempotencyKey: string,
): Promise<boolean> {
  const existing = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_idempotencyKey', (q) =>
      q.eq('idempotencyKey', idempotencyKey),
    )
    .first()
  return existing !== null
}

function isCorrectionEvent(event: Doc<'v3MatterEvents'> | null): boolean {
  if (!event) return false
  return (
    event.eventKind === 'correction' ||
    event.replacesEventId !== undefined ||
    event.correctionReason !== undefined
  )
}

function matchesMatterFollowChanges(
  matter: Doc<'v3Matters'>,
  latestEvent: Doc<'v3MatterEvents'> | null,
  hasRecentCorrection: boolean,
  changes: ReadonlyArray<MatterChange>,
): boolean {
  for (const change of changes) {
    if (
      change === 'date' &&
      (matter.state === 'upcoming' || matter.state === 'deferred')
    ) {
      return true
    }
    if (
      change === 'outcome' &&
      (matter.state === 'outcome_verified' || matter.state === 'withdrawn')
    ) {
      return true
    }
    if (
      change === 'correction' &&
      (isCorrectionEvent(latestEvent) || hasRecentCorrection)
    ) {
      return true
    }
  }
  return false
}

type V3AlertItem = {
  slug: string
  headline: string
  stamp: string
  summary: string
  matterUrl: string
  sourceUrl?: string
  isCorrection: boolean
}

function stateLabelForMatter(matter: Doc<'v3Matters'>): string {
  switch (matter.state) {
    case 'upcoming':
      return matter.scheduledDay
        ? `Upcoming · ${matter.scheduledDay}`
        : 'Upcoming'
    case 'outcome_verified':
      return 'Verified outcome'
    case 'deferred':
      return 'Deferred'
    case 'withdrawn':
      return 'Withdrawn'
    default:
      return matter.state
  }
}

function buildV3AlertItem(
  baseUrl: string,
  matter: Doc<'v3Matters'>,
  latestEvent: Doc<'v3MatterEvents'> | null,
): V3AlertItem {
  const place = PLACE_LABELS[matter.jurisdictionSlug]
  const correction = isCorrectionEvent(latestEvent)
  const headline = latestEvent?.headline || matter.title
  const rawSummary = latestEvent?.plainSummary || matter.plainSummary
  const summary = rawSummary === headline ? '' : rawSummary
  const citationUrl =
    latestEvent?.citations.find((c) => safeUrl(c.url) !== null)?.url ??
    matter.checkedSources.find((s) => s.url !== undefined && safeUrl(s.url) !== null)
      ?.url
  const sourceUrl = citationUrl ? (safeUrl(citationUrl) ?? undefined) : undefined
  return {
    slug: matter.slug,
    headline,
    stamp: [correction ? 'Correction' : '', place, stateLabelForMatter(matter)]
      .filter(Boolean)
      .join(' · '),
    summary,
    matterUrl: `${baseUrl}/matter/${encodeURIComponent(matter.slug)}`,
    sourceUrl,
    isCorrection: correction,
  }
}

function formatItemText(item: V3AlertItem): string {
  return [
    item.stamp,
    item.headline,
    item.summary,
    `Read the matter: ${item.matterUrl}`,
    item.sourceUrl ? `Official record: ${item.sourceUrl}` : '',
    `Report an error: ${item.matterUrl}#correction`,
  ]
    .filter(Boolean)
    .join('\n')
}

function buildV3AlertEmail(
  siteUrl: string,
  items: ReadonlyArray<V3AlertItem>,
  cadence: AlertCadence,
  managementToken: string,
  unsubscribeToken: string,
): BuiltEmail {
  const base = publicSiteBase(siteUrl)
  const managementHref = manageUrl(siteUrl, managementToken)
  const unsubscribeHref = `${base}/email/unsubscribe/${encodeURIComponent(unsubscribeToken)}`
  const footerLinks = [
    { label: 'Manage alerts', href: managementHref },
    { label: 'Unsubscribe', href: unsubscribeHref },
  ]
  const footerLinksText = `Manage alerts: ${managementHref}\nUnsubscribe: ${unsubscribeHref}`

  if (cadence === 'instant' && items.length === 1) {
    const item = items[0]
    const prefix = item.isCorrection ? 'Correction: ' : 'New update: '
    return {
      subject: `${prefix}${item.headline}`.replace(/[\r\n]+/g, ' ').slice(0, 150),
      text: [
        formatItemText(item),
        INSTANT_REPLY_LINE,
        INSTANT_WHY,
        footerLinksText,
      ].join('\n\n'),
      html: renderEmail({
        siteUrl: base,
        edition: 'Instant alert',
        stamp: item.stamp,
        title: item.headline,
        preview: item.summary || item.stamp,
        paragraphs: item.summary ? [item.summary] : [],
        primaryRecord: {
          receiptUrl: item.matterUrl,
          sourceUrl: item.sourceUrl,
        },
        reply: INSTANT_REPLY_LINE,
        footer: INSTANT_WHY,
        footerLinks,
      }),
    }
  }

  const weekly = cadence === 'weekly'
  const count = items.length === 1 ? '1 update' : `${items.length} updates`
  const title = weekly ? `${count} this week` : `${count} on Public Parish`
  const topHeadline = items[0]?.headline ?? count
  const why = weekly ? WEEKLY_WHY : INSTANT_WHY
  const subject = (
    weekly
      ? `Your Public Parish week: ${count}`
      : `${count}: ${topHeadline}`
  )
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 150)

  return {
    subject,
    text: [
      title,
      ...items.map(formatItemText),
      DIGEST_REPLY_LINE,
      why,
      footerLinksText,
    ].join('\n\n'),
    html: renderEmail({
      siteUrl: base,
      edition: weekly ? 'Monday roundup' : 'Instant alert',
      title,
      preview: topHeadline,
      records: items.map((item) => ({
        stamp: item.stamp,
        headline: item.headline,
        summary: item.summary,
        receiptUrl: item.matterUrl,
        sourceUrl: item.sourceUrl,
      })),
      reply: DIGEST_REPLY_LINE,
      footer: why,
      footerLinks,
    }),
  }
}

async function patchDeliveriesForOutbound(
  ctx: MutationCtx,
  primaryRow: Doc<'emailDeliveries'>,
  status: 'sent' | 'failed',
  now: number,
  error?: string,
): Promise<boolean> {
  if (!primaryRow.outboundId) return false
  const siblings = await ctx.db
    .query('emailDeliveries')
    .withIndex('by_subscriberId_and_createdAt', (q) =>
      q
        .eq('subscriberId', primaryRow.subscriberId)
        .eq('createdAt', primaryRow.createdAt),
    )
    .take(MAX_MATTERS_PER_EMAIL + 5)

  let changed = false
  let sawPrimary = false
  for (const row of siblings) {
    if (row.outboundId !== primaryRow.outboundId) continue
    if (row._id === primaryRow._id) sawPrimary = true
    if (row.status !== status) {
      await ctx.db.patch('emailDeliveries', row._id, {
        status,
        ...(error !== undefined ? { error } : {}),
        updatedAt: now,
      })
      changed = true
    }
  }
  if (!sawPrimary && primaryRow.status !== status) {
    await ctx.db.patch('emailDeliveries', primaryRow._id, {
      status,
      ...(error !== undefined ? { error } : {}),
      updatedAt: now,
    })
    changed = true
  }
  return changed
}

export const isV3ReaderActive = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const config = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    return config?.readerMode === 'v3'
  },
})

export const planV3Alerts = internalQuery({
  args: {
    now: v.number(),
    today: v.string(),
    cadence: alertCadence,
    weekKey: v.string(),
    limit: v.optional(v.number()),
  },
  returns: planResult,
  handler: async (ctx, args): Promise<PlanResult> => {
    // Fail closed before any subscriber or matter lookup unless readerMode === 'v3' && alertsMode === 'v3_live'.
    const liveConfig = await isAlertsLive(ctx)
    if (liveConfig === null) {
      return {
        skippedReason: 'paused',
        eligibleMatters: 0,
        jobs: [],
        hasMore: false,
      }
    }

    const horizonDay = addDaysIso(args.today, 7)
    const jobLimit = Math.max(
      1,
      Math.min(MAX_JOBS_PER_RUN, Math.round(args.limit ?? DEFAULT_JOBS_LIMIT)),
    )

    // 1. Collect candidate V3 matters:
    //    - upcoming hearings within 7 Chicago days (today..today+7)
    //    - public matters flagged alertEligible: true in upcoming|outcome_verified|deferred|withdrawn
    //    Pull both by latestEventDay (desc) and priorityScore (desc) so recent
    //    matters are never starved by older high-priority history.
    //    Never awaiting_record, record_missing, or in_committee.
    const candidateById = new Map<Id<'v3Matters'>, Doc<'v3Matters'>>()

    const upcomingSoon = await ctx.db
      .query('v3Matters')
      .withIndex('by_state_and_scheduledDay', (q) =>
        q
          .eq('state', 'upcoming')
          .gte('scheduledDay', args.today)
          .lte('scheduledDay', horizonDay),
      )
      .order('asc')
      .take(200)

    for (const matter of upcomingSoon) {
      if (isEligibleMatter(matter, args.today, horizonDay, args.cadence)) {
        candidateById.set(matter._id, matter)
      }
    }

    const minPriorityScore =
      args.cadence === 'instant'
        ? MIN_INSTANT_ALERT_PRIORITY_SCORE
        : MIN_WEEKLY_ALERT_PRIORITY_SCORE

    for (const state of PUBLIC_ALERT_STATES) {
      const [byRecency, byScore] = await Promise.all([
        ctx.db
          .query('v3Matters')
          .withIndex('by_state_and_latestEventDay', (q) => q.eq('state', state))
          .order('desc')
          .take(200),
        ctx.db
          .query('v3Matters')
          .withIndex('by_state_and_priorityScore', (q) =>
            q.eq('state', state).gte('priorityScore', minPriorityScore),
          )
          .order('desc')
          .take(50),
      ])
      for (const matter of [...byRecency, ...byScore]) {
        if (args.cadence === 'instant' && !matter.alertEligible) continue
        if (isEligibleMatter(matter, args.today, horizonDay, args.cadence)) {
          candidateById.set(matter._id, matter)
        }
      }
    }

    // Filter candidates by cadence freshness windows using their latest event.
    const latestEventByMatterId = new Map<
      Id<'v3Matters'>,
      Doc<'v3MatterEvents'> | null
    >()
    const eligibleById = new Map<Id<'v3Matters'>, Doc<'v3Matters'>>()

    for (const matter of candidateById.values()) {
      const latestEvent = matter.latestEventId
        ? await ctx.db.get('v3MatterEvents', matter.latestEventId)
        : null
      if (
        !isFreshForCadence(
          matter,
          latestEvent,
          args.cadence,
          args.today,
          horizonDay,
          args.now,
          liveConfig.alertsEnabledAt,
        )
      ) {
        continue
      }
      latestEventByMatterId.set(matter._id, latestEvent)
      eligibleById.set(matter._id, matter)
    }

    const eligibleMatters = [...eligibleById.values()].sort(byPriority)
    if (eligibleMatters.length === 0) {
      return {
        eligibleMatters: 0,
        jobs: [],
        hasMore: false,
      }
    }

    const matchingCadences =
      args.cadence === 'weekly'
        ? (['weekly', 'both'] as const)
        : (['instant', 'both'] as const)

    const targetFollowCache = new Map<string, Array<Doc<'follows'>>>()
    const loadFollows = async (
      targetType: 'jurisdiction' | 'tracker' | 'matter',
      targetKey: string,
    ): Promise<Array<Doc<'follows'>>> => {
      const cacheKey = `${targetType}:${targetKey}`
      const cached = targetFollowCache.get(cacheKey)
      if (cached !== undefined) return cached
      const rows: Array<Doc<'follows'>> = []
      for (const followCadence of matchingCadences) {
        rows.push(
          ...(await ctx.db
            .query('follows')
            .withIndex('by_targetType_and_targetKey_and_cadence', (q) =>
              q
                .eq('targetType', targetType)
                .eq('targetKey', targetKey)
                .eq('cadence', followCadence),
            )
            .take(MAX_FOLLOWS_PER_TARGET)),
        )
      }
      targetFollowCache.set(cacheKey, rows)
      return rows
    }

    // 2. Group matching matters per subscriber across jurisdiction, all, tracker, and matter follows.
    const bySubscriber = new Map<
      Id<'emailSubscribers'>,
      Map<Id<'v3Matters'>, Doc<'v3Matters'>>
    >()
    const addMatch = (
      subscriberId: Id<'emailSubscribers'>,
      matter: Doc<'v3Matters'>,
    ) => {
      let matched = bySubscriber.get(subscriberId)
      if (!matched) {
        matched = new Map()
        bySubscriber.set(subscriberId, matched)
      }
      matched.set(matter._id, matter)
    }

    const allJurisdictionFollows = await loadFollows(
      'jurisdiction',
      ALL_JURISDICTIONS_KEY,
    )

    for (const matter of eligibleMatters) {
      for (const follow of allJurisdictionFollows) {
        addMatch(follow.subscriberId, matter)
      }

      const jurisdictionFollows = await loadFollows(
        'jurisdiction',
        matter.jurisdictionSlug,
      )
      for (const follow of jurisdictionFollows) {
        addMatch(follow.subscriberId, matter)
      }

      for (const trackerSlug of matter.trackerSlugs) {
        const trackerFollows = await loadFollows('tracker', trackerSlug)
        for (const follow of trackerFollows) {
          addMatch(follow.subscriberId, matter)
        }
      }

      const matterFollows = await loadFollows('matter', matter.matterKey)
      if (matterFollows.length > 0) {
        const latestEvent = latestEventByMatterId.get(matter._id) ?? null
        const hasRecentCorrection = await hasRecentMatterCorrection(
          ctx,
          matter,
          args.now,
        )

        for (const follow of matterFollows) {
          if (follow.targetType !== 'matter') continue
          if (
            matchesMatterFollowChanges(
              matter,
              latestEvent,
              hasRecentCorrection,
              follow.changes,
            )
          ) {
            addMatch(follow.subscriberId, matter)
          }
        }
      }
    }

    // 3. Filter subscribers by verification, opt-out, delivery holds, and idempotency keys.
    const jobs: PlanResult['jobs'] = []
    let hasMore = false
    for (const [subscriberId, matchedMap] of bySubscriber) {
      const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
      if (
        !subscriber ||
        subscriber.state !== 'verified' ||
        subscriber.unsubscribedAt !== undefined ||
        (await isDeliveryHeld(ctx, args.now, subscriber))
      ) {
        continue
      }

      const sortedMatters = [...matchedMap.values()].sort(byPriority)

      if (args.cadence === 'weekly') {
        const key = weeklyDeliveryKey(subscriberId, args.weekKey)
        if (await hasDeliveryKey(ctx, key)) continue
        const selected = sortedMatters.slice(0, MAX_MATTERS_PER_EMAIL)
        if (selected.length === 0) continue
        if (jobs.length >= jobLimit) {
          hasMore = true
          break
        }
        jobs.push({
          subscriberId,
          encryptedAddress: subscriber.encryptedAddress,
          addressHash: subscriber.addressHash,
          matterIds: selected.map((m) => m._id),
          deliveryKeys: [key],
        })
      } else {
        const matterIds: Array<Id<'v3Matters'>> = []
        const deliveryKeys: Array<string> = []
        for (const matter of sortedMatters) {
          if (matterIds.length >= MAX_MATTERS_PER_EMAIL) break
          const key = instantDeliveryKey(subscriberId, matter)
          if (await hasDeliveryKey(ctx, key)) continue
          matterIds.push(matter._id)
          deliveryKeys.push(key)
        }
        if (matterIds.length === 0) continue
        if (jobs.length >= jobLimit) {
          hasMore = true
          break
        }
        jobs.push({
          subscriberId,
          encryptedAddress: subscriber.encryptedAddress,
          addressHash: subscriber.addressHash,
          matterIds,
          deliveryKeys,
        })
      }
    }

    return {
      eligibleMatters: eligibleMatters.length,
      jobs,
      hasMore,
    }
  },
})

export const deliverV3Alert = internalMutation({
  args: {
    subscriberId: v.id('emailSubscribers'),
    cadence: alertCadence,
    deliveryKeys: v.array(v.string()),
    matterIds: v.array(v.id('v3Matters')),
    recipient: v.string(),
    managementToken: v.string(),
    unsubscribeToken: v.string(),
    managementTokenHash: v.string(),
    unsubscribeTokenHash: v.string(),
    now: v.number(),
    today: v.string(),
    weekKey: v.optional(v.string()),
  },
  returns: deliverResult,
  handler: async (ctx, args): Promise<DeliverResult> => {
    // Re-check cutover switch inside transaction for instant rollback safety.
    const liveConfig = await isAlertsLive(ctx)
    if (liveConfig === null) {
      return { status: 'skipped', reason: 'paused' }
    }

    if (args.deliveryKeys.length === 0 || args.matterIds.length === 0) {
      return { status: 'skipped', reason: 'empty_delivery' }
    }

    if (
      args.cadence === 'instant' &&
      args.deliveryKeys.length !== args.matterIds.length
    ) {
      return { status: 'skipped', reason: 'mismatched_delivery_keys' }
    }

    if (args.cadence === 'weekly' && args.deliveryKeys.length !== 1) {
      return { status: 'skipped', reason: 'invalid_weekly_key' }
    }

    if (new Set(args.deliveryKeys).size !== args.deliveryKeys.length) {
      return { status: 'skipped', reason: 'duplicate_delivery_key' }
    }

    // Re-check subscriber eligibility, opt-out, and delivery holds.
    const subscriber = await ctx.db.get('emailSubscribers', args.subscriberId)
    if (
      !subscriber ||
      subscriber.state !== 'verified' ||
      subscriber.unsubscribedAt !== undefined
    ) {
      return { status: 'skipped', reason: 'subscriber_ineligible' }
    }
    if (await isDeliveryHeld(ctx, args.now, subscriber)) {
      return { status: 'skipped', reason: 'delivery_held' }
    }

    // Re-load active follows transactionally so removed or changed follows never deliver.
    const subscriberFollows = await ctx.db
      .query('follows')
      .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
        q.eq('subscriberId', args.subscriberId),
      )
      .take(MAX_FOLLOWS_PER_SUBSCRIBER + 1)
    const matchingFollows = subscriberFollows.filter(
      (follow) => follow.cadence === args.cadence || follow.cadence === 'both',
    )
    if (matchingFollows.length === 0) {
      return { status: 'skipped', reason: 'no_matching_follow' }
    }

    // For weekly roundups, compute and re-check the shared V2/V3 edition key upfront.
    const weeklyKey =
      args.cadence === 'weekly'
        ? weeklyDeliveryKey(
            args.subscriberId,
            args.weekKey ?? weekKeyForDay(args.today),
          )
        : null
    if (weeklyKey !== null && (await hasDeliveryKey(ctx, weeklyKey))) {
      return { status: 'skipped', reason: 'already_delivered' }
    }

    // Validate token distinctness, format, and hash uniqueness.
    if (
      args.managementToken === args.unsubscribeToken ||
      !TOKEN_PATTERN.test(args.managementToken) ||
      !TOKEN_PATTERN.test(args.unsubscribeToken) ||
      args.managementTokenHash === args.unsubscribeTokenHash
    ) {
      throw new Error('Two separate secure email tokens are required.')
    }
    for (const hash of [args.managementTokenHash, args.unsubscribeTokenHash]) {
      const existingSub = await ctx.db
        .query('emailSubscribers')
        .withIndex('by_managementTokenHash', (q) =>
          q.eq('managementTokenHash', hash),
        )
        .first()
      const existingDelivery = await ctx.db
        .query('emailDeliveries')
        .withIndex('by_unsubscribeTokenHash', (q) =>
          q.eq('unsubscribeTokenHash', hash),
        )
        .first()
      if (existingSub || existingDelivery) {
        throw new Error('Use fresh email tokens.')
      }
    }

    // Re-read current v3Matters + their latest v3MatterEvents inside the transaction,
    // re-verifying eligibility, freshness, active follow matching, and fresh idempotency keys.
    const horizonDay = addDaysIso(args.today, 7)
    const baseUrl = publicSiteBase(env.CONVEX_SITE_URL)
    const seenMatterIds = new Set<Id<'v3Matters'>>()
    const seenDeliveryKeys = new Set<string>()
    const items: Array<V3AlertItem> = []
    const activeDeliveryKeys: Array<string> = []
    let skippedNoFollow = 0
    let skippedAlreadyDelivered = 0

    const maxItems = Math.min(args.matterIds.length, MAX_MATTERS_PER_EMAIL)
    for (let i = 0; i < maxItems; i += 1) {
      const matterId = args.matterIds[i]
      if (seenMatterIds.has(matterId)) continue
      seenMatterIds.add(matterId)

      const matter = await ctx.db.get('v3Matters', matterId)
      if (!matter || !isEligibleMatter(matter, args.today, horizonDay, args.cadence)) {
        continue
      }
      const latestEvent = matter.latestEventId
        ? await ctx.db.get('v3MatterEvents', matter.latestEventId)
        : null

      if (
        !isFreshForCadence(
          matter,
          latestEvent,
          args.cadence,
          args.today,
          horizonDay,
          args.now,
          liveConfig.alertsEnabledAt,
        )
      ) {
        continue
      }

      if (
        !(await matchesAnyFollow(
          ctx,
          matchingFollows,
          matter,
          latestEvent,
          args.now,
        ))
      ) {
        skippedNoFollow += 1
        continue
      }

      if (args.cadence === 'instant') {
        const freshKey = instantDeliveryKey(args.subscriberId, matter)
        if (
          seenDeliveryKeys.has(freshKey) ||
          (await hasDeliveryKey(ctx, freshKey))
        ) {
          skippedAlreadyDelivered += 1
          continue
        }
        seenDeliveryKeys.add(freshKey)
        activeDeliveryKeys.push(freshKey)
      }

      items.push(buildV3AlertItem(baseUrl, matter, latestEvent))
    }

    if (items.length === 0) {
      if (skippedAlreadyDelivered > 0) {
        return { status: 'skipped', reason: 'already_delivered' }
      }
      if (skippedNoFollow > 0) {
        return { status: 'skipped', reason: 'no_matching_follow' }
      }
      return { status: 'skipped', reason: 'no_eligible_matters' }
    }
    if (weeklyKey !== null) {
      activeDeliveryKeys.push(weeklyKey)
    }

    const deliveryKind =
      args.cadence === 'weekly'
        ? ('weekly_roundup' as const)
        : ('instant_alert' as const)

    // Dev deployment recipient safety check.
    let to: string
    try {
      to = checkedRecipient(args.recipient)
    } catch {
      for (const key of activeDeliveryKeys) {
        await ctx.db.insert('emailDeliveries', {
          idempotencyKey: key,
          subscriberId: subscriber._id,
          kind: deliveryKind,
          receiptIds: [],
          status: 'failed',
          error: 'This deployment does not mail that recipient.',
          createdAt: args.now,
          updatedAt: args.now,
        })
      }
      return { status: 'failed', reason: 'dev_recipient_blocked' }
    }

    const email = buildV3AlertEmail(
      env.CONVEX_SITE_URL,
      items,
      args.cadence,
      args.managementToken,
      args.unsubscribeToken,
    )

    // Never catch and commit around sendMessage: if AgentMail throws, the entire
    // transaction rolls back cleanly so managementTokenHash is NOT rotated and no
    // blocking emailDeliveries row is written.
    const outboundId = await agentmail.sendMessage(ctx, updatesInboxId(), {
      to,
      ...email,
      labels: ['public-parish', deliveryKind, 'v3'],
    })
    if (!outboundId) {
      throw new Error('Missing component enqueue acknowledgement.')
    }

    // Rotate managementTokenHash ONLY after AgentMail accepts the message.
    await ctx.db.patch('emailSubscribers', subscriber._id, {
      managementTokenHash: args.managementTokenHash,
      managementTokenExpiresAt: args.now + MANAGEMENT_TOKEN_TTL_MS,
      updatedAt: args.now,
    })
    await ctx.scheduler.runAfter(
      MANAGEMENT_TOKEN_TTL_MS,
      internal.email.management.expireManagementToken,
      {
        subscriberId: subscriber._id,
        managementTokenHash: args.managementTokenHash,
      },
    )

    let primaryDeliveryId: Id<'emailDeliveries'> | null = null
    for (let i = 0; i < activeDeliveryKeys.length; i += 1) {
      const deliveryId = await ctx.db.insert('emailDeliveries', {
        idempotencyKey: activeDeliveryKeys[i],
        subscriberId: subscriber._id,
        kind: deliveryKind,
        receiptIds: [],
        outboundId,
        // Keep unsubscribeTokenHash unique to the primary row so
        // email/management:unsubscribeFromDelivery (.unique()) always matches.
        unsubscribeTokenHash: i === 0 ? args.unsubscribeTokenHash : undefined,
        status: 'queued',
        createdAt: args.now,
        updatedAt: args.now,
      })
      if (i === 0) primaryDeliveryId = deliveryId
    }

    if (primaryDeliveryId !== null) {
      await ctx.db.insert('pipelineDeliveryAcknowledgements', {
        subscriberId: subscriber._id,
        addressHash: subscriber.addressHash,
        deliveryId: primaryDeliveryId,
        outboundId,
        nextAt: args.now + ACK_INITIAL_NEXT_MS,
        retired: false,
      })
    }

    return { status: 'queued', outboundId }
  },
})

export const dispatchV3Alerts = internalAction({
  args: {
    now: v.optional(v.number()),
    today: v.optional(v.string()),
    cadence: v.optional(alertCadence),
    weekKey: v.optional(v.string()),
    limit: v.optional(v.number()),
    continuation: v.optional(v.number()),
    retryAttempt: v.optional(v.number()),
  },
  returns: dispatchResult,
  handler: async (ctx, args): Promise<DispatchResult> => {
    const now = args.now ?? Date.now()
    const today = args.today ?? chicagoTodayFromMs(now)
    const cadence: AlertCadence = args.cadence ?? 'instant'
    const weekKey = args.weekKey ?? weekKeyForDay(today)
    const continuation = args.continuation ?? 0
    const retryAttempt = args.retryAttempt ?? 0

    const plan: PlanResult = await ctx.runQuery(
      internal.v3.alerts.planV3Alerts,
      {
        now,
        today,
        cadence,
        weekKey,
        limit: args.limit,
      },
    )

    if (plan.skippedReason !== undefined) {
      return {
        queued: 0,
        skipped: 0,
        failed: 0,
        eligibleMatters: plan.eligibleMatters,
        skippedReason: plan.skippedReason,
      }
    }

    let queued = 0
    let skipped = 0
    let failed = 0
    let progressed = 0
    let retryableFailed = 0

    for (const job of plan.jobs) {
      try {
        const recipient = normalizeEmail(
          await decryptAddress(job.encryptedAddress),
        )
        if ((await hashAddress(recipient)) !== job.addressHash) {
          skipped += 1
          continue
        }

        const managementToken = createOpaqueToken()
        let unsubscribeToken = createOpaqueToken()
        while (unsubscribeToken === managementToken) {
          unsubscribeToken = createOpaqueToken()
        }
        const [managementTokenHash, unsubscribeTokenHash] = await Promise.all([
          hashAccessToken(managementToken),
          hashAccessToken(unsubscribeToken),
        ])

        const outcome: DeliverResult = await ctx.runMutation(
          internal.v3.alerts.deliverV3Alert,
          {
            subscriberId: job.subscriberId,
            cadence,
            deliveryKeys: job.deliveryKeys,
            matterIds: job.matterIds,
            recipient,
            managementToken,
            unsubscribeToken,
            managementTokenHash,
            unsubscribeTokenHash,
            now,
            today,
            weekKey,
          },
        )

        if (outcome.status === 'queued') {
          queued += 1
          progressed += 1
        } else if (outcome.status === 'skipped') {
          skipped += 1
          progressed += 1
        } else {
          failed += 1
          if (outcome.reason === 'dev_recipient_blocked') {
            progressed += 1
          } else {
            retryableFailed += 1
          }
        }
      } catch {
        console.error(`Could not queue v3 ${cadence} alert.`)
        failed += 1
        retryableFailed += 1
      }
    }

    // Bounded continuation so >limit (e.g. >100) subscribers are never silently dropped.
    if (plan.hasMore && progressed > 0 && continuation < MAX_CONTINUATIONS) {
      await ctx.scheduler.runAfter(0, internal.v3.alerts.dispatchV3Alerts, {
        cadence,
        now,
        today,
        weekKey,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        continuation: continuation + 1,
        ...(retryAttempt > 0 ? { retryAttempt } : {}),
      })
    }

    // Bounded Monday weekly retry so transient AgentMail failures recover automatically.
    if (
      cadence === 'weekly' &&
      retryableFailed > 0 &&
      retryAttempt < MAX_WEEKLY_RETRIES
    ) {
      await ctx.scheduler.runAfter(
        WEEKLY_RETRY_DELAY_MS,
        internal.v3.alerts.dispatchV3Alerts,
        {
          cadence: 'weekly',
          now,
          today,
          weekKey,
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          retryAttempt: retryAttempt + 1,
        },
      )
    }

    return {
      queued,
      skipped,
      failed,
      eligibleMatters: plan.eligibleMatters,
    }
  },
})

export const reconcileV3Deliveries = internalMutation({
  args: {
    now: v.optional(v.number()),
    continuation: v.optional(v.number()),
  },
  returns: v.object({
    checked: v.number(),
    updated: v.number(),
  }),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now()
    const continuation = args.continuation ?? 0
    const acks = await ctx.db
      .query('pipelineDeliveryAcknowledgements')
      .withIndex('by_retired_and_nextAt', (q) =>
        q.eq('retired', false).gt('nextAt', 0).lte('nextAt', now),
      )
      .take(RECONCILE_BATCH_SIZE)

    let checked = 0
    let updated = 0

    for (const ack of acks) {
      const [row, account, box] = await Promise.all([
        ctx.db.get('emailDeliveries', ack.deliveryId),
        ctx.db.get('emailSubscribers', ack.subscriberId),
        ctx.db
          .query('pipelineDeliveryOutbox')
          .withIndex('by_deliveryId', (q) => q.eq('deliveryId', ack.deliveryId))
          .unique(),
      ])

      checked += 1

      if (!row || !account) {
        await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
          checkedAt: now,
          nextAt: undefined,
          retired: true,
        })
        if (account && account.addressHash === ack.addressHash) {
          await suppress(ctx, account, 'unknown')
        }
        continue
      }

      if (
        account.addressHash !== ack.addressHash ||
        row.subscriberId !== account._id ||
        !row.outboundId ||
        row.outboundId !== ack.outboundId ||
        (box !== null &&
          (box.deliveryId !== row._id ||
            box.subscriberId !== row.subscriberId ||
            !box.outboundId ||
            box.outboundId !== row.outboundId))
      ) {
        await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
          checkedAt: now,
          nextAt: undefined,
          retired: true,
        })
        if (account.addressHash === ack.addressHash) {
          await suppress(ctx, account, 'unknown')
        }
        continue
      }

      if (row.status === 'failed' || box?.state === 'failed') {
        await suppress(ctx, account, 'failed')
        await ctx.db.patch('pipelineDeliveryAcknowledgements', ack._id, {
          checkedAt: now,
          nextAt: undefined,
          retired: true,
        })
        continue
      }

      const prevStatus = row.status
      const outbound = await agentmail.status(ctx, row.outboundId as OutboundId)
      const ok = await refreshStatus(ctx, account, row, box, now)

      if (ok && (outbound?.status === 'sent' || outbound?.status === 'delivered')) {
        const changed = await patchDeliveriesForOutbound(ctx, row, 'sent', now)
        if (changed || prevStatus !== 'sent') updated += 1
      } else if (
        outbound &&
        outbound.status !== 'pending' &&
        outbound.status !== 'sent' &&
        outbound.status !== 'delivered'
      ) {
        await patchDeliveriesForOutbound(
          ctx,
          row,
          'failed',
          now,
          `AgentMail delivery ${outbound.status}`,
        )
        updated += 1
      }
    }

    if (
      acks.length === RECONCILE_BATCH_SIZE &&
      continuation < MAX_RECONCILE_CONTINUATIONS
    ) {
      await ctx.scheduler.runAfter(0, internal.v3.alerts.reconcileV3Deliveries, {
        now,
        continuation: continuation + 1,
      })
    }

    return { checked, updated }
  },
})

const DEV_SITE_URL = 'https://woozy-wren-227.convex.site'
const DEV_SENDER_INBOX = 'public-parish-development@agentmail.to'

function assertControlledDevEnvironment(): void {
  if (
    env.CONVEX_SITE_URL.replace(/\/$/, '') !== DEV_SITE_URL ||
    env.AGENTMAIL_UPDATES_INBOX_ID?.trim() !== DEV_SENDER_INBOX
  ) {
    throw new Error(
      'Controlled dev alert test is restricted to the dev deployment and dedicated dev sender.',
    )
  }
}

const preparedControlledDevResult = v.object({
  subscriberId: v.id('emailSubscribers'),
  matterIds: v.array(v.id('v3Matters')),
  matterSlugs: v.array(v.string()),
  weekKey: v.string(),
})
type PreparedControlledDevResult = Infer<typeof preparedControlledDevResult>

const controlledDevAlertResult = v.object({
  status: v.union(
    v.literal('queued'),
    v.literal('skipped'),
    v.literal('failed'),
  ),
  reason: v.optional(v.string()),
  outboundId: v.optional(v.string()),
  matterCount: v.number(),
  matterSlugs: v.array(v.string()),
})
type ControlledDevAlertResult = Infer<typeof controlledDevAlertResult>

export const prepareControlledDevTest = internalMutation({
  args: {
    addressHash: v.string(),
    encryptedAddress: v.string(),
    now: v.number(),
    today: v.string(),
  },
  returns: preparedControlledDevResult,
  handler: async (ctx, args): Promise<PreparedControlledDevResult> => {
    assertControlledDevEnvironment()

    let subscriber = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_addressHash', (q) => q.eq('addressHash', args.addressHash))
      .unique()

    if (!subscriber) {
      const id = await ctx.db.insert('emailSubscribers', {
        addressHash: args.addressHash,
        encryptedAddress: args.encryptedAddress,
        encryptionVersion: 1,
        state: 'verified',
        verifiedAt: args.now,
        createdAt: args.now,
        updatedAt: args.now,
      })
      subscriber = await ctx.db.get('emailSubscribers', id)
    } else if (
      subscriber.state !== 'verified' ||
      subscriber.unsubscribedAt !== undefined
    ) {
      await ctx.db.patch('emailSubscribers', subscriber._id, {
        state: 'verified',
        verifiedAt: subscriber.verifiedAt ?? args.now,
        unsubscribedAt: undefined,
        encryptedAddress: args.encryptedAddress,
        updatedAt: args.now,
      })
      subscriber = await ctx.db.get('emailSubscribers', subscriber._id)
    }
    if (!subscriber) {
      throw new Error('Could not prepare controlled dev subscriber')
    }

    const existingFollow = await ctx.db
      .query('follows')
      .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
        q
          .eq('subscriberId', subscriber._id)
          .eq('targetType', 'jurisdiction')
          .eq('targetKey', ALL_JURISDICTIONS_KEY),
      )
      .unique()
    if (!existingFollow) {
      await ctx.db.insert('follows', {
        subscriberId: subscriber._id,
        targetType: 'jurisdiction',
        targetKey: ALL_JURISDICTIONS_KEY,
        cadence: 'both',
        createdAt: args.now,
        updatedAt: args.now,
      })
    } else if (existingFollow.cadence !== 'both') {
      await ctx.db.patch('follows', existingFollow._id, {
        cadence: 'both',
        updatedAt: args.now,
      })
    }

    const horizonDay = addDaysIso(args.today, 7)
    const eligible: Array<Doc<'v3Matters'>> = []
    for (const state of PUBLIC_ALERT_STATES) {
      const rows = await ctx.db
        .query('v3Matters')
        .withIndex('by_state_and_latestEventDay', (q) => q.eq('state', state))
        .order('desc')
        .take(20)
      for (const row of rows) {
        if (!isEligibleMatter(row, args.today, horizonDay, 'weekly')) continue
        const latestEvent = row.latestEventId
          ? await ctx.db.get('v3MatterEvents', row.latestEventId)
          : null
        if (
          isFreshForCadence(
            row,
            latestEvent,
            'weekly',
            args.today,
            horizonDay,
            args.now,
            undefined,
          )
        ) {
          eligible.push(row)
        }
      }
    }

    eligible.sort(byPriority)
    const picked = eligible.slice(0, 3)

    return {
      subscriberId: subscriber._id,
      matterIds: picked.map((m) => m._id),
      matterSlugs: picked.map((m) => m.slug),
      weekKey: weekKeyForDay(args.today),
    }
  },
})

export const sendControlledDevAlertTest = internalAction({
  args: {},
  returns: controlledDevAlertResult,
  handler: async (ctx): Promise<ControlledDevAlertResult> => {
    assertControlledDevEnvironment()
    const now = Date.now()
    const today = chicagoTodayFromMs(now)
    const normalized = normalizeEmail(DEVELOPMENT_RECIPIENT)
    const [addressHash, encryptedAddress] = await Promise.all([
      hashAddress(normalized),
      encryptAddress(normalized),
    ])

    const prepared: PreparedControlledDevResult = await ctx.runMutation(
      internal.v3.alerts.prepareControlledDevTest,
      {
        addressHash,
        encryptedAddress,
        now,
        today,
      },
    )

    if (prepared.matterIds.length === 0) {
      return {
        status: 'skipped' as const,
        reason: 'no_fresh_public_v3_matters',
        matterCount: 0,
        matterSlugs: [],
      }
    }

    const managementToken = createOpaqueToken()
    const unsubscribeToken = createOpaqueToken()
    const [managementTokenHash, unsubscribeTokenHash] = await Promise.all([
      hashAccessToken(managementToken),
      hashAccessToken(unsubscribeToken),
    ])

    const deliveryKey = weeklyDeliveryKey(
      prepared.subscriberId,
      prepared.weekKey,
    )

    const outcome: DeliverResult = await ctx.runMutation(
      internal.v3.alerts.deliverV3Alert,
      {
        subscriberId: prepared.subscriberId,
        cadence: 'weekly',
        deliveryKeys: [deliveryKey],
        matterIds: prepared.matterIds,
        recipient: normalized,
        managementToken,
        unsubscribeToken,
        managementTokenHash,
        unsubscribeTokenHash,
        now,
        today,
        weekKey: prepared.weekKey,
      },
    )

    return {
      status: outcome.status,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      ...(outcome.outboundId === undefined
        ? {}
        : { outboundId: outcome.outboundId }),
      matterCount: prepared.matterIds.length,
      matterSlugs: prepared.matterSlugs,
    }
  },
})

export const inspectControlledDelivery = internalQuery({
  args: {
    outboundId: v.string(),
  },
  returns: v.object({
    outboundStatus: v.optional(v.string()),
    deliveryStatuses: v.array(
      v.object({
        status: v.string(),
        kind: v.string(),
        error: v.optional(v.string()),
        updatedAt: v.number(),
      }),
    ),
    acknowledgements: v.array(
      v.object({
        retired: v.boolean(),
        nextAt: v.optional(v.number()),
        checkedAt: v.optional(v.number()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    assertControlledDevEnvironment()
    const outbound = await agentmail.status(
      ctx,
      args.outboundId as OutboundId,
    )
    const deliveries = await ctx.db
      .query('emailDeliveries')
      .order('desc')
      .take(25)
    const matching = deliveries.filter((d) => d.outboundId === args.outboundId)
    const acks = await ctx.db
      .query('pipelineDeliveryAcknowledgements')
      .order('desc')
      .take(25)
    const matchingAcks = acks.filter((a) => a.outboundId === args.outboundId)
    return {
      ...(outbound?.status === undefined
        ? {}
        : { outboundStatus: outbound.status }),
      deliveryStatuses: matching.map((d) => ({
        status: d.status,
        kind: d.kind,
        ...(d.error === undefined ? {} : { error: d.error }),
        updatedAt: d.updatedAt,
      })),
      acknowledgements: matchingAcks.map((a) => ({
        retired: a.retired,
        ...(a.nextAt === undefined ? {} : { nextAt: a.nextAt }),
        ...(a.checkedAt === undefined ? {} : { checkedAt: a.checkedAt }),
      })),
    }
  },
})
