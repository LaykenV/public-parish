import type { MutationCtx, QueryCtx } from '../_generated/server'

// Review a bounded page of the legacy archive per transaction. Invalidate
// the pass if an old claim was edited or a correction was recorded meanwhile.
function revision(ctx: QueryCtx) {
  return ctx.db
    .query('pipelineReviewVersion')
    .withIndex('by_key', (q) => q.eq('key', 'claims'))
    .unique()
}
export async function changeReviewVersion(ctx: MutationCtx) {
  const row = await revision(ctx)
  if (row)
    await ctx.db.patch('pipelineReviewVersion', row._id, {
      value: row.value + 1,
    })
  else await ctx.db.insert('pipelineReviewVersion', { key: 'claims', value: 1 })
}
export async function reviewVersion(ctx: QueryCtx) {
  const row = await revision(ctx)
  const last = await ctx.db
    .query('historyLegacyDecisions')
    .order('desc')
    .first()
  return JSON.stringify([row?.value ?? 0, last?._id ?? null])
}
