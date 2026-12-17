import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { DeliveryEvent } from './delivery'
import { currentDraft } from './deliveryHistory'
import type { Permit } from './liveDelivery'
import { keyFor } from './matterEvidence'
import type { Publication } from './released'
import { containsPaymentDetails } from './segmentsSensitive'
import { getListing } from './work'

type Current = NonNullable<Awaited<ReturnType<typeof currentDraft>>>
export type Candidate = Doc<'pipelineDeliveryCandidates'>
type Snapshot = Omit<Candidate, '_id' | '_creationTime' | 'sweepId' | 'ordinal'>

function currentSelection(c: Current) {
  return (
    (c.version.selection === 'current' || c.version.selection === 'upcoming') &&
    c.item.status === 'ready' &&
    c.item.kind === 'item' &&
    !containsPaymentDetails(c.item.evidence)
  )
}

function complete(scan: Doc<'pipelineScans'>, asOf: number) {
  return (
    !!scan.checkedAt &&
    !!scan.finishedAt &&
    scan.startedAt <= scan.checkedAt &&
    scan.checkedAt <= scan.finishedAt &&
    scan.finishedAt <= asOf &&
    !scan.problem &&
    !scan.failed &&
    !scan.held &&
    !scan.pending
  )
}

// A newly fetched version of an old document, a manual stage and a new feed
// all look recent in the database. Require a real, complete listing check on
// each side of the cutoff and the first proof of this specific event.
async function freshOrigin(
  ctx: QueryCtx,
  monitor: Current,
  permit: Permit,
  now: number,
) {
  const { shadow, liveFrom } = permit
  const { version, delivery, event } = monitor
  if (
    delivery.mode !== 'shadow' ||
    delivery.firstSeenAt <= liveFrom ||
    delivery.firstSeenAt > delivery.verifiedAt ||
    delivery.verifiedAt > now ||
    !isCalendarDay(delivery.postedDay) ||
    delivery.postedDay < chicagoDay(liveFrom) ||
    delivery.postedDay > chicagoDay(now) ||
    delivery.postedDay !== (version.revisedDay ?? version.postedDay)
  )
    return false
  const first = await ctx.db
    .query('historyEvidence')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', shadow).eq('eventKey', event.eventKey),
    )
    .first()
  if (first?.versionKey !== version.versionKey) return false
  const target = await ctx.db.get('pipelineTargets', version.targetId)
  if (!target || target.unresolved || target.generation !== shadow) return false
  const observations = await ctx.db
    .query('pipelineObservations')
    .withIndex('by_targetId_and_observedAt', (q) =>
      q.eq('targetId', version.targetId).lte('observedAt', version.fetchedAt),
    )
    .order('desc')
    .take(8)
  const original = observations.find(
    (o) => o.versionId === version._id && o.status === 'fetched',
  )
  if (
    !original ||
    original.observedAt <= liveFrom ||
    original.generation !== shadow ||
    original.sourceSlug !== version.sourceSlug ||
    original.selection !== version.selection
  )
    return false
  const scan = await ctx.db.get('pipelineScans', original.scanId)
  if (
    !scan ||
    scan.generation !== shadow ||
    scan.sourceSlug !== version.sourceSlug ||
    scan.startedAt <= liveFrom ||
    scan.startedAt > original.observedAt ||
    !complete(scan, now)
  )
    return false
  const listing = await getListing(ctx, shadow, scan.listingKey)
  if (
    !listing ||
    listing.sourceSlug !== version.sourceSlug ||
    listing.lastProblem ||
    !listing.lastCompleteAt ||
    listing.lastCompleteAt < (listing.lastAttemptAt ?? 0) ||
    listing.lastCompleteAt < (scan.finishedAt ?? 0)
  )
    return false
  const prior = await ctx.db
    .query('pipelineScans')
    .withIndex('by_generation_and_listingKey_and_startedAt', (q) =>
      q
        .eq('generation', shadow)
        .eq('listingKey', scan.listingKey)
        .lte('startedAt', liveFrom),
    )
    .order('desc')
    .take(8)
  return prior.some(
    (s) => s.sourceSlug === version.sourceSlug && complete(s, liveFrom),
  )
}

function displayed(pub: Publication, book: Current) {
  const { receipt, citations } = book.view
  return (
    pub.slug === 'decision-' + book.matter.matterKey &&
    pub.question === book.matter.question &&
    pub.eventKey === book.event.eventKey &&
    pub.matterKey === book.matter.matterKey &&
    pub.decision.eventKey === pub.eventKey &&
    pub.decision.matterKey === pub.matterKey &&
    pub.sourceSlug === book.version.sourceSlug &&
    pub.documentUrl === book.version.url &&
    pub.originalDigest === book.version.digest &&
    pub.publishedAt === book.delivery.verifiedAt &&
    pub.headline === receipt.headline &&
    pub.jurisdictionSlug === receipt.jurisdictionSlug &&
    pub.status === receipt.status &&
    pub.citizenHeatScore === receipt.citizenHeatScore &&
    pub.moneyImpact.summary === receipt.moneyImpact.summary &&
    pub.moneyImpact.amountUsd === receipt.moneyImpact.amountUsd &&
    pub.nextDeadline.action === receipt.nextDeadline.action &&
    pub.nextDeadline.date === receipt.nextDeadline.date &&
    JSON.stringify(pub.tldrBullets) === JSON.stringify(receipt.tldrBullets) &&
    JSON.stringify(pub.trackerSlugs) ===
      JSON.stringify(book.delivery.trackerSlugs) &&
    !!citations.length &&
    pub.citations.length === citations.length &&
    citations.every(
      (c, i) =>
        c.url === pub.citations[i].url &&
        c.quote === pub.citations[i].quote &&
        c.pageOrSection === pub.citations[i].pageOrSection,
    )
  )
}

// Public copy and consent targets come from the immutable release. A matching
// monitored record supplies the earlier clock. A backfill alone can never send.
export async function prove(
  ctx: QueryCtx,
  permit: Permit,
  publicationId: Id<'pipelinePublications'>,
  now: number,
): Promise<{ candidate: Snapshot; pub: Publication } | null> {
  const pub = await ctx.db.get('pipelinePublications', publicationId)
  if (
    !pub ||
    pub.generation !== permit.generation ||
    pub.decision.archived ||
    pub.publishedAt <= permit.liveFrom ||
    pub.publishedAt > permit.authorizedAt ||
    !pub.recordText ||
    containsPaymentDetails(JSON.stringify(pub))
  )
    return null
  const book = await currentDraft(ctx, pub.draftId, now)
  if (
    !book ||
    book.draft.generation !== permit.generation ||
    book.delivery.mode !== 'backfill' ||
    !currentSelection(book) ||
    !displayed(pub, book) ||
    book.delivery.firstSeenAt <= permit.liveFrom ||
    book.delivery.firstSeenAt > book.delivery.verifiedAt
  )
    return null
  const drafts = await ctx.db
    .query('pipelineDrafts')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', permit.shadow).eq('eventKey', pub.eventKey),
    )
    .take(9)
  if (!drafts.length || drafts.length > 8) return null
  let monitor: Current | undefined
  for (const draft of drafts) {
    const row = await currentDraft(ctx, draft._id, now)
    if (
      !row ||
      !currentSelection(row) ||
      row.delivery.mode !== 'shadow' ||
      row.delivery.materialDigest !== book.delivery.materialDigest ||
      row.delivery.eventKey !== book.delivery.eventKey ||
      row.delivery.revision !== pub.eventKey ||
      row.delivery.matterKey !== pub.matterKey ||
      row.delivery.change !== book.delivery.change
    )
      return null
    if (
      row.version.sourceSlug === pub.sourceSlug &&
      row.version.url === pub.documentUrl &&
      row.version.digest === pub.originalDigest &&
      row.item.fingerprint === book.item.fingerprint
    ) {
      if (monitor) return null
      monitor = row
    }
  }
  if (!monitor || !(await freshOrigin(ctx, monitor, permit, now))) return null
  const d = monitor.delivery
  const verifiedAt = Math.min(pub.publishedAt, d.verifiedAt)
  const firstSeenAt = Math.min(book.delivery.firstSeenAt, d.firstSeenAt)
  if (
    !d.materialDigest ||
    !d.postedDay ||
    d.verifiedAt > permit.authorizedAt ||
    firstSeenAt > verifiedAt ||
    d.receipt.status !== pub.status ||
    d.receipt.jurisdictionSlug !== pub.jurisdictionSlug ||
    d.receipt.nextDeadline.date !== pub.nextDeadline.date ||
    d.receipt.nextDeadline.action !== pub.nextDeadline.action ||
    JSON.stringify([...d.trackerSlugs].sort()) !==
      JSON.stringify([...pub.trackerSlugs].sort())
  )
    return null
  if (permit.previous) {
    const prior = await ctx.db
      .query('pipelinePublications')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', permit.previous!).eq('eventKey', pub.eventKey),
      )
      .take(2)
    if (
      prior.length > 1 ||
      prior.some(
        (p) =>
          p.publishedAt <= permit.liveFrom ||
          p.matterKey !== pub.matterKey ||
          p.status !== pub.status,
      )
    )
      return null
  }
  const candidate: Snapshot = {
    publicationId,
    shadowDraftId: monitor.draft._id,
    proofHash: await keyFor(
      pub,
      d,
      monitor.draft._id,
      book.delivery,
      monitor.item.fingerprint,
    ),
    eventKey: d.eventKey,
    revision: d.revision,
    matterKey: d.matterKey,
    materialDigest: d.materialDigest,
    change: d.change,
    firstSeenAt,
    verifiedAt,
    postedDay: d.postedDay,
    trackerSlugs: pub.trackerSlugs,
    receipt: {
      jurisdictionSlug: pub.jurisdictionSlug,
      status: pub.status,
      reviewState: 'verified',
      nextDeadline: pub.nextDeadline,
      citizenHeatScore: Math.min(
        pub.citizenHeatScore,
        d.receipt.citizenHeatScore,
      ),
    },
  }
  return { candidate, pub }
}

export function asEvent(c: Snapshot, permit: Permit): DeliveryEvent {
  return {
    eventKey: c.eventKey,
    revision: c.revision,
    matterKey: c.matterKey,
    change: c.change,
    materialDigest: c.materialDigest,
    verifiedAt: c.verifiedAt,
    postedDay: c.postedDay,
    publishedDate: c.postedDay,
    firstSeenAt: c.firstSeenAt,
    current: true,
    mode: 'shadow',
    receipt: c.receipt,
    trackerSlugs: c.trackerSlugs,
    generation: permit.shadow,
  }
}
