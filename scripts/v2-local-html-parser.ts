import { htmlSections } from '../convex/pipeline/readingHtml'
import { BLOCKED_PAGE, isPdfBytes } from '../convex/sources/http'

const MAX_HTML = 4 * 1024 * 1024
const challenge =
  /access denied|you have been blocked|403 forbidden|verify (?:that )?you(?:'re| are) (?:a )?human|(?:check|verify)ing your browser|(?:browser|security) (?:check(?:point)?|verification)|enable javascript and cookies|are you a robot|pardon our interruption|unusual traffic|just a moment(?:\.|…)|\b(?:h|re)?captcha\b/i

// URL normalisation can hide a port, userinfo, dot segment or whitespace.
// Only a literal catalog host is eligible. A wildcard never admits a target.
export function officialHttps(url: string, hosts: readonly string[]) {
  if (typeof url !== 'string' || url.length > 4096 || !URL.canParse(url))
    return false
  const u = new URL(url)
  return (
    u.href === url &&
    u.protocol === 'https:' &&
    !u.port &&
    !u.username &&
    !u.password &&
    !url.includes('#') &&
    hosts.includes(u.hostname) &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) &&
    !/\.(?:local|localhost|internal|lan|home|invalid)$/i.test(u.hostname)
  )
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// No I/O, clock, logs or retries. Firecrawl's rawHtml is already a decoded
// string. Its UTF-8 representation may differ from the bytes on the wire.
export function parseLocalHtml(
  payload: unknown,
  requestedUrl: string,
  allowedHosts: readonly string[],
) {
  const result = fields(payload)
  const data = fields(result.data)
  const meta = fields(data.metadata)
  if (
    [result, data, meta].some(
      (part) =>
        [part.statusCode, part.status, part.code].some(
          (status) =>
            status === 429 || status === '429' || status === 'RATE_LIMITED',
        ) ||
        (typeof part.error === 'string' &&
          /\b429\b|too many requests/i.test(part.error)),
    ) ||
    (typeof meta.title === 'string' && /too many requests/i.test(meta.title))
  )
    throw new Error('http_429')
  if (
    result.success !== true ||
    result.error ||
    data.source !== 'local' ||
    meta.engine !== 'local-fetch' ||
    meta.creditsUsed !== 0 ||
    meta.statusCode !== 200 ||
    data.blocked ||
    data.warning ||
    data.error
  )
    throw new Error('local_scrape_failed')
  if (
    !officialHttps(requestedUrl, allowedHosts) ||
    meta.sourceURL !== requestedUrl ||
    meta.url !== requestedUrl ||
    meta.redirected ||
    [meta.ogUrl, meta['og:url'], meta.finalUrl, meta.canonical].some(
      (url) => url !== undefined && url !== requestedUrl,
    )
  )
    throw new Error('wrong_document')
  const type = meta.contentType
  if (
    typeof type !== 'string' ||
    type.length > 160 ||
    !/^text\/html(?:[ \t]*;[ \t]*charset=(?:"[\w.-]+"|[\w.-]+))?$/i.test(type)
  )
    throw new Error('wrong_content_type')

  const html = data.rawHtml
  if (
    typeof html !== 'string' ||
    Buffer.byteLength(html) > MAX_HTML ||
    html.includes('\u0000') ||
    /[\uFFFD\uD800-\uDFFF]/u.test(html) ||
    !/<body[\s>]/i.test(html) ||
    !/<\/body\s*>/i.test(html)
  )
    throw new Error('invalid_html')
  const bytes = Buffer.from(html, 'utf8')
  if (
    isPdfBytes(bytes) ||
    BLOCKED_PAGE.test(html) ||
    /__cf_chl|cf-chl-|challenge-form|<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/i.test(
      html,
    )
  )
    throw new Error('blocked_response')
  const { sections, issues } = htmlSections(html)
  const visible = sections.join(' ').replace(/\s+/g, ' ')
  if (/\b(?:http )?429 too many requests\b/i.test(visible))
    throw new Error('http_429')
  if (
    !sections.length ||
    issues.includes('html_limit') ||
    challenge.test(visible) ||
    challenge.test(typeof meta.title === 'string' ? meta.title : '')
  )
    throw new Error('blocked_response')
  return {
    bytes,
    provenance: {
      mechanism: 'firecrawl-local:rawHtml',
      httpArchive: false,
      engine: meta.engine,
      sourceUrl: requestedUrl,
      finalUrl: meta.url,
      status: meta.statusCode,
      reportedContentType: type,
      contentType: 'text/html; charset=utf-8',
    } as const,
  }
}
