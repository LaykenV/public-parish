import { parse } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import { neutralizeMarkers } from '../receipts/locators'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  hostAllowed,
  readBoundedBytes,
  requireAllowed,
  USER_AGENT,
} from './http'
import type { Listing, SourceConfig } from './registry'
import { MAX_PDF_PAGES, MAX_TEXT_CHARS, plainText } from './textConstants'

// Finding documents via plain HTTP or structured vendor APIs, plus the
// Firecrawl Cloud fallback scraper. Direct born-digital PDF extraction runs
// inside the Node action (fetchNode.ts) using pdfText.ts.

export { hostAllowed, MAX_PDF_PAGES, MAX_TEXT_CHARS, plainText }

export type FoundDocument = {
  url: string
  title: string
  publishedDate?: string
  // Shadow reads keep the portal's posted day separate from the meeting.
  // A file date alone never establishes the time a resident could see it.
  meetingDay?: string
  postedDay?: string
  revisedDay?: string
  dateConflict?: true
  officialId?: string
  recordKind?: 'agenda' | 'minutes' | 'order' | 'other'
}

export type ListingProbeResult = {
  kind: Listing['kind']
  label: string
  found: FoundDocument[]
  error?: string
}

export type SourceListingsProbe = {
  slug: string
  listings: ListingProbeResult[]
  sampleDocs: FoundDocument[]
  failures: number
}

// The live job and local probe use the same listing checks. A listing can
// return usable documents and still report a missing meeting.
export async function probeSourceListings(
  config: SourceConfig,
  now: Date,
  listFn: typeof listDocuments = listDocuments,
): Promise<SourceListingsProbe> {
  const listings: ListingProbeResult[] = []
  const sampleDocs: FoundDocument[] = []
  const seenUrls = new Set<string>()
  let failures = 0

  for (const listing of config.listings) {
    const problems: string[] = []
    let found: FoundDocument[] = []
    try {
      found = await listFn(config, listing, now, (message) =>
        problems.push(message),
      )
      if (found.length === 0)
        problems.push('empty listing (0 documents matched)')
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
    if (problems.length > 0) failures += 1
    listings.push({
      kind: listing.kind,
      label: listing.label,
      found,
      ...(problems.length ? { error: problems.join(' | ').slice(0, 300) } : {}),
    })
    if (found.length === 0) continue
    const first = found[0]
    if (!seenUrls.has(first.url)) {
      seenUrls.add(first.url)
      sampleDocs.push(first)
    }
  }

  return { slug: config.slug, listings, sampleDocs, failures }
}

export type FetchedDocument = {
  text: string
  truncated: boolean
  creditsUsed: number
}

const FIRECRAWL_URL = 'https://api.firecrawl.dev/v2/scrape'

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

const MONTHS: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
}

function validIsoDate(
  year: number,
  month: number,
  day: number,
): string | undefined {
  if (
    year < 2015 ||
    year > 2035 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return undefined
  }
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return undefined
  }
  const mm = String(month).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  return `${year}-${mm}-${dd}`
}

// Extracts an explicit YYYY-MM-DD date from CivicPlus URLs (_MMDDYYYY-ID),
// ISO timestamps, US slash/dash dates, or "December 9, 2026" titles. Rejects
// impossible calendar days (like Feb 31) and returns undefined when unclear.
export function extractPublishedDate(
  url: string,
  text: string,
): string | undefined {
  const civicPlus = /_(\d{2})(\d{2})(20\d{2})-\d+\b/.exec(url)
  if (civicPlus) {
    return validIsoDate(
      Number(civicPlus[3]),
      Number(civicPlus[1]),
      Number(civicPlus[2]),
    )
  }
  const combined = `${text} ${decodeURIComponentSafe(url)}`
  const iso = /(?<!\d)(20\d{2})-(\d{2})-(\d{2})(?!\d)/.exec(combined)
  if (iso) {
    return validIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  }
  const named =
    /(?<![a-z])(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[._\s]+(\d{1,2})(?:st|nd|rd|th)?[,\s_]+(20\d{2})(?!\d)/i.exec(
      combined,
    )
  if (named) {
    const month = MONTHS[named[1].toLowerCase()]
    if (month)
      return validIsoDate(Number(named[3]), Number(month), Number(named[2]))
  }
  const usDashesOrSlashes =
    /(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})(?!\d)/.exec(combined)
  if (usDashesOrSlashes) {
    return validIsoDate(
      Number(usDashesOrSlashes[3]),
      Number(usDashesOrSlashes[1]),
      Number(usDashesOrSlashes[2]),
    )
  }
  const compactIso = /(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/.exec(combined)
  if (compactIso) {
    return validIsoDate(
      Number(compactIso[1]),
      Number(compactIso[2]),
      Number(compactIso[3]),
    )
  }
  const shortDashes = /(?<!\d)(\d{2})-(\d{2})-(\d{2})(?!\d)/.exec(combined)
  if (shortDashes) {
    return validIsoDate(
      2000 + Number(shortDashes[3]),
      Number(shortDashes[1]),
      Number(shortDashes[2]),
    )
  }
  return undefined
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function linkTitle(url: string, text: string) {
  // "Jury Agenda" or "View the Agenda" alone says little, so short link
  // text gets the file name added.
  const file = decodeURIComponentSafe(
    new URL(url).pathname.split('/').pop() ?? '',
  )
  return text.length === 0
    ? file || url
    : text.length >= 25 || file.length === 0
      ? text
      : `${text} (${file})`
}

// The <a href> links a listing counts as documents, in page order, one per
// URL. The test is on "URL text", so a filter can use either part.
export function documentLinks(
  html: string,
  baseUrl: string,
  match: RegExp,
  allowedHosts: string[],
  order: 'asc' | 'desc' = 'asc',
): FoundDocument[] {
  let resolvedBase = baseUrl
  const baseTag = /<base\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html)
  if (baseTag) {
    try {
      const candidate = new URL(decodeEntities(baseTag[1]), baseUrl).href
      if (hostAllowed(candidate, allowedHosts)) resolvedBase = candidate
    } catch {
      // Ignore malformed <base> tags and fall back to the listing URL.
    }
  }
  const seen = new Set<string>()
  const found: FoundDocument[] = []
  for (const anchor of html.matchAll(
    /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    let url: string
    try {
      url = new URL(decodeEntities(anchor[1]), resolvedBase).href.split('#')[0]
    } catch {
      continue
    }
    const text = decodeEntities(anchor[2].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
    if (seen.has(url) || !hostAllowed(url, allowedHosts)) continue
    if (!match.test(`${url} ${text}`)) continue
    seen.add(url)
    const title = linkTitle(url, text)
    const publishedDate = extractPublishedDate(url, title)
    found.push({
      url,
      title,
      ...(publishedDate === undefined ? {} : { publishedDate }),
    })
  }
  return order === 'desc' ? found.reverse() : found
}

type ListingElement = DefaultTreeAdapterTypes.Element
type HtmlListing = Extract<Listing, { kind: 'html' }>

function attr(element: ListingElement, name: string) {
  return element.attrs.find((a) => a.name === name)?.value ?? ''
}

function children(element: ListingElement) {
  return element.childNodes.filter(
    (child): child is ListingElement => 'tagName' in child,
  )
}

function ancestor(element: ListingElement, tag: string, className?: string) {
  let node = element.parentNode
  while (node && 'tagName' in node) {
    if (
      node.tagName === tag &&
      (!className || attr(node, 'class').split(/\s+/).includes(className))
    )
      return node
    node = node.parentNode
  }
  return undefined
}

function labelText(element?: ListingElement) {
  if (!element) return ''
  const parts: string[] = []
  const stack: DefaultTreeAdapterTypes.Node[] = [element]
  while (stack.length) {
    const node = stack.pop()!
    if ('value' in node) parts.push(node.value)
    if (
      'childNodes' in node &&
      !['script', 'style', 'template'].includes(node.nodeName)
    ) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push(node.childNodes[i])
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

// Only use short years in a meeting field or a meeting document name.
// A WordPress upload directory or an unrelated query string isn't a date.
function meetingDate(text: string) {
  const full = extractPublishedDate(
    '',
    text.replace(/([a-z])-(\d{1,2})-(20\d{2})(?!\d)/i, '$1 $2 $3'),
  )
  if (full) return full
  const short = /(?<!\d)(\d{1,2})([./-])(\d{1,2})\2(\d{2})(?!\d)/.exec(text)
  return short
    ? validIsoDate(2000 + Number(short[4]), Number(short[1]), Number(short[3]))
    : undefined
}

function civicFile(url: URL) {
  const match =
    /^\/AgendaCenter\/ViewFile\/(Agenda|Minutes)\/_(\d{8})-(\d+)\/?$/i.exec(
      url.pathname,
    )
  if (!match) return undefined
  return {
    key: url.origin + '/_' + match[2] + '-' + match[3],
    kind: match[1].toLowerCase() as 'agenda' | 'minutes',
    number: match[3],
  }
}

function listingLinks(html: string, baseUrl: string, allowedHosts: string[]) {
  const links: {
    node: ListingElement
    url: URL
    text: string
    civic: ReturnType<typeof civicFile>
  }[] = []
  const stack: DefaultTreeAdapterTypes.Node[] = [parse(html)]
  let base = baseUrl
  while (stack.length) {
    const node = stack.pop()!
    if (!('childNodes' in node)) continue
    for (let i = node.childNodes.length - 1; i >= 0; i--)
      stack.push(node.childNodes[i])
    if (
      !('tagName' in node) ||
      (node.tagName !== 'a' && node.tagName !== 'base')
    )
      continue
    const href = attr(node, 'href')
    if (!href || href.startsWith('#')) continue
    let url: URL
    try {
      url = new URL(href, base)
    } catch {
      continue
    }
    if (
      url.username ||
      url.password ||
      url.port ||
      !hostAllowed(url.href, allowedHosts)
    )
      continue
    url.hash = ''
    if (node.tagName === 'base') base = url.href
    else links.push({ node, url, text: labelText(node), civic: civicFile(url) })
  }
  return links
}

// Archive discovery can read table cells and accessible labels. Live monitors
// keep their original anchor-text filters and per-run budgets.
function archiveDocumentLinks(
  html: string,
  baseUrl: string,
  source: SourceConfig,
  listing: HtmlListing,
  problem?: (message: string) => void,
): FoundDocument[] {
  const links = listingLinks(html, baseUrl, source.allowedHosts)
  const agendas = new Map<string, string>()
  for (const { civic, text, node } of links) {
    if (civic?.kind !== 'agenda' || agendas.has(civic.key)) continue
    agendas.set(civic.key, text || attr(node, 'aria-label'))
  }

  const found = new Map<string, FoundDocument>()
  for (const { node, url, text, civic } of links) {
    if (found.has(url.href)) continue
    const label = attr(node, 'aria-label')
    const file = decodeURIComponentSafe(url.pathname.split('/').pop() ?? '')
    const row = ancestor(node, 'tr')
    const cells = row
      ? children(row).filter((child) => child.tagName === 'td')
      : []
    const metadata: Partial<FoundDocument> = {}
    let title = linkTitle(url.href, text)
    let meetingDay: string | undefined
    if (civic) {
      // Minutes often contain only an icon. Borrow a label only from an
      // explicit link for the same host, meeting day AND meeting number.
      const agenda = agendas.get(civic.key) ?? ''
      const context = [text, label, agenda].join(' ').trim()
      if (
        source.slug === 'plaquemines-parish' &&
        /\b(?:port|cancelled|canceled)\b/i.test(context)
      )
        continue
      if (source.slug === 'bossier-city' && /\badministrative\b/i.test(context))
        continue
      // Sulphur's category-specific minutes listing handles its icons.
      // Keep the mixed-body index on its existing visible-text filter.
      const filterText =
        source.slug === 'calcasieu-sulphur'
          ? text
          : civic.kind === 'minutes'
            ? context
            : text || label
      if (!listing.match.test(url.href + ' ' + filterText)) continue
      const heading =
        cells[0] && children(cells[0]).find((e) => e.tagName === 'h3')
      const rowId = heading && attr(heading, 'id')
      if (
        rowId &&
        /^_\d{8}-\d+$/.test(rowId) &&
        !civic.key.endsWith('/' + rowId)
      ) {
        problem?.('CivicPlus meeting number disagrees with its row.')
        continue
      }
      meetingDay = extractPublishedDate(url.pathname, '')
      metadata.recordKind = civic.kind
      if (!url.search) metadata.officialId = 'civic:' + civic.number
      if (civic.kind === 'minutes') {
        title =
          label && !/^minutes$/i.test(label)
            ? label
            : agenda
              ? 'Minutes · ' + agenda
              : title
      } else {
        // The header sits in the agenda column. It never says when the
        // separately linked minutes first became available.
        const header = labelText(heading)
        const postedDay = meetingDate(header.split(/\bPosted\s+/i)[1] ?? '')
        const revisedDay = meetingDate(header.split(/\bAmended\s+/i)[1] ?? '')
        if (postedDay) metadata.postedDay = postedDay
        if (revisedDay) metadata.revisedDay = revisedDay
      }
    } else if (source.slug === 'calcasieu-police-jury') {
      // The archive lists recordings. The upcoming agenda and its packet
      // have a separate source and event ID.
      if (
        !listing.match.test(url.href + ' ' + text) ||
        url.origin !== new URL(baseUrl).origin ||
        url.pathname !== '/AgendaViewer.php' ||
        url.searchParams.get('view_id') !== '3'
      )
        continue
      const id = url.searchParams.get('clip_id')
      if (!id || !/^\d+$/.test(id)) continue
      const body = labelText(cells[0]).replace(/^(?:Event|Meeting),\s*/i, '')
      meetingDay = meetingDate(labelText(cells[1]))
      title = [body, 'Agenda', meetingDay].filter(Boolean).join(' · ')
      metadata.recordKind = 'agenda'
      metadata.officialId = 'granicus:clip_id:' + id
    } else {
      if (!listing.match.test(url.href + ' ' + text)) continue
      switch (source.slug) {
        case 'rapides-parish':
          // The meeting table is authoritative even when a filename has
          // the wrong day or omits the year. An upload month may differ.
          meetingDay =
            meetingDate(labelText(cells[0])) ??
            (/city council/i.test(text) ? meetingDate(text) : undefined) ??
            meetingDate(file)
          break
        case 'bossier-police-jury':
          meetingDay = meetingDate(text)
          break
        case 'orleans-swbno':
        case 'ouachita-police-jury':
          // These two listings filter to dated agenda or minutes files.
          meetingDay = meetingDate(file)
          break
        case 'ascension-gonzales':
        case 'vermilion-parish':
          if (
            /\b(?:agendas?|meeting|minutes|public hearing)\b/i.test(
              file.replace(/[-_]/g, ' '),
            )
          ) {
            meetingDay = meetingDate(file)
          }
          break
        case 'state-bond-commission':
          // Other PDF links in the page footer are ADA forms.
          if (!/\b(?:packet|agenda)\b/i.test(text)) continue
          meetingDay = meetingDate(labelText(cells[0]))
          title =
            [labelText(cells[1]), text, meetingDay]
              .filter(Boolean)
              .join(' · ') || title
          metadata.recordKind = 'agenda'
          break
        case 'cpra': {
          const event = ancestor(node, 'div', 'result-content')
          const date =
            event && children(event).find((e) => attr(e, 'class') === 'date')
          meetingDay = meetingDate(labelText(date)) ?? meetingDate(file)
          break
        }
        case 'led-bci': {
          const named = meetingDate(text)
          const filename = meetingDate(file)
          if (named && filename && named !== filename) {
            metadata.dateConflict = true
            problem?.('LED meeting label and filename disagree.')
          } else meetingDay = named ?? filename
          break
        }
        case 'jlcb':
          meetingDay = meetingDate(text)
          break
        case 'lpsc': {
          meetingDay = meetingDate(text) ?? meetingDate(file)
          metadata.recordKind = /\/docs\/minutes\//i.test(url.pathname)
            ? 'minutes'
            : 'agenda'
          const item = ancestor(node, 'li')
          if (
            item &&
            children(item).filter((e) => e.tagName === 'a').length === 1
          ) {
            const postedDay = meetingDate(
              labelText(item).split(/\bposted\s+/i)[1] ?? '',
            )
            if (postedDay) metadata.postedDay = postedDay
          }
          break
        }
      }
    }
    const publishedDate = metadata.dateConflict
      ? undefined
      : (meetingDay ?? extractPublishedDate(url.href, title))
    found.set(url.href, {
      url: url.href,
      title,
      ...metadata,
      ...(meetingDay && { meetingDay }),
      ...(publishedDate && { publishedDate }),
    })
  }
  // The PDF can still describe the meeting as scheduled after the portal
  // has cancelled it. Archive the separately linked revision page only
  // when this listing already accepted the exact same agenda and board.
  const accepted = new Map<string, FoundDocument>()
  for (const document of found.values()) {
    const civic = civicFile(new URL(document.url))
    if (civic?.kind === 'agenda') accepted.set(civic.key, document)
  }
  for (const { url, node } of links) {
    if (!accepted.size || found.has(url.href) || url.search) continue
    const version =
      /^\/AgendaCenter\/PreviousVersions\/(_\d{8}-(\d+))\/?$/i.exec(
        url.pathname,
      )
    if (!version) continue
    const agenda = accepted.get(url.origin + '/' + version[1])
    if (!agenda?.meetingDay) continue
    const row = ancestor(node, 'tr')
    const rowId =
      row &&
      children(row)
        .flatMap((td) => children(td))
        .find((el) => el.tagName === 'h3')
    if (rowId && attr(rowId, 'id') && attr(rowId, 'id') !== version[1]) {
      problem?.('CivicPlus revision number disagrees with its row.')
      continue
    }
    found.set(url.href, {
      title: 'Official version history · ' + agenda.title,
      url: url.href,
      recordKind: 'other',
      officialId: 'civic:history:' + version[2],
      meetingDay: agenda.meetingDay,
    })
  }
  const documents = [...found.values()]
  return listing.order === 'desc' ? documents.reverse() : documents
}

const MAX_LISTING_BYTES = 4 * 1024 * 1024
const MAX_LISTING_MS = 90_000

async function readListingResponse(response: Response, url: string) {
  if (!response.ok || response.status === 206) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`${url} returned HTTP ${response.status}.`)
  }
  const body = new TextDecoder().decode(
    await readBoundedBytes(response, url, MAX_LISTING_BYTES),
  )
  if (BLOCKED_PAGE.test(body.slice(0, 5_000))) {
    throw new Error(`${url} returned a bot check page.`)
  }
  return body
}

async function getText(
  url: string,
  allowedHosts: string[],
  deadline = Infinity,
): Promise<string> {
  const { response } = await fetchAllowed(
    url,
    { headers: { 'User-Agent': USER_AGENT } },
    allowedHosts,
    Math.max(1, Math.min(30_000, deadline - Date.now())),
  )
  return readListingResponse(response, url)
}

async function postJson(
  url: string,
  body: unknown,
  allowedHosts: string[],
  timeoutMs = 30_000,
): Promise<unknown> {
  const { response } = await fetchAllowed(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify(body),
    },
    allowedHosts,
    timeoutMs,
  )
  return JSON.parse(await readListingResponse(response, url)) as unknown
}

export async function listDocuments(
  source: SourceConfig,
  listing: Listing,
  now: Date,
  reportProblem?: (message: string) => void,
  archive = false,
): Promise<FoundDocument[]> {
  switch (listing.kind) {
    case 'html': {
      const url = listing.url.replaceAll('{year}', String(now.getUTCFullYear()))
      const html = await getText(url, source.allowedHosts)
      if (archive)
        return archiveDocumentLinks(html, url, source, listing, reportProblem)
      return documentLinks(
        html,
        url,
        listing.match,
        source.allowedHosts,
        listing.order,
      )
    }
    case 'lafayette_onbase':
      return await lafayetteOnBase(
        source,
        listing.match,
        now,
        reportProblem,
        archive,
      )
    case 'lla_json':
      return await llaReports(source)
    case 'legistar_json':
      return await legistarEvents(source, listing, now, archive, reportProblem)
    case 'civicclerk_json':
      return await civicClerkEvents(
        source,
        listing,
        now,
        archive,
        reportProblem,
      )
    case 'diligent_json':
      return await diligentMeetings(
        source,
        listing,
        now,
        archive,
        reportProblem,
      )
  }
}

const ONBASE_API = 'https://apps.lafayettela.gov/obcouncil/api'
// Custom query 101 is "City-Parish Council Meeting Documents". Keyword 102
// is its meeting date. Both come from the portal's own config calls.
const ONBASE_MEETING_QUERY = 101
const ONBASE_MEETING_DATE_KEYWORD = '102'
// Retry a quick server error once. A timeout already used the request budget.
const ONBASE_TIMEOUT_MS = 15_000

type OnBaseList = {
  Data?: Array<Record<string, unknown> | null>
  Truncated?: boolean
}

function errorCauseText(error: unknown): string {
  if (!(error instanceof Error)) return ''
  const cause = (error as { cause?: unknown }).cause
  if (!cause || typeof cause !== 'object') return ''
  const code =
    'code' in cause && typeof cause.code === 'string' ? cause.code : ''
  const message =
    'message' in cause && typeof cause.message === 'string' ? cause.message : ''
  return `${code} ${message}`.trim()
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const detail = `${error.name} ${error.message} ${errorCauseText(error)}`
  return /TimeoutError|AbortError|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|timed?\s*out|aborted due to timeout/i.test(
    detail,
  )
}

function isRetryableOnBaseError(error: unknown, elapsedMs: number): boolean {
  if (isTimeoutError(error)) return false
  if (elapsedMs >= ONBASE_TIMEOUT_MS / 2) return false
  if (!(error instanceof Error)) return false
  return /returned HTTP 5\d\d|fetch failed|ECONNRESET|socket/i.test(
    `${error.message} ${errorCauseText(error)}`,
  )
}

async function postOnBaseJson(
  endpoint: string,
  body: unknown,
  allowedHosts: string[],
  deadline = Infinity,
): Promise<OnBaseList> {
  const url = `${ONBASE_API}${endpoint}`
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const startedAt = Date.now()
    if (startedAt >= deadline)
      throw new Error('OnBase listing time limit reached.')
    try {
      return (await postJson(
        url,
        body,
        allowedHosts,
        Math.min(ONBASE_TIMEOUT_MS, deadline - startedAt),
      )) as OnBaseList
    } catch (error) {
      lastError = error
      const elapsedMs = Date.now() - startedAt
      if (attempt === 0 && isRetryableOnBaseError(error, elapsedMs)) {
        continue
      }
      break
    }
  }
  if (isTimeoutError(lastError)) {
    throw new Error(
      `Lafayette OnBase (apps.lafayettela.gov/obcouncil) timed out (15s request limit).`,
    )
  }
  const detail =
    lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(
    `Lafayette OnBase (apps.lafayettela.gov/obcouncil) unavailable: ${detail}`,
  )
}

function onBaseDates(
  keywords: OnBaseList,
  now: Date,
  archive: boolean,
  problem?: (message: string) => void,
): [meetingDay: string, date: string][] {
  if (!archive) {
    const dates = (keywords.Data?.[0]?.Dataset as string[] | undefined) ?? []
    return dates
      .map((date) => ({ date, time: Date.parse(date) }))
      .filter(({ time }) => Number.isFinite(time) && time <= now.getTime())
      .slice(0, 2)
      .map(({ date, time }) => [
        new Date(time).toISOString().slice(0, 10),
        date,
      ])
  }
  const fields = keywords.Data
  if (!Array.isArray(fields)) throw new Error('Missing OnBase keywords.')
  const field =
    fields.find((item) => String(item?.ID) === ONBASE_MEETING_DATE_KEYWORD) ??
    (fields.length === 1 && fields[0]?.ID === undefined ? fields[0] : undefined)
  const dates = field?.Dataset
  if (!Array.isArray(dates)) throw new Error('Missing OnBase meeting dates.')
  if (keywords.Truncated) problem?.('OnBase meeting dates were truncated.')

  // Parse the calendar field as written. Date.parse on a slash date varies
  // with the server timezone and normalizes impossible days like Feb. 30.
  const asOf = Date.parse(now.toISOString().slice(0, 10))
  const candidates = new Map<string, string>()
  for (const raw of dates as unknown[]) {
    const date = typeof raw === 'string' ? raw : ''
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    const day = parts
      ? [parts[3], parts[1].padStart(2, '0'), parts[2].padStart(2, '0')].join(
          '-',
        )
      : date
    if (!isCalendarDay(day)) {
      problem?.('Invalid OnBase meeting date.')
      continue
    }
    const offset = (Date.parse(day) - asOf) / 86_400_000
    if (offset < -66 || offset > 60) continue
    if (!candidates.has(day)) candidates.set(day, date)
  }
  // Protect the next meeting from distant placeholders at the cap.
  const ordered = [...candidates].sort(
    ([a], [b]) =>
      Math.abs(Date.parse(a) - asOf) - Math.abs(Date.parse(b) - asOf),
  )
  if (ordered.length > 24) problem?.('OnBase meeting limit reached.')
  return ordered.slice(0, 24)
}

// Whole agendas and minutes share the OnBase query with individual files.
// Only a printed council code at the start of the meeting caption distinguishes
// the two councils. Special meetings keep their own title and document ID.
export function onBaseMeeting(title: string) {
  const match =
    /^(?:Agenda Item No\.?\s+[A-Z]?\d+\s*-\s*)?(CC|PC)\s+(?:(?:Special|Regular)\s+)?(Agendas?|Minutes) for Council Meeting of (\d{1,2})\/(\d{1,2})\/(\d{4})$/i.exec(
      title.trim().replace(/\s+/g, ' '),
    )
  if (!match) return
  const body =
    match[1].toUpperCase() === 'CC'
      ? 'lafayette-city'
      : 'lafayette-parish-council'
  const day = validIsoDate(Number(match[5]), Number(match[3]), Number(match[4]))
  const kind = /^Minutes$/i.test(match[2])
    ? ('minutes' as const)
    : ('agenda' as const)
  return { body, day, kind }
}

async function lafayetteOnBase(
  source: SourceConfig,
  match: RegExp,
  now: Date,
  reportProblem?: (message: string) => void,
  archive = false,
): Promise<FoundDocument[]> {
  const deadline = Date.now() + MAX_LISTING_MS
  const keywords = await postOnBaseJson(
    '/Keywords',
    { QueryID: ONBASE_MEETING_QUERY },
    source.allowedHosts,
  )
  const recent = onBaseDates(keywords, now, archive, reportProblem)
  const found: FoundDocument[] = []
  const dateErrors: string[] = []
  for (const [meetingDay, date] of recent) {
    if (archive && Date.now() >= deadline) {
      dateErrors.push('OnBase listing time limit reached.')
      break
    }
    let list: OnBaseList
    try {
      list = await postOnBaseJson(
        '/CustomQuery/KeywordSearch',
        {
          QueryID: ONBASE_MEETING_QUERY,
          Keywords: [{ ID: ONBASE_MEETING_DATE_KEYWORD, Value: date }],
          QueryLimit: 100,
        },
        source.allowedHosts,
        archive ? deadline : undefined,
      )
      if (!Array.isArray(list.Data)) throw new Error('Missing OnBase results.')
    } catch (error) {
      dateErrors.push(
        `${date}: ${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }
    if (archive && (list.Truncated || list.Data.length >= 100)) {
      reportProblem?.(date + ' reached the OnBase result limit.')
    }
    for (const row of list.Data.slice(0, 100)) {
      const title = decodeEntities(String(row?.Name ?? ''))
      const id = String(row?.ID ?? '')
      if (!/^\d+$/.test(id) || !title) {
        if (archive) reportProblem?.(date + ' has an invalid OnBase document.')
        continue
      }
      const meeting = archive ? onBaseMeeting(title) : undefined
      if (!meeting && !match.test(title)) continue
      if (meeting && meeting.day !== meetingDay) {
        reportProblem?.('Council caption and OnBase meeting date disagree.')
        continue
      }
      found.push({
        ...(meeting && { recordKind: meeting.kind }),
        url: `${ONBASE_API}/Document/${id}/`,
        title,
        publishedDate: meetingDay,
        ...(archive && { meetingDay, officialId: 'onbase:' + id }),
      })
    }
  }
  if (dateErrors.length > 0) {
    const message = dateErrors.join(' | ')
    if (!found.length) throw new Error(message)
    reportProblem?.(message)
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

// A CivicClerk request for 30 events can return 15 plus a skip token.
// Follow that cursor on the original endpoint, then start another bounded
// window when the requested $top was filled. Legistar uses $skip directly.
async function eventPages<T extends { id?: number; EventId?: number }>(
  url: string,
  allowedHosts: string[],
  provider: 'CivicClerk' | 'Legistar',
  pageSize: number,
  archive: boolean,
  problem?: (message: string) => void,
): Promise<T[]> {
  const first = new URL(url)
  const visited = new Set<string>()
  const ids = new Set<number>()
  const rows: T[] = []
  const deadline = Date.now() + MAX_LISTING_MS
  let next = url
  let offset = 0
  for (let page = 0; page < 16; page++) {
    if (visited.has(next) || Date.now() >= deadline) {
      problem?.(provider + ' pagination stalled.')
      return rows
    }
    visited.add(next)
    try {
      const raw: unknown = JSON.parse(
        await getText(next, allowedHosts, deadline),
      )
      const payload = raw as {
        value?: unknown
        '@odata.nextLink'?: unknown
      } | null
      const items = provider === 'Legistar' ? raw : payload?.value
      if (!Array.isArray(items))
        throw new Error('Missing ' + provider + ' events.')
      if (!archive) return items as T[]
      if (items.length > pageSize)
        throw new Error('Unexpected ' + provider + ' page size.')
      offset += items.length
      const before = ids.size
      let allIdentified = items.length > 0
      for (const value of items as unknown[]) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          problem?.(provider + ' returned an invalid event.')
          continue
        }
        const event = value as T
        const id = event.id ?? event.EventId
        if (id === undefined) allIdentified = false
        else ids.add(id)
        rows.push(event)
      }
      if (allIdentified && ids.size === before) {
        problem?.(provider + ' repeated an event page.')
        return rows
      }
      const cursor = payload?.['@odata.nextLink']
      if (cursor != null) {
        if (typeof cursor !== 'string' || !cursor || cursor.length > 4096) {
          throw new Error('Invalid pagination link.')
        }
        const target = new URL(cursor, next)
        if (
          target.origin !== first.origin ||
          target.pathname !== first.pathname ||
          target.username ||
          target.password ||
          target.hash
        ) {
          throw new Error('Unexpected pagination endpoint.')
        }
        next = target.href
      } else if (items.length && offset % pageSize === 0) {
        next = url + '&$skip=' + offset
      } else return rows
    } catch (error) {
      if (!rows.length) throw error
      problem?.(provider + ' could not finish paging.')
      return rows
    }
  }
  problem?.(provider + ' result limit reached.')
  return rows
}

type LegistarEvent = {
  EventId?: number
  EventBodyName?: string
  EventDate?: string
  EventAgendaLastPublishedUTC?: string | null
  EventMinutesLastPublishedUTC?: string | null
  EventAgendaFile?: string | null
  EventMinutesFile?: string | null
}

// Legistar's meeting date is a local calendar day. Its last-published fields
// are UTC instants, often without a trailing Z. They can only date a revision.
function legistarPublicationDay(value: string | null | undefined) {
  const day = isoDay(value)
  if (!value || !isCalendarDay(day)) return undefined
  if (!value.includes('T')) return day
  const time = Date.parse(
    /[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z',
  )
  return Number.isFinite(time) ? chicagoDay(time) : undefined
}

export function parseLegistarEvents(
  events: ReadonlyArray<LegistarEvent>,
  allowedHosts: string[],
  options: {
    bodyFilter?: RegExp
    includeMinutes?: boolean
    archive?: boolean
    problem?: (message: string) => void
  } = {},
): FoundDocument[] {
  const found: FoundDocument[] = []
  const seen = new Set<string>()
  for (const event of events) {
    const body = String(event.EventBodyName ?? '').trim()
    if (!body || (options.bodyFilter && !options.bodyFilter.test(body)))
      continue
    const meetingDay = isoDay(event.EventDate)
    for (const kind of ['Agenda', 'Minutes'] as const) {
      if (kind === 'Minutes' && !options.includeMinutes) continue
      const url = String(event[`Event${kind}File`] ?? '').trim()
      if (!url || seen.has(url)) continue
      if (!hostAllowed(url, allowedHosts)) {
        if (options.archive) options.problem?.('Unexpected Legistar file host.')
        continue
      }
      seen.add(url)
      const timestamp = event[`Event${kind}LastPublishedUTC`]
      const revisedDay = options.archive
        ? legistarPublicationDay(timestamp)
        : isoDay(timestamp)
      const publishedDate = revisedDay ?? meetingDay
      found.push({
        url,
        title: meetingDay
          ? `${body} ${kind} (${meetingDay})`
          : `${body} ${kind}`,
        ...(options.archive && {
          ...(meetingDay && { meetingDay }),
          ...(event.EventId && { officialId: 'legistar:' + event.EventId }),
          recordKind: kind === 'Agenda' ? 'agenda' : 'minutes',
          ...(revisedDay && { revisedDay }),
        }),
        ...(publishedDate && { publishedDate }),
      })
    }
  }
  return found
}

async function legistarEvents(
  source: SourceConfig,
  listing: Extract<Listing, { kind: 'legistar_json' }>,
  now: Date,
  archive: boolean,
  problem?: (message: string) => void,
): Promise<FoundDocument[]> {
  const lookbackDays = Math.max(archive ? 66 : 0, listing.lookbackDays ?? 60)
  const cutoff = new Date(now.getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const filter = encodeURIComponent(`EventDate ge datetime'${cutoff}'`)
  const url = `https://webapi.legistar.com/v1/${encodeURIComponent(listing.client)}/events?$filter=${filter}&$orderby=EventDate%20desc&$top=40`
  const rows = await eventPages<LegistarEvent>(
    url,
    source.allowedHosts,
    'Legistar',
    40,
    archive,
    problem,
  )
  return parseLegistarEvents(rows, source.allowedHosts, {
    archive,
    problem,
    bodyFilter: listing.bodyFilter,
    includeMinutes: listing.includeMinutes,
  })
}

type CivicClerkFile = {
  fileId?: number
  type?: string
  name?: string
  publishOn?: string | null
}

type CivicClerkEvent = {
  id?: number
  eventName?: string
  startDateTime?: string | null
  publishedFiles?: Array<CivicClerkFile | null> | null
}

// Parses a CivicClerk OData Events feed. Uses fileId in the download URL so
// amended agendas published with a new fileId are automatically ingested.
export function parseCivicClerkEvents(
  events: ReadonlyArray<CivicClerkEvent>,
  tenant: string,
  allowedHosts: string[],
  options: {
    eventFilter?: RegExp
    fileTypeFilter?: RegExp
    archive?: boolean
    problem?: (message: string) => void
  } = {},
): FoundDocument[] {
  const found: FoundDocument[] = []
  const seen = new Set<string>()
  const baseHost = `https://${encodeURIComponent(tenant)}.api.civicclerk.com`
  for (const event of events) {
    const eventName = String(event.eventName ?? '').trim()
    if (
      !eventName ||
      (options.eventFilter && !options.eventFilter.test(eventName))
    )
      continue
    if (event.publishedFiles != null && !Array.isArray(event.publishedFiles)) {
      if (options.archive) options.problem?.('Malformed CivicClerk file list.')
      continue
    }
    const meetingDay = isoDay(event.startDateTime)
    for (const file of event.publishedFiles ?? []) {
      if (
        !file ||
        !Number.isSafeInteger(file.fileId) ||
        (file.fileId ?? 0) <= 0
      ) {
        if (options.archive) options.problem?.('Invalid CivicClerk file ID.')
        continue
      }
      const fileId = file.fileId
      const fileType = String(file.type ?? '').trim()
      if (options.fileTypeFilter && !options.fileTypeFilter.test(fileType)) {
        continue
      }
      const url = `${baseHost}/v1/Meetings/GetMeetingFileStream(fileId=${fileId},plainText=false)`
      if (!hostAllowed(url, allowedHosts) || seen.has(url)) continue
      seen.add(url)
      const label =
        String(file.name ?? '').trim() || `${eventName} ${fileType}`.trim()
      // A migrated file may be identified only by MEET-Agenda-<hash>.
      // Retain the identifier below but show the meeting's own body label.
      const display =
        options.archive && /^MEET-(?:Agenda|Minutes)-[a-f\d]{32}$/i.test(label)
          ? `${eventName} ${fileType}`
          : label
      const title =
        meetingDay && !display.includes(meetingDay.slice(0, 4))
          ? `${display} (${meetingDay})`
          : display
      const postedDay = isoDay(file.publishOn)
      const publishedDate = postedDay ?? meetingDay
      found.push({
        url,
        title,
        ...(options.archive && {
          ...(meetingDay && { meetingDay }),
          ...(postedDay && { postedDay }),
          ...(event.id && {
            officialId:
              'civicclerk:' +
              event.id +
              ':' +
              fileType.toLowerCase() +
              ':' +
              label.toLowerCase(),
          }),
          ...(/^(agenda|minutes)$/i.test(fileType) && {
            recordKind: fileType.toLowerCase() as 'agenda' | 'minutes',
          }),
        }),
        ...(publishedDate ? { publishedDate } : {}),
      })
    }
  }
  return found
}

async function civicClerkEvents(
  source: SourceConfig,
  listing: Extract<Listing, { kind: 'civicclerk_json' }>,
  now: Date,
  archive: boolean,
  problem?: (message: string) => void,
): Promise<FoundDocument[]> {
  // Exclude far-future empty calendar placeholders (e.g. next year's meeting
  // schedule) so recent published agendas always stay inside $top=30.
  const upperBound =
    new Date(now.getTime() + (archive ? 90 : 14) * 86_400_000)
      .toISOString()
      .slice(0, 19) + 'Z'
  const lowerBound =
    new Date(now.getTime() - 66 * 86_400_000).toISOString().slice(0, 10) +
    'T00:00:00Z'
  const filter = encodeURIComponent(
    `startDateTime le ${upperBound}` +
      (archive ? ` and startDateTime ge ${lowerBound}` : ''),
  )
  const url = `https://${encodeURIComponent(listing.tenant)}.api.civicclerk.com/v1/Events?$filter=${filter}&$top=30&$orderby=startDateTime%20desc`
  const rows = await eventPages<CivicClerkEvent>(
    url,
    source.allowedHosts,
    'CivicClerk',
    30,
    archive,
    problem,
  )
  return parseCivicClerkEvents(rows, listing.tenant, source.allowedHosts, {
    archive,
    problem,
    eventFilter: listing.eventFilter,
    fileTypeFilter: listing.fileTypeFilter,
  })
}

type DiligentMeeting = {
  Id?: number
  Name?: string
  CleanName?: string
  MeetingTypeName?: string
  MeetingDate?: string | null
  Published?: boolean
}

type DiligentDocument = {
  Id?: number
  MeetingId?: number
  Name?: string
}

const DEFAULT_DILIGENT_DOCUMENT_FILTER = /-\s*Pdf$/i
const MAX_DILIGENT_MEETINGS_PER_LISTING = 8

// Parses Diligent Community (formerly BoardDocs) meeting documents into direct
// born-digital PDF URLs. Keeps the highest document Id when a meeting publishes
// multiple PDFs with the same name so amended versions win without duplicates.
export function parseDiligentMeetingDocuments(
  meeting: DiligentMeeting,
  documents: ReadonlyArray<DiligentDocument>,
  tenant: string,
  allowedHosts: string[],
  options: { documentFilter?: RegExp; archive?: boolean } = {},
): FoundDocument[] {
  const baseHost = `https://${encodeURIComponent(tenant)}.community.diligentoneplatform.com`
  const filter = options.documentFilter ?? DEFAULT_DILIGENT_DOCUMENT_FILTER
  const publishedDate = isoDay(meeting.MeetingDate)
  const byName = new Map<string, { id: number; name: string }>()
  for (const doc of documents) {
    const id = doc.Id
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue
    const name = String(doc.Name ?? '').trim()
    if (!name || !filter.test(name)) continue
    const key = name.toLowerCase()
    const existing = byName.get(key)
    if (!existing || id > existing.id) {
      byName.set(key, { id, name })
    }
  }
  const found: FoundDocument[] = []
  for (const entry of byName.values()) {
    const url = `${baseHost}/document/${entry.id}`
    if (!hostAllowed(url, allowedHosts)) continue
    const cleanTitle =
      entry.name.replace(/\s*-\s*Pdf$/i, '').trim() || entry.name
    found.push({
      url,
      title: cleanTitle,
      ...(options.archive && {
        ...(publishedDate && { meetingDay: publishedDate }),
        ...(meeting.Id && {
          officialId: 'diligent:' + meeting.Id + ':' + entry.name.toLowerCase(),
        }),
      }),
      ...(publishedDate ? { publishedDate } : {}),
    })
  }
  return found
}

async function diligentMeetings(
  source: SourceConfig,
  listing: Extract<Listing, { kind: 'diligent_json' }>,
  now: Date,
  archive: boolean,
  problem?: (message: string) => void,
): Promise<FoundDocument[]> {
  const lookbackDays = Math.max(archive ? 66 : 0, listing.lookbackDays ?? 60)
  const from = new Date(now.getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const to = new Date(now.getTime() + (archive ? 60 : 14) * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const baseHost = `https://${encodeURIComponent(listing.tenant)}.community.diligentoneplatform.com`
  const listUrl = `${baseHost}/Services/MeetingsService.svc/meetings?from=${from}&to=${to}`
  const deadline = Date.now() + MAX_LISTING_MS
  const raw = JSON.parse(
    await getText(listUrl, source.allowedHosts),
  ) as Array<DiligentMeeting | null>
  const matching = (Array.isArray(raw) ? raw : [])
    .filter((meeting): meeting is DiligentMeeting => {
      if (meeting?.Published === false) return false
      if (
        !meeting ||
        typeof meeting.Id !== 'number' ||
        !Number.isSafeInteger(meeting.Id) ||
        meeting.Id <= 0
      ) {
        if (archive) problem?.('Invalid Diligent meeting ID.')
        return false
      }
      if (!listing.meetingFilter) return true
      const text = `${meeting.MeetingTypeName ?? ''} ${meeting.Name ?? meeting.CleanName ?? ''}`
      return listing.meetingFilter.test(text)
    })
    .sort((a, b) =>
      String(b.MeetingDate ?? '').localeCompare(String(a.MeetingDate ?? '')),
    )
  const limit = archive ? 48 : MAX_DILIGENT_MEETINGS_PER_LISTING
  if (archive && matching.length > limit)
    problem?.('Diligent meeting limit reached.')

  const found: FoundDocument[] = []
  const seen = new Set<string>()
  for (const meeting of matching.slice(0, limit)) {
    if (archive && Date.now() >= deadline) {
      problem?.('Diligent listing time limit reached.')
      break
    }
    const docsUrl = `${baseHost}/Services/MeetingsService.svc/meetings/${meeting.Id}/documents`
    let docs: DiligentDocument[]
    try {
      const parsed = JSON.parse(
        await getText(
          docsUrl,
          source.allowedHosts,
          archive ? deadline : undefined,
        ),
      ) as unknown
      if (!Array.isArray(parsed))
        throw new Error('Missing Diligent document list.')
      docs = (parsed as unknown[]).filter((doc): doc is DiligentDocument => {
        if (
          !doc ||
          typeof doc !== 'object' ||
          (archive && 'MeetingId' in doc && doc.MeetingId !== meeting.Id)
        ) {
          if (archive)
            problem?.('Incorrect Diligent document for meeting ' + meeting.Id)
          return false
        }
        return true
      })
    } catch {
      if (archive)
        problem?.('Missing Diligent documents for meeting ' + meeting.Id)
      continue
    }
    for (const item of parseDiligentMeetingDocuments(
      meeting,
      docs,
      listing.tenant,
      source.allowedHosts,
      { archive, documentFilter: listing.documentFilter },
    )) {
      if (seen.has(item.url)) continue
      seen.add(item.url)
      found.push(item)
    }
  }
  return found
}

function isoDay(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim())
  return isCalendarDay(match?.[1]) ? match[1] : undefined
}

export class FirecrawlError extends Error {
  readonly statusCode: number | null
  // True when Firecrawl refused the request before billing credits (e.g. bad
  // API key or invalid payload), so a reservation can be released to 0.
  readonly noBilling: boolean

  constructor(message: string, statusCode: number | null, noBilling = false) {
    super(message)
    this.name = 'FirecrawlError'
    this.statusCode = statusCode
    this.noBilling = noBilling
  }
}

// Fallback reader through Firecrawl Cloud v2. Used only when direct PDF
// extraction detects a scanned/mixed packet, a non-PDF HTML page, an
// oversized PDF, or a bot block. When `pdfMode === 'ocr'`, forces Firecrawl's
// OCR mode because direct extraction already found a missing or garbled text
// layer.
export async function fetchDocument(
  source: SourceConfig,
  url: string,
  apiKey: string,
  options: { pdfMode?: 'auto' | 'ocr' } = {},
): Promise<FetchedDocument> {
  requireAllowed(url, source.allowedHosts)
  const pdfParser =
    options.pdfMode === 'ocr'
      ? { type: 'pdf', maxPages: MAX_PDF_PAGES, mode: 'ocr' }
      : { type: 'pdf', maxPages: MAX_PDF_PAGES }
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
      parsers: [pdfParser],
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
    const noBilling =
      response.status === 400 ||
      response.status === 401 ||
      response.status === 402 ||
      response.status === 403
    throw new FirecrawlError(
      `Firecrawl could not read ${url}: HTTP ${response.status} ${String(body?.error ?? '').slice(0, 200)}`,
      response.status,
      noBilling,
    )
  }
  const metadata = body.data.metadata ?? {}
  const statusCode = Number(metadata.statusCode ?? 200)
  const finalUrl = String(metadata.url ?? url)
  requireAllowed(finalUrl, source.allowedHosts)
  if (statusCode >= 400) {
    throw new FirecrawlError(
      `${url} returned HTTP ${statusCode} through Firecrawl.`,
      statusCode,
      false,
    )
  }
  const markdown = (body.data.markdown ?? '').trim()
  if (markdown.length < 200) {
    throw new FirecrawlError(
      `${url} came back with almost no text.`,
      200,
      false,
    )
  }
  if (BLOCKED_PAGE.test(markdown.slice(0, 2_000))) {
    throw new FirecrawlError(
      `${url} returned a bot check page through Firecrawl.`,
      200,
      false,
    )
  }
  const clean = neutralizeMarkers(plainText(markdown))
  const pagesCut =
    Number(metadata.totalPages ?? 0) > Number(metadata.numPages ?? 0)
  const reportedCredits = Number(metadata.creditsUsed ?? NaN)
  const numPages = Number(metadata.numPages ?? 0)
  const creditsUsed =
    Number.isFinite(reportedCredits) && reportedCredits > 0
      ? Math.ceil(reportedCredits)
      : Math.max(
          1,
          Number.isFinite(numPages) && numPages > 0 ? Math.ceil(numPages) : 1,
        )
  return {
    text: clean.slice(0, MAX_TEXT_CHARS),
    truncated: pagesCut || clean.length > MAX_TEXT_CHARS,
    creditsUsed,
  }
}
