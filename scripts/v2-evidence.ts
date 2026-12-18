// Comparable evidence checks for the independently selected parish sample.
// These establish retrieval and primary text only. No model or human decision
// gets credit from a document URL, a listing title or a matching date.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import type { PacketReading } from '../convex/pipeline/segments'
import {
  assembleEvidence,
  completeForReview,
  inventoryItems,
  primaryEvidence,
  READER_VERSION,
} from '../convex/pipeline/segments'
import { appearsInRecord, parseRecord } from '../convex/receipts/locators'
import { isCalendarDay } from '../src/lib/chicago-day'
import type targets from '../evals/parish-sample.json'
import type { Listing, Entry } from './v2-manifest'

export type Target = (typeof targets)[number]

export const sampleDigest =
  'e88f30fda0bbf7d46e2774a9103efaf6510867bcf79312a3336be338fdf6a73d'
export const hash = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')
export const isHexSha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const PRIVATE_FILE = { flag: 'wx', mode: 0o600 } as const
export const PRIVATE_DIR = { mode: 0o700 } as const
export const isInsideDir = (path: string, parent: string) =>
  path === parent || path.startsWith(parent + sep)

export function snapshotName(
  digest: string,
  sourceSlug: string,
  title: string,
  contentType: string,
) {
  const ctx = hash(JSON.stringify([sourceSlug, title, contentType]))
  return `${digest}-${ctx}-${READER_VERSION}.json`
}

export function packetCounts(packet: PacketReading) {
  let ready = 0
  for (const item of packet.items) if (item.status === 'ready') ready++
  let ocr = 0
  let blockedPages = 0
  for (const page of packet.pages) {
    if (page.method === 'ocr') ocr++
    else if (page.method === 'blocked') blockedPages++
  }
  return {
    pages: packet.pages.length,
    items: packet.items.length,
    ready,
    ocr,
    blockedPages,
    status: packet.complete ? ('read' as const) : ('partial' as const),
  }
}

export function matchesPacketCounts(
  entry: Pick<
    Entry,
    'pages' | 'items' | 'ready' | 'ocr' | 'blockedPages' | 'status'
  >,
  packet: PacketReading,
) {
  const c = packetCounts(packet)
  return (
    c.pages === entry.pages &&
    c.items === entry.items &&
    c.ready === entry.ready &&
    c.ocr === entry.ocr &&
    c.blockedPages === entry.blockedPages &&
    c.status === entry.status
  )
}

export type ReadEntryCache = {
  bytes: Set<string>
  packets: Map<string, PacketReading>
}
export function createReadCache(): ReadEntryCache {
  return { bytes: new Set(), packets: new Map() }
}

export type Baseline = {
  comparison: string
  sampleDigest: string
  records: Array<{
    url: string
    place: string
    matches: string[]
    receipts: Array<{
      slug: string
      matches: string[]
      precise: boolean
      publishedAt: number | null
    }>
  }>
}
export function baselineFor(target: Target, baseline: Baseline) {
  let exactUrl = false
  let archiveText = false
  let preciseCitation = false
  let otherUrlText = false
  for (const d of baseline.records) {
    if (d.place !== target.parish) continue
    if (d.url === target.url) {
      exactUrl = true
      if (!archiveText && d.matches.includes(target.id)) archiveText = true
      if (
        !preciseCitation &&
        d.receipts.some(
          (r) =>
            r.precise && r.publishedAt !== null && r.matches.includes(target.id),
        )
      )
        preciseCitation = true
    } else if (!otherUrlText && d.matches.includes(target.id)) {
      otherUrlText = true
    }
  }
  return { exactUrl, archiveText, preciseCitation, otherUrlText }
}

export function primaryMatch(
  target: Target,
  packet: PacketReading,
  sourceSlug = '',
  recordKind?: string,
) {
  const page = /^(Page|Section) (\d+)\b/i.exec(target.locator)
  const wanted = page
    ? (page[1].toLowerCase() === 'page' ? 'Page ' : 'Section ') + page[2]
    : null
  const hits = packet.pages.filter(
    (p) =>
      p.method !== 'blocked' &&
      (!wanted || p.locator === wanted) &&
      appearsInRecord(target.quote, p.text),
  )
  const hitLocators = new Set(hits.map((p) => p.locator))
  const primary = hitLocators.size
    ? packet.items.filter((i) => {
        const text = primaryEvidence(i)
        if (!appearsInRecord(target.quote, text)) return false
        return parseRecord(text).segments.some(
          (s) =>
            (!wanted || s.locator === wanted) &&
            hitLocators.has(s.locator) &&
            appearsInRecord(target.quote, s.text),
        )
      })
    : []
  let readyCount = 0
  for (const i of primary) if (i.status === 'ready') readyCount++
  return {
    page: hits.length > 0,
    locators: hits.map((p) => p.locator),
    primary: primary.length > 0,
    ready: readyCount > 0,
    full: readyCount > 0 && completeForReview(packet, sourceSlug, recordKind),
    multiple: readyCount > 1,
  }
}

export function readListings(dir: string) {
  return readdirSync(join(dir, 'listings'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const row: Listing = JSON.parse(
        readFileSync(join(dir, 'listings', f), 'utf8'),
      )
      if (
        !isCalendarDay(row.asOfDay) ||
        !row.listingKey ||
        row.listingKey + '.json' !== f ||
        row.readerVersion !== READER_VERSION ||
        !Array.isArray(row.entries)
      )
        throw new Error('Invalid or changed listing ' + f)
      return row
    })
}

type Location = { entry: Entry; listing: Listing; dir: string }
function sameUrl(a: string, b: string) {
  const x = new URL(a),
    y = new URL(b)
  x.hash = ''
  y.hash = ''
  // Only use a www variant as a lead. An equal hash or a new direct
  // inspection is required before counting its content.
  for (const u of [x, y]) {
    if (
      u.protocol === 'https:' &&
      !u.port &&
      /^[a-z0-9-]+\.community\.diligentoneplatform\.com$/.test(u.hostname) &&
      /^\/document\/\d+(?:\/[^/]+\.docx|\/)?$/i.test(u.pathname)
    ) {
      // The catalog gives numeric IDs. A previously saved browser link may
      // include a display filename and handle. Only identical bytes can
      // confirm the relation, even when these numeric IDs match.
      u.pathname = '/document/' + u.pathname.split('/')[2]
      u.search = ''
    }
    u.hostname = u.hostname.replace(/^www\./, '')
    if (
      u.hostname === 'apps.lafayettela.gov' &&
      /^\/obcouncil\/api\/document\/\d+\/?$/i.test(u.pathname)
    )
      u.pathname = u.pathname.toLowerCase()
  }
  return x.href === y.href
}

export function relation(
  target: Target,
  listing: Pick<Listing, 'parish'>,
  entry: Pick<Entry, 'url' | 'file'>,
) {
  if (listing.parish !== target.parish) return
  if (entry.url === target.url) return 'exact' as const
  if (entry.file?.digest === target.sha256) return 'same_bytes' as const
  if (sameUrl(entry.url, target.url)) return 'possible_alias' as const
  return
}

const VALID_METHODS = new Set(['native', 'ocr', 'html', 'text', 'blocked'])

export function validatePacket(
  packet: PacketReading,
  digest: string,
  sourceSlug?: string,
) {
  if (
    !isHexSha256(digest) ||
    packet.digest !== digest ||
    packet.readerVersion !== READER_VERSION
  )
    throw new Error('Reader identity changed.')
  if (
    !Number.isSafeInteger(packet.totalPages) ||
    packet.totalPages < packet.pages.length ||
    packet.complete !== (packet.issues.length === 0)
  )
    throw new Error('Invalid packet status.')
  if (
    packet.complete &&
    (!packet.pages.length ||
      !packet.items.length ||
      packet.pages.length !== packet.totalPages ||
      packet.issues.length ||
      packet.pages.some((p) => p.method === 'blocked' || p.issues.length) ||
      packet.items.some((i) => i.status === 'held'))
  )
    throw new Error('Unaccounted partial reading.')
  for (let index = 0; index < packet.pages.length; index++) {
    const p = packet.pages[index]
    if (
      p.number !== index + 1 ||
      p.digest !== hash(p.text) ||
      (p.locator !== 'Page ' + p.number &&
        p.locator !== 'Section ' + p.number) ||
      !VALID_METHODS.has(p.method) ||
      p.issues.length > 0 !== (p.method === 'blocked')
    )
      throw new Error('Page changed.')
  }
  for (let index = 0; index < packet.items.length; index++) {
    const item = packet.items[index]
    if (
      item.ordinal !== index + 1 ||
      item.status !== (item.issues.length ? 'held' : 'ready') ||
      !item.spans.some((s) => s.role === 'item') ||
      item.spans.some((s) => !['item', 'context'].includes(s.role)) ||
      hash(item.evidence) !== item.digest ||
      assembleEvidence(packet.pages, item.spans) !== item.evidence
    )
      throw new Error('Item changed.')
  }
  if (sourceSlug) {
    const expected = inventoryItems(packet.pages, sourceSlug, hash)
    if (
      !isDeepStrictEqual(expected.items, packet.items) ||
      expected.issues.some((i) => !packet.issues.includes(i))
    )
      throw new Error('Regenerate changed item boundaries or review holds.')
  }
}

export function readEntry(
  { entry, listing, dir }: Location,
  cache?: ReadEntryCache,
) {
  const { reading, file } = entry
  if (!reading || !file || (entry.status !== 'read' && entry.status !== 'partial'))
    return null
  const expected = snapshotName(
    file.digest,
    listing.sourceSlug,
    entry.title,
    file.contentType,
  )
  const legacy = `${file.digest}-${listing.sourceSlug}-${READER_VERSION}.json`
  if (
    !isHexSha256(file.digest) ||
    basename(reading) !== reading ||
    (reading !== expected && reading !== legacy)
  )
    throw new Error('Mismatched snapshot name in ' + listing.listingKey)
  const bytesKey = `${dir}\0${file.digest}\0${file.bytes}`
  if (!cache?.bytes.has(bytesKey)) {
    const bytes = readFileSync(join(dir, 'objects', file.digest))
    if (bytes.length !== file.bytes || hash(bytes) !== file.digest)
      throw new Error('Original changed for ' + listing.listingKey)
    cache?.bytes.add(bytesKey)
  }
  const packetKey = `${dir}\0${reading}\0${file.digest}\0${listing.sourceSlug}`
  let packet = cache?.packets.get(packetKey)
  if (!packet) {
    packet = JSON.parse(
      readFileSync(join(dir, 'objects', reading), 'utf8'),
    ) as PacketReading
    validatePacket(packet, file.digest, listing.sourceSlug)
    cache?.packets.set(packetKey, packet)
  }
  if (!matchesPacketCounts(entry, packet))
    throw new Error('Listing changed while reading ' + listing.listingKey)
  return packet
}

// A second read can supply OCR and restore observations for a URL an
// adapter already returned. A supplied test file never adds a discovery.
export function evaluate(
  targets: Target[],
  dir: string,
  baseline: Baseline,
  overlay?: string | string[],
  active?: ReadonlyMap<
    string,
    { label: string; sourceSlug: string; parish: string }
  >,
) {
  if (
    baseline.comparison !== 'single-citation-v2' ||
    baseline.sampleDigest !== sampleDigest
  )
    throw new Error('Wrong baseline sample.')
  const all = readListings(dir)
  const listings = all.filter((l) => {
    if (!active) return true
    const expected = active.get(l.listingKey)
    return (
      expected?.sourceSlug === l.sourceSlug &&
      expected.label === l.label &&
      expected.parish === l.parish
    )
  })
  const day = listings[0]?.asOfDay
  if (!day || listings.some((l) => l.asOfDay !== day))
    throw new Error('Use one Chicago day for all source checks.')
  const byParishListings = new Map<string, Listing[]>()
  for (const listing of listings) {
    let bucket = byParishListings.get(listing.parish)
    if (!bucket) byParishListings.set(listing.parish, (bucket = []))
    bucket.push(listing)
  }
  const extra = (typeof overlay === 'string' ? [overlay] : (overlay ?? [])).map(
    (root) => ({
      root,
      byKey: new Map(readListings(root).map((l) => [l.listingKey, l])),
    }),
  )
  const cache = createReadCache()
  const rows = targets.map((target) => {
    const locations: Location[] = []
    for (const listing of byParishListings.get(target.parish) ?? []) {
      for (const entry of listing.entries) {
        if (!relation(target, listing, entry)) continue
        let matched = false
        for (const { root, byKey } of extra) {
          const replay = byKey.get(listing.listingKey)
          if (
            !listing.checkedAt ||
            replay?.asOfDay !== day ||
            replay.parish !== listing.parish ||
            replay.sourceSlug !== listing.sourceSlug ||
            replay.label !== listing.label ||
            replay.checkedAt !== listing.checkedAt
          )
            continue
          const refreshed = replay.entries.find(
            (e) =>
              e.url === entry.url &&
              e.key === entry.key &&
              e.title === entry.title &&
              e.recordKind === entry.recordKind &&
              e.postedDay === entry.postedDay &&
              e.meetingDay === entry.meetingDay &&
              e.revisedDay === entry.revisedDay &&
              e.publishedDate === entry.publishedDate,
          )
          if (
            !refreshed?.reading ||
            !refreshed.file ||
            !existsSync(join(root, 'objects', refreshed.reading)) ||
            (entry.file && entry.file.digest !== refreshed.file.digest)
          )
            continue
          locations.push({ listing, entry: refreshed, dir: root })
          matched = true
        }
        if (!matched) locations.push({ listing, entry, dir })
      }
    }
    const scores = locations.map((loc) => {
      const { entry, listing } = loc
      const packet = readEntry(loc, cache)
      const evidence =
        packet &&
        primaryMatch(target, packet, listing.sourceSlug, entry.recordKind)
      const rendered = entry.file?.mechanism === 'firecrawl-local:rawHtml'
      if (
        rendered &&
        (!entry.file ||
          entry.file.httpArchive !== false ||
          entry.file.finalUrl !== entry.url ||
          entry.file.sourceUrl !== entry.url)
      )
        throw new Error('Invalid fallback provenance.')
      const pinned =
        !rendered && entry.file?.digest === target.sha256 && !!packet
      const match = relation(target, listing, entry)!
      const usable = match === 'exact' || pinned
      return {
        listingKey: listing.listingKey,
        listingPartial: listing.incomplete,
        agencyCheckedAt: listing.checkedAt,
        url: entry.url,
        match,
        pinned,
        usable,
        version: entry.file?.digest,
        readBy: rendered
          ? 'local_html'
          : loc.dir === dir
            ? 'manifest'
            : 'recheck',
        fileCheckedAt: entry.file?.checkedAt,
        postingDay: entry.postedDay,
        meetingDay: entry.meetingDay,
        status: entry.status,
        issue: entry.issue,
        selection: entry.selection,
        evidence,
      }
    })
    scores.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        Number(b.evidence?.full ?? false) - Number(a.evidence?.full ?? false) ||
        Number(b.match === 'exact') - Number(a.match === 'exact') ||
        a.listingKey.localeCompare(b.listingKey),
    )
    const usable = scores.some((s) => s.usable)
    const frozen = scores.some((s) => s.pinned)
    return {
      id: target.id,
      parish: target.parish,
      date: target.date,
      stage: target.stage,
      baseline: baselineFor(target, baseline),
      discovered: usable,
      exact: scores.some((s) => s.match === 'exact'),
      frozen,
      quote: scores.some((s) => s.pinned && s.evidence?.page),
      primary: scores.some((s) => s.pinned && s.evidence?.primary),
      ready: scores.some((s) => s.pinned && s.evidence?.ready),
      full: scores.some((s) => s.pinned && s.evidence?.full),
      currentReady: scores.some((s) => s.evidence?.ready),
      aliasOnly:
        !usable &&
        scores.some((s) => s.match === 'possible_alias' && s.evidence?.ready),
      localHtml: scores.some(
        (s) => s.readBy === 'local_html' && s.evidence?.ready,
      ),
      currentOnly: !frozen && scores.some((s) => s.evidence?.page),
      scores,
    }
  })

  function totals(sample: typeof rows) {
    const out = {
      targets: sample.length,
      baselineUrl: 0,
      baselineText: 0,
      baselineCitation: 0,
      exact: 0,
      discovered: 0,
      frozen: 0,
      quote: 0,
      primary: 0,
      ready: 0,
      full: 0,
      currentOnly: 0,
      currentReady: 0,
      aliasOnly: 0,
      localHtml: 0,
    }
    for (const r of sample) {
      if (r.baseline.exactUrl) out.baselineUrl++
      if (r.baseline.archiveText) out.baselineText++
      if (r.baseline.preciseCitation) out.baselineCitation++
      if (r.exact) out.exact++
      if (r.discovered) out.discovered++
      if (r.frozen) out.frozen++
      if (r.quote) out.quote++
      if (r.primary) out.primary++
      if (r.ready) out.ready++
      if (r.full) out.full++
      if (r.currentOnly) out.currentOnly++
      if (r.currentReady) out.currentReady++
      if (r.aliasOnly) out.aliasOnly++
      if (r.localHtml) out.localHtml++
    }
    return out
  }

  const rowsByParish = new Map<string, typeof rows>()
  for (const r of rows) {
    let bucket = rowsByParish.get(r.parish)
    if (!bucket) rowsByParish.set(r.parish, (bucket = []))
    bucket.push(r)
  }
  return {
    sampleDigest,
    day,
    listings: listings.length,
    ignoredListings: all.length - listings.length,
    missingListings: active ? active.size - listings.length : undefined,
    totals: totals(rows),
    byParish: Object.fromEntries(
      Array.from(rowsByParish, ([parish, group]) => [parish, totals(group)]),
    ),
    rows,
  }
}
