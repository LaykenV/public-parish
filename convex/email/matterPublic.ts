import { v } from 'convex/values'
import { query } from '../_generated/server'
import { activePermit } from '../pipeline/liveDelivery'
import type { QueryCtx } from '../_generated/server'
import { releasedMatter } from '../pipeline/released'

export async function activePublicQuestion(
  ctx: QueryCtx,
  matterKey: string,
): Promise<{ matterKey: string; question: string } | null> {
  const matter = await releasedMatter(ctx, matterKey)
  return matter
    ? { matterKey: matter.matterKey, question: matter.question }
    : null
}

// Expose whether this sender can operate. Never return the private approval,
// subscriber state or any detail of an unreleased generation.
export const alertsEnabled = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => Boolean(await activePermit(ctx)),
})
