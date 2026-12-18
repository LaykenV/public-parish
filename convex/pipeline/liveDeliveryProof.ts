import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import type { DeliveryEvent } from './delivery'
import { activeUpdates } from './updatePermit'
import { currentDraft } from './deliveryHistory'
import type { Permit } from './liveDelivery'
import { keyFor } from './matterEvidence'
import { sameListingContext } from './policy'
import type { Publication } from './released'
import { containsPaymentDetails } from './segmentsSensitive'
import { getListing, sameCitation } from './work'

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

type Checked = Doc<'pipelineScans'> & { checkedAt: number; finishedAt: number }

function complete(scan: Doc<'pipelineScans'>, asOf: number): scan is Checked {
  return (
    !!scan.checkedAt &&
    !!scan.finishedAt &&
    scan.startedAt <= scan.checkedAt &&
    scan.checkedAt <= scan.finishedAt &&
    scan.finishedAt <= asOf &&
    !scan.problem &&
    !scan.failed &&
    !scan.pending
  )
}

// A settled discovery can include an unreadable attachment elsewhere
// on the listing. Account for every hold, including its target. Never
// excuse a gap on this record or in the listing itself.
async function unrelatedHolds(
  ctx: QueryCtx,
  scan: Checked,
  targetId: Id<'pipelineTargets'>,
) {
  if (!scan.held) return true
  if (scan.held > 64) return false
  const jobs = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_scanId_and_state', (q) =>
      q.eq('scanId', scan._id).eq('state', 'held'),
    )
    .take(65)
  return (
    jobs.length === scan.held &&
    jobs.every(
      (job) =>
        job.generation === scan.generation &&
        job.sourceSlug === scan.sourceSlug &&
        job.stage !== 'discover' &&
        job.targetId !== undefined &&
        job.targetId !== targetId,
    )
  )
}

// A filing or meeting day can rule out an old record. It cannot prove when
// a clerk posted it. Without a posting day, bracket the first appearance
// between consecutive, non-overlapping checks of the same live listing.
async function firstAppearance(
  ctx: QueryCtx,
  { version, event, delivery, target, first }: Current,
  scan: Checked,
  listing: Doc<'pipelineListings'>,
  liveFrom: number,
  now: number,
) {
  const { generation, sourceSlug } = version
  const { observed: original } = first
  const { latestScanId, intervalMs } = listing
  const observedDay = chicagoDay(original.observedAt)
  const cutoff = chicagoDay(liveFrom)
  if (
    version.previousVersionId ||
    target.firstSeenAt !== original.observedAt ||
    delivery.firstSeenAt !== original.observedAt ||
    !latestScanId ||
    listing.refreshPending ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs <= 0 ||
    delivery.verifiedAt - original.observedAt >= intervalMs ||
    [version.publishedDate, version.meetingDay, event.occurredDate].some(
      (day) => day !== undefined && (!isCalendarDay(day) || day < cutoff),
    ) ||
    (event.occurredDate && event.occurredDate > observedDay) ||
    (version.publishedDate &&
      version.publishedDate > observedDay &&
      version.publishedDate !== version.meetingDay)
  )
    return false

  // Targets retain every observation, including excluded and failed rows.
  // Also reject renamed copies and URLs re-keyed under a new official ID.
  const [checks, earliestUrl, earliestBytes, latest, seen] = await Promise.all([
    ctx.db
      .query('pipelineScans')
      .withIndex('by_generation_and_listingKey_and_startedAt', (q) =>
        q
          .eq('generation', generation)
          .eq('listingKey', scan.listingKey)
          .lte('startedAt', scan.startedAt),
      )
      .order('desc')
      .take(2),
    ctx.db
      .query('pipelineObservations')
      .withIndex('by_generation_and_sourceSlug_and_urlHash', (q) =>
        q
          .eq('generation', generation)
          .eq('sourceSlug', sourceSlug)
          .eq('urlHash', original.urlHash),
      )
      .first(),
    ctx.db
      .query('pipelineVersions')
      .withIndex('by_generation_and_digest', (q) =>
        q.eq('generation', generation).eq('digest', version.digest),
      )
      .first(),
    ctx.db.get('pipelineScans', latestScanId),
    ctx.db
      .query('pipelineObservations')
      .withIndex('by_scanId_and_targetId', (q) =>
        q.eq('scanId', latestScanId).eq('targetId', target._id),
      )
      .unique(),
  ])
  const [current, before] = checks
  return (
    checks.length === 2 &&
    current._id === scan._id &&
    before.sourceSlug === sourceSlug &&
    before.found > 0 &&
    before.startedAt >= liveFrom &&
    before.startedAt < scan.startedAt &&
    complete(before, scan.startedAt) &&
    (await unrelatedHolds(ctx, before, target._id)) &&
    // Allow scheduler jitter, never a missed cycle.
    scan.checkedAt - before.checkedAt < 2 * intervalMs &&
    earliestUrl?._id === original._id &&
    earliestBytes?._id === version._id &&
    !!latest &&
    latest.generation === generation &&
    latest.listingKey === scan.listingKey &&
    latest.sourceSlug === sourceSlug &&
    latest.startedAt >= scan.startedAt &&
    complete(latest, now) &&
    now - latest.checkedAt < 2 * intervalMs &&
    (latest.held
      ? listing.lastProblem === 'incomplete_review' &&
        (await unrelatedHolds(ctx, latest, target._id))
      : latest.finishedAt === listing.lastCompleteAt) &&
    latest.checkedAt === listing.lastSuccessAt &&
    seen?.versionId === version._id &&
    seen.sourceSlug === sourceSlug &&
    seen.generation === generation &&
    sameListingContext(version, seen) &&
    (seen.status === 'fetched' || seen.status === 'unchanged') &&
    (seen.selection === 'current' || seen.selection === 'upcoming')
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
  const { version, delivery, target, first } = monitor
  const { observed: original } = first
  if (
    delivery.mode !== 'shadow' ||
    delivery.firstSeenAt <= liveFrom ||
    delivery.firstSeenAt > delivery.verifiedAt ||
    delivery.verifiedAt > now ||
    (delivery.postedDay !== undefined &&
      (!isCalendarDay(delivery.postedDay) ||
        delivery.postedDay < chicagoDay(liveFrom) ||
        delivery.postedDay > chicagoDay(now))) ||
    delivery.postedDay !== (version.revisedDay ?? version.postedDay)
  )
    return false
  if (
    first.version._id !== version._id ||
    target.unresolved ||
    target.generation !== shadow ||
    target.sourceSlug !== version.sourceSlug ||
    target.url !== version.url ||
    !sameListingContext(version, original) ||
    version.fetchedAt > delivery.verifiedAt ||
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
    !complete(scan, now) ||
    !(await unrelatedHolds(ctx, scan, target._id)) ||
    original.observedAt > scan.checkedAt
  )
    return false
  const [listing, prior] = await Promise.all([
    getListing(ctx, shadow, scan.listingKey),
    ctx.db
      .query('pipelineScans')
      .withIndex('by_generation_and_listingKey_and_startedAt', (q) =>
        q
          .eq('generation', shadow)
          .eq('listingKey', scan.listingKey)
          .lte('startedAt', liveFrom),
      )
      .order('desc')
      .take(8),
  ])
  if (
    !listing ||
    listing.sourceSlug !== version.sourceSlug ||
    (listing.lastProblem !== undefined &&
      listing.lastProblem !== 'incomplete_review') ||
    !listing.lastSuccessAt ||
    listing.lastSuccessAt < (listing.lastAttemptAt ?? 0) ||
    listing.lastSuccessAt < scan.checkedAt ||
    listing.lastSuccessAt > now
  )
    return false
  if (listing.lastProblem === 'incomplete_review') {
    const latest =
      listing.latestScanId &&
      (await ctx.db.get('pipelineScans', listing.latestScanId))
    if (
      !latest ||
      !latest.held ||
      latest.generation !== shadow ||
      latest.listingKey !== scan.listingKey ||
      !complete(latest, now) ||
      latest.checkedAt !== listing.lastSuccessAt ||
      !(await unrelatedHolds(ctx, latest, target._id))
    )
      return false
  } else if (
    !listing.lastCompleteAt ||
    listing.lastCompleteAt < (listing.lastAttemptAt ?? 0) ||
    listing.lastCompleteAt < scan.finishedAt
  )
    return false
  let baseline = false
  for (const earlier of prior) {
    if (
      earlier.sourceSlug === version.sourceSlug &&
      complete(earlier, liveFrom) &&
      (await unrelatedHolds(ctx, earlier, target._id))
    ) {
      baseline = true
      break
    }
  }
  if (!baseline) {
    // If a listing had pre-cutoff scans and none succeeded, keep it blocked.
    if (prior.length > 0) return false
    // Otherwise allow a per-listing baseline established after liveFrom so
    // listings whose first scan completed after activation are not muted.
    if (delivery.postedDay === undefined) {
      return firstAppearance(ctx, monitor, scan, listing, liveFrom, now)
    }
    const checks = await ctx.db
      .query('pipelineScans')
      .withIndex('by_generation_and_listingKey_and_startedAt', (q) =>
        q
          .eq('generation', shadow)
          .eq('listingKey', scan.listingKey)
          .lte('startedAt', scan.startedAt),
      )
      .order('desc')
      .take(2)
    const [current, before] = checks
    baseline =
      checks.length === 2 &&
      current._id === scan._id &&
      before.sourceSlug === version.sourceSlug &&
      before.found > 0 &&
      before.startedAt < scan.startedAt &&
      complete(before, scan.startedAt) &&
      (await unrelatedHolds(ctx, before, target._id))
  }
  if (!baseline) return false
  return (
    delivery.postedDay !== undefined ||
    firstAppearance(ctx, monitor, scan, listing, liveFrom, now)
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
    citations.every((c, i) => sameCitation(c, pub.citations[i]))
  )
}

// The deadline instruction appears in the email and is not part of the
// event digest. Accept only whitespace differences across independent drafts.
// The published words still have to match the approved copy exactly.
export function sameDeadlineAction(a?: string, b?: string) {
  const normalize = (text?: string) => text?.trim().replace(/\s+/g, ' ')
  return normalize(a) === normalize(b)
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
    pub.withdrawnAt !== undefined ||
    pub.publishedAt <= permit.liveFrom ||
    pub.publishedAt > (pub.update ? now : permit.authorizedAt) ||
    !pub.recordText ||
    containsPaymentDetails(JSON.stringify(pub))
  )
    return null
  if (pub.update) {
    const approved = await activeUpdates(ctx, now)
    if (
      !approved ||
      approved.row.generation !== permit.generation ||
      approved.grant.publisher !== pub.update.publisher ||
      approved.grant.approval !== pub.update.approval ||
      !Number.isSafeInteger(pub.update.acceptedAt) ||
      pub.update.acceptedAt > now ||
      pub.update.acceptedAt < pub.publishedAt
    )
      return null
  }
  const [book, drafts] = await Promise.all([
    currentDraft(ctx, pub.draftId, now),
    ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', permit.shadow).eq('eventKey', pub.eventKey),
      )
      .take(9),
  ])
  if (
    !book ||
    book.draft.generation !== (pub.update?.publisher ?? permit.generation) ||
    book.delivery.mode !== (pub.update ? 'shadow' : 'backfill') ||
    !currentSelection(book) ||
    !displayed(pub, book) ||
    book.delivery.firstSeenAt <= permit.liveFrom ||
    book.delivery.firstSeenAt > book.delivery.verifiedAt ||
    !drafts.length ||
    drafts.length > 8
  )
    return null
  const rows = await Promise.all(
    drafts.map((draft) => currentDraft(ctx, draft._id, now)),
  )
  let monitor: Current | undefined
  for (const row of rows) {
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
      row.version.postedDay === book.version.postedDay &&
      row.version.revisedDay === book.version.revisedDay &&
      row.version.publishedDate === book.version.publishedDate &&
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
    d.verifiedAt > (pub.update ? now : permit.authorizedAt) ||
    firstSeenAt > verifiedAt ||
    d.receipt.status !== pub.status ||
    d.receipt.jurisdictionSlug !== pub.jurisdictionSlug ||
    d.receipt.nextDeadline.date !== pub.nextDeadline.date ||
    !sameDeadlineAction(
      d.receipt.nextDeadline.action,
      pub.nextDeadline.action,
    ) ||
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
    acceptedAt: pub.update?.acceptedAt,
    postedDay: d.postedDay,
    publishedDate: d.publishedDate,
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
    acceptedAt: c.acceptedAt,
    postedDay: c.postedDay,
    publishedDate: c.publishedDate ?? c.postedDay,
    firstSeenAt: c.firstSeenAt,
    current: true,
    mode: 'shadow',
    receipt: c.receipt,
    trackerSlugs: c.trackerSlugs,
    generation: permit.shadow,
  }
}
