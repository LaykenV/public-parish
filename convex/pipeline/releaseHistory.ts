import type { Infer } from 'convex/values'
import type { eventLine } from './releaseSchema'
import type { QueryCtx } from '../_generated/server'
import { orderedEvents, HISTORY_WINDOW } from './history'
import type { Publication } from './released'
import { PARISH_SLUGS } from '../validators'
import { placeChannel } from './released'
import { activeUpdates } from './updatePermit'
import { releasedReceipt } from './releaseRead'

const CHANNEL_TO_PARISH = new Map(
  PARISH_SLUGS.map((slug) => [placeChannel(slug), slug] as const),
)

// Called only after the current switch has admitted this exact record.
// Every historical entry keeps its own source. A correction never borrows
// the old vote's citations to explain the new one.
export async function withHistory(ctx: QueryCtx, publication: Publication) {
  const { generation, matterKey, eventKey } = publication
  const current = releasedReceipt(publication)
  // A later private draft must not change the last check shown here.
  // Accept only a check against this exact published question and event.
  if (current.decision.nextCheck && !current.decision.archived) {
    const live = await activeUpdates(ctx)
    if (live?.row.generation === generation) {
      const watch = await ctx.db
        .query('historyFollowups')
        .withIndex('by_generation_and_matterKey', (q) =>
          q.eq('generation', live.grant.publisher).eq('matterKey', matterKey),
        )
        .unique()
      if (
        watch?.eventKey === eventKey &&
        watch.sourceSlug === publication.sourceSlug &&
        watch.state === 'open' &&
        watch.expected === current.decision.nextCheck.expected &&
        watch.lastCheckedAt &&
        watch.lastCheckedAt >= live.grant.since &&
        watch.lastCheckedAt > (current.decision.nextCheck.lastCheckedAt ?? 0)
      ) {
        current.decision = {
          ...current.decision,
          nextCheck: {
            expected: watch.expected,
            dueAt: watch.dueAt,
            lastCheckedAt: watch.lastCheckedAt,
          },
        }
      }
    }
  }
  const [placements, events] = await Promise.all([
    ctx.db
      .query('pipelinePlacements')
      .withIndex('by_generation_and_publicationId', (q) =>
        q.eq('generation', generation).eq('publicationId', publication._id),
      )
      .take(101),
    orderedEvents(ctx, generation, matterKey),
  ])
  if (placements.length > 100)
    throw new Error('Too many placement records for this question.')
  const localEffects = placements.flatMap((p) => {
    const parish = CHANNEL_TO_PARISH.get(p.channel)
    if (!parish || !p.reason || !p.citation || !p.support) return []
    return [
      { parish, reason: p.reason, citation: p.citation, support: p.support },
    ]
  })
  if (localEffects.length)
    current.decision = { ...current.decision, localEffects }
  // Read only earlier public versions. The publisher may already have a
  // private draft or a dispute, neither belongs on this timeline.
  const revisions: Infer<typeof eventLine>[] = []
  const replaced = new Set<string>()
  let cursor = publication
  while (cursor.update && revisions.length < HISTORY_WINDOW) {
    const { prior, supersedes } = cursor.update
    if (supersedes) replaced.add(supersedes)
    if (!prior) break
    const older = await ctx.db.get('pipelinePublications', prior)
    if (
      !older ||
      older.generation !== '~' + prior ||
      older.matterKey !== matterKey ||
      !older.update
    )
      break
    revisions.push({
      eventKey: older.eventKey,
      action: older.update.action,
      headline: older.headline,
      date: older.decision.recordDay ?? older.decision.scheduledDate,
      tally: older.decision.tally,
      change: older.update.change,
      replaced: replaced.has(older.eventKey),
      citations: older.citations,
    })
    cursor = older
  }
  if (events.length > HISTORY_WINDOW) return current
  const otherEvents = events.filter((e) => !e.hold && e.eventKey !== eventKey)
  const proofs = await Promise.all(
    otherEvents.map((event) =>
      ctx.db
        .query('historyEvidence')
        .withIndex('by_generation_and_eventKey', (q) =>
          q.eq('generation', generation).eq('eventKey', event.eventKey),
        )
        .order('desc')
        .first(),
    ),
  )
  const history = otherEvents.flatMap((event, i) => {
    const proof = proofs[i]
    if (!proof?.citations.length) return []
    return [
      {
        eventKey: event.eventKey,
        action: event.action,
        headline: event.headline,
        date: event.occurredDate ?? event.scheduledDate,
        tally: event.tally,
        change: event.change,
        replaced: !!event.supersededBy || replaced.has(event.eventKey),
        citations: proof.citations,
      },
    ]
  })
  return {
    ...current,
    history: [...revisions, ...history].slice(0, HISTORY_WINDOW),
  }
}
