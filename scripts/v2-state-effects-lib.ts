// Research inputs only. A verified quotation is neither a reviewed receipt
// nor an observation of what the feed, Ask or a reader actually saw.
import type { PacketReading } from '../convex/pipeline/reading'
import fixture from '../evals/state-effects.json'
import { hash } from './v2-evidence'

export const fixtureDigest =
  'c1b4da4098e2d5be848d3f88723956ce62f86daebac38334007acef5fbccf9a1'

const documents = new Map(Object.entries(fixture.documents))
type Reference = (typeof fixture.targets)[number]['decision']

function source(name: string) {
  const doc = documents.get(name)
  if (!doc) throw new Error('Unknown state record: ' + name)
  return doc
}

function cite(ref: Reference) {
  const { url, sha256 } = source(ref.source)
  return { ...ref, url, sha256 }
}

// A parish is an expected placement. The same project can occur in two
// parish tests without becoming two events or two sums of money.
export function stateEffectTargets() {
  if (hash(JSON.stringify(fixture, null, 2) + '\n') !== fixtureDigest)
    throw new Error('Changed state effects sample.')
  return fixture.targets.map((row) => {
    const { parish, caseId, matter, stage, action, unverified } = row
    const { date, body, kind } = source(row.decision.source)
    const event = [matter, date, stage].join('-')
    return {
      id: event + '-' + parish,
      event,
      parish,
      caseId,
      matter,
      body,
      date,
      stage,
      kind: kind === 'tabulation' ? ('other' as const) : ('result' as const),
      topics: ['stateEffect'] as ['stateEffect'],
      ...cite(row.decision),
      action,
      unverified,
      stateEffect: { parish, role: row.effect.role, ...cite(row.effect) },
      support: row.support.map(cite),
    }
  })
}

export type StateEffectTarget = ReturnType<typeof stateEffectTargets>[number]

// Match exactly once on the stated page, allowing only whitespace changes.
// Keep the offsets into the uncollapsed text used by the packet reader.
export function locateStateQuote(packet: PacketReading, ref: Reference) {
  const doc = source(ref.source)
  if (packet.digest !== doc.sha256)
    throw new Error('Wrong state record: ' + ref.source)
  const page = /^(Page|Section) ([1-9]\d*), /.exec(ref.locator)
  const p = page && packet.pages[Number(page[2]) - 1]
  if (
    !page ||
    !p ||
    p.locator !== page[1] + ' ' + page[2] ||
    p.method === 'blocked'
  )
    throw new Error('Missing page: ' + ref.locator)
  const pattern = ref.quote
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll(' ', '\\s+')
  // A clipped number can change a vote or a dollar amount. For example,
  // don't match "3." inside "13." or "$20,000" inside "$20,000,000".
  const endNumber = /\d$/.test(ref.quote) ? '(?![,.]\\d)' : ''
  const exact = new RegExp('(?<!\\w)' + pattern + '(?!\\w)' + endNumber, 'gu')
  const matches = [...p.text.matchAll(exact)]
  if (matches.length !== 1 || !ref.quote.trim())
    throw new Error('Missing or ambiguous passage: ' + ref.locator)
  const start = matches[0].index
  const end = start + matches[0][0].length
  const items = packet.items.filter((item) =>
    item.spans.some(
      (s) =>
        s.role === 'item' &&
        s.page === p.number &&
        s.start <= start &&
        s.end >= end,
    ),
  )
  const item = items[0]
  const number = /, item (\d+)\b/.exec(ref.locator)?.[1]
  if (
    items.length !== 1 ||
    item.status !== 'ready' ||
    (doc.kind === 'agenda' && (!number || item.label !== number))
  )
    throw new Error('No matching primary item: ' + ref.locator)
  return {
    source: ref.source,
    pageOrSection: p.locator,
    pageDigest: p.digest,
    start,
    end,
    ordinal: item.ordinal,
    itemFingerprint: item.fingerprint,
  }
}
