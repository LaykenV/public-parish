// Resolve the active catalog first. A pilot packet can supply historical
// evidence for a listed URL outside the window, never a new discovery.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import { authority, officialKey } from '../convex/pipeline/policy'
import { READER_VERSION } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import { hostAllowed, isPdfBytes, MAX_PDF_BYTES } from '../convex/sources/http'
import { extractPdfText } from '../convex/sources/pdfText'
import { hash, validatePacket } from './v2-evidence'
import { fixtures } from './v2-read-fixtures'
import type { Listing, Entry } from './v2-manifest'
import type { OldReceipt } from './v2-legacy-claims-archive'
import { cache, ensure, readLocal } from './v2-legacy-claims-files'

export type Hit = { listing: Listing; entry: Entry }
type Index = {
  byUrl: Map<string, Hit[]>
  seen: Map<string, Listing[]>
  digest: string
  files: number
  ignored: number
}
const MIB = 1024 ** 2
export function activeIndex(dir: string, day: string): Index {
  const valid = new Map(
    candidateSources.flatMap((source) =>
      listingInfo(source).map(
        (info) =>
          [
            info.listingKey,
            {
              slug: source.slug,
              parish: source.jurisdictionSlug,
              label: info.label,
            },
          ] as const,
      ),
    ),
  )
  const byUrl = new Map<string, Hit[]>()
  const seen = new Map<string, Listing[]>()
  const documents: Array<[string, string]> = []
  let ignored = 0
  for (const name of readdirSync(join(dir, 'listings'))
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const raw = readLocal(join(dir, 'listings', name), 8 * MIB)
    const listing = JSON.parse(raw.toString('utf8')) as Listing
    const match = valid.get(listing.listingKey)
    if (
      !match ||
      name !== listing.listingKey + '.json' ||
      listing.asOfDay !== day ||
      listing.readerVersion !== READER_VERSION ||
      listing.label !== match.label ||
      listing.sourceSlug !== match.slug ||
      listing.parish !== match.parish
    ) {
      ignored++
      continue
    }
    documents.push([name, hash(raw)])
    const listings = seen.get(match.slug) ?? []
    listings.push(listing)
    seen.set(match.slug, listings)
    for (const entry of listing.entries) {
      const hits = byUrl.get(entry.url) ?? []
      hits.push({ entry, listing })
      byUrl.set(entry.url, hits)
    }
  }
  ensure(documents.length > 0, 'empty_catalog')
  return {
    byUrl,
    seen,
    digest: hash(JSON.stringify(documents)),
    files: documents.length,
    ignored,
  }
}

// A concurrent run can update a different parish while this audit reads
// documents. Track every listing for an old source and every URL collision.
export function comparedListings(index: Index, rows: OldReceipt[]) {
  const sources = new Set(rows.map((r) => r.sourceSlug))
  const urls = new Set(rows.map((r) => r.document?.url))
  const included = [...index.seen.values()]
    .flat()
    .filter(
      (l) =>
        sources.has(l.sourceSlug) || l.entries.some((e) => urls.has(e.url)),
    )
  return hash(JSON.stringify(included))
}

function validObservation({ listing, entry }: Hit) {
  const source = candidateSources.find((s) => s.slug === listing.sourceSlug)
  return (
    !!source &&
    hostAllowed(entry.url, source.allowedHosts) &&
    (!entry.file || hostAllowed(entry.file.finalUrl, source.allowedHosts)) &&
    entry.key ===
      hash(
        officialKey(entry, authority(source.slug, listing.listingKey, entry)),
      )
  )
}

function audited(raw: Buffer, reading: Buffer, digest: string) {
  ensure(raw.length <= MAX_PDF_BYTES && hash(raw) === digest, 'original_digest')
  const packet = JSON.parse(reading.toString('utf8')) as PacketReading
  validatePacket(packet, digest)
  for (const p of packet.pages)
    ensure(
      p.locator === 'Page ' + p.number || p.locator === 'Section ' + p.number,
      'unexpected_locator',
    )
  return { raw, packet, readingSha256: hash(reading) }
}

function payload({ listing, entry }: Hit, dir: string) {
  const { file, reading } = entry
  if (file && reading && ['read', 'partial'].includes(entry.status)) {
    const context = hash(
      JSON.stringify([listing.sourceSlug, entry.title, file.contentType]),
    )
    ensure(
      /^[a-f0-9]{64}$/.test(file.digest) &&
        [context, listing.sourceSlug].some(
          (id) =>
            reading === file.digest + '-' + id + '-' + READER_VERSION + '.json',
        ),
      'reading_name',
    )
    const raw = readLocal(join(dir, 'objects', file.digest), MAX_PDF_BYTES)
    const result = audited(
      raw,
      readLocal(join(dir, 'objects', reading), 48 * MIB),
      file.digest,
    )
    ensure(
      raw.length === file.bytes &&
        result.packet.pages.length === entry.pages &&
        result.packet.items.length === entry.items &&
        result.packet.complete === (entry.status === 'read'),
      'listing_mismatch',
    )
    return { ...result, kind: 'active' as const }
  }
  const frozen = Object.values(fixtures).find(
    (f) => f.sourceSlug === listing.sourceSlug && f.url === entry.url,
  )
  if (!frozen || entry.status !== 'excluded' || file) return null
  const path = join(cache, 'read', frozen.name)
  const result = audited(
    readLocal(path, MAX_PDF_BYTES),
    readLocal(path + '.items.json', 48 * MIB),
    frozen.digest,
  )
  ensure(result.packet.totalPages === frozen.count, 'pilot_count')
  return { ...result, kind: 'historical_fixture' as const }
}

export function resolveDocument(row: OldReceipt, index: Index) {
  if (!row.sourceSlug || !row.document)
    return { condition: 'metadata_unavailable' as const, hits: [] }
  if (!row.document.sourceMatches)
    return { condition: 'source_conflict' as const, hits: [] }
  const sameUrl = index.byUrl.get(row.document.url) ?? []
  const exact = sameUrl.filter(
    (h) =>
      h.listing.sourceSlug === row.sourceSlug &&
      h.listing.parish === row.jurisdictionSlug,
  )
  const active = index.seen.get(row.sourceSlug) ?? []
  if (!sameUrl.length) {
    const descriptor = candidateSources.find((s) => s.slug === row.sourceSlug)
    const complete =
      descriptor &&
      listingInfo(descriptor).length === active.length &&
      active.every((l) => !l.incomplete && !l.error && l.checkedAt)
    return {
      condition: complete
        ? ('not_listed' as const)
        : ('listing_unknown' as const),
      hits: [],
    }
  }
  const hits = exact.length ? exact : sameUrl
  if (hits.length !== 1)
    return { condition: 'ambiguous_listing' as const, hits }
  const hit = hits[0]
  if (!validObservation(hit))
    return { condition: 'invalid_observation' as const, hits }
  return {
    condition: exact.length
      ? ('same_source' as const)
      : ('other_source' as const),
    hits,
    hit,
  }
}

export type Resolution = ReturnType<typeof resolveDocument>
export type TextComparison =
  | 'same_text'
  | 'changed_text'
  | 'different_method'
  | 'unknown_method'
  | 'unavailable'
  | 'not_compared'
export async function openDocument(row: OldReceipt, index: Index, dir: string) {
  const { condition, hits, hit } = resolveDocument(row, index)
  const observations = hits.map(({ listing, entry }) => ({
    sourceSlug: listing.sourceSlug,
    listingKey: listing.listingKey,
    key: entry.key,
    status: entry.status,
    listedAt: listing.checkedAt,
    listingIncomplete: listing.incomplete || !!listing.error,
    issue: entry.issue?.slice(0, 160),
    fileAt: entry.file?.checkedAt,
    digest: entry.file?.digest,
    revisedDay: entry.revisedDay,
  }))
  const result = {
    condition,
    observations,
    packet: undefined,
    hit: undefined,
    kind: undefined,
    readingSha256: undefined,
    legacyTextSha256: undefined,
  }
  let textComparison: TextComparison = 'not_compared'
  if (!hit) return { ...result, textComparison }
  let reading: ReturnType<typeof payload>
  try {
    reading = payload(hit, dir)
  } catch {
    return { ...result, condition: 'invalid_reading' as const, textComparison }
  }
  if (!reading) return { ...result, textComparison }
  const doc = row.document!
  const { raw, packet, kind, readingSha256 } = reading
  // The old hash describes the extracted text. A SHA of PDF bytes is a
  // different quantity even for an unchanged document.
  let legacyTextSha256: string | undefined
  if (!doc.method) textComparison = 'unknown_method'
  else if (doc.method !== 'direct_pdf') textComparison = 'different_method'
  else if (!isPdfBytes(raw)) textComparison = 'unavailable'
  else {
    try {
      const legacy = await extractPdfText(Uint8Array.from(raw))
      legacyTextSha256 = hash(legacy.text)
      textComparison =
        legacyTextSha256 === doc.contentHash ? 'same_text' : 'changed_text'
    } catch {
      textComparison = 'unavailable'
    }
  }
  return {
    ...result,
    packet,
    hit,
    kind,
    readingSha256,
    legacyTextSha256,
    textComparison,
  }
}

export function sameReading(hit: Hit, dir: string, expected: string) {
  try {
    return payload(hit, dir)?.readingSha256 === expected
  } catch {
    return false
  }
}
