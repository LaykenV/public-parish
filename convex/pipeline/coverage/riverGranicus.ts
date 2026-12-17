import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { fetchAllowed, USER_AGENT } from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import { daysFrom } from '../policy'
import { readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'
import type { ExtraSource } from './types'

const host = 'cityofno.granicus.com'
const base = 'https://' + host + '/ViewPublisher.php?view_id='

function cell(html: string) {
  return html
    .replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, ' ')
    .replace(/<[^>]+>|&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

// View 2 hides Unix timestamps immediately before the printed dates.
// View 42 has an accessible "Meeting," and "Date," prefix instead.
// Keep each link in its own row. Never infer a minutes URL from the clip.
export function meetingRows(
  html: string,
  view: 2 | 42,
  body: RegExp,
  start: string,
  report: Report,
) {
  const docs = new Map<string, FoundDocument>()
  for (const part of html.split(/<tr\b[^>]*>/i).slice(1)) {
    const row = part.split(/<\/tr>/i, 1)[0]
    if (
      !/(?:Agenda|Minutes)Viewer\.php\?/i.test(row) ||
      !row.includes('clip_id=')
    )
      continue
    const cells = row.split(/<td\b[^>]*>/i)
    if (!cells[1] || !cells[2]) continue
    const name = cell(cells[1])
    if (!body.test(name)) continue
    const printed = cell(cells[2])
    const year = /\b((?:19|20)\d\d)\b/.exec(printed)?.[1]
    if (year && year < start.slice(0, 4)) continue
    const day = extractPublishedDate('', printed)
    if (!day) {
      report('Meeting link without a printed Granicus date.')
      continue
    }
    if (day < start) continue
    const links = documentLinks(
      row,
      base + view,
      /\/(?:Agenda|Minutes)Viewer\.php\?/i,
      [host],
    )
    for (const { url } of links) {
      const link = new URL(url)
      const id = link.searchParams.get('clip_id')
      if (
        link.origin !== 'https://' + host ||
        link.searchParams.get('view_id') !== String(view) ||
        !id ||
        !/^\d+$/.test(id) ||
        !/^\/(Agenda|Minutes)Viewer\.php$/i.test(link.pathname)
      )
        continue
      const kind = /MinutesViewer/i.test(link.pathname) ? 'minutes' : 'agenda'
      docs.set(url, {
        url,
        title: name + ' · ' + kind + ' · ' + day,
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
    base + view,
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

// On Dec 17 the cityofno Events response omitted Nov 19. Its public
// recording still redirected to the city's agenda and minutes for 1017.
// Use the redirected ID only when the public file identifies the council.
export async function missingCouncilFiles(
  source: SourceConfig,
  meetings: FoundDocument[],
  now: Date,
  report: Report,
) {
  const rows = await archive(
    source,
    42,
    /^City Council on \d{4}-\d\d-\d\d\b/i,
    now,
    report,
  )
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
      const file =
        /^https:\/\/cityofno\.legistar1\.com\/cityofno\/meetings\/\d{4}\/\d{1,2}\/(\d+)_(A|M)_City_Council_[^/?]+\.pdf$/i.exec(
          finalUrl,
        )
      if (
        !response.ok ||
        !file ||
        (file[2] === 'A') !== (row.recordKind === 'agenda') ||
        !row.meetingDay ||
        !finalUrl.includes('_' + row.meetingDay.slice(2) + '_')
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
  const docs = documentLinks(html, page.href, /\/MetaViewer\.php\?/i, [host])
  return docs
    .filter((doc) => {
      const url = new URL(doc.url)
      return (
        url.origin === page.origin &&
        url.pathname === '/MetaViewer.php' &&
        url.searchParams.get('view_id') === view &&
        url.searchParams.get('clip_id') === id &&
        /^\d+$/.test(url.searchParams.get('meta_id') ?? '')
      )
    })
    .map((doc) => ({
      url: doc.url,
      title: doc.title + ' · ' + agenda.title,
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
    // Planning posts its own PDF agendas. Add only votes and staff files.
    const rows =
      view === 2 ? meetings.filter((m) => m.recordKind === 'minutes') : meetings
    return [...rows, ...files]
  }
}

function channel(
  slug: string,
  name: string,
  filter: RegExp,
  view: 2 | 42 = 42,
): ExtraSource {
  return {
    slug: 'orleans-' + slug,
    name,
    jurisdictionSlug: 'orleans-parish',
    category: slug === 'utilities' || slug === 'climate' ? 'utility' : 'parish',
    rootUrl: base + view,
    allowedHosts: [host],
    cadenceHours: 6,
    maxDocsPerRun: 12,
    listings: [],
    firecrawl: 'never',
    discover: records(view, filter),
  }
}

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
    'climate',
    'Council Climate Change and Sustainability Committee',
    /^Climate Change and Sustainability Committee$/i,
  ),
  channel(
    'budget-committee',
    'Council Budget, Audit and Board of Review Committee',
    /^Budget\/Audit\/Board of Review Committee$/i,
  ),
  channel(
    'budget-hearings',
    'City Council proposed budget hearings',
    /^20\d\d Proposed Budget Hearings?\b/i,
  ),
  channel(
    'quarter-economic',
    'French Quarter Economic Development District',
    /^French Quarter Economic Development District$/i,
  ),
  channel(
    'revenue',
    'New Orleans Revenue Estimating Conference',
    /^(?:Updated - )?Revenue Estimating Conference$/i,
  ),
  channel(
    'council-committees',
    'New Orleans Council committee recommendations',
    /^(?:(?:Joint )?(?:Governmental Affairs|Community Development|Criminal Justice|Transportation|Economic Development|Public Works)\b.*Committee)$/i,
  ),
  channel(
    'assessment',
    'Orleans Parish Board of Review',
    /^Orleans Parish Board of Review$/i,
  ),
]
