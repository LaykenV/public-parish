import type { QueryCtx } from '../_generated/server'
import { orderedEvents, HISTORY_WINDOW } from './history'
import type { Publication } from './released'
import { JURISDICTION_SLUGS } from '../validators'
import { placeChannel } from './released'
import { releasedReceipt } from './releaseRead'

// Called only after the current switch has admitted this exact record.
// Every historical entry keeps its own source. A correction never borrows
// the old vote's citations to explain the new one.
export async function withHistory(ctx: QueryCtx, publication: Publication) {
  const { generation, matterKey, eventKey } = publication
  const current = releasedReceipt(publication)
  const placements = await ctx.db
    .query('pipelinePlacements')
    .withIndex('by_generation_and_publicationId', (q) =>
      q.eq('generation', generation).eq('publicationId', publication._id),
    )
    .take(101)
  if (placements.length > 100)
    throw new Error('Too many placement records for this question.')
  const localEffects = placements.flatMap((p) => {
    const parish = JURISDICTION_SLUGS.find(
      (slug) => slug !== 'louisiana' && p.channel === placeChannel(slug),
    )
    if (!parish || !p.reason || !p.citation || !p.support) return []
    return [
      { parish, reason: p.reason, citation: p.citation, support: p.support },
    ]
  })
  if (localEffects.length)
    current.decision = { ...current.decision, localEffects }
  const events = await orderedEvents(ctx, generation, matterKey)
  if (events.length > HISTORY_WINDOW) return current
  const history = []
  for (const event of events) {
    if (event.hold || event.eventKey === eventKey) continue
    const proof = await ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', event.eventKey),
      )
      .order('desc')
      .first()
    if (!proof?.citations.length) continue
    history.push({
      eventKey: event.eventKey,
      action: event.action,
      headline: event.headline,
      date: event.occurredDate ?? event.scheduledDate,
      tally: event.tally,
      change: event.change,
      replaced: !!event.supersededBy,
      citations: proof.citations,
    })
  }
  return { ...current, history }
}
