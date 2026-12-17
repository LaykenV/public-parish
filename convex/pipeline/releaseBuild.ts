// Build a read-only generation in bounded transactions. Every row starts
// inaccessible, including through Ask, tracker links and direct URLs.
import { v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { env, internalMutation, internalQuery } from '../_generated/server'
import { JURISDICTION_SLUGS } from '../validators'
import type { JurisdictionSlug } from '../validators'
import { chicagoDay } from '../../src/lib/chicago-day'
import { feedRankScore } from '../receipts/ranking'
import schema from '../schema'
import {
  candidateSources,
  configuration,
  listingInfo,
  MAX_LISTINGS,
} from './catalog'
import { currentDraft } from './deliveryHistory'
import { releaseRow, placeChannel, trackerChannel } from './released'
import { getGeneration } from './work'
import { daysFrom, validDay } from './policy'
import { localEffect } from './historyLocal'
import { keyFor } from './matterEvidence'
import { containsPaymentDetails } from './segmentsSensitive'
import { reviewVersion } from './reviewVersion'

type Release = Doc<'pipelineReleases'>
type Current = NonNullable<Awaited<ReturnType<typeof currentDraft>>>
type Publication = Omit<Doc<'pipelinePublications'>, '_creationTime' | '_id'>
type Link = Pick<Doc<'pipelinePlacements'>, 'reason' | 'citation' | 'support'>
const gen = { generation: v.string() }
const releaseValidator = schema.doc('pipelineReleases')
const batch = 4

export function isolated() {
  return (
    /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(env.CONVEX_CLOUD_URL) &&
    env.PUBLIC_SITE_URL === 'https://restore.invalid' &&
    env.AGENTMAIL_API_KEY === 'no-sends' &&
    env.PIPELINE_SHADOW_ENABLED === 'false' &&
    env.SOURCE_MONITORING_ENABLED === 'false' &&
    !env.GEMINI_API_KEY &&
    !env.OPENROUTER_API_KEY &&
    !env.OPENAI_API_KEY
  )
}
export async function ensureFullInventory(
  ctx: QueryCtx,
  generation: string,
  through: number,
  day: string,
) {
  const run = await getGeneration(ctx, generation)
  if (
    !run ||
    run.mode !== 'backfill' ||
    run.state !== 'sealed' ||
    run.asOfDay !== day ||
    chicagoDay() !== day
  )
    throw new Error('Use a sealed backfill for the current Chicago day.')
  const mark = await ctx.db
    .query('pipelineWatermarks')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
  const newer = await ctx.db
    .query('sourceDocuments')
    .withIndex('by_creation_time', (q) => q.gt('_creationTime', through))
    .first()
  if (
    !mark?.completedAt ||
    mark.through !== through ||
    !mark.pass ||
    mark.held ||
    mark.otherSources ||
    newer
  )
    throw new Error(
      'Reconcile changed originals and repeat the final inventory.',
    )
  const rows = await ctx.db
    .query('pipelineListings')
    .withIndex('by_generation_and_listingKey', (q) =>
      q.eq('generation', generation),
    )
    .take(MAX_LISTINGS + 1)
  const required = new Map(
    candidateSources.flatMap((s) =>
      listingInfo(s).map((l) => [l.listingKey, l] as const),
    ),
  )
  for (const row of rows) {
    const info = required.get(row.listingKey)
    if (
      !info ||
      info.sourceSlug !== row.sourceSlug ||
      info.label !== row.label ||
      info.intervalMs !== row.intervalMs ||
      row.refreshPending ||
      !row.lastCompleteAt ||
      row.lastProblem ||
      row.lastCompleteAt < (row.lastAttemptAt ?? 0) ||
      Date.now() - row.lastCompleteAt >= info.intervalMs
    )
      throw new Error(
        'Listing changed, incomplete or overdue. Check ' + row.listingKey,
      )
    required.delete(row.listingKey)
  }
  if (required.size) throw new Error('The release is missing current listings.')
}

export const begin = internalMutation({
  args: { ...gen, rehearsal: v.optional(v.boolean()) },
  returns: releaseValidator,
  handler: async (ctx, { generation, rehearsal = false }): Promise<Release> => {
    const run = await getGeneration(ctx, generation)
    // A paused, offline replay can exercise individual reviewed journeys.
    // Every production build requires a genuinely sealed inventory.
    const subset =
      rehearsal &&
      run?.mode === 'replay' &&
      run.state === 'paused' &&
      isolated()
    if (
      !run ||
      (!subset && run.state !== 'sealed') ||
      (await releaseRow(ctx, generation))
    )
      throw new Error('Start with an unused sealed generation.')
    if (rehearsal && !isolated())
      throw new Error('Rehearsals require the isolated offline server.')
    const mark = await ctx.db
      .query('pipelineWatermarks')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique()
    const through = mark?.through ?? 0
    if (!rehearsal)
      await ensureFullInventory(ctx, generation, through, run.asOfDay)
    const id = await ctx.db.insert('pipelineReleases', {
      generation,
      state: 'building',
      phase: 'records',
      day: run.asOfDay,
      rehearsal,
      startedAt: Date.now(),
      cursor: null,
      problems: [],
      through,
      channelCount: 0,
      assessed: 0,
      claims: 0,
      unresolved: 0,
      scanned: 0,
      visible: 0,
      archived: 0,
      skipped: 0,
      digest: await keyFor(generation, run.asOfDay, through, run.updatedAt),
      overview: {
        sources: 0,
        places: [],
        trackers: [],
        cells: [],
        capped: false,
      },
      sourceSlugs: [],
    })
    return (await ctx.db.get('pipelineReleases', id))!
  },
})

function problem(row: Release, code: string) {
  if (row.problems.length < 24 && !row.problems.includes(code))
    row.problems.push(code)
}
async function liveQuestion(
  ctx: QueryCtx,
  row: Release,
  matter: Doc<'historyMatters'>,
) {
  if (matter.redirectTo) {
    row.skipped++
    return
  }
  if (matter.hold || !matter.currentEventKey) {
    problem(row, 'no_current_answer')
    return
  }
  const drafts = await ctx.db
    .query('pipelineDrafts')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', row.generation).eq('eventKey', matter.currentEventKey),
    )
    .order('desc')
    .take(9)
  if (drafts.length > 8) {
    problem(row, 'review_duplicate_answers')
    return
  }
  for (const draft of drafts) {
    const stored = await currentDraft(ctx, draft._id, row.startedAt)
    if (stored && stored.matter._id === matter._id) return stored
  }
  problem(row, 'no_complete_reading')
}

async function localLinks(ctx: QueryCtx, { event }: Current) {
  const links = await ctx.db
    .query('historyLinks')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', event.generation).eq('eventKey', event.eventKey),
    )
    .take(101)
  if (links.length > 100)
    throw new Error('Review the project references for this release.')
  const local = new Map<JurisdictionSlug, Link>()
  const search: string[] = []
  for (const link of links) {
    if (link.state !== 'verified') continue
    if (link.relation === 'identifier' && link.role === 'primary')
      search.push(link.value)
    if (
      link.relation !== 'place' ||
      !['service_area', 'site'].includes(link.role)
    )
      continue
    const parish = JURISDICTION_SLUGS.find((p) => p === link.value)
    if (!parish || parish === 'louisiana') continue
    const proof = await localEffect(ctx, link)
    if (!proof) {
      if (link.localReview)
        throw new Error('The evidence for a reviewed parish link has changed.')
      continue
    }
    if (local.has(parish))
      throw new Error(
        'Choose one reviewed explanation per parish and decision.',
      )
    if (
      [proof.citation, ...proof.support].some((c) =>
        containsPaymentDetails(c.quote),
      )
    )
      throw new Error('Remove payment details from the parish evidence.')
    local.set(parish, proof)
  }
  return { local, search }
}
function accumulate(release: Release, pub: Publication) {
  const { overview, sourceSlugs } = release
  const { jurisdictionSlug, sourceSlug, category } = pub
  const cell = overview.cells.find(
    (c) => c.jurisdictionSlug === jurisdictionSlug && c.category === category,
  )
  if (cell) cell.receipts++
  // The old overview contract has a dollars field. There is no additive
  // total for a collection of votes, contracts, incentives and payments.
  else
    overview.cells.push({ jurisdictionSlug, category, receipts: 1, dollars: 0 })
  if (!sourceSlugs.includes(sourceSlug)) {
    sourceSlugs.push(sourceSlug)
    overview.sources++
    const place = overview.places.find(
      (p) => p.jurisdictionSlug === jurisdictionSlug,
    )
    if (place) place.sources++
    else overview.places.push({ jurisdictionSlug, sources: 1 })
  }
  for (const trackerId of pub.trackerIds) {
    const tracker = overview.trackers.find((t) => t.trackerId === trackerId)
    if (tracker) tracker.receipts++
    else overview.trackers.push({ trackerId, receipts: 1 })
  }
}

async function writePublication(
  ctx: MutationCtx,
  release: Release,
  current: Current,
) {
  const { generation, day } = release
  const { version, event, delivery, draft, matter, view, item } = current
  const { citations, receipt } = view
  const { jurisdictionSlug, category, nextDeadline, citizenHeatScore } = receipt
  const recordDay =
    event.occurredDate ??
    version.meetingDay ??
    version.postedDay ??
    version.publishedDate
  const follow = await ctx.db
    .query('historyFollowups')
    .withIndex('by_generation_and_matterKey', (q) =>
      q.eq('generation', generation).eq('matterKey', matter.matterKey),
    )
    .unique()
  const open = follow?.state === 'open' && follow.eventKey === event.eventKey
  const dates = [
    recordDay,
    version.revisedDay,
    version.postedDay,
    event.scheduledDate,
    nextDeadline.date,
  ].filter(validDay)
  if (!dates.length && !open) {
    problem(release, 'undated_record')
    return
  }
  const archived = !open && !dates.some((d) => d >= daysFrom(day, -29))
  const trackerIds = []
  for (const slug of delivery.trackerSlugs) {
    const t = await ctx.db
      .query('trackers')
      .withIndex('by_slug', (q) => q.eq('slug', slug))
      .unique()
    if (!t || trackerIds.length >= 5) {
      problem(release, 'unresolved_tracker')
      return
    }
    trackerIds.push(t._id)
  }
  const agency = configuration(version.sourceSlug)
  const slug = 'decision-' + matter.matterKey
  const conflict = await ctx.db
    .query('receipts')
    .withIndex('by_slug', (q) => q.eq('slug', slug))
    .first()
  if (conflict) {
    problem(release, 'legacy_slug_conflict')
    return
  }
  const { local, search } = await localLinks(ctx, current)
  const publication: Publication = {
    generation,
    slug,
    question: matter.question,
    sourceSlug: version.sourceSlug,
    sourceName: agency.name,
    matterKey: matter.matterKey,
    eventKey: event.eventKey,
    draftId: draft._id,
    recordText: containsPaymentDetails(item.evidence) ? '' : item.evidence,
    documentUrl: version.url,
    originalDigest: version.digest,
    trackerSlugs: [...delivery.trackerSlugs],
    trackerIds,
    jurisdictionSlug,
    category,
    headline: receipt.headline,
    plainEnglishSummary: receipt.plainEnglishSummary,
    tldrBullets: receipt.tldrBullets,
    moneyImpact: receipt.moneyImpact,
    whoIsAffected: receipt.whoIsAffected,
    status: receipt.status,
    nextDeadline,
    citizenHeatScore,
    heatSignals: receipt.heatSignals,
    citations,
    publishedAt: delivery.verifiedAt,
    decision: {
      question: matter.question,
      asOfDay: day,
      matterKey: matter.matterKey,
      eventKey: event.eventKey,
      recordDay,
      recordKind: event.recordKind,
      tally: event.tally,
      updatedAt: event.verifiedAt,
      archived,
      scheduledDate: event.scheduledDate,
      nextCheck: open
        ? {
            expected: follow.expected,
            dueAt: follow.dueAt,
            lastCheckedAt: follow.lastCheckedAt,
          }
        : undefined,
    },
  }
  const publicationId = await ctx.db.insert('pipelinePublications', publication)
  release.digest = await keyFor(release.digest, publication, [...local], search)
  if (archived) {
    release.archived++
    return
  }
  release.visible++
  accumulate(release, publication)
  const channels = new Map<string, Link>([
    ['all', {}],
    [placeChannel(jurisdictionSlug), {}],
  ])
  for (const [place, proof] of local)
    if (place !== jurisdictionSlug) channels.set(placeChannel(place), proof)
  for (const tracker of delivery.trackerSlugs)
    channels.set(trackerChannel(tracker), {})
  const score = feedRankScore(
    { ...publication, _id: publicationId, sourceId: version.sourceSlug },
    day,
  )
  const timely =
    nextDeadline.date &&
    validDay(nextDeadline.date) &&
    nextDeadline.date >= day &&
    nextDeadline.date <= daysFrom(day, 7)
  const weight = score + (timely ? 110 : 0)
  // A stable, unique ordinal breaks equal score ties within this release.
  if (release.scanned >= 10000000)
    throw new Error('Release contains too many questions.')
  const priority =
    Math.round(weight * 1000) * 10000000 + (10000000 - release.scanned)
  const searchText = [
    receipt.searchText,
    agency.name,
    ...search,
    ...citations.map((c) => c.quote),
  ].join(' ')
  for (const [channel, reason] of channels) {
    await ctx.db.insert('pipelinePlacements', {
      generation,
      channel,
      publicationId,
      category,
      priority,
      heat: citizenHeatScore,
      publishedAt: publication.publishedAt,
      searchText,
      ...reason,
    })
    release.channelCount++
  }
}

export const advance = internalMutation({
  args: { ...gen, digest: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { generation, digest }): Promise<Release> => {
    const row = await releaseRow(ctx, generation)
    if (!row || row.state !== 'building' || row.digest !== digest)
      throw new Error('Read the current build position before advancing.')
    if (row.rehearsal && !isolated()) throw new Error('Offline rehearsal only.')
    if (row.phase === 'records') {
      const page = await ctx.db
        .query('historyMatters')
        .withIndex('by_generation_and_matterKey', (q) =>
          q.eq('generation', generation),
        )
        .paginate({ cursor: row.cursor, numItems: batch })
      for (const matter of page.page) {
        row.scanned++
        const current = await liveQuestion(ctx, row, matter)
        if (current) await writePublication(ctx, row, current)
      }
      row.cursor = page.isDone ? null : page.continueCursor
      row.digest = await keyFor(row.digest, row.scanned, row.problems)
      if (page.isDone) {
        if (!row.visible) problem(row, 'empty_release')
        row.auditVersion = await reviewVersion(ctx)
        row.phase = 'claims'
      }
    } else {
      const version = await reviewVersion(ctx)
      if (version !== row.auditVersion)
        throw new Error('The archive changed. Restart the claim check.')
      const audit = await ctx.runQuery(
        internal.pipeline.historyLegacyReview.audit,
        { generation, paginationOpts: { cursor: row.cursor, numItems: 2 } },
      )
      row.assessed += audit.totals.receipts
      row.claims += audit.totals.claims
      row.unresolved += audit.totals.unresolved
      if (audit.totals.blockedReceipts) problem(row, 'unreviewed_shared_links')
      row.digest = await keyFor(row.digest, audit.page)
      row.cursor = audit.isDone ? null : audit.continueCursor
      if (audit.isDone) {
        row.phase = 'done'
        row.state = row.problems.length ? 'blocked' : 'ready'
        row.finishedAt = Date.now()
      }
    }
    const { _id, _creationTime: _, ...fields } = row
    await ctx.db.replace('pipelineReleases', _id, fields)
    return row
  },
})
export const status = internalQuery({
  args: gen,
  returns: v.union(releaseValidator, v.null()),
  handler: (ctx, args) => releaseRow(ctx, args.generation),
})

// Rechecking the claims cannot change a sealed record or remove another
// blocking reason. The next approval binds to a different digest.
export const restartClaims = internalMutation({
  args: { ...gen, digest: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { generation, digest }): Promise<Release> => {
    const row = await releaseRow(ctx, generation)
    if (
      !row ||
      row.phase === 'records' ||
      row.activatedAt ||
      row.digest !== digest ||
      !['building', 'blocked', 'ready'].includes(row.state)
    )
      throw new Error('The generation cannot be rechecked here.')
    await ctx.db.patch('pipelineReleases', row._id, {
      state: 'building',
      phase: 'claims',
      cursor: null,
      claims: 0,
      assessed: 0,
      unresolved: 0,
      finishedAt: undefined,
      problems: row.problems.filter((p) => p !== 'unreviewed_shared_links'),
      digest: await keyFor('recheck', row.digest, Date.now()),
      auditVersion: await reviewVersion(ctx),
    })
    return (await ctx.db.get('pipelineReleases', row._id))!
  },
})
