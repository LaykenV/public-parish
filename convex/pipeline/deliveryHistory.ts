// Read-only adapters for the private rehearsal. Load again at handoff, even
// if the held draft ID hasn't changed. The review or its matter may have.
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { hasIndependentReview } from '../ai/models'
import { weekKeyFor } from '../email/alertRuns'
import { MAX_FOLLOWS_PER_SUBSCRIBER } from '../email/subscriptions'
import type {
  DeliveryEvent,
  DeliveryFollow,
  DeliveryRecord,
  DeliveryUnit,
  ReceiptMapping,
} from './delivery'
import { getEvent, getMatter, matchesReceiptEvidence } from './history'
import { present } from './presentation'
import { assessLegacy } from './historyLegacy'
import { projectsForEvent } from './historyViews'
import { keyFor } from './matterEvidence'
import { getGeneration, sameCitation } from './work'

type Event = Doc<'historyEvents'>
type Version = Doc<'pipelineVersions'>

// A shadow can import old URLs. A later inventory pass repoints its row
// to the newest observation. Check the first version that proved this
// event, even when a later copy has different bytes at the same address.
async function fromInventory(ctx: QueryCtx, version: Version) {
  const { generation, sourceSlug, url } = version
  const [mark, source] = await Promise.all([
    ctx.db
      .query('pipelineWatermarks')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique(),
    ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', sourceSlug))
      .unique(),
  ])
  if (!mark || !source) return false
  const documents = await ctx.db
    .query('sourceDocuments')
    .withIndex('by_sourceId_and_url', (q) =>
      q.eq('sourceId', source._id).eq('url', url),
    )
    .take(2)
  const imported = documents.filter((d) => d._creationTime <= mark.through)
  if (imported.length > 1) return true
  const doc = imported.at(0)
  if (!doc) return false
  const entry = await ctx.db
    .query('pipelineArchiveImports')
    .withIndex('by_generation_and_documentId', (q) =>
      q.eq('generation', generation).eq('documentId', doc._id),
    )
    .unique()
  if (!entry?.observationId || !version.previousVersionId) return true
  // The importer queues an unseen URL once. An event first proved by a
  // later version of that URL can be a genuinely new action.
  const previous = await ctx.db.get(
    'pipelineVersions',
    version.previousVersionId,
  )
  return previous?.generation !== generation || previous.url !== url
}

// A new file or second account must not turn a previously imported vote
// into a new one, even if the first file has since been replaced.
async function origin(ctx: QueryCtx, event: Event, current: Version) {
  const { generation, eventKey } = event
  const first = await ctx.db
    .query('historyEvidence')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .first()
  if (!first) return null
  const version =
    first.versionKey === current.versionKey
      ? current
      : await ctx.db
          .query('pipelineVersions')
          .withIndex('by_generation_and_versionKey', (q) =>
            q.eq('generation', generation).eq('versionKey', first.versionKey),
          )
          .unique()
  if (!version) return null
  // A fetch can finish after the live watermark even if queued before it.
  const observations = await ctx.db
    .query('pipelineObservations')
    .withIndex('by_targetId_and_observedAt', (q) =>
      q.eq('targetId', version.targetId).lte('observedAt', version.fetchedAt),
    )
    .order('desc')
    .take(8)
  const observed = observations.find(
    (o) => o.versionId === version._id && o.status === 'fetched',
  )
  if (!observed || observed.generation !== generation) return null
  return {
    version,
    observed,
    firstSeenAt: Math.min(event.firstSeenAt, observed.observedAt),
  }
}

function changeFor(event: Event): DeliveryEvent['change'] {
  if (event.change === 'correction') return 'correction'
  switch (event.action) {
    case 'deferred':
    case 'scheduled':
      return 'date'
    case 'proposed':
      return event.scheduledDate ? 'date' : 'other'
    case 'ongoing':
      return 'other'
    default:
      return 'outcome'
  }
}

// Follow only explicit reviewed corrections back to the original event.
// A later approval of a proposal is a different action, not revision two.
async function identity(ctx: QueryCtx, event: Event) {
  let root = event
  let verifiedAt = event.verifiedAt
  const visited = new Set<string>()
  while (root.change) {
    if (!root.supersedes || visited.has(root.eventKey) || visited.size >= 20)
      return null
    visited.add(root.eventKey)
    const prior = await getEvent(ctx, root.generation, root.supersedes)
    if (
      !prior ||
      prior.hold ||
      prior.supersededBy !== root.eventKey ||
      prior.matterKey !== event.matterKey
    )
      return null
    const reviews = await ctx.db
      .query('historyReviews')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', root.generation).eq('eventKey', root.eventKey),
      )
      .order('desc')
      .take(20)
    const review = reviews.find(
      (r) => r.action === root.change && r.targetEventKey === root.supersedes,
    )
    if (!review) return null
    verifiedAt = Math.max(verifiedAt, review.reviewedAt)
    if (root.change === 'update') break
    root = prior
  }
  if (root.supersedes && !root.change) return null
  return {
    unit: { eventKey: root.eventKey, revision: event.eventKey },
    verifiedAt,
    // Compare facts independently of titles, page positions or file bytes.
    materialDigest: await keyFor(
      event.bodyKey,
      event.action,
      event.occurredDate,
      event.scheduledDate,
      event.effectiveDate,
      event.orderDecision,
      event.tally,
      event.rollCallDigest,
      event.amountUsd,
      event.change,
      event.supersedes,
      event.supersededBy,
    ),
  }
}

export async function deliveryEventForDraft(
  ctx: QueryCtx,
  draftId: Id<'pipelineDrafts'>,
  asOf: number,
): Promise<DeliveryEvent | null> {
  const current = await currentDraft(ctx, draftId, asOf)
  return current?.delivery ?? null
}

// Return the same checked text and proof to the private renderer, read
// generation and no-send planner. A changed reading invalidates all three.
export async function currentDraft(
  ctx: QueryCtx,
  draftId: Id<'pipelineDrafts'>,
  asOf: number,
) {
  const draft = await ctx.db.get('pipelineDrafts', draftId)
  if (
    !draft ||
    draft.status !== 'verified' ||
    draft.displayHold ||
    !draft.eventKey ||
    draft.verifiedAt === undefined ||
    draft.verifiedAt > asOf
  )
    return null
  const { generation, receipt, eventKey } = draft
  if (
    receipt.reviewState !== 'verified' ||
    !hasIndependentReview(receipt.extractionModel, receipt.reviewModel) ||
    receipt.jurisdictionSlug !== draft.jurisdictionSlug ||
    !receipt.citations.length
  )
    return null

  const [run, event] = await Promise.all([
    getGeneration(ctx, generation),
    getEvent(ctx, generation, eventKey),
  ])
  if (
    !run ||
    run.mode !== draft.mode ||
    !event ||
    event.hold ||
    event.supersededBy
  )
    return null
  const [matter, version, item] = await Promise.all([
    getMatter(ctx, generation, event.matterKey),
    ctx.db.get('pipelineVersions', draft.versionId),
    ctx.db.get('pipelineItems', draft.itemId),
  ])
  if (
    !matter ||
    matter.hold ||
    matter.redirectTo ||
    matter.currentEventKey !== eventKey ||
    !version ||
    version.generation !== generation ||
    !item ||
    item.generation !== generation ||
    item.disposition !== 'verified'
  )
    return null
  const [target, reading, proofs] = await Promise.all([
    ctx.db.get('pipelineTargets', version.targetId),
    ctx.db.get('pipelineReadings', item.readingId),
    ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_itemKey', (q) =>
        q.eq('generation', generation).eq('itemKey', item.itemKey),
      )
      .take(4),
  ])
  if (
    !target ||
    target.generation !== generation ||
    target.currentVersionId !== version._id ||
    target.currentReadingId !== item.readingId ||
    !reading?.sealedAt ||
    reading.generation !== generation ||
    reading.versionId !== version._id ||
    !reading.complete ||
    proofs.length > 3
  )
    return null
  // The worker accepts at most three drafts per item. Never use a sibling's
  // proof or the same passage on an obsolete version.
  const proof = proofs.find(
    (candidate) =>
      candidate.eventKey === eventKey &&
      candidate.versionKey === version.versionKey &&
      candidate.url === version.url &&
      candidate.sourceSlug === version.sourceSlug &&
      candidate.verifiedAt <= asOf &&
      matchesReceiptEvidence(candidate, receipt, item.itemText),
  )
  if (!proof) return null
  const view = present(
    receipt,
    proof.citations,
    version.sourceSlug,
    item,
    version.url,
  )
  if (
    view.hold ||
    (draft.contextCitation &&
      (!view.contextCitation ||
        !sameCitation(draft.contextCitation, view.contextCitation)))
  )
    return null
  const [material, projects, first] = await Promise.all([
    identity(ctx, event),
    projectsForEvent(ctx, generation, eventKey, {
      proof,
      category: receipt.category,
      jurisdictionSlug: receipt.jurisdictionSlug,
    }),
    origin(ctx, event, version),
  ])
  if (!material || material.verifiedAt > asOf || projects.truncated || !first)
    return null
  let mode: DeliveryEvent['mode'] = run.mode
  if (mode === 'shadow') {
    if (
      [version, first.version].some(
        (v) => v.selection !== 'current' && v.selection !== 'upcoming',
      )
    )
      mode = 'historical'
    else if (await fromInventory(ctx, first.version)) mode = 'catchup'
  }
  const delivery: DeliveryEvent = {
    ...material.unit,
    materialDigest: material.materialDigest,
    generation,
    mode,
    current: true,
    matterKey: event.matterKey,
    change: changeFor(event),
    firstSeenAt: first.firstSeenAt,
    // A second account cannot restart the original delivery window.
    verifiedAt: material.verifiedAt,
    postedDay: first.version.revisedDay ?? first.version.postedDay,
    publishedDate:
      first.version.revisedDay ??
      first.version.postedDay ??
      first.version.publishedDate,
    trackerSlugs: projects.trackerSlugs,
    receipt: {
      jurisdictionSlug: receipt.jurisdictionSlug,
      status: receipt.status,
      reviewState: receipt.reviewState,
      citizenHeatScore: receipt.citizenHeatScore,
      nextDeadline: receipt.nextDeadline,
    },
  }
  return {
    delivery,
    draft,
    item,
    reading,
    matter,
    event,
    version,
    view,
    target,
    first,
  }
}

// Check each old receipt in both histories before replacing its delivery
// keys. Matching receipt text alone cannot establish the same motion.
export async function deliveryReceiptMapping(
  ctx: QueryCtx,
  receiptId: Id<'receipts'>,
  generations: readonly [string, string],
): Promise<ReceiptMapping> {
  const hold = (state: ReceiptMapping['state']): ReceiptMapping => ({
    receiptId,
    state,
    units: [],
  })
  if (generations[0] === generations[1]) return hold('conflict')
  const receipt = await ctx.db.get('receipts', receiptId)
  if (
    !receipt ||
    receipt.reviewState !== 'verified' ||
    receipt.publishedAt === undefined
  )
    return hold('missing')
  let previous: string | undefined
  let units: DeliveryUnit[] = []
  for (const generation of generations) {
    const assessment = await assessLegacy(ctx, generation, receipt)
    if (assessment.state !== 'linked') return hold(assessment.state)
    units = []
    const claims = new Set<string>()
    const seenEventKeys = new Set<string>()
    const facts = []
    for (const match of assessment.matches) {
      const [event, evidence] = await Promise.all([
        getEvent(ctx, generation, match.eventKey),
        ctx.db.get('historyEvidence', match.evidenceId),
      ])
      if (
        !event ||
        !evidence ||
        evidence.generation !== generation ||
        evidence.eventKey !== event.eventKey ||
        match.claimKeys.some((k) => claims.has(k))
      )
        return hold('conflict')
      const material = await identity(ctx, event)
      if (!material || seenEventKeys.has(material.unit.eventKey))
        return hold('conflict')
      seenEventKeys.add(material.unit.eventKey)
      for (const k of match.claimKeys) claims.add(k)
      units.push(material.unit)
      facts.push(
        JSON.stringify([
          material.unit,
          event.matterKey,
          material.materialDigest,
          [...match.claimKeys].sort(),
        ]),
      )
    }
    const signature = JSON.stringify(facts.sort())
    if (!units.length || (previous && signature !== previous))
      return hold('conflict')
    previous = signature
  }
  return { receiptId, state: 'linked', units }
}

export function validTimestamp(
  value: number | undefined,
  now: number,
): value is number {
  return (
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= now
  )
}

export function legacyDeliveryRecord(
  row: Doc<'emailDeliveries'>,
): DeliveryRecord | null {
  const { subscriberId, receiptIds, idempotencyKey } = row
  if (row.kind === 'instant_alert') {
    return receiptIds.length === 1 &&
      idempotencyKey === 'instant:' + subscriberId + ':' + receiptIds[0]
      ? { timing: 'instant', receiptIds }
      : null
  }
  const prefix = 'weekly:' + subscriberId + ':'
  const weekKey = idempotencyKey.slice(prefix.length)
  return row.kind === 'weekly_roundup' &&
    idempotencyKey.startsWith(prefix) &&
    weekKey <= weekKeyFor(row.createdAt) &&
    receiptIds.length > 0 &&
    receiptIds.length <= 10 &&
    new Set(receiptIds).size === receiptIds.length
    ? { timing: 'weekly', weekKey, receiptIds }
    : null
}

export async function loadVerifiedFollows(
  ctx: QueryCtx,
  subscriberId: Id<'emailSubscribers'>,
  verifiedAt: number,
  sinceFloor: number,
  now: number,
): Promise<{
  follows: DeliveryFollow[]
  choices: Doc<'follows'>[]
} | null> {
  const choices = await ctx.db
    .query('follows')
    .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
      q.eq('subscriberId', subscriberId),
    )
    .take(MAX_FOLLOWS_PER_SUBSCRIBER + 1)
  if (!choices.length || choices.length > MAX_FOLLOWS_PER_SUBSCRIBER)
    return null
  const seen = new Set<string>()
  const follows: DeliveryFollow[] = []
  for (const row of choices) {
    const { targetType, targetKey, cadence, updatedAt, createdAt } = row
    const key = JSON.stringify([targetType, targetKey])
    if (
      !targetKey.trim() ||
      seen.has(key) ||
      !validTimestamp(createdAt, now) ||
      !validTimestamp(updatedAt, now) ||
      updatedAt < createdAt ||
      createdAt < verifiedAt
    )
      return null
    seen.add(key)
    const since = Math.max(updatedAt, sinceFloor)
    if (row.targetType === 'matter') {
      if (
        !row.changes.length ||
        !row.question.trim() ||
        new Set(row.changes).size !== row.changes.length
      )
        return null
      follows.push({
        targetType: 'matter',
        targetKey,
        cadence,
        since,
        changes: row.changes,
      })
    } else {
      follows.push({ targetType: row.targetType, targetKey, cadence, since })
    }
  }
  return { follows, choices }
}
