import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { env, internalMutation, internalQuery } from '../_generated/server'
import schema from '../schema'
import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import { activeGeneration, releaseRow, switchRow } from './released'
import { ensureFullInventory, isolated } from './releaseBuild'
import { authorizeSender, assertLegacyResume } from './liveDelivery'
import { reviewVersion } from './reviewVersion'
import { launchParishes } from './catalog'
import { keyFor } from './matterEvidence'

// The approval names one audited build and one reviewed project revision.
// Only an owner with deployment configuration access can authorize it.
// Hash the signed-off evidence outside Convex. No private export goes here.
export const approval = v.object({
  commit: v.string(),
  report: v.string(),
  roster: v.string(),
  coverage: v.string(),
  service: v.string(),
  restore: v.string(),
  month: v.string(),
  parishes: v.array(v.string()),
  remaining: v.number(),
})
const state = schema.doc('pipelineSwitch')
const generation = v.string()
const transition = { epoch: v.number(), reason: v.string() }
type Switch = Doc<'pipelineSwitch'>
type Action = Doc<'pipelineSwitchHistory'>['action']
type Review = Infer<typeof approval>
const digest = /^[a-f0-9]{64}$/
export async function releaseHash(
  row: Doc<'pipelineReleases'>,
  epoch: number,
  review: Review,
) {
  return keyFor(
    'public-parish-release-v2',
    row.generation,
    row.digest,
    row.day,
    row.through,
    epoch,
    review.commit,
    review.report,
    review.roster,
    review.coverage,
    review.service,
    review.restore,
    review.month,
    [...review.parishes].sort(),
    review.remaining,
  )
}
async function authorized(
  ctx: MutationCtx,
  row: Doc<'pipelineReleases'>,
  epoch: number,
  review?: Review,
) {
  if (row.auditVersion !== (await reviewVersion(ctx)))
    throw new Error('Recheck old claims and corrections.')
  if (row.rehearsal) {
    if (!isolated() || review !== undefined)
      throw new Error('A rehearsal cannot run on a public deployment.')
    return
  }
  if (!review || !digest.test(env.PIPELINE_RELEASE_SHA256 ?? ''))
    throw new Error('The release has no matching approval.')
  if (
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(review.commit) ||
    ![
      review.report,
      review.roster,
      review.coverage,
      review.service,
      review.restore,
    ].every((h) => digest.test(h)) ||
    !isCalendarDay(review.month + '-01') ||
    review.month >= chicagoDay().slice(0, 7) ||
    review.parishes.length !== launchParishes.length ||
    !launchParishes.every((p) => review.parishes.includes(p)) ||
    review.remaining !== 0 ||
    row.unresolved ||
    row.assessed === 0 ||
    row.claims === 0
  )
    throw new Error('The release evidence is incomplete.')
  const hash = await releaseHash(row, epoch, review)
  if (hash !== env.PIPELINE_RELEASE_SHA256)
    throw new Error('The reviewed build or switch position changed.')
  await ensureFullInventory(ctx, row.generation, row.through, row.day)
  return hash
}
async function change(
  ctx: MutationCtx,
  action: Action,
  options: { epoch: number; reason: string },
  fields: { generation?: string; previous?: string; sender: Switch['sender'] },
  reviewHash?: string,
) {
  const prior = await switchRow(ctx)
  if ((prior?.epoch ?? 0) !== options.epoch)
    throw new Error('Read the current switch before changing it.')
  const reason = options.reason.trim()
  if (!reason || reason.length > 240)
    throw new Error('Give a short operational reason.')
  const epoch = options.epoch + 1
  const changedAt = Date.now()
  const row = { key: 'read' as const, epoch, ...fields, changedAt }
  const id = prior ? prior._id : await ctx.db.insert('pipelineSwitch', row)
  if (prior) await ctx.db.replace('pipelineSwitch', id, row)
  await ctx.db.insert('pipelineSwitchHistory', {
    epoch,
    action,
    from: prior?.generation,
    to: row.generation,
    reason,
    sender: fields.sender,
    at: changedAt,
    reviewHash,
  })
  return (await ctx.db.get('pipelineSwitch', id))!
}

export const current = internalQuery({
  args: {},
  returns: v.union(state, v.null()),
  handler: (ctx) => switchRow(ctx),
})
export const activate = internalMutation({
  args: {
    ...transition,
    generation,
    expectedDigest: v.string(),
    review: v.optional(approval),
  },
  returns: state,
  handler: async (ctx, args): Promise<Switch> => {
    const row = await releaseRow(ctx, args.generation)
    if (
      !row ||
      row.state !== 'ready' ||
      row.phase !== 'done' ||
      row.problems.length ||
      row.digest !== args.expectedDigest ||
      !row.visible ||
      !row.finishedAt
    )
      throw new Error('This build cannot be released.')
    const proof = await authorized(ctx, row, args.epoch, args.review)
    const previous = await activeGeneration(ctx)
    if (previous) {
      const prior = await releaseRow(ctx, previous)
      if (!prior || prior.rehearsal !== row.rehearsal)
        throw new Error('Cannot mix public and rehearsal records.')
      await ctx.db.patch('pipelineReleases', prior._id, { state: 'retained' })
    }
    await ctx.db.patch('pipelineReleases', row._id, {
      state: 'active',
      activatedAt: Date.now(),
      approvalHash: proof,
      commit: args.review?.commit,
    })
    // A change of reader always closes the sender. The separate sender handoff
    // must reconcile any older in-flight delivery before it can resume.
    return change(
      ctx,
      'activate',
      args,
      {
        generation: row.generation,
        previous: previous ?? undefined,
        sender: 'paused',
      },
      proof,
    )
  },
})
export const rollback = internalMutation({
  args: { ...transition, generation },
  returns: state,
  handler: async (ctx, args): Promise<Switch> => {
    const live = await switchRow(ctx)
    if (!live || live.generation !== args.generation)
      throw new Error('That generation is not live.')
    const row = await releaseRow(ctx, args.generation)
    if (!row || row.state !== 'active')
      throw new Error('Active release is missing.')
    if (live.previous) {
      const prior = await releaseRow(ctx, live.previous)
      if (
        !prior ||
        prior.state !== 'retained' ||
        !prior.activatedAt ||
        prior.rehearsal !== row.rehearsal
      )
        throw new Error('Previous release is unavailable.')
      await ctx.db.patch('pipelineReleases', prior._id, { state: 'active' })
    }
    await ctx.db.patch('pipelineReleases', row._id, { state: 'rolled_back' })
    return change(ctx, 'rollback', args, {
      generation: live.previous,
      sender: 'paused',
    })
  },
})
export const pauseSender = internalMutation({
  args: transition,
  returns: state,
  handler: async (ctx, args): Promise<Switch> => {
    const live = await switchRow(ctx)
    return change(ctx, 'pause', args, {
      generation: live?.generation,
      previous: live?.previous,
      sender: 'paused',
    })
  },
})
export const resumeLegacy = internalMutation({
  args: transition,
  returns: state,
  handler: async (ctx, args): Promise<Switch> => {
    const live = await switchRow(ctx)
    if (!live || live.generation || live.sender !== 'paused')
      throw new Error('The legacy reader must be live with no active sender.')
    await assertLegacyResume(ctx)
    return change(ctx, 'resume', args, { sender: 'legacy' })
  },
})

// Release and delivery require separate approvals. The permission is bound
// to the next switch epoch, so a rollback or a pause invalidates it at once.
export const resumeReleased = internalMutation({
  args: { ...transition, generation, shadow: v.string(), liveFrom: v.number() },
  returns: state,
  handler: async (ctx, args): Promise<Switch> => {
    const live = await switchRow(ctx)
    if (
      !live ||
      live.sender !== 'paused' ||
      !live.generation ||
      live.generation !== args.generation ||
      live.epoch !== args.epoch
    )
      throw new Error('Read the paused active release before enabling alerts.')
    const permit = await authorizeSender(ctx, args)
    return change(
      ctx,
      'resume',
      args,
      {
        generation: live.generation,
        previous: live.previous,
        sender: 'released',
      },
      permit,
    )
  },
})
