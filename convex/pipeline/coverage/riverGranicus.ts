import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { fetchAllowed, USER_AGENT } from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import { daysFrom } from '../policy'
import { makeSource, readListing, stripHtml } from './shared'
import type { Discover, Report } from './shared'
import type { ExtraSource } from './types'

const HOST = 'cityofno.granicus.com'
const ORIGIN = 'https://' + HOST
const BASE = ORIGIN + '/ViewPublisher.php?view_id='

const SPAN_RE = /<span\b[^>]*>[\s\S]*?<\/span>/gi
const TR_SPLIT = /<tr\b[^>]*>/i
const TR_CLOSE = /<\/tr>/i
const TD_SPLIT = /<td\b[^>]*>/i
const VIEWER_RE = /(?:Agenda|Minutes)Viewer\.php\?/i
const VIEWER_LINK = /\/(?:Agenda|Minutes)Viewer\.php\?/i
const VIEWER_PATH = /^\/(Agenda|Minutes)Viewer\.php$/i
const MINUTES_VIEWER = /MinutesViewer/i
const META_LINK = /\/MetaViewer\.php\?/i
const YEAR_RE = /\b((?:19|20)\d\d)\b/
const DIGITS = /^\d+$/
const COUNCIL_ROW = /^City Council on \d{4}-\d\d-\d\d\b/i
const LEGISTAR_MEETING_PDF =
  /^https:\/\/cityofno\.legistar1\.com\/cityofno\/meetings\/\d{4}\/\d{1,2}\/(\d+)_(A|M)_City_Council_[^/?]+\.pdf$/i

const cell = (html: string) => stripHtml(html.replace(SPAN_RE, ' '))

export function meetingRows(
  html: string,
  view: 2 | 42,
  body: RegExp,
  start: string,
  report: Report,
) {
  const docs = new Map<string, FoundDocument>()
  const startYear = start.slice(0, 4)
  const viewStr = String(view)
  for (const part of html.split(TR_SPLIT).slice(1)) {
    const row = part.split(TR_CLOSE, 1)[0]
    if (!VIEWER_RE.test(row) || !row.includes('clip_id=')) continue
    const cells = row.split(TD_SPLIT)
    if (!cells[1] || !cells[2]) continue
    const name = cell(cells[1])
    if (!body.test(name)) continue
    const printed = cell(cells[2])
    const year = YEAR_RE.exec(printed)?.[1]
    if (year && year < startYear) continue
    const day = extractPublishedDate('', printed)
    if (!day) {
      report('Meeting link without a printed Granicus date.')
      continue
    }
    if (day < start) continue
    for (const { url } of documentLinks(row, BASE + view, VIEWER_LINK, [
      HOST,
    ])) {
      const link = new URL(url)
      const id = link.searchParams.get('clip_id')
      if (
        link.origin !== ORIGIN ||
        link.searchParams.get('view_id') !== viewStr ||
        !id ||
        !DIGITS.test(id) ||
        !VIEWER_PATH.test(link.pathname)
      )
        continue
      const kind = MINUTES_VIEWER.test(link.pathname) ? 'minutes' : 'agenda'
      docs.set(url, {
        url,
        title: `${name} · ${kind} · ${day}`,
        recordKind: kind,
        meetingDay: day,
        officialId: 'granicus:clip:' + id,
      })
    }
  }
  return [...docs.values()]
}

async function archive(
  source: SourceConfig,
  view: 2 | 42,
  body: RegExp,
  now: Date,
  report: Report,
) {
  const html = await readListing(
    source,
    BASE + view,
    undefined,
    8 * 1024 * 1024,
  )
  return meetingRows(
    html,
    view,
    body,
    daysFrom(now.toISOString().slice(0, 10), -65),
    report,
  )
}

export async function missingCouncilFiles(
  source: SourceConfig,
  meetings: FoundDocument[],
  now: Date,
  report: Report,
) {
  const rows = await archive(source, 42, COUNCIL_ROW, now, report)
  const days = new Set(meetings.map((m) => m.meetingDay))
  const missing = rows.filter((row) => !days.has(row.meetingDay))
  const docs: FoundDocument[] = []
  if (missing.length > 8)
    report('Council archive reconciliation limit reached.')
  for (const row of missing.slice(0, 8)) {
    try {
      const { response, finalUrl } = await fetchAllowed(
        row.url,
        { headers: { 'User-Agent': USER_AGENT } },
        source.allowedHosts,
        12_000,
      )
      await response.body?.cancel()
      const file = LEGISTAR_MEETING_PDF.exec(finalUrl)
      if (
        !response.ok ||
        !file ||
        (file[2] === 'A') !== (row.recordKind === 'agenda') ||
        !row.meetingDay ||
        !finalUrl.includes(`_${row.meetingDay.slice(2)}_`)
      ) {
        report('Unverified council file on recording index.')
        continue
      }
      docs.push({ ...row, url: finalUrl, officialId: 'legistar:' + file[1] })
    } catch {
      report('Could not check a recorded council meeting.')
    }
  }
  return docs
}

export function supportingFiles(html: string, agenda: FoundDocument) {
  const page = new URL(agenda.url)
  const id = page.searchParams.get('clip_id')
  const view = page.searchParams.get('view_id')
  return documentLinks(html, page.href, META_LINK, [HOST])
    .filter((doc) => {
      const url = new URL(doc.url)
      return (
        url.origin === page.origin &&
        url.pathname === '/MetaViewer.php' &&
        url.searchParams.get('view_id') === view &&
        url.searchParams.get('clip_id') === id &&
        DIGITS.test(url.searchParams.get('meta_id') ?? '')
      )
    })
    .map((doc) => ({
      url: doc.url,
      title: `${doc.title} · ${agenda.title}`,
      meetingDay: agenda.meetingDay,
      recordKind: 'other' as const,
    }))
}

function records(view: 2 | 42, body: RegExp): Discover {
  return async (source, now, report) => {
    const meetings = await archive(source, view, body, now, report)
    const agendas = meetings.filter((row) => row.recordKind === 'agenda')
    const files: FoundDocument[] = []
    if (agendas.length > 10)
      report('Granicus attachment search limited to ten agendas.')
    for (const agenda of agendas.slice(0, 10)) {
      try {
        const html = await readListing(source, agenda.url)
        const links = supportingFiles(html, agenda)
        if (links.length > 100) report('Granicus attachment limit reached.')
        files.push(...links.slice(0, 100))
      } catch {
        report('Could not read a Granicus agenda for attachments.')
      }
    }
    const rows =
      view === 2 ? meetings.filter((m) => m.recordKind === 'minutes') : meetings
    return [...rows, ...files]
  }
}

const channel = (
  slug: string,
  name: string,
  filter: RegExp,
  view: 2 | 42 = 42,
): ExtraSource =>
  makeSource(
    'orleans-parish',
    'orleans-' + slug,
    name,
    BASE + view,
    records(view, filter),
    {
      category: slug === 'utilities' ? 'utility' : 'parish',
      maxDocsPerRun: 12,
    },
  )

export const granicusSources: ExtraSource[] = [
  channel(
    'planning-files',
    'City Planning Commission votes and staff files',
    /^City Planning Commission\b/i,
    2,
  ),
  channel(
    'zoning-files',
    'Board of Zoning Adjustments votes and staff files',
    /^Board of Zoning Adjustments\b/i,
    2,
  ),
  channel(
    'utilities',
    'Council utility and joint public works meetings',
    /^(?:Joint )?Utility, Cable,/i,
  ),
  channel(
    'budget-hearings',
    'City Council proposed budget hearings',
    /^20\d\d Proposed Budget Hearings?\b/i,
  ),
  channel(
    'council-committees',
    'New Orleans Council committee recommendations',
    /^(?:(?:Joint )?(?:Governmental Affairs|Community Development|Criminal Justice|Transportation|Economic Development|Public Works)\b.*Committee)$/i,
  ),
]
