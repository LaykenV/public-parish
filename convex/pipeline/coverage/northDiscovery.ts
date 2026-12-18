import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { fetchAllowed, USER_AGENT } from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import { unpublishedArchive } from './annual'
import {
  collectParts,
  PUBLIC_HEADERS,
  readListing,
  stripHtml,
  tableRows,
} from './shared'
import type { Discover } from './shared'

const HEADERS = { 'User-Agent': USER_AGENT }
const readIndex = (source: SourceConfig, url: string) =>
  readListing(source, url, { sameOrigin: true, timeoutMs: 15_000 })

const FIRST_TD = /<td\b[^>]*>([\s\S]*?)<\/td>/i
const RAPIDES_COMMITTEE_PDF =
  /\/uploads\/[^ ]+\.pdf (?:\w+ )*Committee Agenda\b/i
const PINEVILLE_VIEWER =
  /^https:\/\/library\.municode\.com\/la\/pineville\/munidocs\/munidocs\?nodeId=([a-f\d]{13})$/i
const AGENDA_OR_MINUTES = / (?:Agenda|Minutes)$/i
const STARTS_AGENDA = /^Agenda\b/i
const MONROE_PDF =
  /^https:\/\/www\.mcschools\.net\/_files\/ugd\/c49263_[a-f\d]+\.pdf (?:Special Called Meeting (?:on|-) )?[a-z]+ \d+[,.] 20\d\d\b/i
const PERIOD_YEAR = /(\d)\. (20\d\d)\b/
const FINALSITE_PDF =
  /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/(opsbnet|rpsbus)\/[\w-]+\/[^/?]+\.pdf$/i
const WEST_MONROE_LINK =
  /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i
const WEST_MONROE_400 = /\/_11242026-400$/

function rowDay(row: string) {
  const firstCell = FIRST_TD.exec(row)?.[1]
  return firstCell && extractPublishedDate('', stripHtml(firstCell))
}

export function linkedFiles(detail: RegExp, file: RegExp, limit = 4): Discover {
  return async (source, _now, report) => {
    const index = await readIndex(source, source.rootUrl)
    const pages = documentLinks(
      index,
      source.rootUrl,
      detail,
      source.allowedHosts,
    )
    return collectParts(
      pages.slice(0, limit).map((p) => p.url),
      report,
      async (url) => {
        const docs = documentLinks(
          await readIndex(source, url),
          url,
          file,
          source.allowedHosts,
        )
        if (docs.length > 12) report('Too many attachments at ' + url)
        return docs.slice(0, 12)
      },
    )
  }
}

export const rapidesCommittees: Discover = async (source, now, report) => {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const years = [year]
  if (month < 2) years.push(year - 1)
  if (month === 11) years.push(year + 1)
  let currentHtml: string | undefined
  const docs: FoundDocument[] = []
  for (const y of years) {
    const url = `https://rppj.com/${y}-police-jury-meetings/`
    try {
      const html = await readIndex(source, url)
      if (y === year) currentHtml = html
      const before = docs.length
      for (const [, row] of tableRows(html)) {
        for (const item of documentLinks(
          row,
          url,
          RAPIDES_COMMITTEE_PDF,
          source.allowedHosts,
        )) {
          const day = rowDay(row)
          if (!day || !url.includes(`/${day.slice(0, 4)}-`)) {
            report('Missing or inconsistent committee meeting date at ' + url)
            continue
          }
          docs.push({
            ...item,
            title: 'Police Jury committee agenda · ' + day,
            meetingDay: day,
            recordKind: 'agenda',
          })
        }
      }
      if (docs.length === before) report('No matching records on ' + url)
    } catch (error) {
      if (
        y > year &&
        currentHtml &&
        (await unpublishedArchive(source, String(y), error, currentHtml))
      )
        continue
      report('Failed to read ' + url)
    }
  }
  return docs
}

export const pinevilleCouncil: Discover = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const docs: FoundDocument[] = []
  for (const [, row] of tableRows(html)) {
    for (const item of documentLinks(
      row,
      source.rootUrl,
      AGENDA_OR_MINUTES,
      source.allowedHosts,
    )) {
      const id = PINEVILLE_VIEWER.exec(item.url)?.[1]
      const day = rowDay(row)
      if (!id || !day) {
        report('Unrecognized Pineville meeting link or date.')
        continue
      }
      const kind = STARTS_AGENDA.test(item.title) ? 'agenda' : 'minutes'
      docs.push({
        url: `https://mcclibraryfunctions.azurewebsites.us/api/munidocDownload/31105/${id}/pdf`,
        title: `Pineville City Council ${kind} · ${day}`,
        meetingDay: day,
        recordKind: kind,
      })
    }
    if (docs.length >= 30) break
  }
  return docs.slice(0, 30)
}

export const monroeMinutes: Discover = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  return documentLinks(
    html,
    source.rootUrl,
    MONROE_PDF,
    source.allowedHosts,
  ).map((link) => {
    const title = link.title
      .split(' (c49263_')[0]
      .replace(PERIOD_YEAR, '$1, $2')
    const day = extractPublishedDate('', title)
    if (!day) report('Undated school minutes at ' + link.url)
    return {
      url: link.url,
      title: 'Monroe City School Board minutes · ' + title,
      recordKind: 'minutes' as const,
      ...(day && { meetingDay: day, publishedDate: day }),
    }
  })
}

// Finalsite also publishes the full page layout as a public HTML fragment.
// These are the outer layouts, not individual document cards. Resolve the
// district UUID links through the same host and tenant checks on either path.
const districtLayouts = new Map([
  ['ouachita-school-minutes', { page: 6632, layout: 37832 }],
  ['ouachita-school-finance', { page: 11748, layout: 72373 }],
  ['rapides-school-calendar', { page: 10460, layout: 53485 }],
])

async function schoolIndex(source: SourceConfig) {
  try {
    return await readIndex(source, source.rootUrl)
  } catch (error) {
    const ids = districtLayouts.get(source.slug)
    if (!ids) throw error
    const url = new URL(
      `/fs/elements/${ids.layout}?element_id=${ids.layout}&page_id=${ids.page}`,
      source.rootUrl,
    )
    const html = await readListing(source, url.href, {
      headers: PUBLIC_HEADERS,
      sameOrigin: true,
    })
    const layout = /^\s*<div class="fsPageLayout [^"]+" id="fsEl_(\d+)"/.exec(
      html,
    )
    if (
      layout?.[1] !== String(ids.layout) ||
      !html.trimEnd().endsWith('</div>')
    )
      throw error
    return html
  }
}

// Some indexes require an interactive browser while their published PDFs
// are public. Retry the index each time; keep verified recovery links.
export function publishedFiles(
  match: RegExp,
  recovery: FoundDocument[],
  kind: 'agenda' | 'minutes' | 'other' = 'other',
): Discover {
  return async (source, _now, report) => {
    const docs = new Map<string, FoundDocument>()
    const root = source.rootUrl
    const resourcePrefix = new URL(root).origin + '/fs/resource-manager/view/'
    const expected = root.startsWith('https://www.opsb.net/')
      ? 'opsbnet'
      : 'rpsbus'
    try {
      const page = await schoolIndex(source)
      const links = documentLinks(page, root, match, source.allowedHosts)
      if (!links.length)
        report('Source listing exposed no matching links at ' + root)
      if (links.length > 12)
        report('More than 12 matching documents at ' + root)
      for (const item of links.slice(0, 12)) {
        if (item.url.startsWith(resourcePrefix)) {
          try {
            const { response, finalUrl } = await fetchAllowed(
              item.url,
              { headers: HEADERS },
              source.allowedHosts,
              10_000,
            )
            await response.body?.cancel()
            const district = FINALSITE_PDF.exec(finalUrl)?.[1]
            if (!response.ok || district !== expected) {
              report('Could not resolve a district PDF at ' + item.url)
              continue
            }
            docs.set(finalUrl, {
              ...item,
              url: finalUrl,
              recordKind: kind,
              ...(kind === 'minutes' &&
                item.publishedDate && { meetingDay: item.publishedDate }),
            })
          } catch {
            report('Could not resolve a district PDF at ' + item.url)
          }
        } else docs.set(item.url, { ...item, recordKind: kind })
      }
    } catch {
      report('Source listing unavailable at ' + root)
    }
    for (const doc of recovery) docs.set(doc.url, doc)
    return [...docs.values()]
  }
}

// The portal date for item 400 is Nov 24; its meeting label, agenda and
// signed minutes all give Nov 16.
export const westMonroePlanning: Discover = async (source, now, report) => {
  const docs = await listDocuments(
    source,
    {
      kind: 'html',
      url: source.rootUrl,
      label: source.name,
      match: WEST_MONROE_LINK,
    },
    now,
    report,
    true,
  )
  return docs.map((doc) =>
    WEST_MONROE_400.test(doc.url)
      ? { ...doc, meetingDay: '2026-11-16', publishedDate: '2026-11-16' }
      : doc,
  )
}
