import type { Doc } from '../_generated/dataModel'
import { env } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import { keyFor } from './matterEvidence'
import { releaseRow, switchRow } from './released'
import { getGeneration } from './work'

export type Release = Doc<'pipelineReleases'>
export type Grant = NonNullable<Release['updates']>

// The owner approves one monitor for the active release.
export async function updateHash(row: Release, args: Omit<Grant, 'approval'>) {
  return keyFor(
    'public-parish-updates-v1',
    row.generation,
    row.approvalHash,
    row.activatedAt,
    args.publisher,
    args.pass,
    args.through,
    args.since,
  )
}

export async function activeUpdates(
  ctx: QueryCtx,
  now?: number,
  proposed?: Grant,
) {
  if (env.PIPELINE_SHADOW_ENABLED !== 'true') return null
  const live = await switchRow(ctx)
  if (!live?.generation) return null
  const row = await releaseRow(ctx, live.generation)
  const grant = proposed ?? row?.updates
  if (
    !row ||
    row.rehearsal ||
    row.state !== 'active' ||
    row.phase !== 'done' ||
    row.problems.length ||
    !row.activatedAt ||
    !grant ||
    grant.since < row.activatedAt ||
    (now !== undefined && grant.since > now)
  )
    return null
  const publisher = await getGeneration(ctx, grant.publisher)
  if (
    !publisher ||
    publisher.mode !== 'shadow' ||
    publisher.state !== 'running' ||
    !publisher.automatic ||
    publisher.startedAt > grant.since
  )
    return null
  return { row, grant, publisher }
}
