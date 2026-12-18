// Shared SSRF-safe HTTP helpers used by V8 listing adapters, the Node PDF
// fetcher, and the local zero-token source probe script. Kept free of Convex
// imports so it runs in every environment.

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

// 25 MiB ceiling enforced while streaming, well inside Convex Node's 512 MiB
// heap. Oversized packets fall back to Firecrawl (with maxPages) or skip.
export const MAX_PDF_BYTES = 25 * 1024 * 1024

// Pages that came back 200 but are a bot check or an empty shell, not the
// document.
export const BLOCKED_PAGE =
  /Access blocked|Additional Verification Required|Verify you are human|Just a moment\.\.\.|Attention Required!/i

const MAX_REDIRECTS = 4

// Exact host match, or an explicit "*.example.com" entry that matches a strict
// subdomain (e.g. Wix's per-bucket "*.usrfiles.com" hosts for State Bond
// Commission PDFs). Never matches the bare parent or partial label suffixes.
export function hostAllowed(url: string, allowedHosts: string[]): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false
    }
    if (parsed.username || parsed.password || parsed.port) return false
    const hostname = parsed.hostname.toLowerCase()
    return allowedHosts.some((entry) => {
      const normalized = entry.toLowerCase()
      if (normalized.startsWith('*.')) {
        const suffix = normalized.slice(1) // ".example.com"
        return (
          hostname.endsWith(suffix) &&
          hostname.length > suffix.length &&
          !hostname.startsWith('.')
        )
      }
      return hostname === normalized
    })
  } catch {
    return false
  }
}

export function requireAllowed(url: string, allowedHosts: string[]): void {
  if (!hostAllowed(url, allowedHosts)) {
    throw new Error(`${url} is outside this source's allowed hosts.`)
  }
}

export async function fetchAllowed(
  url: string,
  init: RequestInit,
  allowedHosts: string[],
  timeoutMs = 30_000,
): Promise<{ response: Response; finalUrl: string }> {
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs)
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    requireAllowed(current, allowedHosts)
    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal,
    })
    if (response.status === 304) return { response, finalUrl: current }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location) {
        throw new Error(`${current} redirected without a Location header.`)
      }
      current = new URL(location, current).toString()
      continue
    }
    const finalUrl = response.url || current
    requireAllowed(finalUrl, allowedHosts)
    return { response, finalUrl }
  }
  throw new Error(`${url} exceeded ${MAX_REDIRECTS} redirects.`)
}

export class PayloadTooLargeError extends Error {
  constructor(url: string, maxBytes: number) {
    super(
      `${url} exceeded the ${Math.round(maxBytes / (1024 * 1024))} MiB download limit.`,
    )
    this.name = 'PayloadTooLargeError'
  }
}

// Reads a response body up to maxBytes while streaming, aborting early if a
// server omits or misreports Content-Length.
export async function readBoundedBytes(
  response: Response,
  url: string,
  maxBytes = MAX_PDF_BYTES,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new PayloadTooLargeError(url, maxBytes)
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new PayloadTooLargeError(url, maxBytes)
    }
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new PayloadTooLargeError(url, maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  // "%PDF" may be preceded by up to a few whitespace/BOM bytes in rare files.
  const limit = Math.min(bytes.byteLength, 16)
  for (let i = 0; i + 3 < limit; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 // F
    ) {
      return true
    }
  }
  return false
}
