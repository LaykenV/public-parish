// Local evidence only. No Convex writes, release flags or model calls.
import { crc32 } from 'node:zlib'
import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'
import { getDocumentProxy } from 'unpdf'
import { needsImageReview } from '../convex/pipeline/readingHtml'
import { sha256 } from '../convex/pipeline/readingOcr'
import {
  BLOCKED_PAGE,
  hostAllowed,
  isPdfBytes,
  MAX_PDF_BYTES,
  readBoundedBytes,
  USER_AGENT,
} from '../convex/sources/http'

export const MAX_LINK_BYTES = 70_000_000
export const MAX_LINKS = 80
export const MAX_HTML = 4 * 1024 * 1024
export type Original = { sourceSlug: string; url: string; digest: string }
export type LinkRef = {
  original: Original
  paragraph: number
  start: number
  end: number
  paragraphDigest: string
  tagStart: number
  kind: 'pdf' | 'png'
  url: string
  issue?: string
}

function sameSite(url: URL, original: URL) {
  return (
    url.protocol === 'https:' &&
    url.origin === original.origin &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash
  )
}

function supported(url: URL, original: URL, kind: LinkRef['kind']) {
  return (
    sameSite(url, original) &&
    url.href.length < 4096 &&
    (kind === 'pdf'
      ? /^\/wp-content\/uploads\/.+\.pdf$/i
      : /^\/FileStorage\/.+\.png$/i
    ).test(url.pathname) &&
    !/%(?:00|2f|5c)/i.test(url.pathname)
  )
}

// One visible paragraph identifies the link in the exact downloaded HTML.
// Keep UTF-16 source ranges and hashes instead of copying private text into
// a report. The paragraph number counts every <p> in document order.
export function inspectLinks(
  original: Original,
  bytes: Uint8Array,
  hosts: string[],
): LinkRef[] {
  const origin = new URL(original.url)
  if (
    !sameSite(origin, origin) ||
    !hostAllowed(
      original.url,
      hosts.filter((host) => !host.includes('*')),
    ) ||
    bytes.length > MAX_HTML ||
    sha256(bytes) !== original.digest
  )
    throw new Error(
      'Untrusted host, oversized original or mismatched source digest.',
    )
  const html = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes)
  if (BLOCKED_PAGE.test(html) || (html.match(/<[a-z]/gi)?.length ?? 0) > 75_000)
    throw new Error('Blocked or oversized HTML tree.')
  const doc = parse(html, { sourceCodeLocationInfo: true })
  type Location = { paragraph: number; start: number; end: number }
  const refs: LinkRef[] = []
  let paragraphs = 0
  function walk(
    node: DefaultTreeAdapterTypes.Node,
    depth: number,
    hidden: boolean,
    location?: Location,
  ) {
    if (depth > 128) throw new Error('HTML nesting limit.')
    if (!('childNodes' in node)) return
    const tag = node.nodeName
    if ('attrs' in node) {
      const attrs = Object.fromEntries(
        node.attrs.map(({ name, value }) => [name, value]),
      ) as Record<string, string | undefined>
      hidden ||=
        [
          'nav',
          'footer',
          'header',
          'aside',
          'script',
          'style',
          'template',
          'noscript',
        ].includes(tag) ||
        attrs.hidden !== undefined ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(
          attrs.style ?? '',
        )
      const at = node.sourceCodeLocation
      if (tag === 'base' && attrs.href)
        throw new Error('HTML specifies a different base URL.')
      if (tag === 'p') {
        paragraphs++
        location = at
          ? { paragraph: paragraphs, start: at.startOffset, end: at.endOffset }
          : undefined
      }
      const pdf = tag === 'a' && /\.pdf(?:[?#]|$)/i.test(attrs.href ?? '')
      const image = tag === 'img' && needsImageReview(attrs)
      if (location && !hidden && (image || pdf)) {
        if (!at || refs.length >= MAX_LINKS)
          throw new Error('Missing link locator or too many links.')
        const raw = (pdf ? attrs.href : attrs.src) ?? ''
        let url = ''
        try {
          const resolved = new URL(raw, origin)
          resolved.hash = ''
          if (supported(resolved, origin, pdf ? 'pdf' : 'png'))
            url = resolved.href
        } catch {
          /* malformed links stay open */
        }
        refs.push({
          original,
          ...location,
          tagStart: at.startOffset,
          paragraphDigest: sha256(html.slice(location.start, location.end)),
          kind: pdf ? 'pdf' : 'png',
          url,
          ...(!url ? { issue: 'unsupported_link' } : {}),
        })
      }
    }
    for (const child of node.childNodes)
      walk(child, depth + 1, hidden, location)
  }
  walk(doc, 0, false)
  return refs
}

export type Facts = {
  digest: string
  bytes: number
  pages?: number
  width?: number
  height?: number
}
export async function inspectBytes(
  kind: LinkRef['kind'],
  data: Uint8Array,
): Promise<Facts> {
  if (!data.length || data.length > MAX_PDF_BYTES)
    throw new Error('Bad attachment size.')
  const pin = { digest: sha256(data), bytes: data.length }
  if (kind === 'pdf') {
    if (!isPdfBytes(data)) throw new Error('Expected PDF.')
    const pdf = await getDocumentProxy(new Uint8Array(data))
    try {
      if (!pdf.numPages) throw new Error('No pages.')
      return { ...pin, pages: pdf.numPages }
    } finally {
      await pdf.loadingTask.destroy()
    }
  }
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (
    bytes.length < 45 ||
    bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    bytes.subarray(12, 16).toString('ascii') !== 'IHDR' ||
    bytes.subarray(-8).toString('hex') !== '49454e44ae426082'
  )
    throw new Error('Expected PNG.')
  // Check the container and chunk checksums without decoding untrusted pixels.
  let chunks = 0,
    hasData = false
  for (let pos = 8; pos < bytes.length;) {
    if (pos + 12 > bytes.length || ++chunks > 10_000)
      throw new Error('Invalid PNG chunks.')
    const length = bytes.readUInt32BE(pos)
    const type = bytes.subarray(pos + 4, pos + 8).toString('ascii')
    const end = pos + 8 + length
    if (
      end + 4 > bytes.length ||
      (type === 'IHDR' && (pos !== 8 || length !== 13)) ||
      (type === 'IEND' && (length !== 0 || end + 4 !== bytes.length)) ||
      crc32(bytes.subarray(pos + 4, end)) !== bytes.readUInt32BE(end)
    )
      throw new Error('Corrupt PNG.')
    if (type === 'IDAT' && length) hasData = true
    pos = end + 4
  }
  if (!hasData) throw new Error('Missing PNG data.')
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  if (!width || !height || width * height > 25_000_000)
    throw new Error('Unsafe image dimensions.')
  return { ...pin, width, height }
}

export type Observation =
  | { state: 'captured'; facts: Facts }
  | { state: 'held'; issue: string; declared?: number }
type Store = (
  facts: Facts,
  kind: LinkRef['kind'],
  data: Uint8Array,
) => Promise<void>

// Require a reported length before a GET and enforce it while streaming.
// The budget counts an attempted GET even after failure. No redirects,
// cookie jar, page scripts, shared credentials or recursive downloads.
export async function downloadLinks(
  refs: LinkRef[],
  store: Store,
  request: typeof fetch = fetch,
) {
  if (refs.length > MAX_LINKS) throw new Error('Attachment limit.')
  const seen = new Map<string, Observation>()
  let reserved = 0
  const results: Observation[] = []
  for (const ref of refs) {
    if (
      ref.issue ||
      !ref.url ||
      !supported(new URL(ref.url), new URL(ref.original.url), ref.kind)
    ) {
      results.push({ state: 'held', issue: 'unsupported_link' })
      continue
    }
    const key = ref.kind + ' ' + ref.url
    const repeated = seen.get(key)
    if (repeated) {
      results.push(repeated)
      continue
    }
    async function retrieve(): Promise<Observation> {
      const send = (method: 'HEAD' | 'GET') =>
        request(ref.url, {
          method,
          redirect: 'manual',
          credentials: 'omit',
          signal: AbortSignal.timeout(20_000),
          headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity' },
        })
      const head = await send('HEAD')
      await head.body?.cancel()
      if (head.status !== 200)
        return { state: 'held', issue: 'head_status_' + head.status }
      const declared = Number(head.headers.get('content-length'))
      if (!Number.isSafeInteger(declared) || declared < 1)
        return { state: 'held', issue: 'size_unknown' }
      if (declared > MAX_PDF_BYTES)
        return { state: 'held', issue: 'attachment_limit', declared }
      if (reserved + declared > MAX_LINK_BYTES)
        return { state: 'held', issue: 'download_budget', declared }
      reserved += declared
      const response = await send('GET')
      if (
        response.status !== 200 ||
        Number(response.headers.get('content-length')) !== declared ||
        (response.headers.get('content-encoding') ?? 'identity') !== 'identity'
      ) {
        await response.body?.cancel()
        return { state: 'held', issue: 'response_changed', declared }
      }
      const bytes = await readBoundedBytes(response, ref.url, declared)
      if (bytes.length !== declared)
        return { state: 'held', issue: 'size_changed', declared }
      const facts = await inspectBytes(ref.kind, bytes)
      await store(facts, ref.kind, bytes)
      return { state: 'captured', facts }
    }
    const row = await retrieve().catch((): Observation => ({
      state: 'held',
      issue: 'unreadable_attachment',
    }))
    seen.set(key, row)
    results.push(row)
  }
  return { reserved, results }
}

export async function verifyLinks(
  body: Uint8Array,
  expectedDigest: string,
  listing: { sources: Original[]; refs: LinkRef[]; reviewRequired: true },
  load: (digest: string, kind: LinkRef['kind']) => Promise<Uint8Array>,
) {
  if (body.length > MAX_HTML || sha256(body) !== expectedDigest)
    throw new Error('Wrong audit digest.')
  const audit = JSON.parse(new TextDecoder().decode(body)) as {
    listing: typeof listing
    results: Observation[]
  }
  if (
    JSON.stringify(audit.listing) !== JSON.stringify(listing) ||
    audit.results.length !== listing.refs.length
  )
    throw new Error('Source links changed.')
  for (const [index, row] of audit.results.entries()) {
    if (!['captured', 'held'].includes(row.state))
      throw new Error('Invalid link status.')
    if (row.state === 'held') continue
    const ref = listing.refs[index]
    if (ref.issue || !/^[a-f0-9]{64}$/.test(row.facts.digest))
      throw new Error('Invalid attachment pin.')
    const data = await load(row.facts.digest, ref.kind)
    const facts = await inspectBytes(ref.kind, data)
    if (JSON.stringify(facts) !== JSON.stringify(row.facts))
      throw new Error('Changed attachment.')
  }
  return audit.results
}
