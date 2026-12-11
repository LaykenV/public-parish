import { neutralizeMarkers } from '../receipts/locators'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  hostAllowed,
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
  if (year < 2015 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) {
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
    if (month) return validIsoDate(Number(named[3]), Number(month), Number(named[2]))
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
    // "Jury Agenda" or "View the Agenda" alone says little, so short link
    // text gets the file name added.
    const file = decodeURIComponentSafe(
      new URL(url).pathname.split('/').pop() ?? '',
    )
    const title =
      text.length === 0
        ? file || url
        : text.length >= 25 || file.length === 0
          ? text
          : `${text} (${file})`
    const publishedDate = extractPublishedDate(url, title)
    found.push({
      url,
      title,
      ...(publishedDate === undefined ? {} : { publishedDate }),
    })
  }
  return order === 'desc' ? found.reverse() : found
}

async function getText(url: string, allowedHosts: string[]): Promise<string> {
  const { response } = await fetchAllowed(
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
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`)
  return await response.json()
}

export async function listDocuments(
  source: SourceConfig,
  listing: Listing,
  now: Date,
  reportProblem?: (message: string) => void,
): Promise<FoundDocument[]> {
  switch (listing.kind) {
    case 'html': {
      const url = listing.url.replaceAll('{year}', String(now.getUTCFullYear()))
      const html = await getText(url, source.allowedHosts)
      return documentLinks(
        html,
        url,
        listing.match,
        source.allowedHosts,
        listing.order,
      )
    }
    case 'lafayette_onbase':
      return await lafayetteOnBase(source, listing.match, now, reportProblem)
    case 'lla_json':
      return await llaReports(source)
    case 'legistar_json':
      return await legistarEvents(source, listing, now)
    case 'civicclerk_json':
      return await civicClerkEvents(source, listing, now)
    case 'diligent_json':
      return await diligentMeetings(source, listing, now)
  }
}

const ONBASE_API = 'https://apps.lafayettela.gov/obcouncil/api'
// Custom query 101 is "City-Parish Council Meeting Documents". Keyword 102
// is its meeting date. Both come from the portal's own config calls.
const ONBASE_MEETING_QUERY = 101
const ONBASE_MEETING_DATE_KEYWORD = '102'
// Retry a quick server error once. A timeout already used the request budget.
const ONBASE_TIMEOUT_MS = 15_000

type OnBaseList = { Data?: Array<Record<string, unknown>> }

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
): Promise<OnBaseList> {
  const url = `${ONBASE_API}${endpoint}`
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const startedAt = Date.now()
    try {
      return (await postJson(
        url,
        body,
        allowedHosts,
        ONBASE_TIMEOUT_MS,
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

async function lafayetteOnBase(
  source: SourceConfig,
  match: RegExp,
  now: Date,
  reportProblem?: (message: string) => void,
): Promise<FoundDocument[]> {
  const keywords = await postOnBaseJson(
    '/Keywords',
    { QueryID: ONBASE_MEETING_QUERY },
    source.allowedHosts,
  )
  const dates = (keywords.Data?.[0]?.Dataset as string[] | undefined) ?? []
  // The list runs newest first and includes meetings not held yet.
  const recent = dates
    .map((date) => ({ date, time: Date.parse(date) }))
    .filter(({ time }) => Number.isFinite(time) && time <= now.getTime())
    .slice(0, 2)
  const found: FoundDocument[] = []
  const dateErrors: string[] = []
  for (const { date, time } of recent) {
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
      )
    } catch (error) {
      dateErrors.push(
        `${date}: ${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }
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
    | Array<Record<string, unknown>>
    | undefined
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

type LegistarEvent = {
  EventId?: number
  EventBodyName?: string
  EventDate?: string
  EventAgendaLastPublishedUTC?: string | null
  EventMinutesLastPublishedUTC?: string | null
  EventAgendaFile?: string | null
  EventMinutesFile?: string | null
}

// Parses a Legistar Events JSON feed. Filters by date window before capping
// so older committee noise never crowds out recent agendas and minutes.
export function parseLegistarEvents(
  events: ReadonlyArray<LegistarEvent>,
  allowedHosts: string[],
  options: { bodyFilter?: RegExp; includeMinutes?: boolean } = {},
): FoundDocument[] {
  const found: FoundDocument[] = []
  const seen = new Set<string>()
  for (const event of events) {
    const body = String(event.EventBodyName ?? '').trim()
    if (!body) continue
    if (options.bodyFilter && !options.bodyFilter.test(body)) continue
    const meetingDay = isoDay(event.EventDate)
    const agendaUrl = event.EventAgendaFile?.trim() ?? ''
    if (agendaUrl && hostAllowed(agendaUrl, allowedHosts) && !seen.has(agendaUrl)) {
      seen.add(agendaUrl)
      const publishedDate =
        isoDay(event.EventAgendaLastPublishedUTC) ?? meetingDay
      found.push({
        url: agendaUrl,
        title: meetingDay
          ? `${body} Agenda (${meetingDay})`
          : `${body} Agenda`,
        ...(publishedDate ? { publishedDate } : {}),
      })
    }
    if (options.includeMinutes) {
      const minutesUrl = event.EventMinutesFile?.trim() ?? ''
      if (
        minutesUrl &&
        hostAllowed(minutesUrl, allowedHosts) &&
        !seen.has(minutesUrl)
      ) {
        seen.add(minutesUrl)
        const publishedDate =
          isoDay(event.EventMinutesLastPublishedUTC) ?? meetingDay
        found.push({
          url: minutesUrl,
          title: meetingDay
            ? `${body} Minutes (${meetingDay})`
            : `${body} Minutes`,
          ...(publishedDate ? { publishedDate } : {}),
        })
      }
    }
  }
  return found
}

async function legistarEvents(
  source: SourceConfig,
  listing: Extract<Listing, { kind: 'legistar_json' }>,
  now: Date,
): Promise<FoundDocument[]> {
  const lookbackDays = listing.lookbackDays ?? 60
  const cutoff = new Date(now.getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const filter = encodeURIComponent(`EventDate ge datetime'${cutoff}'`)
  const url = `https://webapi.legistar.com/v1/${encodeURIComponent(listing.client)}/events?$filter=${filter}&$orderby=EventDate%20desc&$top=40`
  const rows = JSON.parse(await getText(url, source.allowedHosts)) as
    | LegistarEvent[]
    | undefined
  return parseLegistarEvents(rows ?? [], source.allowedHosts, {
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
  publishedFiles?: CivicClerkFile[] | null
}

// Parses a CivicClerk OData Events feed. Uses fileId in the download URL so
// amended agendas published with a new fileId are automatically ingested.
export function parseCivicClerkEvents(
  events: ReadonlyArray<CivicClerkEvent>,
  tenant: string,
  allowedHosts: string[],
  options: { eventFilter?: RegExp; fileTypeFilter?: RegExp } = {},
): FoundDocument[] {
  const found: FoundDocument[] = []
  const seen = new Set<string>()
  const baseHost = `https://${encodeURIComponent(tenant)}.api.civicclerk.com`
  for (const event of events) {
    const eventName = String(event.eventName ?? '').trim()
    if (!eventName) continue
    if (options.eventFilter && !options.eventFilter.test(eventName)) continue
    const meetingDay = isoDay(event.startDateTime)
    for (const file of event.publishedFiles ?? []) {
      const fileId = file.fileId
      if (typeof fileId !== 'number' || !Number.isInteger(fileId) || fileId <= 0) {
        continue
      }
      const fileType = String(file.type ?? '').trim()
      if (options.fileTypeFilter && !options.fileTypeFilter.test(fileType)) {
        continue
      }
      const url = `${baseHost}/v1/Meetings/GetMeetingFileStream(fileId=${fileId},plainText=false)`
      if (!hostAllowed(url, allowedHosts) || seen.has(url)) continue
      seen.add(url)
      const label = String(file.name ?? '').trim() || `${eventName} ${fileType}`.trim()
      const title =
        meetingDay && !label.includes(meetingDay.slice(0, 4))
          ? `${label} (${meetingDay})`
          : label
      const publishedDate = isoDay(file.publishOn) ?? meetingDay
      found.push({
        url,
        title,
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
): Promise<FoundDocument[]> {
  // Exclude far-future empty calendar placeholders (e.g. next year's meeting
  // schedule) so recent published agendas always stay inside $top=30.
  const upperBound = new Date(now.getTime() + 14 * 86_400_000)
    .toISOString()
    .slice(0, 19) + 'Z'
  const filter = encodeURIComponent(`startDateTime le ${upperBound}`)
  const url = `https://${encodeURIComponent(listing.tenant)}.api.civicclerk.com/v1/Events?$filter=${filter}&$top=30&$orderby=startDateTime%20desc`
  const payload = JSON.parse(await getText(url, source.allowedHosts)) as {
    value?: CivicClerkEvent[]
  }
  return parseCivicClerkEvents(
    payload.value ?? [],
    listing.tenant,
    source.allowedHosts,
    {
      eventFilter: listing.eventFilter,
      fileTypeFilter: listing.fileTypeFilter,
    },
  )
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
  options: { documentFilter?: RegExp } = {},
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
    const cleanTitle = entry.name.replace(/\s*-\s*Pdf$/i, '').trim() || entry.name
    found.push({
      url,
      title: cleanTitle,
      ...(publishedDate ? { publishedDate } : {}),
    })
  }
  return found
}

async function diligentMeetings(
  source: SourceConfig,
  listing: Extract<Listing, { kind: 'diligent_json' }>,
  now: Date,
): Promise<FoundDocument[]> {
  const lookbackDays = listing.lookbackDays ?? 60
  const from = new Date(now.getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const to = new Date(now.getTime() + 14 * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const baseHost = `https://${encodeURIComponent(listing.tenant)}.community.diligentoneplatform.com`
  const listUrl = `${baseHost}/Services/MeetingsService.svc/meetings?from=${from}&to=${to}`
  const raw = JSON.parse(
    await getText(listUrl, source.allowedHosts),
  ) as DiligentMeeting[]
  const matching = (Array.isArray(raw) ? raw : [])
    .filter((meeting) => {
      if (meeting.Published === false) return false
      if (typeof meeting.Id !== 'number' || !Number.isInteger(meeting.Id)) {
        return false
      }
      if (!listing.meetingFilter) return true
      const text = `${meeting.MeetingTypeName ?? ''} ${meeting.Name ?? meeting.CleanName ?? ''}`
      return listing.meetingFilter.test(text)
    })
    .sort((a, b) =>
      String(b.MeetingDate ?? '').localeCompare(String(a.MeetingDate ?? '')),
    )
    .slice(0, MAX_DILIGENT_MEETINGS_PER_LISTING)

  const found: FoundDocument[] = []
  const seen = new Set<string>()
  for (const meeting of matching) {
    const docsUrl = `${baseHost}/Services/MeetingsService.svc/meetings/${meeting.Id}/documents`
    let docs: DiligentDocument[]
    try {
      const parsed = JSON.parse(
        await getText(docsUrl, source.allowedHosts),
      ) as unknown
      docs = Array.isArray(parsed) ? (parsed as DiligentDocument[]) : []
    } catch {
      continue
    }
    for (const item of parseDiligentMeetingDocuments(
      meeting,
      docs,
      listing.tenant,
      source.allowedHosts,
      { documentFilter: listing.documentFilter },
    )) {
      if (seen.has(item.url)) continue
      seen.add(item.url)
      found.push(item)
    }
  }
  return found
}

function isoDay(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim())
  return match?.[1]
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
    throw new FirecrawlError(`${url} came back with almost no text.`, 200, false)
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
      : Math.max(1, Number.isFinite(numPages) && numPages > 0 ? Math.ceil(numPages) : 1)
  return {
    text: clean.slice(0, MAX_TEXT_CHARS),
    truncated: pagesCut || clean.length > MAX_TEXT_CHARS,
    creditsUsed,
  }
}
