import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import type { Listing, SourceConfig } from '../../sources/registry'
import type { ExtraSource } from './types'

export type Discover = NonNullable<ExtraSource['discover']>
export type Report = Parameters<Discover>[2]
export type HtmlListing = Extract<Listing, { kind: 'html' }>

export const PUBLIC_AGENT = 'PublicParish/1.0 (+https://www.publicparish.com)'
export const PUBLIC_HEADERS = {
  'User-Agent': 'PublicParish/1.0 (+https://www.publicparish.com/)',
  Accept: 'text/html,application/xhtml+xml',
} as const
export const DOA_NOTICES_URL =
  'https://www.doa.la.gov/doa/comm/acts-617-and-374-notifications/publication-notices-617-and-374/'
export const DOA_LEGACY_HOST = 'wwwcfprd.doa.louisiana.gov'

const HTML_TAGS = /<[^>]*>/g
const NBSP = /&(?:nbsp|#160);/gi
const AMP = /&amp;/gi
const WHITESPACE = /\s+/g
const TR_RE = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
const TD_RE = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
const CHALLENGE_PAGE =
  /Pardon Our Interruption|Incapsula incident ID|<title>(?:Client Challenge|Pardon Our Interruption|Access Denied)/i
const PDF_EXT = /\.pdf$/i
const DOA_UUID_FILE = /^[a-f\d-]{36}\.(?:pdf|docx?)$/i
const DOA_LEGACY_FILE = /^[^/]+\.(?:pdf|docx?)$/i
const AGENDA_WORD = /\bagenda\b/i
const DOA_MEDIA_DOC =
  /^https:\/\/www\.doa\.la\.gov\/media\/[\w-]+\/[\w.-]+\.(?:pdf|docx?) /i
const DOA_MEDIA_PDF = /^https:\/\/www\.doa\.la\.gov\/media\/[\w-]+\/\S+\.pdf /i
const TITLE_ATTR = /title="([^"]+)"/i
const COMPACT_MDY = /(?<!\d)(\d{2})(\d{2})(20\d\d)(?!\d)/
const NAMED_MDY = /^([a-z]+)-(\d{1,2})-(20\d\d)\./i
const SHORT_YEAR_MDY = /^(\d{1,2}\/\d{1,2}\/)(\d{2})\b/
const DOC_EXT = /\.(?:pdf|docx?)$/i

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function stripHtml(html: string): string {
  return html
    .replace(HTML_TAGS, ' ')
    .replace(NBSP, ' ')
    .replace(AMP, '&')
    .replace(WHITESPACE, ' ')
    .trim()
}

export function htmlListing(
  label: string,
  url: string,
  match: RegExp,
  order?: HtmlListing['order'],
): HtmlListing {
  return { kind: 'html', label, url, match, ...(order && { order }) }
}

export type SourceOptions = {
  category?: SourceConfig['category']
  otherHosts?: string[]
  cadenceHours?: number
  maxDocsPerRun?: number
}

export function makeSource(
  jurisdictionSlug: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  rootUrl: string,
  feed: Listing[] | Discover,
  options?: SourceOptions,
): ExtraSource {
  const category = options?.category ?? 'parish'
  const listingHosts = Array.isArray(feed)
    ? feed.flatMap((l) => ('url' in l ? [new URL(l.url).hostname] : []))
    : []
  return {
    slug,
    name,
    jurisdictionSlug,
    category,
    rootUrl,
    allowedHosts: [
      ...new Set([
        new URL(rootUrl).hostname,
        ...listingHosts,
        ...(options?.otherHosts ?? []),
      ]),
    ],
    cadenceHours:
      options?.cadenceHours ??
      (category === 'budget' || category === 'audit' ? 24 : 6),
    maxDocsPerRun: options?.maxDocsPerRun ?? 8,
    firecrawl: 'never',
    ...(Array.isArray(feed)
      ? { listings: feed }
      : { listings: [], discover: feed }),
  }
}

export function htmlSource(
  parish: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  category: ExtraSource['category'],
  listings: HtmlListing[],
  otherHosts: string[] = [],
  cadenceHours?: number,
): ExtraSource {
  return makeSource(parish, slug, name, listings[0].url, listings, {
    category,
    otherHosts,
    ...(cadenceHours !== undefined && { cadenceHours }),
  })
}

export type HtmlTuple =
  | readonly [label: string, match: RegExp, order?: HtmlListing['order']]
  | readonly [
      label: string,
      url: string,
      match: RegExp,
      order?: HtmlListing['order'],
    ]

export function htmlListings(
  rows: readonly HtmlTuple[],
  defaultUrl?: string,
): HtmlListing[] {
  return rows.map((row) =>
    row[1] instanceof RegExp
      ? htmlListing(row[0], defaultUrl!, row[1], row[2] as HtmlListing['order'])
      : htmlListing(row[0], row[1], row[2] as RegExp, row[3]),
  )
}

export function civicClerkSource(
  parish: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  tenant: string,
  label: string,
  eventFilter: RegExp,
  fileTypeFilter: RegExp,
  options?: { rootTrail?: string; cadenceHours?: number },
): ExtraSource {
  return makeSource(
    parish,
    slug,
    name,
    `https://${tenant}.portal.civicclerk.com${options?.rootTrail ?? ''}`,
    [
      {
        kind: 'civicclerk_json',
        label,
        tenant,
        eventFilter,
        fileTypeFilter,
      },
    ],
    {
      otherHosts: [`${tenant}.api.civicclerk.com`],
      ...(options?.cadenceHours !== undefined && {
        cadenceHours: options.cadenceHours,
      }),
    },
  )
}

export function doaBoardSource(
  parish: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  id: number,
  folder: string | undefined,
  legacy: number,
  options?: {
    feeds?: ('Notices' | 'Minutes')[]
    maxRows?: number
    strictPath?: boolean
    cadenceHours?: number
    category?: SourceConfig['category']
    wrap?: (read: Discover) => Discover
  },
): ExtraSource {
  const read = doaBoardRecords(id, folder, legacy, options?.feeds, {
    maxRows: options?.maxRows,
    strictPath: options?.strictPath,
  })
  return makeSource(
    parish,
    slug,
    name,
    `https://doaboardsandcomms.la.gov/Entity?id=${id}`,
    options?.wrap ? options.wrap(read) : read,
    {
      category: options?.category ?? 'parish',
      otherHosts: [DOA_LEGACY_HOST],
      ...(options?.cadenceHours !== undefined && {
        cadenceHours: options.cadenceHours,
      }),
    },
  )
}

export type ReadListingOptions = {
  headers?: Record<string, string>
  init?: RequestInit
  limit?: number
  timeoutMs?: number
  sameOrigin?: boolean
}

export async function readListing(
  source: SourceConfig,
  url: string,
  headersOrOpts?: Record<string, string> | ReadListingOptions,
  limitArg?: number,
  timeoutArg?: number,
): Promise<string> {
  const isOpts =
    headersOrOpts !== undefined &&
    ('headers' in headersOrOpts ||
      'init' in headersOrOpts ||
      'limit' in headersOrOpts ||
      'timeoutMs' in headersOrOpts ||
      'sameOrigin' in headersOrOpts)
  const opts: ReadListingOptions = isOpts
    ? headersOrOpts
    : {
        headers: headersOrOpts as Record<string, string> | undefined,
        limit: limitArg,
        timeoutMs: timeoutArg,
      }
  const headers = opts.headers ?? { 'User-Agent': USER_AGENT }
  const limit = opts.limit ?? 2 * 1024 * 1024
  const timeoutMs = opts.timeoutMs ?? 12_000
  const { response, finalUrl } = await fetchAllowed(
    url,
    { headers, ...opts.init },
    source.allowedHosts,
    timeoutMs,
  )
  if (
    !response.ok ||
    response.status === 206 ||
    (opts.sameOrigin && new URL(finalUrl).origin !== new URL(url).origin)
  ) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Listing returned HTTP ${response.status}`)
  }
  const text = new TextDecoder().decode(
    await readBoundedBytes(response, finalUrl, limit),
  )
  const start = text.slice(0, 5000)
  if (!text.trim() || BLOCKED_PAGE.test(start) || CHALLENGE_PAGE.test(start)) {
    throw new Error('The portal returned a blocked access check.')
  }
  return text
}

export async function getJson(
  source: SourceConfig,
  url: string,
  headersOrOpts?: Record<string, string> | ReadListingOptions,
): Promise<unknown> {
  return JSON.parse(await readListing(source, url, headersOrOpts)) as unknown
}

export async function collectParts(
  urls: string[],
  report: Report,
  read: (url: string) => Promise<FoundDocument[]>,
): Promise<FoundDocument[]> {
  const result: FoundDocument[] = []
  for (const url of urls) {
    try {
      const docs = await read(url)
      if (!docs.length) report('No matching records on ' + url)
      result.push(...docs)
    } catch {
      report('Failed to read ' + url)
    }
  }
  return result
}

export async function safePart(
  read: () => Promise<FoundDocument[]>,
  report: Report,
  label: string,
): Promise<FoundDocument[]> {
  try {
    const docs = await read()
    if (!docs.length) report(`No matching records for ${label}`)
    return docs
  } catch (error) {
    report(`${label}: ${String(error)}`)
    return []
  }
}

export function recentByDate(rows: FoundDocument[]): FoundDocument[] {
  const byUrl = new Map(rows.map((row) => [row.url, row]))
  const hint = (d: FoundDocument) => d.meetingDay ?? d.publishedDate ?? ''
  return [...byUrl.values()].sort((a, b) => hint(b).localeCompare(hint(a)))
}

export function tableRows(html: string) {
  return [...html.matchAll(TR_RE)]
}

export function tableCells(row: string) {
  return [...row.matchAll(TD_RE)]
}

// Shared Louisiana DOA Boards & Commissions JSON portal scraper
// (https://doaboardsandcomms.la.gov/Entity/{Notices|Minutes}_JSON)
export function doaBoardRecords(
  id: number,
  folder: string | undefined,
  legacy: number,
  feeds: ('Notices' | 'Minutes')[] = ['Notices', 'Minutes'],
  options?: { maxRows?: number; strictPath?: boolean },
): Discover {
  const maxRows = options?.maxRows ?? 36
  const strictPath = options?.strictPath ?? false
  return async (source, now, report) => {
    const docs: FoundDocument[] = []
    const origin = 'https://doaboardsandcomms.la.gov'
    const horizon = new Date(now.getTime() + 45 * 86_400_000)
      .toISOString()
      .slice(0, 10)
    for (const feed of feeds) {
      const endpoint = `${origin}/Entity/${feed}_JSON`
      const minutes = feed === 'Minutes'
      try {
        const { response, finalUrl } = await fetchAllowed(
          endpoint,
          {
            method: 'POST',
            body: 'id=' + id,
            headers: {
              'User-Agent': USER_AGENT,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
          source.allowedHosts,
          15_000,
        )
        if (!response.ok || finalUrl !== endpoint) {
          await response.body?.cancel().catch(() => {})
          report('Could not read the state ' + feed + ' listing.')
          continue
        }
        const text = new TextDecoder().decode(
          await readBoundedBytes(response, endpoint, 1024 * 1024),
        )
        const parsed: unknown = JSON.parse(text)
        const rows: unknown =
          typeof parsed === 'string' ? JSON.parse(parsed) : parsed
        if (!Array.isArray(rows)) throw new Error('Unexpected meeting list')
        const prefix =
          folder && `/Files/Entity/${folder}/${minutes ? 'Minutes' : 'Notice'}/`
        const legacyPath = `/boardsandcommissions/Meeting${feed}/${legacy}_`
        const legacyUrl = `https://${DOA_LEGACY_HOST}${legacyPath}`
        let count = 0
        for (const row of rows.slice(0, maxRows)) {
          if (!object(row)) {
            report('Invalid board row')
            continue
          }
          const date = row.date
          if (
            typeof date !== 'string' ||
            extractPublishedDate('', date) !== date
          ) {
            report('Undated entry on the state ' + feed + ' listing.')
            continue
          }
          if (!strictPath && date > horizon) continue
          const path = row.fpath || row.uri
          if (typeof path !== 'string' || !path) {
            if (count < 2 || strictPath)
              report('No state ' + feed + ' attachment for ' + date)
            continue
          }
          if (strictPath && !PDF_EXT.test(path)) {
            report(`No usable ${feed} PDF on ${date}`)
            continue
          }
          let url: URL
          try {
            url = new URL(path, origin)
          } catch {
            report('Malformed state attachment URL.')
            continue
          }
          const local = Boolean(
            prefix &&
            url.origin === origin &&
            url.pathname.startsWith(prefix) &&
            (strictPath ||
              DOA_UUID_FILE.test(url.pathname.slice(prefix.length))),
          )
          const old =
            url.origin === `https://${DOA_LEGACY_HOST}` &&
            url.pathname.startsWith(legacyPath) &&
            (strictPath ||
              DOA_LEGACY_FILE.test(url.pathname.slice(legacyPath.length)))
          if (
            (!local && !old) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            (strictPath &&
              !(
                (prefix && path.startsWith(prefix)) ||
                path.startsWith(legacyUrl)
              ))
          ) {
            report('Unrecognized state attachment for ' + date)
            continue
          }
          const name =
            typeof row.fname === 'string'
              ? row.fname
              : typeof row.label === 'string'
                ? row.label
                : ''
          const mislabeled =
            !strictPath &&
            minutes &&
            AGENDA_WORD.test(name.replaceAll('_', ' '))
          if (mislabeled) report('Agenda filed as minutes for ' + date)
          const kind = minutes && !mislabeled ? 'minutes' : 'agenda'
          docs.push({
            url: url.href,
            title: strictPath
              ? `${source.name} ${minutes ? 'minutes' : 'notice'} ${date} ${name.replace(PDF_EXT, '')}`.trim()
              : `${source.name} ${minutes && !mislabeled ? 'minutes' : 'notice or agenda'} · ${date} ${name}`,
            meetingDay: date,
            recordKind: kind,
          })
          if (++count === 8 && !strictPath) break
        }
        if (!count) report('No usable state ' + feed + ' records.')
      } catch {
        report('Failed to read ' + endpoint)
      }
    }
    return docs
  }
}

// Shared Louisiana DOA Acts 617 & 374 Public Notices table scraper
export function doaPublicNotices(
  authority: RegExp | string,
  file?: RegExp,
): Discover {
  const isExact = typeof authority === 'string'
  const lowerAuth = isExact ? authority.toLowerCase() : ''
  const linkPattern = file ? DOA_MEDIA_DOC : DOA_MEDIA_PDF
  return async (source, _now, report) => {
    const html = await readListing(source, source.rootUrl, {
      sameOrigin: !isExact,
      timeoutMs: 15_000,
    })
    const docs: FoundDocument[] = []
    for (const [, row] of tableRows(html)) {
      const cellMatches = tableCells(row)
      const cells = cellMatches.map((c) => stripHtml(c[1]))
      const first = cells[0] ?? ''
      const matched = isExact
        ? first.toLowerCase() === lowerAuth
        : authority.test(first)
      if (!matched) continue
      const targetHtml = isExact ? (cellMatches[2]?.[1] ?? '') : row
      const links = documentLinks(
        targetHtml,
        source.rootUrl,
        linkPattern,
        source.allowedHosts,
      )
      if (isExact && !links.length)
        report(`Unsupported or missing notice for ${authority}`)
      for (const link of links) {
        const name = new URL(link.url).pathname.split('/').pop() ?? ''
        if (file && !file.test(name)) continue
        if (isExact) {
          const hint = extractPublishedDate('', cells[1] ?? '')
          const caption = TITLE_ATTR.exec(targetHtml)?.[1]
          docs.push({
            url: link.url,
            title: `${source.name} notice · ${caption ? stripHtml(caption) : link.title}`,
            ...(hint && { publishedDate: hint }),
          })
        } else {
          const compact = COMPACT_MDY.exec(name)
          const day = compact
            ? extractPublishedDate(
                '',
                `${compact[1]}/${compact[2]}/${compact[3]}`,
              )
            : extractPublishedDate('', name.replace(NAMED_MDY, '$1 $2, $3.'))
          const filed = (cells[1] ?? '').replace(
            SHORT_YEAR_MDY,
            (_, md: string, yy: string) => md + '20' + yy,
          )
          const filing = extractPublishedDate('', filed)
          docs.push({
            url: link.url,
            title: `${source.name} · ${name.replace(DOC_EXT, '').replaceAll('-', ' ')}`,
            ...(day && { meetingDay: day }),
            ...(filing && { publishedDate: filing, postedDay: filing }),
            recordKind: 'agenda',
          })
        }
      }
    }
    return docs.reverse()
  }
}
