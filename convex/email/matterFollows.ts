import { ConvexError } from 'convex/values'
import type { QueryCtx } from '../_generated/server'
import { MATTER_CHANGES } from '../validators'
import type { MatterChange } from '../validators'
import { activePublicQuestion } from './matterPublic'

export function checkedChanges(changes: MatterChange[]) {
  const selected = MATTER_CHANGES.filter((change) => changes.includes(change))
  if (selected.length === 0 || selected.length !== changes.length) {
    throw new ConvexError({
      code: 'INVALID_CHANGES',
      message: 'Pick at least one kind of update. Pick each kind only once.',
    })
  }
  return selected
}

// Check again when the code is redeemed. A switch or a hold can happen
// between those two transactions. Never follow a redirect to another vote.
export async function approvedMatter(
  ctx: QueryCtx,
  { targetKey, changes }: { targetKey: string; changes: MatterChange[] },
) {
  const selected = checkedChanges(changes)
  if (!targetKey || targetKey.length > 256 || targetKey.trim() !== targetKey)
    return null
  const current = await activePublicQuestion(ctx, targetKey)
  if (current?.matterKey !== targetKey || !current.question.trim()) return null
  return {
    targetType: 'matter' as const,
    targetKey,
    changes: selected,
    question: current.question,
  }
}
