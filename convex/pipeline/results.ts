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
import { owns, settle } from './work'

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
