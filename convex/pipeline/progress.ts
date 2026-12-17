import { v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { internalAction } from '../_generated/server'
import schema from '../schema'

// An operator can disconnect between calls. Each page commits its cursor
// and writes together. Neither batch changes the generation or sender state.
const generationName = v.string()
const pageLimit = v.optional(v.number())
function pages(count = 20) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 20)
    throw new Error('Choose between 1 and 20 pages per batch.')
  return count
}

export const inventory = internalAction({
  args: { generation: generationName, pass: v.number(), limit: pageLimit },
  returns: schema.doc('pipelineWatermarks'),
  handler: async (
    ctx,
    { limit, ...args },
  ): Promise<Doc<'pipelineWatermarks'>> => {
    const count = pages(limit)
    if (!Number.isSafeInteger(args.pass) || args.pass < 1)
      throw new Error('Use the current inventory pass.')
    const advance = internal.pipeline.backfill.advance
    let mark: Doc<'pipelineWatermarks'> = await ctx.runMutation(advance, args)
    for (let n = 1; n < count && !mark.completedAt; n++)
      mark = await ctx.runMutation(advance, args)
    return mark
  },
})

export const build = internalAction({
  args: { generation: generationName, digest: v.string(), limit: pageLimit },
  returns: schema.doc('pipelineReleases'),
  handler: async (
    ctx,
    { generation, digest, limit },
  ): Promise<Doc<'pipelineReleases'>> => {
    const count = pages(limit)
    const advance = internal.pipeline.releaseBuild.advance
    let row: Doc<'pipelineReleases'> = await ctx.runMutation(advance, {
      generation,
      digest,
    })
    for (let n = 1; n < count && row.state === 'building'; n++)
      row = await ctx.runMutation(advance, { generation, digest: row.digest })
    return row
  },
})
