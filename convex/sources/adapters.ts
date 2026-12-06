import { neutralizeMarkers } from '../receipts/locators'
import type { Listing, SourceConfig } from './registry'

// Finding and fetching documents. Listings are read with plain HTTP. Every
// document goes through Firecrawl, which turns PDFs and script-drawn pages
// into text.

export type FoundDocument = {
  url: string
  title: string
  publishedDate?: string
}

export type FetchedDocument = {
  text: string
  truncated: boolean
}

// Caps that keep one document cheap. A Firecrawl PDF page costs one credit,
// and the text goes to two models.
export const MAX_PDF_PAGES = 20
export const MAX_TEXT_CHARS = 80_000

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const FIRECRAWL_URL = 'https://api.firecrawl.dev/v2/scrape'

// Pages that came back 200 but are a bot check or an empty shell, not the
// document.
const BLOCKED_PAGE =
  /Access blocked|Additional Verification Required|Verify you are human|Just a moment\.\.\.|Attention Required!/i

export function hostAllowed(url: string, allowedHosts: string[]): boolean {
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      allowedHosts.includes(parsed.hostname.toLowerCase())
    )
  } catch {
    return false
  }
}

function requireAllowed(url: string, allowedHosts: string[]): void {
  if (!hostAllowed(url, allowedHosts)) {
    throw new Error(`${url} is outside this source's allowed hosts.`)
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      return String.fromCodePoint(parseInt(code.slice(2), 16))
    }
    if (code.startsWith('#')) return String.fromCodePoint(Number(code.slice(1)))
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

// The <a href> links a listing counts as documents, in page order, one per
// URL. The test is on "URL text", so a filter can use either part.
export function documentLinks(
  html: string,
  baseUrl: string,
  match: RegExp,
  allowedHosts: string[],
): FoundDocument[] {
  const seen = new Set<string>()
  const found: FoundDocument[] = []
  for (const anchor of html.matchAll(
    /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    let url: string
    try {
      url = new URL(decodeEntities(anchor[1]), baseUrl).href.split('#')[0]
    } catch {
      continue
    }
    const text = decodeEntities(anchor[2].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
    if (seen.has(url) || !hostAllowed(url, allowedHosts)) continue
    if (!match.test(`${url} ${text}`)) continue
    seen.add(url)
    // "Jury Agenda" or "View the Agenda" alone says little, so short link
    // text gets the file name added.
    const file = decodeURIComponent(
      new URL(url).pathname.split('/').pop() ?? '',
    )
    const title =
      text.length >= 25 || file.length === 0 ? text || url : `${text} (${file})`
    found.push({ url, title })
  }
  return found
}

const MAX_REDIRECTS = 4

async function fetchAllowed(
  url: string,
  init: RequestInit,
  allowedHosts: string[],
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    requireAllowed(current, allowedHosts)
    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) {
        throw new Error(`${current} redirected without a Location header.`)
      }
      current = new URL(location, current).toString()
      continue
    }
    requireAllowed(response.url || current, allowedHosts)
    return response
  }
  throw new Error(`${url} exceeded ${MAX_REDIRECTS} redirects.`)
}

async function getText(url: string, allowedHosts: string[]): Promise<string> {
  const response = await fetchAllowed(
    url,
    { headers: { 'User-Agent': USER_AGENT } },
    allowedHosts,
  )
  const body = await response.text()
  if (!response.ok) {
    throw new Error(`${url} returned HTTP ${response.status}.`)
  }
  if (BLOCKED_PAGE.test(body.slice(0, 5_000))) {
    throw new Error(`${url} returned a bot check page.`)
  }
  return body
}

async function postJson(
  url: string,
  body: unknown,
  allowedHosts: string[],
): Promise<unknown> {
  const response = await fetchAllowed(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify(body),
    },
    allowedHosts,
  )
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`)
  return await response.json()
}

export async function listDocuments(
  source: SourceConfig,
  listing: Listing,
  now: Date,
): Promise<FoundDocument[]> {
  switch (listing.kind) {
    case 'html': {
      const url = listing.url.replaceAll('{year}', String(now.getUTCFullYear()))
      const html = await getText(url, source.allowedHosts)
      return documentLinks(html, url, listing.match, source.allowedHosts)
    }
    case 'lafayette_onbase':
      return await lafayetteOnBase(source, listing.match, now)
    case 'lla_json':
      return await llaReports(source)
  }
}

const ONBASE_API = 'https://apps.lafayettela.gov/obcouncil/api'
// Custom query 101 is "City-Parish Council Meeting Documents". Keyword 102
// is its meeting date. Both come from the portal's own config calls.
const ONBASE_MEETING_QUERY = 101
const ONBASE_MEETING_DATE_KEYWORD = '102'

type OnBaseList = { Data?: Array<Record<string, unknown>> }

async function lafayetteOnBase(
  source: SourceConfig,
  match: RegExp,
  now: Date,
): Promise<FoundDocument[]> {
  const keywords = (await postJson(
    `${ONBASE_API}/Keywords`,
    { QueryID: ONBASE_MEETING_QUERY },
    source.allowedHosts,
  )) as OnBaseList
  const dates = (keywords.Data?.[0]?.Dataset as string[] | undefined) ?? []
  // The list runs newest first and includes meetings not held yet.
  const recent = dates
    .map((date) => ({ date, time: Date.parse(date) }))
    .filter(({ time }) => Number.isFinite(time) && time <= now.getTime())
    .slice(0, 2)
  const found: FoundDocument[] = []
  for (const { date, time } of recent) {
    const list = (await postJson(
      `${ONBASE_API}/CustomQuery/KeywordSearch`,
      {
        QueryID: ONBASE_MEETING_QUERY,
        Keywords: [{ ID: ONBASE_MEETING_DATE_KEYWORD, Value: date }],
        QueryLimit: 100,
      },
      source.allowedHosts,
    )) as OnBaseList
    for (const row of list.Data ?? []) {
      const title = decodeEntities(String(row.Name ?? ''))
      const id = String(row.ID ?? '')
      if (!/^\d+$/.test(id) || !match.test(title)) continue
      found.push({
        url: `${ONBASE_API}/Document/${id}/`,
        title,
        publishedDate: new Date(time).toISOString().slice(0, 10),
      })
    }
  }
  return found
}

const LLA_FEED =
  'https://app.lla.la.gov/publicreports.nsf/vwPRHomePageJSON?ReadForm'
// Contracted audits are mostly small local filings with no findings.
const LLA_SERVICES = new Set([
  'Investigative',
  'Performance',
  'Financial',
  'Advisory',
])

async function llaReports(source: SourceConfig): Promise<FoundDocument[]> {
  const rows = JSON.parse(await getText(LLA_FEED, source.allowedHosts)) as
    Array<Record<string, unknown>> | undefined
  const found: FoundDocument[] = []
  for (const row of rows ?? []) {
    const url = String(row.reportlink ?? '')
    if (!LLA_SERVICES.has(String(row.serviceweb))) continue
    if (!hostAllowed(url, source.allowedHosts)) continue
    const sort = String(row.issuedatesort ?? '')
    found.push({
      url,
      title: `${String(row.agency)}: ${String(row.worktype)}`,
      ...(/^\d{8}$/.test(sort)
        ? {
            publishedDate: `${sort.slice(0, 4)}-${sort.slice(4, 6)}-${sort.slice(6)}`,
          }
        : {}),
    })
  }
  return found
}

// Firecrawl's markdown keeps bold marks, tags, escapes, and the line break
// after a hyphen that wrapped in the PDF ("Mayor-\nPresident"). A quote the
// model copies cleanly cannot match those word for word, so they go. Letters
// and digits are never changed.
function plainText(markdown: string): string {
  return markdown
    .replace(/\*\*|__/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!$|])/g, '$1')
    .replace(/(\p{L})-[ \t]*\r?\n[ \t]*(?=\p{L})/gu, '$1-')
}

// Reads one document through Firecrawl. Firecrawl's PDF text has no page
// breaks, so the stored text carries no [[Page N]] markers.
export async function fetchDocument(
  source: SourceConfig,
  url: string,
  apiKey: string,
): Promise<FetchedDocument> {
  requireAllowed(url, source.allowedHosts)
  const response = await fetch(FIRECRAWL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url,
      formats: ['markdown'],
      onlyMainContent: true,
      removeBase64Images: true,
      parsers: [{ type: 'pdf', maxPages: MAX_PDF_PAGES }],
      timeout: 90_000,
    }),
    signal: AbortSignal.timeout(120_000),
  })
  const body = (await response.json().catch(() => null)) as {
    success?: boolean
    error?: string
    data?: {
      markdown?: string
      metadata?: Record<string, unknown>
    }
  } | null
  if (!response.ok || !body?.success || !body.data) {
    throw new Error(
      `Firecrawl could not read ${url}: HTTP ${response.status} ${String(body?.error ?? '').slice(0, 200)}`,
    )
  }
  const metadata = body.data.metadata ?? {}
  const statusCode = Number(metadata.statusCode ?? 200)
  const finalUrl = String(metadata.url ?? url)
  requireAllowed(finalUrl, source.allowedHosts)
  if (statusCode >= 400) {
    throw new Error(`${url} returned HTTP ${statusCode} through Firecrawl.`)
  }
  const markdown = (body.data.markdown ?? '').trim()
  if (markdown.length < 200) {
    throw new Error(`${url} came back with almost no text.`)
  }
  if (BLOCKED_PAGE.test(markdown.slice(0, 2_000))) {
    throw new Error(`${url} returned a bot check page through Firecrawl.`)
  }
  const clean = neutralizeMarkers(plainText(markdown))
  const pagesCut =
    Number(metadata.totalPages ?? 0) > Number(metadata.numPages ?? 0)
  return {
    text: clean.slice(0, MAX_TEXT_CHARS),
    truncated: pagesCut || clean.length > MAX_TEXT_CHARS,
  }
}
