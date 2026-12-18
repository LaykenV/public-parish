// Undo one published change in the active release. Keep the approval,
// subscriber settings and all other questions intact. A stopped publisher
// or paused sender must never prevent a correction.
import { v } from 'convex/values'
import { chicagoDay } from '../../src/lib/chicago-day'
import { internalMutation } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { keyFor } from './matterEvidence'
import { daysFrom, validDay } from './policy'
import { accumulate, nextRefresh, publicationPriority } from './releaseBuild'
import {
  activeGeneration,
  placeChannel,
  releaseRow,
  trackerChannel,
} from './released'
import type { Publication } from './released'
import type { Release } from './updatePermit'
import { retain } from './updates'
import { assertReviewer } from './work'

async function restore(
  ctx: MutationCtx,
  row: Release,
  prior: Publication,
  now: number,
) {
  const day = chicagoDay(now)
  const { decision, nextDeadline } = prior
  // The publisher followed the newer event. It cannot promise a further
  // check on the restored one. Return a formerly open question to the
  // normal 30-day schedule, counting from its record, never from today.
  const latest = [decision.recordDay, decision.scheduledDate, nextDeadline.date]
    .filter(validDay)
    .sort()
    .at(-1)
  const archiveOn =
    prior.archiveOn ?? (latest ? daysFrom(latest, 30) : undefined)
  const archived = decision.archived || !archiveOn || archiveOn <= day
  await ctx.db.patch('pipelinePublications', prior._id, {
    generation: row.generation,
    withdrawnAt: now,
    decision: { ...decision, archived, nextCheck: undefined },
    archiveOn,
    refreshOn: archived
      ? undefined
      : nextRefresh(day, nextDeadline.date, archiveOn),
  })
  if (archived) {
    row.archived++
    return
  }

  const hits = await ctx.db
    .query('pipelinePlacements')
    .withIndex('by_generation_and_publicationId', (q) =>
      q.eq('generation', prior.generation).eq('publicationId', prior._id),
    )
    .take(101)
  const channels = new Set(hits.map((hit) => hit.channel))
  if (
    hits.length > 100 ||
    channels.size !== hits.length ||
    !channels.has('all') ||
    !channels.has(placeChannel(prior.jurisdictionSlug)) ||
    prior.trackerSlugs.some((slug) => !channels.has(trackerChannel(slug)))
  )
    throw new Error('Cannot restore an incomplete placement index.')
  const priority = publicationPriority(prior, day)
  for (const hit of hits)
    await ctx.db.patch('pipelinePlacements', hit._id, {
      generation: row.generation,
      priority,
    })
  row.channelCount += hits.length
  row.visible++
  accumulate(row, prior)
}

export const revert = internalMutation({
  args: {
    generation: v.string(),
    publicationId: v.id('pipelinePublications'),
    reviewer: v.string(),
    reason: v.string(),
  },
  returns: v.union(v.id('pipelinePublications'), v.null()),
  handler: async (ctx, { generation, publicationId, ...reviewer }) => {
    assertReviewer(reviewer)
    if ((await activeGeneration(ctx)) !== generation)
      throw new Error('Only the active release can be corrected.')
    const row = await releaseRow(ctx, generation)
    const live = await ctx.db.get('pipelinePublications', publicationId)
    if (!row || !live?.update || live.generation !== generation)
      throw new Error('Choose the latest automatic update for this question.')
    const { matterKey, eventKey, update } = live
    const latest = await ctx.db
      .query('pipelinePublications')
      .withIndex('by_generation_and_matterKey', (q) =>
        q.eq('generation', generation).eq('matterKey', matterKey),
      )
      .unique()
    if (latest?._id !== publicationId)
      throw new Error('The public answer has changed.')
    const now = Date.now()
    const prior = update.prior
      ? await ctx.db.get('pipelinePublications', update.prior)
      : null
    if (
      update.prior &&
      (!prior ||
        prior.generation !== '~' + prior._id ||
        prior.matterKey !== matterKey ||
        prior.slug !== live.slug)
    )
      throw new Error('Cannot verify the preceding answer.')

    // The whole mutation aborts on any mismatch, including missing indexes.
    await retain(ctx, row, live)
    await ctx.db.patch('pipelinePublications', publicationId, {
      withdrawnAt: now,
    })
    if (prior) await restore(ctx, row, prior, now)
    const audit = {
      generation,
      publicationId,
      matterKey,
      eventKey,
      restoredId: prior?._id,
      previousNextCheck: prior?.decision.nextCheck,
      ...reviewer,
      at: now,
    }
    await ctx.db.insert('pipelineUpdateReverts', audit)
    await ctx.db.patch('pipelineReleases', row._id, {
      updateDigest: await keyFor(
        row.updateDigest ?? row.digest,
        'revert',
        audit,
      ),
      visible: row.visible,
      archived: row.archived,
      channelCount: row.channelCount,
      sourceSlugs: row.sourceSlugs,
      overview: row.overview,
    })
    return prior?._id ?? null
  },
})

// Correct an impossible future decision.recordDay on a published minutes
// record in the active release without changing its URL, summary, or evidence.
export const correctRecordDay = internalMutation({
  args: {
    generation: v.string(),
    slug: v.string(),
    recordDay: v.string(),
    reviewer: v.string(),
    reason: v.string(),
  },
  returns: v.object({
    publicationId: v.id('pipelinePublications'),
    previousRecordDay: v.string(),
    recordDay: v.string(),
    archived: v.boolean(),
    archiveOn: v.optional(v.string()),
    refreshOn: v.optional(v.string()),
    placementsUpdated: v.number(),
  }),
  handler: async (ctx, { generation, slug, recordDay, ...reviewer }) => {
    assertReviewer(reviewer)
    const now = Date.now()
    const day = chicagoDay(now)
    if (!validDay(recordDay) || recordDay > day)
      throw new Error(
        'Corrected recordDay must be a valid non-future calendar day.',
      )
    if ((await activeGeneration(ctx)) !== generation)
      throw new Error('Only the active release can be corrected.')
    const row = await releaseRow(ctx, generation)
    const live = await ctx.db
      .query('pipelinePublications')
      .withIndex('by_generation_and_slug', (q) =>
        q.eq('generation', generation).eq('slug', slug),
      )
      .unique()
    if (!row || !live)
      throw new Error('Public record not found in active release.')
    if (live.decision.recordKind !== 'minutes')
      throw new Error(
        'Only a future-dated minutes publication can be corrected here.',
      )
    let previousRecordDay: string | undefined
    if (live.decision.recordDay && live.decision.recordDay > day) {
      previousRecordDay = live.decision.recordDay
    } else if (
      live.decision.recordDay === recordDay &&
      !live.decision.recordDayCorrection
    ) {
      const backingDraft = await ctx.db.get('pipelineDrafts', live.draftId)
      const backingVersion = backingDraft
        ? await ctx.db.get('pipelineVersions', backingDraft.versionId)
        : null
      const priorFuture = backingVersion
        ? [
            backingVersion.meetingDay,
            backingVersion.postedDay,
            backingVersion.publishedDate,
          ].find((d) => validDay(d) && d > day)
        : undefined
      if (priorFuture) previousRecordDay = priorFuture
    }
    if (!previousRecordDay)
      throw new Error(
        'Only a future-dated minutes publication can be corrected here.',
      )
    const cleanReason = reviewer.reason.trim()
    const recordDayCorrection = {
      previousRecordDay,
      recordDay,
      reason: cleanReason,
      correctedAt: now,
    }
    const open = Boolean(live.decision.nextCheck)
    const dates = [
      recordDay,
      live.decision.scheduledDate,
      live.nextDeadline.date,
    ].filter(validDay)
    const archived =
      live.decision.archived ||
      (!open && !dates.some((d) => d >= daysFrom(day, -29)))
    const archiveOn =
      !open && !archived && dates.length
        ? daysFrom(dates.sort().at(-1)!, 30)
        : undefined
    const refreshOn = archived
      ? undefined
      : nextRefresh(day, live.nextDeadline.date, archiveOn)
    const updatedDecision = {
      ...live.decision,
      recordDay,
      archived,
      recordDayCorrection,
    }
    let placementsUpdated = 0
    if (archived && !live.decision.archived) {
      const beforeChannels = row.channelCount
      await retain(ctx, row, live, true)
      row.archived++
      placementsUpdated = Math.max(0, beforeChannels - row.channelCount)
    } else if (!archived && live.ordinal) {
      const hits = await ctx.db
        .query('pipelinePlacements')
        .withIndex('by_generation_and_publicationId', (q) =>
          q.eq('generation', generation).eq('publicationId', live._id),
        )
        .take(101)
      if (hits.length > 100)
        throw new Error('Review placements for this question.')
      const priority = publicationPriority(
        { ...live, decision: updatedDecision, archiveOn, refreshOn },
        day,
      )
      for (const hit of hits) {
        if (hit.priority !== priority) {
          await ctx.db.patch('pipelinePlacements', hit._id, { priority })
          placementsUpdated++
        }
      }
    }
    await ctx.db.patch('pipelinePublications', live._id, {
      decision: updatedDecision,
      archiveOn,
      refreshOn,
    })
    await ctx.db.insert('pipelineRecordCorrections', {
      generation,
      publicationId: live._id,
      slug,
      matterKey: live.matterKey,
      eventKey: live.eventKey,
      originalDigest: live.originalDigest,
      previousRecordDay,
      recordDay,
      reviewer: reviewer.reviewer.trim(),
      reason: cleanReason,
      at: now,
    })
    await ctx.db.patch('pipelineReleases', row._id, {
      updateDigest: await keyFor(
        row.updateDigest ?? row.digest,
        'correctRecordDay',
        {
          publicationId: live._id,
          slug,
          previousRecordDay,
          recordDay,
          ...reviewer,
          at: now,
        },
      ),
      visible: row.visible,
      archived: row.archived,
      channelCount: row.channelCount,
      sourceSlugs: row.sourceSlugs,
      overview: row.overview,
    })
    return {
      publicationId: live._id,
      previousRecordDay,
      recordDay,
      archived,
      archiveOn,
      refreshOn,
      placementsUpdated,
    }
  },
})
