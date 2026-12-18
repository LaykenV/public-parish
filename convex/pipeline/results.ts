import { councilItemBody } from './coverage/councilAgenda'
import { v } from 'convex/values'
import { internalMutation } from '../_generated/server'
import { hasIndependentReview } from '../ai/models'
import { configuration } from './catalog'
import { getEvent, getMatter, recordVerifiedHistory } from './history'
import { deriveEvent } from './matterEvidence'
import { present } from './presentation'
import { modelResult } from './modelSchema'
import { claim } from './tables'
import { clampInt, getGeneration, owns, settle } from './work'

// A model callback is not a publication API. Recheck the lease, reading and
// review state and write the candidate, citation history and result together.
export const accept = internalMutation({
  args: { ...claim.fields, result: modelResult },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const now = Date.now()
    const active = await owns(ctx, args, 'model', now)
    if (!active) return false
    const { job, run } = active
    if (!job.itemId || !job.versionId || !job.targetId)
      throw new Error('Missing model input.')
    const [item, version, target, scan] = await Promise.all([
      ctx.db.get('pipelineItems', job.itemId),
      ctx.db.get('pipelineVersions', job.versionId),
      ctx.db.get('pipelineTargets', job.targetId),
      ctx.db.get('pipelineScans', job.scanId),
    ])
    if (
      !item ||
      !version ||
      !target ||
      !scan ||
      item.disposition !== 'pending' ||
      item.status !== 'ready' ||
      item.generation !== run.generation ||
      version.targetId !== target._id
    )
      throw new Error('Invalid model job.')
    const reading = await ctx.db.get('pipelineReadings', item.readingId)
    if (!reading?.sealedAt || reading.versionId !== version._id)
      throw new Error('Unsealed model input.')
    // A source can amend an attachment while providers are working. Keep
    // the call and its charge in the ledger, with no write to live history.
    if (
      target.currentVersionId !== version._id ||
      target.currentReadingId !== reading._id
    ) {
      const reason = 'superseded_input'
      await ctx.db.patch('pipelineItems', item._id, {
        disposition: 'archived',
        reason,
      })
      await settle(ctx, job, 'done', now, reason, { archived: 1 })
      return true
    }
    if (run.mode !== 'replay' && !reading.complete)
      throw new Error('A partial reading cannot establish a decision.')
    const { result } = args
    let reason = result.reason.slice(0, 200)
    if (result.disposition === 'retry') {
      await settle(ctx, job, 'retry', now, reason, {}, result.retryAfterMs)
      return true
    }
    if (
      result.verified.length + result.flagged.length > 3 ||
      (result.disposition === 'verified' && !result.verified.length) ||
      (['archived', 'blocked'].includes(result.disposition) &&
        (result.verified.length || result.flagged.length))
    )
      throw new Error('Unexpected draft count.')
    const source = configuration(job.sourceSlug)
    let verified = 0
    let held =
      result.disposition === 'held' ||
      result.disposition === 'blocked' ||
      result.flagged.length > 0
    for (const receipt of result.verified) {
      if (
        receipt.reviewState !== 'verified' ||
        !receipt.reviewModel ||
        !receipt.citations.length ||
        !hasIndependentReview(receipt.extractionModel, receipt.reviewModel) ||
        receipt.jurisdictionSlug !== source.jurisdictionSlug
      )
        throw new Error('Missing independent verification.')
      const input = {
        generation: run.generation,
        sourceSlug: source.slug,
        jurisdictionSlug: source.jurisdictionSlug,
        listingKey: scan.listingKey,
        bodyKey: councilItemBody(source.slug, target.bodyKey, item.itemText),
        itemKey: item.itemKey,
        versionKey: version.versionKey,
        url: version.url,
        title: version.title,
        recordKind: version.recordKind,
        meetingDate: version.meetingDay,
        publishedDate: version.postedDay,
        observedAt: version.fetchedAt,
        verifiedAt: now,
        receipt,
        evidenceText: item.evidence,
        itemText: item.itemText,
      }
      const facts = await deriveEvent(input)
      const projection = present(
        receipt,
        facts.citations,
        source.slug,
        item,
        version.url,
      )
      const event = projection.hold
        ? null
        : await recordVerifiedHistory(ctx, input, facts)
      const searchText =
        !event || event.held
          ? ''
          : [
              projection.receipt.searchText,
              ...projection.citations.map((c) => c.quote),
            ].join(' ')
      await ctx.db.insert('pipelineDrafts', {
        generation: run.generation,
        mode: run.mode,
        updateDueAt: run.mode === 'shadow' && event ? now : undefined,
        itemId: item._id,
        versionId: version._id,
        matterKey: event?.matterKey,
        eventKey: event?.eventKey,
        jurisdictionSlug: source.jurisdictionSlug,
        verifiedAt: now,
        receipt,
        omittedBullets: projection.omittedBullets,
        contextCitation: projection.contextCitation,
        displayHold: projection.hold,
        status: !event || event.held ? 'held' : 'verified',
        searchText,
      })
      if (!event) {
        held = true
        reason = projection.hold ?? 'unverified_claim'
      } else if (event.held) {
        held = true
        const current = await getEvent(ctx, run.generation, event.eventKey)
        const matter = await getMatter(ctx, run.generation, event.matterKey)
        reason = current?.hold ?? matter?.hold ?? 'history_needs_review'
      } else verified++
    }
    for (const receipt of result.flagged) {
      await ctx.db.insert('pipelineDrafts', {
        generation: run.generation,
        mode: run.mode,
        itemId: item._id,
        versionId: version._id,
        jurisdictionSlug: source.jurisdictionSlug,
        receipt,
        status: 'flagged',
        searchText: '',
      })
    }
    const disposition =
      result.disposition === 'blocked'
        ? 'blocked'
        : held
          ? 'held'
          : result.disposition
    await ctx.db.patch('pipelineItems', item._id, {
      disposition,
      reason,
      modelFingerprint: result.fingerprint,
    })
    await settle(ctx, job, held ? 'held' : 'done', now, reason, {
      verified,
      archived: Number(disposition === 'archived'),
    })
    return true
  },
})

// Deterministically re-evaluate already independently reviewed held drafts
// after projection or citation-validation fixes at zero AI cost. Never touches
// flagged drafts and never weakens evidence or review independence checks.
export const recheckHeldDrafts = internalMutation({
  args: {
    generation: v.string(),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    checked: v.number(),
    promoted: v.number(),
    stillDisplayHeld: v.number(),
    historyHeld: v.number(),
    skipped: v.number(),
    continueCursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.state === 'sealed')
      throw new Error('Generation is missing or sealed.')
    const numItems = clampInt(args.limit, 1, 25, 15)
    const page = await ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_status_and_verifiedAt', (q) =>
        q.eq('generation', args.generation).eq('status', 'held'),
      )
      .paginate({ numItems, cursor: args.cursor ?? null })
    const now = Date.now()
    let checked = 0
    let promoted = 0
    let stillDisplayHeld = 0
    let historyHeld = 0
    let skipped = 0
    for (const draft of page.page) {
      checked++
      if (draft.matterKey !== undefined || draft.eventKey !== undefined) {
        historyHeld++
        continue
      }
      const { receipt } = draft
      if (
        receipt.reviewState !== 'verified' ||
        !receipt.reviewModel ||
        !receipt.citations.length ||
        !hasIndependentReview(receipt.extractionModel, receipt.reviewModel)
      ) {
        skipped++
        continue
      }
      const [item, version] = await Promise.all([
        ctx.db.get('pipelineItems', draft.itemId),
        ctx.db.get('pipelineVersions', draft.versionId),
      ])
      if (
        !item ||
        !version ||
        item.generation !== run.generation ||
        version.generation !== run.generation
      ) {
        skipped++
        continue
      }
      const [target, jobs] = await Promise.all([
        ctx.db.get('pipelineTargets', version.targetId),
        ctx.db
          .query('pipelineJobs')
          .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
          .take(10),
      ])
      const job = jobs.find(
        (j) =>
          j.stage === 'model' &&
          j.generation === run.generation &&
          j.versionId === version._id,
      )
      const scan = job ? await ctx.db.get('pipelineScans', job.scanId) : null
      if (
        !target ||
        !job ||
        !scan ||
        target.currentVersionId !== version._id ||
        target.currentReadingId !== item.readingId
      ) {
        skipped++
        continue
      }
      const source = configuration(version.sourceSlug)
      if (receipt.jurisdictionSlug !== source.jurisdictionSlug) {
        skipped++
        continue
      }
      const input = {
        generation: run.generation,
        sourceSlug: source.slug,
        jurisdictionSlug: source.jurisdictionSlug,
        listingKey: scan.listingKey,
        bodyKey: councilItemBody(source.slug, target.bodyKey, item.itemText),
        itemKey: item.itemKey,
        versionKey: version.versionKey,
        url: version.url,
        title: version.title,
        recordKind: version.recordKind,
        meetingDate: version.meetingDay,
        publishedDate: version.postedDay,
        observedAt: version.fetchedAt,
        verifiedAt: draft.verifiedAt ?? now,
        receipt,
        evidenceText: item.evidence,
        itemText: item.itemText,
      }
      const facts = await deriveEvent(input)
      const projection = present(
        receipt,
        facts.citations,
        source.slug,
        item,
        version.url,
      )
      if (projection.hold) {
        await ctx.db.patch('pipelineDrafts', draft._id, {
          displayHold: projection.hold,
          omittedBullets: projection.omittedBullets,
          contextCitation: projection.contextCitation,
        })
        stillDisplayHeld++
        continue
      }
      const event = await recordVerifiedHistory(ctx, input, facts)
      if (event.held) {
        await ctx.db.patch('pipelineDrafts', draft._id, {
          displayHold: undefined,
          matterKey: event.matterKey,
          eventKey: event.eventKey,
          omittedBullets: projection.omittedBullets,
          contextCitation: projection.contextCitation,
        })
        historyHeld++
        continue
      }
      const searchText = [
        projection.receipt.searchText,
        ...projection.citations.map((c) => c.quote),
      ].join(' ')
      await ctx.db.patch('pipelineDrafts', draft._id, {
        status: 'verified',
        displayHold: undefined,
        matterKey: event.matterKey,
        eventKey: event.eventKey,
        omittedBullets: projection.omittedBullets,
        contextCitation: projection.contextCitation,
        searchText,
        verifiedAt: draft.verifiedAt ?? now,
        ...(run.mode === 'shadow' && { updateDueAt: now }),
      })
      if (item.disposition === 'held') {
        const siblings = await ctx.db
          .query('pipelineDrafts')
          .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
          .collect()
        if (
          siblings.every((s) => s._id === draft._id || s.status === 'verified')
        ) {
          await ctx.db.patch('pipelineItems', item._id, {
            disposition: 'verified',
            reason: 'rechecked_verified',
          })
        }
      }
      promoted++
    }
    return {
      checked,
      promoted,
      stillDisplayHeld,
      historyHeld,
      skipped,
      continueCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    }
  },
})
