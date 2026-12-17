import {
  boards,
  itemPriority,
  manualOnly,
} from '../convex/pipeline/coverage/boarddocs'
import type { AgendaItem, Meeting } from '../convex/pipeline/coverage/boarddocs'
import {
  featuredMeetings,
  readAgenda,
  readAgendaItem,
} from '../convex/pipeline/coverage/boarddocsHtml'
import { readPacket, READER_VERSION } from '../convex/pipeline/reading'
import type { PacketReading } from '../convex/pipeline/reading'
import { hash, validatePacket } from './v2-evidence'
import { withArchive } from './v2-boarddocs-store'
import type { Archive, Plan } from './v2-boarddocs-store'

// Preserve offsets in both the rendered DOM string and the packet reader's
// section text. A context span or an ambiguous match earns no primary credit.
function locate(packet: PacketReading, quote: string) {
  const hits = []
  for (const page of packet.pages) {
    if (page.method !== 'html') continue
    const start = page.text.indexOf(quote)
    if (start === -1) continue
    if (page.text.indexOf(quote, start + 1) !== -1) return null
    const end = start + quote.length
    const primary = packet.items.filter(
      (i) =>
        i.status === 'ready' &&
        i.spans.some(
          (s) =>
            s.role === 'item' &&
            s.page === page.number &&
            s.start <= start &&
            end <= s.end,
        ),
    )
    if (primary.length !== 1) return null
    hits.push({
      locator: page.locator,
      start,
      end,
      pageDigest: page.digest,
      item: primary[0].ordinal,
    })
  }
  return hits.length === 1 ? hits[0] : null
}

async function detail(
  plan: Plan,
  store: Archive,
  meeting: Meeting,
  items: AgendaItem[],
  item: AgendaItem,
) {
  const { board } = plan
  const page = store.get(item.url, (html) =>
    readAgendaItem(board, meeting, items, item, html),
  )
  if (!page) return null
  const { html, file, result } = page
  const sourceSlug = 'boarddocs-' + board
  const packet = await readPacket(Buffer.from(html), {
    title: item.subject,
    contentType: file.contentType,
    sourceSlug,
  })
  validatePacket(packet, file.digest, sourceSlug)
  const motions = result.motions.map((motion) => {
    const key = [board, meeting.id, item.id, motion.ordinal].join('/')
    return {
      ...motion,
      key,
      quoteDigest: hash(motion.quote),
      primary: locate(packet, motion.quote),
    }
  })
  return {
    ...result,
    motions,
    renderDigest: file.digest,
    packet: {
      digest: hash(JSON.stringify(packet)),
      complete: packet.complete,
      issues: packet.issues,
    },
  }
}

async function collect(plan: Plan, store: Archive) {
  const { board } = plan
  const source = boards[board]
  const index = store.get(source.index, (html) => featuredMeetings(board, html))
  const featured = index?.result[0]
  const visit = (entry: Meeting) =>
    store.get(entry.url, (html) => readAgenda(board, entry, html))
  const first = featured ? visit(featured) : null
  const history = first?.result.meetings ?? []
  // Even if a featured row is older, use the dated archive for the sample.
  const sample = history.slice(0, plan.meetings)
  // Get the whole sample's agendas first. A slow item or access refusal on
  // the newest agenda should not erase an earlier cycle from the inventory.
  const opened = sample.flatMap((meeting) => {
    const page = meeting.id === featured?.id ? first : visit(meeting)
    if (!page) return []
    const selection = page.result.items
      .filter((i) => !manualOnly(i))
      .sort((a, b) => itemPriority(a) - itemPriority(b))
      .slice(0, plan.items)
    const details = new Map<string, Awaited<ReturnType<typeof detail>>>()
    return [{ meeting, page, selection, details }]
  })
  for (let n = 0; n < plan.items; n++) {
    for (const { meeting, page, selection, details } of opened) {
      const item = selection.at(n)
      if (item)
        details.set(
          item.id,
          await detail(plan, store, meeting, page.result.items, item),
        )
    }
  }
  const agendas = opened.map(({ meeting, page, details }) => {
    const { notice, minutesButton, items } = page.result
    return {
      meeting,
      notice,
      minutesButton,
      renderDigest: page.file.digest,
      items: items.map((item) => {
        const record = details.get(item.id)
        if (manualOnly(item))
          return { id: item.id, status: 'manual', detail: null }
        const status = !details.has(item.id)
          ? 'outside_sample'
          : !record
            ? 'unverified'
            : record.motions.length === 0
              ? 'no_recorded_motion'
              : record.motions.some((m) => !m.vote || !m.primary)
                ? 'review'
                : 'recorded'
        return { ...item, status, detail: record ?? null }
      }),
    }
  })
  const items = agendas.flatMap((entry) => entry.items)
  const packets = items.flatMap((item) =>
    item.detail ? [item.detail.packet] : [],
  )
  const motions = items.flatMap((i) => i.detail?.motions ?? [])
  const votes = motions.filter((m) => m.vote)
  const failures = store.requests.filter((p) => 'issue' in p)
  return {
    source,
    readerVersion: READER_VERSION,
    indexDigest: index?.file.digest ?? null,
    featured: index?.result ?? [],
    historyDigest: first?.file.digest ?? null,
    history,
    agendas,
    summary: {
      board,
      archiveOnly: source.archiveOnly,
      attempts: store.requests.length,
      failures: failures.length,
      rateLimited: failures.some((r) => r.issue === 'http_429'),
      listedMeetings: history.length,
      agendas: agendas.length,
      days: agendas.map((a) => a.meeting.day),
      listedItems: items.length,
      manual: items.filter((i) => i.status === 'manual').length,
      outsideSample: items.filter((i) => i.status === 'outside_sample').length,
      unverified: items.filter((i) => i.status === 'unverified').length,
      renderedItems: packets.length,
      completePackets: packets.filter((p) => p.complete).length,
      noRecordedMotion: items.filter((i) => i.status === 'no_recorded_motion')
        .length,
      motionBlocks: motions.length,
      recordedVotes: votes.length,
      primaryVotes: votes.filter((m) => m.primary).length,
      attachments: items.reduce(
        (n, i) => n + (i.detail?.attachments.length ?? 0),
        0,
      ),
      coverageComplete: false,
      releasable: false,
    },
  }
}

export async function boardDocs(run: string, plan?: Plan) {
  const {
    result,
    digest,
    origin,
    accessBlocked,
    missingCaptures,
    requestedMeetings,
  } = await withArchive(run, plan, collect)
  return {
    ...result.summary,
    origin,
    accessBlocked,
    missingCaptures,
    missingAgendas: requestedMeetings - result.agendas.length,
    digest,
  }
}
