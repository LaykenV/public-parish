import { chicagoDay } from '../../../src/lib/chicago-day'
import type { FoundDocument } from '../../sources/adapters'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import { isId, object } from './shared'
import type { Report } from './shared'
import type { BodyCheck, ExtraSource } from './types'

const HOST = 'lpscpubvalence.lpsc.louisiana.gov'
const PORTAL = `https://${HOST}/portal/PSC`
const PAGE_SIZE = 100
const MAX_PAGES = 5
const MAX_LINKS = 500
const ASP_DATE = /^\/Date\((\d{13})\)\/$/
const SESSION_MINUTES = /^(?:Executive Minutes|Minutes of B & E)\b/i
const FILE_ID_RE = /^[A-Za-z0-9+/]{11}=$/
const PDF_EXT = /\.pdf$/i

const watches = [
  { number: 'U-37882', id: 32728 },
  { number: 'U-37425', id: 32146 },
]
type Docket = (typeof watches)[number]
type Grid = 'DocketSearch' | 'Docket_Documents' | 'OrderSearch'

function filedDay(value: unknown): string | undefined {
  const match = typeof value === 'string' && ASP_DATE.exec(value)
  return match ? chicagoDay(Number(match[1])) : undefined
}

async function grid(
  source: SourceConfig,
  docket: Docket,
  name: Grid,
  page = 1,
): Promise<{ rows: unknown[]; total: number }> {
  const url = `${PORTAL}/${name}`
  const params = new URLSearchParams({
    sort: name === 'OrderSearch' ? 'OrderDate-desc' : 'DateFiled-desc',
    page: String(page),
    pageSize: String(PAGE_SIZE),
    group: '',
    filter: '',
  })
  if (name === 'Docket_Documents') params.set('docketId', String(docket.id))
  else params.set('paramSet[DocketNumber]', docket.number)
  const { response } = await fetchAllowed(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': USER_AGENT,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: params.toString(),
    },
    source.allowedHosts,
    15_000,
  )
  if (!response.ok)
    throw new Error(`LPSC ${name} returned HTTP ${response.status}.`)
  const text = new TextDecoder().decode(
    await readBoundedBytes(response, url, 1024 * 1024),
  )
  if (BLOCKED_PAGE.test(text.slice(0, 5_000)))
    throw new Error(`LPSC ${name} returned a bot check.`)
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`LPSC ${name} did not return JSON.`)
  }
  if (
    !object(data) ||
    data.Errors ||
    !Array.isArray(data.Data) ||
    data.Data.length > PAGE_SIZE ||
    (!isId(data.Total) && data.Total !== 0)
  ) {
    throw new Error(`Invalid LPSC ${name} listing.`)
  }
  return { rows: data.Data, total: data.Total }
}

const matches = (docket: Docket, row: unknown) =>
  object(row) &&
  row.MatterNumber === docket.number &&
  row.MatterId === docket.id

const synopsis = (
  docket: Docket,
  id: number,
  label: string,
  date?: string,
): FoundDocument => ({
  url: `${PORTAL}/DocumentDetails?documentId=${id}`,
  title: `${docket.number} ${label} ${id} (synopsis)`,
  officialId: `${docket.number}:${id}`,
  recordKind: 'other',
  ...(date && { publishedDate: date }),
})

function* entryLinks(
  docket: Docket,
  id: number,
  row: Record<string, unknown>,
  report: Report,
): Generator<FoundDocument> {
  if (
    !Array.isArray(row.Files) ||
    (row.DocumentType !== 'Filing' && row.DocumentType !== 'Order')
  ) {
    report(`${docket.number} document ${id} has an unexpected format.`)
    return
  }
  const date = filedDay(row.DateFiled)
  if (!date) report(`${docket.number} document ${id} lacks a filing date.`)
  const label = `${docket.number} ${row.DocumentType} ${id}`
  if (!row.Files.length) {
    if (
      row.DocumentType === 'Filing' &&
      typeof row.Description === 'string' &&
      SESSION_MINUTES.test(row.Description)
    ) {
      yield synopsis(docket, id, 'session entry', date)
    } else report(`${label} has no public file.`)
    return
  }
  for (const file of row.Files) {
    if (
      !object(file) ||
      typeof file.FileId !== 'string' ||
      !FILE_ID_RE.test(file.FileId) ||
      typeof file.FileName !== 'string' ||
      !PDF_EXT.test(file.FileName)
    ) {
      report(`${label} has an unsupported attachment.`)
      continue
    }
    yield {
      url: `${PORTAL}/ViewFile?fileId=${encodeURIComponent(file.FileId)}`,
      title: date ? `${label} · ${file.FileName.slice(0, 300)}` : label,
      officialId: `${docket.number}:${id}:${file.FileId}`,
      recordKind: row.DocumentType === 'Order' ? 'order' : 'other',
      ...(date && { publishedDate: date }),
    }
  }
}

async function discoverDocket(
  source: SourceConfig,
  docket: Docket,
  report: Report,
): Promise<FoundDocument[]> {
  const search = await grid(source, docket, 'DocketSearch')
  if (
    search.total !== 1 ||
    search.rows.length !== 1 ||
    !matches(docket, search.rows[0])
  ) {
    throw new Error(
      `Could not confirm the LPSC docket ID for ${docket.number}.`,
    )
  }

  const found = new Map<string, FoundDocument>()
  const documents = new Set<number>()
  const orders = new Set<number>()
  let total: number | undefined
  pages: for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await grid(source, docket, 'Docket_Documents', page).catch(
      () => null,
    )
    if (!result) {
      report(`${docket.number} docket page ${page} failed.`)
      break
    }
    total ??= result.total
    if (total !== result.total)
      report(`${docket.number} changed during paging.`)
    for (const row of result.rows) {
      if (!object(row) || !isId(row.DocumentId)) {
        report(`${docket.number} has an unreadable docket entry.`)
        continue
      }
      const id = row.DocumentId
      documents.add(id)
      for (const entry of entryLinks(docket, id, row, report)) {
        const existing = found.get(entry.url)
        if (existing) {
          if (existing.officialId !== entry.officialId)
            report(
              `${docket.number} has a file listed under different document IDs.`,
            )
          continue
        }
        if (found.size >= MAX_LINKS) {
          report(`${docket.number} reached the attachment limit.`)
          break pages
        }
        if (entry.recordKind === 'order') orders.add(id)
        found.set(entry.url, entry)
      }
    }
    if (page * PAGE_SIZE >= total || !result.rows.length) break
  }
  if (!total || documents.size !== total)
    report(`${docket.number} docket inventory is incomplete.`)

  const index = await grid(source, docket, 'OrderSearch').catch(() => null)
  const indexed = new Set<number>()
  for (const row of index?.rows ?? []) {
    if (
      !object(row) ||
      !isId(row.OrderId) ||
      !Array.isArray(row.Dockets) ||
      !row.Dockets.some((d) => matches(docket, d))
    )
      continue
    indexed.add(row.OrderId)
    if (orders.has(row.OrderId) || found.size >= MAX_LINKS) continue
    const entry = synopsis(
      docket,
      row.OrderId,
      'order index entry',
      filedDay(row.OrderDate),
    )
    found.set(entry.url, entry)
  }
  if (
    !index ||
    index.total !== indexed.size ||
    index.rows.length !== indexed.size ||
    orders.size !== indexed.size ||
    [...orders].some((id) => !indexed.has(id))
  ) {
    report(
      `${docket.number} order index could not be reconciled with the docket.`,
    )
  }
  return [...found.values()]
}

export const sources: ExtraSource[] = watches.map((docket) => ({
  slug: `lpsc-${docket.number.toLowerCase()}`,
  name: `Louisiana Public Service Commission ${docket.number} filings and orders`,
  jurisdictionSlug: 'louisiana',
  category: 'utility',
  rootUrl: `${PORTAL}/DocketDetails?docketId=${docket.id}`,
  allowedHosts: [HOST],
  cadenceHours: 6,
  maxDocsPerRun: 3,
  firecrawl: 'never',
  listings: [],
  discover: (source, _now, report) => discoverDocket(source, docket, report),
}))

export const bodies: BodyCheck[] = [
  {
    parish: 'louisiana',
    body: 'Louisiana Public Service Commission',
    kind: 'utility',
    officialUrl: 'https://lpsc.louisiana.gov/Agenda',
    sourceSlugs: ['lpsc', ...sources.map(({ slug }) => slug)],
    channels: ['notice', 'agenda', 'minutes', 'result', 'order', 'attachment'],
    checkedOn: '2026-12-17',
    sampleUrls: [
      'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf',
      'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Supp_Agenda.pdf',
      'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
      ...sources.map(({ rootUrl }) => rootUrl),
      `${PORTAL}/ViewFile?fileId=23OR5qvGieA%3D`,
      `${PORTAL}/ViewFile?fileId=j0BgSEfQQco%3D`,
      `${PORTAL}/ViewFile?fileId=JD7FB7KaQnA%3D`,
    ],
    gaps: [
      'The private docket check covers U-37882 and U-37425 only.',
      'The December 16 intervention and settlement results remain unverified.',
      'Some files need OCR or exceed the download limit. Sealed material is outside the check.',
    ],
    fallback:
      'Check the commission’s minutes and the signed orders in Document Access. A recording is a lead only.',
  },
]
