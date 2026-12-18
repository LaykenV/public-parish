// Private read-through to the existing feed, evidence, Ask and mail formats.
// No public IDs, subscribers, mutations, tokens or active links to a real app.
import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { internalQuery, query } from '../_generated/server'
import { recordExcerpt } from '../ask'
import { requireOwner } from '../auth/authorization'
import { toAlertReceipt } from '../email/alerts'
import { instantEmail, weeklyEmail, publicSiteBase } from '../email/alertEmails'
import { feedRankScore } from '../receipts/ranking'
import {
  jurisdictionSlug,
  receiptCategory,
  storedCitation,
} from '../validators'
import { receiptDisplay } from '../../src/lib/receipt-display'
import { chicagoDay } from '../../src/lib/chicago-day'
import { configuration } from './catalog'
import { deliveryEligibility } from './delivery'
import { currentDraft } from './deliveryHistory'
import { orderedEvents } from './history'
import { historyAction, followupExpected } from './historySchema'
import { normalizedIdentifier } from './matterEvidence'
import { automaticLocalEffect, localEffect } from './historyLocal'
import { selection } from './tables'

const WINDOW = 24
const PREVIEW_ORIGIN = 'https://preview.invalid'
const ARCHIVE_SELECTIONS = new Set(['context', 'outside', 'undated'])
const card = v.object({
  draftId: v.id('pipelineDrafts'),
  eventKey: v.string(),
  matterKey: v.string(),
  headline: v.string(),
  sourceName: v.string(),
  question: v.string(),
  jurisdictionSlug,
  category: receiptCategory,
  recordDate: v.optional(v.string()),
  verifiedAt: v.number(),
  selection,
  status: v.string(),
  note: v.optional(v.string()),
  rank: v.number(),
  projects: v.array(v.string()),
  localReason: v.optional(v.string()),
  localProof: v.optional(v.array(storedCitation)),
})
const feedArgs = {
  generation: v.string(),
  asOf: v.number(),
  search: v.optional(v.string()),
  parish: v.optional(jurisdictionSlug),
}
const feedResult = v.object({
  cards: v.array(card),
  truncated: v.boolean(),
  held: v.number(),
})
const detailArgs = {
  generation: v.string(),
  draftId: v.id('pipelineDrafts'),
  asOf: v.number(),
}
const detailResult = v.union(
  v.null(),
  v.object({
    card,
    summary: v.optional(v.string()),
    bullets: v.array(v.string()),
    omittedBullets: v.array(v.number()),
    citations: v.array(storedCitation),
    askExcerpt: v.string(),
    originalDigest: v.string(),
    item: v.string(),
    readerVersion: v.string(),
    actions: v.array(
      v.object({
        date: v.optional(v.string()),
        action: historyAction,
        headline: v.string(),
        tally: v.optional(v.string()),
        replaced: v.boolean(),
      }),
    ),
    nextCheck: v.optional(
      v.object({
        dueAt: v.number(),
        expected: followupExpected,
        failures: v.number(),
      }),
    ),
    mail: v.object({
      instant: v.string(),
      weekly: v.string(),
      instantHold: v.string(),
      weeklyHold: v.string(),
    }),
  }),
)
type Filter = {
  generation: string
  asOf: number
  search?: string
  parish?: Doc<'pipelineDrafts'>['jurisdictionSlug']
}

async function projection(
  ctx: QueryCtx,
  draft: Doc<'pipelineDrafts'>,
  asOf: number,
  parish?: Filter['parish'],
) {
  if (!Number.isSafeInteger(asOf) || !draft.eventKey || !draft.verifiedAt)
    return null
  const stored = await currentDraft(ctx, draft._id, asOf)
  if (!stored) return null
  const { generation, eventKey } = draft
  const {
    delivery,
    event,
    matter,
    version,
    view: { receipt },
  } = stored
  const source = configuration(version.sourceSlug)
  let local: Awaited<ReturnType<typeof localEffect>> = null
  if (parish && draft.jurisdictionSlug !== parish) {
    const links = await ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .take(101)
    if (links.length > 100) return null
    for (const link of links) {
      if (link.value !== parish || !link.localReview) continue
      const verified = await localEffect(ctx, link)
      if (!verified) continue
      if (local) return null
      local = verified
    }
    if (!local) {
      const direct = await automaticLocalEffect(ctx, draft, links)
      if (direct?.parish === parish) local = direct.proof
    }
    if (!local) return null
  }
  const today = chicagoDay(asOf)
  const display = receiptDisplay(
    { ...receipt, publishedAt: draft.verifiedAt },
    today,
  )
  // Use existing heat and date weights but collapse only by reviewed
  // matter. Amount or headline similarity cannot merge separate motions.
  const rank = feedRankScore(
    {
      ...receipt,
      sourceId: version.sourceSlug,
      _id: draft._id,
      publishedAt: draft.verifiedAt,
    },
    today,
  )
  return {
    ...stored,
    row: {
      eventKey,
      matterKey: matter.matterKey,
      question: matter.question,
      draftId: draft._id,
      headline: receipt.headline,
      sourceName: source.name,
      category: receipt.category,
      jurisdictionSlug: draft.jurisdictionSlug,
      recordDate: event.occurredDate ?? version.meetingDay ?? version.postedDay,
      verifiedAt: draft.verifiedAt,
      selection: version.selection,
      status: display.status,
      note: display.note ?? undefined,
      rank,
      projects: [...delivery.trackerSlugs],
      localReason: local?.reason,
      localProof: local ? [local.citation, ...local.support] : undefined,
    },
  }
}

export async function previewFeed(ctx: QueryCtx, args: Filter) {
  const { generation, parish, asOf } = args
  const term = args.search?.trim()
  if ((term?.length ?? 0) > 140 || !Number.isSafeInteger(asOf))
    throw new Error('Use a short search and a valid time.')
  const candidates = new Map<string, Doc<'pipelineDrafts'>>()
  let truncated = false
  function add(rows: Doc<'pipelineDrafts'>[]) {
    if (rows.length > WINDOW) truncated = true
    for (const row of rows.slice(0, WINDOW)) candidates.set(row._id, row)
  }
  const byEvent = async (eventKey: string) => {
    const rows = await ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .take(4)
    if (rows.length > 3) truncated = true
    add(rows.filter((d) => d.status === 'verified').slice(0, 3))
  }
  // Exact proceeding numbers and reviewed site references complement the
  // text search. A parish mentioned in passing never moves a statewide vote.
  if (term || parish) {
    const kind = term ? 'identifier' : 'place'
    const value = term ? normalizedIdentifier(term) : parish!
    const links = await ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_relation_and_value_and_state', (q) =>
        q
          .eq('generation', generation)
          .eq('relation', kind)
          .eq('value', value)
          .eq('state', 'verified'),
      )
      .order('desc')
      .take(WINDOW + 1)
    if (links.length > WINDOW) truncated = true
    for (const link of links.slice(0, WINDOW)) {
      if (
        kind === 'identifier'
          ? link.role === 'primary'
          : ['site', 'service_area'].includes(link.role)
      )
        await byEvent(link.eventKey)
    }
  }
  if (term)
    add(
      await ctx.db
        .query('pipelineDrafts')
        .withSearchIndex('search_candidates', (q) =>
          q
            .search('searchText', term)
            .eq('generation', generation)
            .eq('status', 'verified'),
        )
        .take(WINDOW + 1),
    )
  else if (parish)
    add(
      await ctx.db
        .query('pipelineDrafts')
        .withIndex(
          'by_generation_and_jurisdictionSlug_and_status_and_verifiedAt',
          (q) =>
            q
              .eq('generation', generation)
              .eq('jurisdictionSlug', parish)
              .eq('status', 'verified')
              .lte('verifiedAt', asOf),
        )
        .order('desc')
        .take(WINDOW + 1),
    )
  else
    add(
      await ctx.db
        .query('pipelineDrafts')
        .withIndex('by_generation_and_status_and_verifiedAt', (q) =>
          q
            .eq('generation', generation)
            .eq('status', 'verified')
            .lte('verifiedAt', asOf),
        )
        .order('desc')
        .take(WINDOW + 1),
    )
  // Candidate names are only a lookup hint. Inspect the primary vote in
  // projection, after allocating space to local and owner-reviewed records.
  if (!term && parish && parish !== 'louisiana' && candidates.size < WINDOW) {
    const hints = await ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_relation_and_value_and_state', (q) =>
        q
          .eq('generation', generation)
          .eq('relation', 'place')
          .eq('value', parish)
          .eq('state', 'candidate'),
      )
      .order('desc')
      .take(WINDOW + 1)
    if (hints.length > WINDOW) truncated = true
    for (const hint of hints.slice(0, WINDOW)) {
      if (hint.role === 'mentioned' && hint.scheme === 'parish')
        await byEvent(hint.eventKey)
    }
  }
  const cards = []
  const seen = new Set<string>()
  let held = 0
  if (candidates.size > WINDOW) truncated = true
  const views = await Promise.all(
    [...candidates.values()]
      .slice(0, WINDOW)
      .map((draft) => projection(ctx, draft, asOf, parish)),
  )
  for (const view of views) {
    if (!view) {
      held++
      continue
    }
    if (seen.has(view.row.matterKey)) continue
    seen.add(view.row.matterKey)
    cards.push(view.row)
  }
  const archive = (s: Doc<'pipelineVersions'>['selection']) =>
    Number(ARCHIVE_SELECTIONS.has(s))
  cards.sort(
    (a, b) =>
      archive(a.selection) - archive(b.selection) ||
      b.rank - a.rank ||
      b.verifiedAt - a.verifiedAt ||
      a.eventKey.localeCompare(b.eventKey),
  )
  return { cards, truncated, held }
}

export async function previewDetail(
  ctx: QueryCtx,
  args: {
    generation: string
    draftId: Doc<'pipelineDrafts'>['_id']
    asOf: number
  },
) {
  const { generation, draftId, asOf } = args
  const draft = await ctx.db.get('pipelineDrafts', draftId)
  if (!draft || draft.generation !== generation) return null
  const view = await projection(ctx, draft, asOf)
  if (!view) return null
  const {
    row,
    delivery,
    reading,
    item,
    version,
    view: { receipt, citations, omittedBullets },
  } = view
  const [watch, events] = await Promise.all([
    ctx.db
      .query('historyFollowups')
      .withIndex('by_generation_and_matterKey', (q) =>
        q.eq('generation', generation).eq('matterKey', row.matterKey),
      )
      .unique(),
    orderedEvents(ctx, generation, row.matterKey),
  ])
  const actions = events
    .filter((e) => !e.hold && e.verifiedAt <= asOf)
    .slice(0, 20)
    .map((e) => ({
      action: e.action,
      date: e.occurredDate,
      headline: e.headline,
      tally: e.tally,
      replaced: Boolean(e.supersededBy),
    }))
  const message = toAlertReceipt(
    {
      ...receipt,
      publishedAt: row.verifiedAt,
      slug: 'private-' + row.eventKey,
    },
    chicagoDay(asOf),
  )
  const block = (timing: 'instant' | 'weekly') =>
    deliveryEligibility(delivery, {
      timing,
      asOf,
      liveFrom: 0,
      sender: null,
      mappings: [],
      reader: {
        slot: 1,
        state: 'verified',
        delivered: [],
        follows: [
          {
            targetType: 'jurisdiction',
            targetKey: draft.jurisdictionSlug,
            cadence: 'both',
            since: 0,
          },
        ],
      },
    }).reason
  // An explicitly configured public site takes precedence inside the
  // live renderer. Remove live action URLs even from these plain-text samples.
  const privateText = (value: string) =>
    value.replaceAll(publicSiteBase(PREVIEW_ORIGIN), PREVIEW_ORIGIN)
  const mail = {
    instant: privateText(instantEmail(PREVIEW_ORIGIN, message, 'sample').text),
    weekly: privateText(weeklyEmail(PREVIEW_ORIGIN, [message], 'sample').text),
    instantHold: block('instant'),
    weeklyHold: block('weekly'),
  }
  return {
    card: row,
    summary: receipt.plainEnglishSummary,
    bullets: receipt.tldrBullets,
    citations,
    omittedBullets,
    originalDigest: version.digest,
    item: item.label,
    readerVersion: reading.readerVersion,
    mail,
    actions,
    nextCheck:
      watch?.state === 'open'
        ? {
            dueAt: watch.dueAt,
            expected: watch.expected,
            failures: watch.failures,
          }
        : undefined,
    askExcerpt: recordExcerpt(
      item.evidence,
      citations.map((c) => c.quote),
    ),
  }
}

export const feed = query({
  args: feedArgs,
  returns: feedResult,
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    return previewFeed(ctx, args)
  },
})
export const detail = query({
  args: detailArgs,
  returns: detailResult,
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    return previewDetail(ctx, args)
  },
})
export const inspectFeed = internalQuery({
  args: feedArgs,
  returns: feedResult,
  handler: previewFeed,
})
export const inspectDetail = internalQuery({
  args: detailArgs,
  returns: detailResult,
  handler: previewDetail,
})
