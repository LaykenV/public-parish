import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { configuration, listingInfo } from './catalog'
import { authority } from './policy'
import type { dueFollowups } from './followups'
import type { Generation, Scan } from './work'

type Due = Awaited<ReturnType<typeof dueFollowups>>[number]

// Keep city, parish and committee work separate even where the source
// registry used one slug for unrelated agencies.
export async function watchChannels(ctx: QueryCtx, run: Generation, due: Due) {
  const watch = await ctx.db.get('historyFollowups', due.followupId)
  if (!watch || watch.token !== due.token) return null
  const event = await ctx.db
    .query('historyEvents')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', run.generation).eq('eventKey', watch.eventKey),
    )
    .unique()
  if (!event || event.hold || event.supersededBy) return null
  const ids = new Set([watch.sourceSlug])
  if (event.bodyKey === 'lpsc' && due.expected === 'order') {
    ids.clear()
    const links = await ctx.db
      .query('historyLinks')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', run.generation).eq('eventKey', watch.eventKey),
      )
      .take(32)
    for (const link of links)
      if (
        link.state === 'verified' &&
        link.role === 'primary' &&
        link.scheme === 'docket'
      ) {
        ids.add('lpsc-' + link.value.toLowerCase())
      }
  } else if (
    event.bodyKey === 'lpsc' &&
    (due.expected === 'result' || due.expected === 'notice')
  ) {
    ids.clear()
    ids.add('lpsc')
  }
  const channels = Array.from(ids)
    .flatMap((slug) =>
      run.sourceSlugs.includes(slug) ? listingInfo(configuration(slug)) : [],
    )
    .filter(
      (row) =>
        !['rapides-parish', 'east-baton-rouge-parish'].includes(
          row.sourceSlug,
        ) || row.listingKey === watch.listingKey,
    )
  return { event, watch, channels }
}

// A successful search for minutes is still an open question. The watch
// closes only on a verified action on that question. An older meeting or an
// agenda-only response does not count as having checked the new result.
export async function checkedRecord(
  ctx: QueryCtx,
  due: Due,
  event: Doc<'historyEvents'>,
  scan: Scan,
) {
  const kinds =
    due.expected === 'notice'
      ? (['agenda'] as const)
      : due.expected === 'result'
        ? (['minutes'] as const)
        : due.expected === 'order'
          ? (['order'] as const)
          : (['agenda', 'minutes', 'order', 'other'] as const)
  for (const kind of kinds) {
    const exact =
      kind === 'minutes' && due.expected === 'result'
        ? event.scheduledDate
        : undefined
    const rows = await ctx.db
      .query('pipelineObservations')
      .withIndex('by_scanId_and_recordKind_and_meetingDay', (q) => {
        const index = q.eq('scanId', scan._id).eq('recordKind', kind)
        return exact ? index.eq('meetingDay', exact) : index
      })
      .order('desc')
      .take(32)
    for (const doc of rows) {
      if (!doc.versionId || !['fetched', 'unchanged'].includes(doc.status))
        continue
      if (authority(doc.sourceSlug, scan.listingKey, doc) !== event.bodyKey)
        continue
      const date =
        doc.meetingDay ?? doc.postedDay ?? doc.revisedDay ?? doc.publishedDate
      if (!date || date < (event.occurredDate ?? '')) continue
      if (
        due.expected === 'notice' &&
        event.scheduledDate &&
        date < event.scheduledDate
      )
        continue
      if (
        due.expected === 'order' &&
        event.scheduledDate &&
        date < event.scheduledDate
      )
        continue
      return true
    }
  }
  return false
}
