import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import type { SourceConfig } from '../../sources/registry'
import {
  PUBLIC_HEADERS,
  readListing,
  safePart,
  stripHtml,
  tableCells,
  tableRows,
} from './shared'
import type { Discover } from './shared'

const page = (source: SourceConfig, url: string, init?: RequestInit) =>
  readListing(source, url, init ? { init } : undefined)

const COLLECTION_BTN =
  /<button\b[^>]*data-collection-name="(\d{4})-\d{4} (Agendas|Minutes)"[^>]*data-resource-collection-id="(\d+)"/g
const CPSB_PDF =
  /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/cpsborg\/\S+\.pdf /i
const CPSB_BUDGET_PDF =
  /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/cpsborg\/\S*(?:Budget|Millages)\S*\.pdf /i
const CPSB_PREFIX = /^.*?(?=20\d\d-)/
const GRANICUS_ROW = /<tr\b[^>]*class="listingRow"[^>]*>[\s\S]*?<\/tr>/gi
const EVENT_PREFIX = /^(?:Event|Meeting),\s*/i
const SLASH_SPACE = /\s*\/\s*/g
const GRANICUS_JURY =
  /\/AgendaViewer\.php\?view_id=3&event_id=\d+ |\/calcasieuparishla\/[\w-]+\.pdf Agenda Packet/i
const GRANICUS_PLANNING =
  /\/AgendaViewer\.php\?view_id=2&(?:clip|event)_id=\d+ |\/calcasieuparishla\/[\w-]+\.pdf Agenda Packet/i
const LAF_VIEW = /\/default\/(?:Detail|Month)/i
const LAF_DETAIL_LINK = /\/default\/Detail\/20\d\d-/i
const LAF_DETAIL_PATH = /^\/default\/Detail\/(20\d\d-\d\d-\d\d)-\d{4}-([^/]+)$/i
const LAF_ATTACH = /\/default\/Detail\/[^/ ]+\/[\da-f-]{36} /i
const LAF_SKIP = /schedule|cancelled for the year/i
const MINUTES_RE = /minutes/i
const AGENDA_RE = /agenda/i
const SPACE_DATE = /(\d{1,2}) (\d{1,2}) (20\d{2})/
const CIVIC_LINK =
  /\/AgendaCenter\/(?:ViewFile\/(?:Agenda|Minutes)|PreviousVersions)\/_\d{8}-\d+ /i
const CIVIC_ARCHIVED =
  /\/AgendaCenter\/ViewFile\/Archived(?:Agenda|Minutes)\/_\d{8}-\d+ /i
const PREV_VERSIONS = /\/PreviousVersions\//i
const PATH_MINUTES = /\/Minutes\//i
const ARCHIVED_MINUTES = /\/ArchivedMinutes\//i
const RESOLUTIONS_TITLE = /Resolutions and Ordinances/i
const AMENDED_DAY = /Amended\s+([a-z]+ \d{1,2},\s*20\d{2})/i
const LDEQ_AI = /^AI \d+$/

export const calcasieuSchool: Discover = async (source, now, report) => {
  const found: FoundDocument[] = []
  const day = now.toISOString().slice(0, 10)
  const startYear = now.getUTCFullYear() - (now.getUTCMonth() < 6 ? 1 : 0)
  for (const kind of ['Agendas', 'Minutes'] as const) {
    const isAgendas = kind === 'Agendas'
    const url = source.rootUrl + '/boardmeeting' + kind.toLowerCase()
    found.push(
      ...(await safePart(
        async () => {
          let html: string
          try {
            html = await page(source, url, { headers: PUBLIC_HEADERS })
          } catch (error) {
            if (day < '2026-07-01' || day >= '2027-07-01') throw error
            try {
              html = await page(
                source,
                `${source.rootUrl}/~resource-collection/${isAgendas ? '1834' : '1833'}`,
                { headers: PUBLIC_HEADERS },
              )
            } catch {
              report(String(error))
              return schoolFolder(
                source,
                isAgendas ? '155575' : '155579',
                isAgendas ? '1833' : '1834',
                isAgendas ? 'Agenda' : 'Minutes',
              )
            }
          }
          const collection = [...html.matchAll(COLLECTION_BTN)].find(
            (m) => m[2] === kind && Number(m[1]) === startYear,
          )?.[3]
          if (!collection) throw new Error('Missing school-year folder')
          return schoolFolder(
            source,
            isAgendas ? '155575' : '155579',
            collection,
            isAgendas ? 'Agenda' : 'Minutes',
          )
        },
        report,
        kind,
      )),
    )
  }
  return found
}

async function schoolFolder(
  source: SourceConfig,
  element: string,
  folder: string,
  kind: 'Agenda' | 'Minutes',
) {
  const url = `https://www.cpsb.org/fs/elements/${element}?element_id=${element}&page_id=10162&resource_collection=${folder}`
  const html = await page(source, url, { headers: PUBLIC_HEADERS })
  if (!html.includes(`data-resource-collection-id="${folder}"`))
    throw new Error('Unexpected school board folder')
  return documentLinks(html, url, CPSB_PDF, source.allowedHosts).map(
    (doc): FoundDocument => ({
      url: doc.url,
      title: `${source.name} ${kind} ${doc.title.replace(CPSB_PREFIX, '')}`,
      recordKind: kind === 'Minutes' ? 'minutes' : 'agenda',
      ...(doc.publishedDate && { meetingDay: doc.publishedDate }),
    }),
  )
}

export function granicus(
  body:
    | 'Calcasieu Parish Police Jury'
    | 'Calcasieu Parish Planning and Zoning Board',
): Discover {
  const match =
    body === 'Calcasieu Parish Police Jury' ? GRANICUS_JURY : GRANICUS_PLANNING
  return async (source, _now, report) => {
    const html = await page(source, source.rootUrl)
    const docs: FoundDocument[] = []
    for (const [row] of html.matchAll(GRANICUS_ROW)) {
      const cells = tableCells(row)
      if (stripHtml(cells[0]?.[1] ?? '').replace(EVENT_PREFIX, '') !== body)
        continue
      const day = extractPublishedDate(
        '',
        stripHtml(cells[1]?.[1] ?? '').replace(SLASH_SPACE, '/'),
      )
      if (!day) {
        report('Unrecognized Granicus meeting date')
        continue
      }
      for (const doc of documentLinks(
        row,
        source.rootUrl,
        match,
        source.allowedHosts,
      )) {
        docs.push({
          url: doc.url,
          title: `${body} ${doc.title} ${day}`,
          recordKind: 'agenda',
          meetingDay: day,
        })
      }
    }
    return docs
  }
}

export function civicSupplement(tenant: string, title: RegExp): Discover {
  return async (source, now, report) => {
    const docs = await listDocuments(
      source,
      {
        kind: 'civicclerk_json',
        label: source.name,
        tenant,
        eventFilter: /^One Time Event$/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
      now,
      report,
      true,
    )
    return docs.filter((doc) => title.test(doc.title))
  }
}

export function lafayetteEvents(body: RegExp): Discover {
  return async (source, now, report) => {
    const events = new Map<string, string>()
    const year = now.getUTCFullYear()
    for (const offset of [0, -1, 1, -2]) {
      const date = new Date(Date.UTC(year, now.getUTCMonth() + offset, 1))
      const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
      const url = `${source.rootUrl}?StartDate=${mm}/01/${date.getUTCFullYear()}`
      try {
        const html = await page(source, url)
        if (!LAF_VIEW.test(html)) throw new Error('Missing month view')
        for (const doc of documentLinks(
          html,
          url,
          LAF_DETAIL_LINK,
          source.allowedHosts,
        )) {
          const m = LAF_DETAIL_PATH.exec(new URL(doc.url).pathname)
          if (m && body.test(m[2]) && extractPublishedDate('', m[1]) === m[1]) {
            events.set(doc.url, m[1])
          }
        }
      } catch (error) {
        report(`Calendar ${url}: ${String(error)}`)
      }
    }
    const docs: FoundDocument[] = []
    const recent = [...events.entries()].sort((a, b) =>
      b[1].localeCompare(a[1]),
    )
    if (recent.length > 6) report('Calendar detail limit reached')
    for (const [url, day] of recent.slice(0, 6)) {
      docs.push(
        ...(await safePart(
          async () => {
            const html = await page(source, url)
            const parent = new URL(url).pathname.toLowerCase() + '/'
            return documentLinks(html, url, LAF_ATTACH, source.allowedHosts)
              .filter(
                (doc) =>
                  new URL(doc.url).pathname.toLowerCase().startsWith(parent) &&
                  !LAF_SKIP.test(doc.title),
              )
              .map((doc): FoundDocument => {
                const minutes = MINUTES_RE.test(doc.title)
                const meetingDay = minutes
                  ? extractPublishedDate(
                      '',
                      doc.title
                        .replaceAll('_', ' ')
                        .replace(SPACE_DATE, '$1/$2/$3'),
                    )
                  : day
                return {
                  url: doc.url,
                  title: `${source.name} ${doc.title}`,
                  recordKind: minutes
                    ? 'minutes'
                    : AGENDA_RE.test(doc.title)
                      ? 'agenda'
                      : 'other',
                  ...(meetingDay
                    ? { meetingDay, publishedDate: meetingDay }
                    : { dateConflict: true as const }),
                }
              })
          },
          report,
          url,
        )),
      )
    }
    return docs
  }
}

export const sulphurCouncilMinutes: Discover = async (source, _now, report) => {
  const html = await page(source, source.rootUrl)
  const docs: FoundDocument[] = []
  const archive: string[] = []
  for (const [row] of tableRows(html)) {
    for (const doc of documentLinks(
      row,
      source.rootUrl,
      CIVIC_LINK,
      source.allowedHosts,
    )) {
      const path = new URL(doc.url).pathname
      if (PREV_VERSIONS.test(path)) {
        if (archive.length < 3) archive.push(doc.url)
        continue
      }
      const minutes = PATH_MINUTES.test(path)
      const resolutions = RESOLUTIONS_TITLE.test(doc.title)
      if (!minutes && !resolutions) continue
      const revised = AMENDED_DAY.exec(stripHtml(row))
      const day = extractPublishedDate(doc.url, '')
      docs.push({
        url: doc.url,
        title:
          `${source.name} ${minutes ? 'minutes' : doc.title} ${day ?? ''}`.trim(),
        recordKind: minutes ? 'minutes' : 'other',
        ...(day && { meetingDay: day }),
        ...(!minutes &&
          revised && { revisedDay: extractPublishedDate('', revised[1]) }),
      })
    }
  }
  for (const url of archive) {
    docs.push(
      ...(await safePart(
        async () => {
          const versions = await page(source, url)
          const expectedDay = extractPublishedDate(url, '')
          return documentLinks(
            versions,
            url,
            CIVIC_ARCHIVED,
            source.allowedHosts,
          )
            .filter(
              (doc) => doc.publishedDate && doc.publishedDate === expectedDay,
            )
            .map((doc): FoundDocument => {
              const minutes = ARCHIVED_MINUTES.test(doc.url)
              return {
                url: doc.url,
                title: `${source.name} previous ${minutes ? 'minutes' : 'agenda'} ${doc.publishedDate}`,
                meetingDay: doc.publishedDate,
                recordKind: minutes ? 'minutes' : 'agenda',
              }
            })
        },
        report,
        url,
      )),
    )
  }
  return docs
}

export const schoolBudgets: Discover = async (source) => {
  let html: string
  try {
    html = await page(source, source.rootUrl, { headers: PUBLIC_HEADERS })
  } catch {
    html = await page(
      source,
      'https://www.cpsb.org/fs/elements/158880?element_id=158880&page_id=10158',
      { headers: PUBLIC_HEADERS },
    )
  }
  return documentLinks(
    html,
    source.rootUrl,
    CPSB_BUDGET_PDF,
    source.allowedHosts,
  )
}

export function permitRegister(applicant: string): Discover {
  const prefix = applicant.toLowerCase()
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const rows = tableRows(html)
      .map((row) => tableCells(row[1]).map((cell) => stripHtml(cell[1])))
      .filter((cells) => cells.length > 0)
    if (
      !rows.length ||
      rows.some(
        (cells) =>
          !cells[0].toLowerCase().startsWith(prefix) ||
          !LDEQ_AI.test(cells[1]) ||
          !cells[3] ||
          !cells[4] ||
          !extractPublishedDate('', cells[6] ?? ''),
      )
    ) {
      throw new Error(
        'Unexpected or mixed applicant results in the LDEQ register',
      )
    }
    return [
      {
        url: source.rootUrl,
        title: source.name,
        recordKind: 'other',
        dateConflict: true,
      },
    ]
  }
}
