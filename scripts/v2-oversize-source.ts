// A pin selects an entry that was actually held. No path template, free-form
// document URL, redirects or secondary downloads.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import { authority, officialKey, validDay } from '../convex/pipeline/policy'
import { hostAllowed, MAX_PDF_BYTES, USER_AGENT } from '../convex/sources/http'
import { inspectLinks, MAX_LINKS } from './v2-read-links-lib'
import type { LinkRef, Observation, Original } from './v2-read-links-lib'
import type { Listing } from './v2-manifest'

export const MAX_DOWNLOAD = 150 * 1024 * 1024
export const MAX_RECORD = 8 * 1024 * 1024
export const hash = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest('hex')
export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason)
}
export function pinned(data: Uint8Array, expected: string) {
  check(
    /^[0-9a-f]{64}$/.test(expected) && hash(data) === expected,
    'digest_mismatch',
  )
}
export type Selection = { entry: string } | { ref: number; html: Uint8Array }

function official(sourceSlug: string, url: string) {
  const source = candidateSources.find((s) => s.slug === sourceSlug)
  check(source, 'unknown_source')
  check(
    typeof url === 'string' &&
      url.length <= 4096 &&
      url.startsWith('https://') &&
      !/[\s\\#]|%(?:00|0a|0d|2f|5c)/i.test(url) &&
      hostAllowed(
        url,
        source.allowedHosts.filter((h) => !h.includes('*')),
      ),
    'untrusted_url',
  )
  const parsed = new URL(url)
  check(
    parsed.href === url &&
      !parsed.password &&
      !parsed.username &&
      !parsed.port &&
      (!parsed.search ||
        /^\?(?:openelement|sfvrsn=[a-z0-9_-]+|view_id=\d+&clip_id=\d+&meta_id=\d+)$/i.test(
          parsed.search,
        )),
    'untrusted_url',
  )
  return source
}

// Only the pinned resolver may produce a network target. A caller cannot
// replace a checked URL or construct a new target from a trusted host alone.
const resolved = new WeakSet<object>()
function approve<T extends object>(source: T) {
  resolved.add(source)
  return Object.freeze(source)
}

export function chooseRecord(
  record: Uint8Array,
  pin: string,
  selection: Selection,
) {
  check(record.length <= MAX_RECORD, 'record_limit')
  pinned(record, pin)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(record)
  if ('entry' in selection) {
    const manifest = JSON.parse(text) as {
      summary: { asOfDay: string }
      results: Listing[]
    }
    check(
      /^[a-f0-9]{64}$/.test(selection.entry) &&
        validDay(manifest.summary.asOfDay) &&
        Array.isArray(manifest.results),
      'invalid_manifest',
    )
    const found = manifest.results.flatMap((l) =>
      l.entries
        .filter((e) => e.key === selection.entry)
        .map((entry) => ({ listing: l, entry })),
    )
    check(found.length === 1, 'ambiguous_or_absent_entry')
    const { listing, entry } = found[0]
    check(
      entry.status === 'blocked' && entry.issue === 'size_limit',
      'not_oversize_hold',
    )
    const { sourceSlug, listingKey } = listing
    const source = official(sourceSlug, entry.url)
    check(
      listing.asOfDay === manifest.summary.asOfDay &&
        source.jurisdictionSlug === listing.parish &&
        listingInfo(source).some((i) => i.listingKey === listingKey) &&
        hash(officialKey(entry, authority(sourceSlug, listingKey, entry))) ===
          entry.key,
      'wrong_listing',
    )
    return approve({
      sourceSlug,
      url: entry.url,
      recordSha256: pin,
      declared: undefined,
      proof: {
        kind: 'manifest' as const,
        listingKey,
        entry: entry.key,
        day: listing.asOfDay,
      },
    })
  }
  const audit = JSON.parse(text) as {
    listing: { sources: Original[]; refs: LinkRef[]; reviewRequired: boolean }
    results: Observation[]
  }
  const { refs, sources } = audit.listing
  const { ref, html } = selection
  check(
    audit.listing.reviewRequired === true &&
      Array.isArray(refs) &&
      refs.length <= MAX_LINKS &&
      Array.isArray(audit.results) &&
      refs.length === audit.results.length &&
      Number.isSafeInteger(ref) &&
      ref >= 0 &&
      ref < refs.length,
    'invalid_reference',
  )
  const link = refs[ref],
    held = audit.results[ref]
  check(
    held.state === 'held' &&
      held.issue === 'attachment_limit' &&
      typeof held.declared === 'number' &&
      Number.isSafeInteger(held.declared) &&
      held.declared > MAX_PDF_BYTES,
    'not_oversize_hold',
  )
  check(held.declared <= MAX_DOWNLOAD, 'download_limit')
  check(
    link.kind === 'pdf' &&
      !link.issue &&
      Array.isArray(sources) &&
      sources.filter((s) => isDeepStrictEqual(s, link.original)).length === 1,
    'invalid_attachment',
  )
  const { sourceSlug } = link.original
  const source = official(sourceSlug, link.original.url)
  official(sourceSlug, link.url)
  pinned(html, link.original.digest)
  // Replay every locator belonging to this exact HTML capture so changing
  // the paragraph, range, order or href cannot select a different document.
  const inspected = inspectLinks(link.original, html, source.allowedHosts)
  check(
    isDeepStrictEqual(
      inspected,
      refs.filter((r) => isDeepStrictEqual(r.original, link.original)),
    ),
    'link_changed',
  )
  return approve({
    sourceSlug,
    url: link.url,
    recordSha256: pin,
    declared: held.declared,
    proof: {
      kind: 'linked' as const,
      ref,
      original: link.original,
      paragraph: link.paragraph,
      paragraphDigest: link.paragraphDigest,
      tagStart: link.tagStart,
      start: link.start,
      end: link.end,
    },
  })
}
export type OversizeSource = ReturnType<typeof chooseRecord>

function lengthOf(response: Response, url: string) {
  const h = response.headers
  check(
    response.status === 200 &&
      !response.redirected &&
      !h.has('location') &&
      response.url === url,
    'unexpected_response',
  )
  check(
    !h.has('content-range') &&
      !h.has('transfer-encoding') &&
      (h.get('content-encoding') ?? 'identity').toLowerCase() === 'identity' &&
      /^application\/pdf(?:\s*;.*)?$/i.test(h.get('content-type') ?? ''),
    'unsafe_headers',
  )
  const length = h.get('content-length') ?? ''
  check(/^[1-9]\d{0,9}$/.test(length), 'unknown_size')
  const size = Number(length)
  check(size > MAX_PDF_BYTES, 'below_oversize_limit')
  check(size <= MAX_DOWNLOAD, 'download_limit')
  return size
}

// One HEAD and at most one GET. Enforce the measured bytes as well as both
// declarations. The sink is an exclusive, owner-only local file.
export async function download(
  source: OversizeSource,
  sink: (chunk: Uint8Array) => Promise<void>,
  checkSpace: () => Promise<void>,
  request: typeof fetch = fetch,
) {
  check(resolved.has(source), 'unverified_source')
  official(source.sourceSlug, source.url)
  const options: RequestInit = {
    credentials: 'omit',
    redirect: 'manual',
    cache: 'no-store',
    headers: {
      'User-Agent': USER_AGENT,
      'Accept-Encoding': 'identity',
      Accept: 'application/pdf',
    },
  }
  await checkSpace()
  const head = await request(source.url, {
    ...options,
    method: 'HEAD',
    signal: AbortSignal.timeout(20000),
  })
  await head.body?.cancel()
  const declared = lengthOf(head, source.url)
  check(
    source.declared === undefined || source.declared === declared,
    'size_changed',
  )
  await checkSpace()
  const response = await request(source.url, {
    ...options,
    method: 'GET',
    signal: AbortSignal.timeout(120000),
  })
  try {
    check(lengthOf(response, source.url) === declared, 'size_changed')
    for (const key of ['etag', 'last-modified']) {
      const expected = head.headers.get(key)
      check(
        !expected || response.headers.get(key) === expected,
        'edition_changed',
      )
    }
    check(response.body, 'missing_body')
    const reader = response.body.getReader()
    let bytes = 0
    const digest = createHash('sha256')
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        check(bytes <= declared, 'size_changed')
        digest.update(chunk.value)
        await sink(chunk.value)
      }
    } finally {
      reader.releaseLock()
    }
    check(bytes === declared, 'size_changed')
    return { bytes, sha256: digest.digest('hex') }
  } finally {
    await response.body?.cancel().catch(() => {})
  }
}
