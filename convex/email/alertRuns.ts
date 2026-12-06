import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { env, internalAction } from '../_generated/server'
import { instantEmail, weeklyEmail } from './alertEmails'
import type { Job } from './alerts'
import { createOpaqueToken, decryptAddress, hashAccessToken } from './secrets'

// The cron entry points for alerts. Plans and the send itself live in
// alerts.ts.

const MAX_BATCHES = 10

const sendResult = v.object({ sent: v.number(), skipped: v.number() })
type Kind = 'instant_alert' | 'weekly_roundup'

// Plans a batch, sends it, and repeats until nothing is left. Addresses are
// decrypted and manage tokens made here, in the action; only hashes are
// stored.
async function runAlerts(
  ctx: ActionCtx,
  kind: Kind,
): Promise<Infer<typeof sendResult>> {
  const now = Date.now()
  const total = { sent: 0, skipped: 0 }
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const jobs: Job[] =
      kind === 'instant_alert'
        ? await ctx.runQuery(internal.email.alerts.instantPlan, { now })
        : await ctx.runQuery(internal.email.alerts.weeklyPlan, {
            now,
            weekKey: weekKeyFor(now),
          })
    if (jobs.length === 0) break
    let sentThisBatch = 0
    for (const item of jobs) {
      try {
        const token = createOpaqueToken()
        const email =
          kind === 'instant_alert'
            ? instantEmail(env.CONVEX_SITE_URL, item.receipts[0], token)
            : weeklyEmail(env.CONVEX_SITE_URL, item.receipts, token)
        const ok = await ctx.runMutation(internal.email.alerts.deliver, {
          ...email,
          kind,
          idempotencyKey: item.idempotencyKey,
          subscriberId: item.subscriberId,
          receiptIds: item.receipts.map((receipt) => receipt.receiptId),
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
    // A batch that sent nothing would come back the same next time.
    if (sentThisBatch === 0) break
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
  args: {},
  returns: sendResult,
  handler: async (ctx): Promise<Infer<typeof sendResult>> =>
    await runAlerts(ctx, 'instant_alert'),
})

export const sendWeeklyRoundups = internalAction({
  args: {},
  returns: sendResult,
  handler: async (ctx): Promise<Infer<typeof sendResult>> =>
    await runAlerts(ctx, 'weekly_roundup'),
})
