// A sealed release remains the rollback boundary. Advance one verified
// question at a time. No update changes the sender, subscription or cutoff.
import { v } from 'convex/values'
import { internal } from '../_generated/api'
import { internalMutation } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { currentDraft } from './deliveryHistory'
import { getEvent, getMatter } from './history'
import { chicagoDay } from '../../src/lib/chicago-day'
import { sameListingContext } from './policy'
import { keyFor } from './matterEvidence'
import {
  nextRefresh,
  publicationPriority,
  writePublication,
} from './releaseBuild'
import { switchRow, releaseRow } from './released'
import { activeUpdates } from './updatePermit'
import type { Release } from './updatePermit'
import type { Publication } from './released'
import { getListing, matchesStorageSha256 } from './work'
import { invalidateAskArchive } from './askArchive'
import { containsPaymentDetails } from './segmentsSensitive'

const minute = 60_000
export const enable = internalMutation({
  args: {
    generation: v.string(),
    publisher: v.string(),
    since: v.number(),
    approval: v.optional(v.string()),
    pass: v.optional(v.number()),
    through: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (
    ctx,
    { generation, publisher, since, approval, pass, through },
  ) => {
    const now = Date.now()
    const grant = {
      publisher,
      since,
      approval: approval ?? 'enabled-' + now,
      pass: pass ?? 0,
      through: through ?? 0,
    }
    const approved = await activeUpdates(ctx, now, grant)
    if (
      !approved ||
      approved.row.generation !== generation ||
      !Number.isSafeInteger(grant.since)
    )
      throw new Error('Check the update approval, inventory and release.')
    await ctx.db.patch('pipelineReleases', approved.row._id, { updates: grant })
    return null
  },
})

export const pause = internalMutation({
  args: { generation: v.string(), approval: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const live = await switchRow(ctx)
    const row = await releaseRow(ctx, args.generation)
    if (
      live?.generation !== args.generation ||
      !row?.updates ||
      (args.approval !== undefined && row.updates.approval !== args.approval)
    )
      throw new Error('Check the active publisher before pausing.')
    await ctx.db.patch('pipelineReleases', row._id, { updates: undefined })
    return null
  },
})

// Keep the prior text, citations, placements and IDs. The reserved prefix
// cannot be used by queue.start and is never a public read generation.
export async function retain(
  ctx: MutationCtx,
  row: Release,
  prior: Publication,
  expire = false,
) {
  const generation = '~' + prior._id
  const hits = await ctx.db
    .query('pipelinePlacements')
    .withIndex('by_generation_and_publicationId', (q) =>
      q.eq('generation', row.generation).eq('publicationId', prior._id),
    )
    .take(101)
  if (hits.length > 100) throw new Error('Review placements for this question.')
  await ctx.db.patch(
    'pipelinePublications',
    prior._id,
    expire
      ? {
          decision: { ...prior.decision, archived: true },
          refreshOn: undefined,
        }
      : { generation },
  )
  for (const hit of hits)
    await ctx.db.patch('pipelinePlacements', hit._id, { generation })
  row.channelCount -= hits.length
  if (prior.decision.archived) {
    row.archived--
    return
  }
  row.visible--
  const overview = row.overview
  const cell = overview.cells.find(
    (c) =>
      c.category === prior.category &&
      c.jurisdictionSlug === prior.jurisdictionSlug,
  )
  if (cell) cell.receipts--
  overview.cells = overview.cells.filter((c) => c.receipts > 0)
  for (const t of overview.trackers)
    if (prior.trackerIds.includes(t.trackerId)) t.receipts--
  overview.trackers = overview.trackers.filter((t) => t.receipts > 0)
  const other = await ctx.db
    .query('pipelinePublications')
    .withIndex('by_generation_and_sourceSlug', (q) =>
      q
        .eq('generation', row.generation)
        .eq('sourceSlug', prior.sourceSlug)
        .eq('decision.archived', false),
    )
    .first()
  if (!other) {
    row.sourceSlugs = row.sourceSlugs.filter((s) => s !== prior.sourceSlug)
    overview.sources = row.sourceSlugs.length
    const place = overview.places.find(
      (p) => p.jurisdictionSlug === prior.jurisdictionSlug,
    )
    if (place) place.sources--
    overview.places = overview.places.filter((p) => p.sources > 0)
  }
}

export const advance = internalMutation({
  args: { draftId: v.id('pipelineDrafts') },
  returns: v.boolean(),
  handler: async (ctx, { draftId }): Promise<boolean> => {
    const now = Date.now()
    const active = await activeUpdates(ctx, now)
    if (!active) return false
    const { row, grant } = active
    const { publisher, since } = grant
    const draft = await ctx.db.get('pipelineDrafts', draftId)
    if (
      !draft ||
      draft.generation !== publisher ||
      draft.mode !== 'shadow' ||
      !draft.updateDueAt ||
      draft.updateDueAt > now ||
      draft.updateDueAt <= since
    )
      return false
    async function defer(issue: string, retry = false) {
      await ctx.db.patch('pipelineDrafts', draftId, {
        updateIssue: issue,
        updateDueAt: retry ? now + 2 * minute : undefined,
      })
      return false
    }
    const record = await currentDraft(ctx, draftId, now)
    if (!record) {
      const matter =
        draft.matterKey && (await getMatter(ctx, publisher, draft.matterKey))
      if (matter && matter.hold && draft.eventKey) {
        const incoming = await getEvent(ctx, publisher, draft.eventKey)
        const prior = await ctx.db
          .query('pipelinePublications')
          .withIndex('by_generation_and_matterKey', (q) =>
            q
              .eq('generation', row.generation)
              .eq('matterKey', matter.matterKey),
          )
          .unique()
        if (
          prior &&
          !prior.decision.archived &&
          incoming &&
          incoming.matterKey === matter.matterKey &&
          incoming.firstSeenAt > since &&
          incoming.sourceSlug === prior.sourceSlug &&
          (await getEvent(ctx, publisher, prior.eventKey))?.matterKey ===
            matter.matterKey
        ) {
          await retain(ctx, row, prior, true)
          await ctx.db.patch('pipelinePublications', prior._id, {
            decision: {
              ...prior.decision,
              archived: true,
              underReview: true,
              nextCheck: undefined,
            },
          })
          await ctx.db.patch('pipelineReleases', row._id, {
            updateDigest: await keyFor(
              row.updateDigest ?? row.digest,
              'conflict',
              prior._id,
              incoming.eventKey,
              now,
            ),
            visible: row.visible,
            archived: row.archived + 1,
            overview: row.overview,
            sourceSlugs: row.sourceSlugs,
            channelCount: row.channelCount,
          })
        }
        return defer(matter.hold)
      }
      return defer('needs_current_evidence')
    }
    const { version, delivery, event, matter, item } = record
    const withdrawn = await ctx.db
      .query('pipelineUpdateReverts')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', row.generation).eq('eventKey', event.eventKey),
      )
      .first()
    if (withdrawn) return defer('withdrawn_update')
    if (
      delivery.mode !== 'shadow' ||
      delivery.firstSeenAt <= since ||
      delivery.firstSeenAt > delivery.verifiedAt ||
      !['current', 'upcoming'].includes(version.selection) ||
      item.kind !== 'item' ||
      item.status !== 'ready' ||
      item.issues.length ||
      containsPaymentDetails(item.evidence) ||
      !matchesStorageSha256(
        await ctx.db.system.get('_storage', version.storageId),
        version.digest,
        version.bytes,
      )
    )
      return defer('ineligible_origin')
    const observations = await ctx.db
      .query('pipelineObservations')
      .withIndex('by_targetId_and_observedAt', (q) =>
        q.eq('targetId', version.targetId).lte('observedAt', version.fetchedAt),
      )
      .order('desc')
      .take(8)
    const origin = observations.find(
      (o) => o.status === 'fetched' && o.versionId === version._id,
    )
    const scan = origin && (await ctx.db.get('pipelineScans', origin.scanId))
    if (
      !origin ||
      origin.generation !== publisher ||
      origin.sourceSlug !== version.sourceSlug ||
      !sameListingContext(version, origin) ||
      origin.observedAt <= since ||
      !scan ||
      scan.startedAt > origin.observedAt ||
      (scan.checkedAt !== undefined && scan.checkedAt < origin.observedAt) ||
      scan.generation !== publisher ||
      scan.sourceSlug !== version.sourceSlug ||
      scan.startedAt <= since ||
      scan.problem
    )
      return defer('unverified_listing')
    const listing = await getListing(ctx, publisher, scan.listingKey)
    // Listing discovery must have completed, and currentDraft has already
    // proved this exact item on its complete, sealed reading. Other items
    // can still be waiting for a model, or held for unrelated evidence.
    if (
      !scan.checkedAt ||
      !listing ||
      listing.sourceSlug !== version.sourceSlug ||
      !listing.lastSuccessAt ||
      listing.lastSuccessAt < scan.checkedAt ||
      listing.lastSuccessAt > now ||
      scan.checkedAt > now ||
      now - listing.lastSuccessAt >= 2 * listing.intervalMs ||
      listing.lastSuccessAt < (listing.lastAttemptAt ?? 0) ||
      (listing.lastProblem && listing.lastProblem !== 'incomplete_review')
    )
      return defer(
        'incomplete_listing',
        now - version.fetchedAt < 30 * 86400000,
      )
    const prior = await ctx.db
      .query('pipelinePublications')
      .withIndex('by_generation_and_matterKey', (q) =>
        q.eq('generation', row.generation).eq('matterKey', matter.matterKey),
      )
      .unique()
    if (!prior) {
      const sealedMatter = await getMatter(ctx, row.generation, matter.matterKey)
      if (sealedMatter?.hold) return defer(sealedMatter.hold)
    }
    if (prior) {
      const sameFacts =
        prior.eventKey === event.eventKey &&
        !prior.decision.underReview &&
        prior.moneyImpact.amountUsd === record.view.receipt.moneyImpact.amountUsd &&
        prior.moneyImpact.summary === record.view.receipt.moneyImpact.summary &&
        prior.decision.tally === event.tally &&
        prior.status === record.view.receipt.status &&
        prior.nextDeadline.date === record.view.receipt.nextDeadline.date
      if (sameFacts) {
        await ctx.db.patch('pipelineDrafts', draftId, {
          updateDueAt: undefined,
          updateIssue: undefined,
        })
        return false
      }
      // A notice may have rotated off the source before the monitor
      // started. Only a matching, unmodified official question can bridge
      // the sealed notice and the new dated decision in that case.
      let previous = await getEvent(ctx, publisher, prior.eventKey)
      if (!previous && !prior.update) {
        const sealed = await getEvent(ctx, row.generation, prior.eventKey)
        if (
          sealed &&
          !sealed.supersededBy &&
          sealed.bodyKey === event.bodyKey &&
          sealed.sourceSlug === event.sourceSlug &&
          sealed.originalMatterKey === event.originalMatterKey &&
          sealed.originalMatterKey === matter.matterKey &&
          (sealed.eventKey === event.eventKey ||
            (['proposed', 'scheduled', 'deferred'].includes(sealed.action) &&
              ['deferred', 'approved', 'denied', 'cancelled', 'withdrawn'].includes(
                event.action,
              ) &&
              !!event.occurredDate &&
              (!sealed.occurredDate || sealed.occurredDate <= event.occurredDate)))
        )
          previous = sealed
      }
      if (
        !previous ||
        previous.hold ||
        previous.matterKey !== matter.matterKey ||
        prior.publishedAt > delivery.verifiedAt
      )
        return defer('missing_predecessor')
      const priorDraft = await ctx.db.get('pipelineDrafts', prior.draftId)
      const priorVersion =
        priorDraft &&
        (await ctx.db.get('pipelineVersions', priorDraft.versionId))
      if (!priorVersion || priorVersion.digest !== prior.originalDigest)
        return defer('missing_predecessor')
      await invalidateAskArchive(ctx, row.generation, priorVersion)
      await retain(ctx, row, prior)
    }
    // A failure after retain must abort the entire transaction.
    row.scanned++
    row.digest = row.updateDigest ?? row.digest
    const id = await writePublication(ctx, row, record, {
      publisher,
      approval: grant.approval,
      acceptedAt: now,
      prior: prior?._id,
      action: event.action,
      change: event.change,
      supersedes: event.supersedes,
    })
    if (!id || row.problems.length)
      throw new Error('Publication requires review.')
    await invalidateAskArchive(ctx, row.generation, version)
    await ctx.db.patch('pipelineReleases', row._id, {
      updateDigest: row.digest,
      scanned: row.scanned,
      visible: row.visible,
      archived: row.archived,
      overview: row.overview,
      sourceSlugs: row.sourceSlugs,
      channelCount: row.channelCount,
    })
    await ctx.db.patch('pipelineDrafts', draftId, {
      updateDueAt: undefined,
      updateIssue: undefined,
    })
    return true
  },
})

// Calendar changes do not require a new source or another model call.
async function refresh(ctx: MutationCtx, row: Release, day: string) {
  const due = await ctx.db
    .query('pipelinePublications')
    .withIndex('by_generation_and_refreshOn', (q) =>
      q
        .eq('generation', row.generation)
        .gt('refreshOn', undefined)
        .lte('refreshOn', day),
    )
    .take(6)
  for (const pub of due) {
    if (pub.archiveOn && pub.archiveOn <= day) {
      await retain(ctx, row, pub, true)
      row.archived++
      row.updateDigest = await keyFor(
        row.updateDigest ?? row.digest,
        'archive',
        pub._id,
        day,
      )
    } else {
      const priority = publicationPriority(pub, day)
      const hits = await ctx.db
        .query('pipelinePlacements')
        .withIndex('by_generation_and_publicationId', (q) =>
          q.eq('generation', row.generation).eq('publicationId', pub._id),
        )
        .take(101)
      for (const hit of hits)
        if (hit.priority !== priority)
          await ctx.db.patch('pipelinePlacements', hit._id, { priority })
      await ctx.db.patch('pipelinePublications', pub._id, {
        refreshOn: nextRefresh(day, pub.nextDeadline.date, pub.archiveOn),
      })
    }
  }
  if (due.length)
    await ctx.db.patch('pipelineReleases', row._id, {
      updateDigest: row.updateDigest,
      visible: row.visible,
      archived: row.archived,
      overview: row.overview,
      sourceSlugs: row.sourceSlugs,
      channelCount: row.channelCount,
    })
}

// Each mutation rechecks the permit. Isolate a rejected publication so
// a conflict or malformed record cannot stall another parish.
export const tick = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    const now = Date.now()
    const active = await activeUpdates(ctx, now)
    if (!active) return 0
    await refresh(ctx, active.row, chicagoDay(now))
    const { publisher, since } = active.grant
    const drafts = await ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_updateDueAt', (q) =>
        q
          .eq('generation', publisher)
          .gt('updateDueAt', since)
          .lte('updateDueAt', now),
      )
      .take(6)
    let count = 0
    for (const draft of drafts) {
      try {
        if (
          await ctx.runMutation(
            internal.pipeline.updates.advance,
            {
              draftId: draft._id,
            },
            {
              transactionLimits: {
                documentsRead: 1500,
                documentsWritten: 180,
                bytesRead: 1800000,
                bytesWritten: 1300000,
              },
            },
          )
        )
          count++
      } catch {
        await ctx.db.patch('pipelineDrafts', draft._id, {
          updateDueAt: undefined,
          updateIssue: 'publication_failed',
        })
      }
    }
    return count
  },
})
