// Comparable evidence checks for the independently selected parish sample.
// These establish retrieval and primary text only. No model or human decision
// gets credit from a document URL, a listing title or a matching date.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import type { PacketReading } from '../convex/pipeline/segments'
import {
  assembleEvidence,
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
  const records = baseline.records.filter(
    (d) => d.url === target.url && d.place === target.parish,
  )
  return {
    exactUrl: records.length > 0,
    archiveText: records.some((d) => d.matches.includes(target.id)),
    preciseCitation: records.some((d) =>
      d.receipts.some(
        (r) =>
          r.precise && r.publishedAt !== null && r.matches.includes(target.id),
      ),
    ),
    otherUrlText: baseline.records.some(
      (d) =>
        d.place === target.parish &&
        d.url !== target.url &&
        d.matches.includes(target.id),
    ),
  }
}
export function primaryMatch(target: Target, packet: PacketReading) {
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
  const primary = packet.items.filter((i) => {
    const text = primaryEvidence(i)
    return parseRecord(text).segments.some(
      (s) =>
        (!wanted || s.locator === wanted) &&
        hits.some((p) => p.locator === s.locator) &&
        appearsInRecord(target.quote, s.text),
    )
  })
  const ready = primary.filter((i) => i.status === 'ready')
  return {
    page: hits.length > 0,
    locators: hits.map((p) => p.locator),
    primary: primary.length > 0,
    ready: ready.length > 0,
    full: packet.complete && ready.length > 0,
    multiple: ready.length > 1,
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
export function validatePacket(
  packet: PacketReading,
  digest: string,
  sourceSlug?: string,
) {
  if (
    !/^[a-f0-9]{64}$/.test(digest) ||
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
  if (
    packet.pages.some(
      (p, index) =>
        p.number !== index + 1 ||
        p.digest !== hash(p.text) ||
        !['Page ' + p.number, 'Section ' + p.number].includes(p.locator) ||
        !['native', 'ocr', 'html', 'text', 'blocked'].includes(p.method) ||
        p.issues.length > 0 !== (p.method === 'blocked'),
    )
  )
    throw new Error('Page changed.')
  if (
    packet.items.some(
      (item, index) =>
        item.ordinal !== index + 1 ||
        item.status !== (item.issues.length ? 'held' : 'ready') ||
        !item.spans.some((s) => s.role === 'item') ||
        item.spans.some((s) => !['item', 'context'].includes(s.role)) ||
        hash(item.evidence) !== item.digest ||
        assembleEvidence(packet.pages, item.spans) !== item.evidence,
    )
  )
    throw new Error('Item changed.')
  if (sourceSlug) {
    const expected = inventoryItems(packet.pages, sourceSlug, hash)
    if (
      !isDeepStrictEqual(expected.items, packet.items) ||
      expected.issues.some((i) => !packet.issues.includes(i))
    )
      throw new Error('Regenerate changed item boundaries or review holds.')
  }
}

export function readEntry({ entry, listing, dir }: Location) {
  const { reading, file } = entry
  if (!reading || !file || !['read', 'partial'].includes(entry.status))
    return null
  const context = hash(
    JSON.stringify([listing.sourceSlug, entry.title, file.contentType]),
  )
  if (
    !/^[0-9a-f]{64}$/.test(file.digest) ||
    basename(reading) !== reading ||
    ![context, listing.sourceSlug].some(
      (key) =>
        reading === file.digest + '-' + key + '-' + READER_VERSION + '.json',
    )
  )
    throw new Error('Mismatched snapshot name in ' + listing.listingKey)
  const bytes = readFileSync(join(dir, 'objects', file.digest))
  if (bytes.length !== file.bytes || hash(bytes) !== file.digest)
    throw new Error('Original changed for ' + listing.listingKey)
  const packet: PacketReading = JSON.parse(
    readFileSync(join(dir, 'objects', reading), 'utf8'),
  )
  validatePacket(packet, file.digest, listing.sourceSlug)
  if (
    packet.pages.length !== entry.pages ||
    packet.items.length !== entry.items ||
    packet.items.filter((i) => i.status === 'ready').length !== entry.ready ||
    packet.pages.filter((p) => p.method === 'ocr').length !== entry.ocr ||
    packet.pages.filter((p) => p.method === 'blocked').length !==
      entry.blockedPages ||
    packet.complete !== (entry.status === 'read')
  )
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
  const extra = (typeof overlay === 'string' ? [overlay] : (overlay ?? [])).map(
    (root) => ({
      root,
      byKey: new Map(readListings(root).map((l) => [l.listingKey, l])),
    }),
  )
  const rows = targets.map((target) => {
    const locations: Location[] = []
    for (const listing of listings) {
      if (listing.parish !== target.parish) continue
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
      const packet = readEntry(loc)
      const evidence = packet && primaryMatch(target, packet)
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
    return {
      id: target.id,
      parish: target.parish,
      date: target.date,
      stage: target.stage,
      baseline: baselineFor(target, baseline),
      discovered: scores.some((s) => s.usable),
      exact: scores.some((s) => s.match === 'exact'),
      frozen: scores.some((s) => s.pinned),
      quote: scores.some((s) => s.pinned && s.evidence?.page),
      primary: scores.some((s) => s.pinned && s.evidence?.primary),
      ready: scores.some((s) => s.pinned && s.evidence?.ready),
      full: scores.some((s) => s.pinned && s.evidence?.full),
      currentReady: scores.some((s) => s.evidence?.ready),
      aliasOnly:
        !scores.some((s) => s.usable) &&
        scores.some((s) => s.match === 'possible_alias' && s.evidence?.ready),
      localHtml: scores.some(
        (s) => s.readBy === 'local_html' && s.evidence?.ready,
      ),
      currentOnly:
        !scores.some((s) => s.pinned) && scores.some((s) => s.evidence?.page),
      scores,
    }
  })
  function totals(sample: typeof rows) {
    const count = (predicate: (row: (typeof rows)[number]) => unknown) =>
      sample.filter(predicate).length
    return {
      targets: sample.length,
      baselineUrl: count((r) => r.baseline.exactUrl),
      baselineText: count((r) => r.baseline.archiveText),
      baselineCitation: count((r) => r.baseline.preciseCitation),
      exact: count((r) => r.exact),
      discovered: count((r) => r.discovered),
      frozen: count((r) => r.frozen),
      quote: count((r) => r.quote),
      primary: count((r) => r.primary),
      ready: count((r) => r.ready),
      full: count((r) => r.full),
      currentOnly: count((r) => r.currentOnly),
      currentReady: count((r) => r.currentReady),
      aliasOnly: count((r) => r.aliasOnly),
      localHtml: count((r) => r.localHtml),
    }
  }
  return {
    sampleDigest,
    day,
    listings: listings.length,
    ignoredListings: all.length - listings.length,
    missingListings: active ? active.size - listings.length : undefined,
    totals: totals(rows),
    byParish: Object.fromEntries(
      [...new Set(rows.map((r) => r.parish))].map((parish) => [
        parish,
        totals(rows.filter((r) => r.parish === parish)),
      ]),
    ),
    rows,
  }
}
