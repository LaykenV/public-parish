import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { env, internalAction } from '../_generated/server'
import { instantBatchEmail, weeklyEmail } from './alertEmails'
import type { PlanPage, PlanPhase } from './alerts'
import { planPhase } from './alerts'
import { createOpaqueToken, decryptAddress, hashAccessToken } from './secrets'

// The cron entry points for alerts. Plans and the send itself live in
// alerts.ts.

const MAX_BATCHES = 10
const MAX_CONTINUATIONS = 40

const sendResult = v.object({ sent: v.number(), skipped: v.number() })
type Kind = 'instant_alert' | 'weekly_roundup'

// Plans a cursor-bounded page, sends it, and repeats until done. If
// MAX_BATCHES fill up, schedules a continuation carrying the exact phase,
// cursor, and edition window so large subscriber lists never stall or drop.
async function runAlerts(
  ctx: ActionCtx,
  kind: Kind,
  options: {
    now?: number
    weekKey?: string
    phase?: PlanPhase
    cursor?: string | null
    continuation?: number
  } = {},
): Promise<Infer<typeof sendResult>> {
  const now = options.now ?? Date.now()
  const weekKey = options.weekKey ?? weekKeyFor(now)
  let phase: PlanPhase = options.phase ?? 'targeted'
  let cursor: string | null = options.cursor ?? null
  const continuation = options.continuation ?? 0
  const total = { sent: 0, skipped: 0 }
  let done = false

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const plan: PlanPage =
      kind === 'instant_alert'
        ? await ctx.runQuery(internal.email.alerts.instantPlan, {
            now,
            phase,
            cursor,
          })
        : await ctx.runQuery(internal.email.alerts.weeklyPlan, {
            now,
            weekKey,
            phase,
            cursor,
          })

    let sentThisBatch = 0
    for (const item of plan.jobs) {
      try {
        const token = createOpaqueToken()
        const email =
          kind === 'instant_alert'
            ? instantBatchEmail(env.CONVEX_SITE_URL, item.receipts, token)
            : weeklyEmail(env.CONVEX_SITE_URL, item.receipts, token)
        const ok = await ctx.runMutation(internal.email.alerts.deliver, {
          ...email,
          kind,
          deliveries: item.deliveries,
          subscriberId: item.subscriberId,
          recipient: await decryptAddress(item.encryptedAddress),
          managementTokenHash: await hashAccessToken(token),
        })
        if (ok) sentThisBatch += 1
        else total.skipped += 1
      } catch (error) {
        // Never log the address. The subscriber ID is enough to look into it.
        console.error(
          `Alert to ${item.subscriberId} failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        total.skipped += 1
      }
    }
    total.sent += sentThisBatch

    const stalledOnSameCursor =
      plan.nextPhase === phase &&
      plan.nextCursor === cursor &&
      plan.jobs.length > 0 &&
      sentThisBatch === 0
    if (plan.done || stalledOnSameCursor) {
      done = true
      break
    }

    phase = plan.nextPhase
    cursor = plan.nextCursor
  }

  if (!done && continuation < MAX_CONTINUATIONS) {
    if (kind === 'instant_alert') {
      await ctx.scheduler.runAfter(
        0,
        internal.email.alertRuns.sendInstantAlerts,
        { now, phase, cursor, continuation: continuation + 1 },
      )
    } else {
      await ctx.scheduler.runAfter(
        0,
        internal.email.alertRuns.sendWeeklyRoundups,
        { now, weekKey, phase, cursor, continuation: continuation + 1 },
      )
    }
  }
  return total
}

// The Monday of this week (UTC date), so a rerun on the same day reuses it.
export function weekKeyFor(now: number): string {
  const date = new Date(now)
  const daysSinceMonday = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - daysSinceMonday)
  return date.toISOString().slice(0, 10)
}

export const sendInstantAlerts = internalAction({
  args: {
    now: v.optional(v.number()),
    phase: v.optional(planPhase),
    cursor: v.optional(v.union(v.string(), v.null())),
    continuation: v.optional(v.number()),
  },
  returns: sendResult,
  handler: async (ctx, args): Promise<Infer<typeof sendResult>> =>
    await runAlerts(ctx, 'instant_alert', args),
})

export const sendWeeklyRoundups = internalAction({
  args: {
    now: v.optional(v.number()),
    weekKey: v.optional(v.string()),
    phase: v.optional(planPhase),
    cursor: v.optional(v.union(v.string(), v.null())),
    continuation: v.optional(v.number()),
  },
  returns: sendResult,
  handler: async (ctx, args): Promise<Infer<typeof sendResult>> =>
    await runAlerts(ctx, 'weekly_roundup', args),
})
