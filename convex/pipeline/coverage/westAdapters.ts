import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import type { ExtraSource } from './types'

type Discover = NonNullable<ExtraSource['discover']>
type Report = Parameters<Discover>[2]

// Only the Finalsite directories need a different request. Identify the reader
// on those endpoints. The normal document reader fetches the linked PDFs.
const identified = {
  'User-Agent': 'PublicParish/1.0 (+https://www.publicparish.com/)',
  Accept: 'text/html,application/xhtml+xml',
}
async function page(source: SourceConfig, url: string, init: RequestInit = {}) {
  const { response, finalUrl } = await fetchAllowed(
    url,
    { headers: { 'User-Agent': USER_AGENT }, ...init },
    source.allowedHosts,
    12_000,
  )
  if (!response.ok || response.status === 206) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`Listing HTTP ${response.status} at ${url}`)
  }
  const body = new TextDecoder().decode(
    await readBoundedBytes(response, finalUrl, 2 * 1024 * 1024),
  )
  if (!body.trim() || BLOCKED_PAGE.test(body))
    throw new Error(`Missing or blocked listing at ${url}`)
  return body
}

function clean(s: string) {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

// A broken child should leave the other records visible and the run partial.
async function part(
  read: () => Promise<FoundDocument[]>,
  report: Report,
  label: string,
) {
  try {
    const docs = await read()
    if (!docs.length) report(`No matching records for ${label}`)
    return docs
  } catch (error) {
    report(`${label}: ${String(error)}`)
    return []
  }
}

export const calcasieuSchool: Discover = async (source, now, report) => {
  const found: FoundDocument[] = []
  for (const kind of ['Agendas', 'Minutes'] as const) {
    const url = source.rootUrl + '/boardmeeting' + kind.toLowerCase()
    found.push(
      ...(await part(
        async () => {
          let html: string
          try {
            html = await page(source, url, { headers: identified })
          } catch (error) {
            // A directory can fail while the district's public current-year
            // resource element is still available. Never carry its ID into a new year.
            const day = now.toISOString().slice(0, 10)
            if (day < '2026-07-01' || day >= '2027-07-01') throw error
            try {
              // Opening one panel leaves the companion year's folder index in the board page.
              const companion = kind === 'Agendas' ? '1834' : '1833'
              html = await page(
                source,
                source.rootUrl + '/~resource-collection/' + companion,
                { headers: identified },
              )
            } catch {
              report(String(error))
              return kind === 'Agendas'
                ? schoolFolder(source, '155575', '1833', 'Agenda')
                : schoolFolder(source, '155579', '1834', 'Minutes')
            }
          }
          // Each school year gets its own IDs. Use the current folder in the
          // district's index and the element that the main board page loads.
          const startYear =
            now.getUTCFullYear() - (now.getUTCMonth() < 6 ? 1 : 0)
          const collection = [
            ...html.matchAll(
              /<button\b[^>]*data-collection-name="(\d{4})-\d{4} (Agendas|Minutes)"[^>]*data-resource-collection-id="(\d+)"/g,
            ),
          ].find((m) => m[2] === kind && Number(m[1]) === startYear)?.[3]
          if (!collection) throw new Error('Missing school-year folder')
          return schoolFolder(
            source,
            kind === 'Agendas' ? '155575' : '155579',
            collection,
            kind === 'Agendas' ? 'Agenda' : 'Minutes',
          )
        },
        report,
        kind,
      )),
    )
  }
  return found
}

export function schoolCommittee(id: number): Discover {
  return (source) => schoolFolder(source, '155575', String(id), 'Agenda')
}

async function schoolFolder(
  source: SourceConfig,
  element: string,
  folder: string,
  kind: 'Agenda' | 'Minutes',
) {
  const url = `https://www.cpsb.org/fs/elements/${element}?element_id=${element}&page_id=10162&resource_collection=${folder}`
  const html = await page(source, url, { headers: identified })
  if (!html.includes(`data-resource-collection-id="${folder}"`))
    throw new Error('Unexpected school board folder')
  return documentLinks(
    html,
    url,
    /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/cpsborg\/\S+\.pdf /i,
    source.allowedHosts,
  ).map((doc): FoundDocument => ({
    url: doc.url,
    title: `${source.name} ${kind} ${doc.title.replace(/^.*?(?=20\d\d-)/, '')}`,
    recordKind: kind === 'Minutes' ? 'minutes' : 'agenda',
    ...(doc.publishedDate && { meetingDay: doc.publishedDate }),
  }))
}

export function granicus(
  body:
    | 'Calcasieu Parish Police Jury'
    | 'Calcasieu Parish Planning and Zoning Board',
): Discover {
  return async (source, _now, report) => {
    const html = await page(source, source.rootUrl)
    const docs: FoundDocument[] = []
    // View 2 mixes multiple authorities. View 3 contains committee meetings
    // and the registry already takes its archived clip agendas.
    const match =
      body === 'Calcasieu Parish Police Jury'
        ? /\/AgendaViewer\.php\?view_id=3&event_id=\d+ |\/calcasieuparishla\/[\w-]+\.pdf Agenda Packet/i
        : /\/AgendaViewer\.php\?view_id=2&(?:clip|event)_id=\d+ |\/calcasieuparishla\/[\w-]+\.pdf Agenda Packet/i
    for (const [row] of html.matchAll(
      /<tr\b[^>]*class="listingRow"[^>]*>[\s\S]*?<\/tr>/gi,
    )) {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      if (
        clean(cells[0]?.[1] ?? '').replace(/^(?:Event|Meeting),\s*/i, '') !==
        body
      )
        continue
      const day = extractPublishedDate(
        '',
        clean(cells[1]?.[1] ?? '').replace(/\s*\/\s*/g, '/'),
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

// The event name "One Time Event" alone does not establish who met.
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

// State notices use the same "Notice" link text for every jurisdiction. The
// adjacent timestamp belongs to the state index. It is not a meeting day.
export function notices(authority: string): Discover {
  return async (source, _now, report) => {
    const html = await page(source, source.rootUrl)
    const docs: FoundDocument[] = []
    for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      if (clean(cells[0]?.[1] ?? '').toLowerCase() !== authority.toLowerCase())
        continue
      const hint = extractPublishedDate('', clean(cells[1]?.[1] ?? ''))
      const fileCell = cells[2]?.[1] ?? ''
      const links = documentLinks(
        fileCell,
        source.rootUrl,
        /^https:\/\/www\.doa\.la\.gov\/media\/[\w-]+\/\S+\.pdf /i,
        source.allowedHosts,
      )
      if (!links.length)
        report(`Unsupported or missing notice for ${authority}`)
      for (const doc of links) {
        const label = /title="([^"]+)"/i.exec(fileCell)?.[1]
        docs.push({
          url: doc.url,
          title: `${source.name} notice · ${label ? clean(label) : doc.title}`,
          ...(hint && { publishedDate: hint }),
        })
      }
    }
    return docs.reverse()
  }
}

type BoardRow = {
  date?: string
  fname?: string
  fpath?: string
  uri?: string
  label?: string
}

// The board portal migrated in 2026. Each public entity has a numeric ID for
// lookups, a folder GUID, and an older numeric prefix on legacy minutes.
export function board(
  id: number,
  folder: string,
  legacy: number,
  feeds: ('Notices' | 'Minutes')[],
): Discover {
  return async (source, _now, report) => {
    const docs: FoundDocument[] = []
    for (const feed of feeds) {
      docs.push(
        ...(await part(
          async () => {
            const endpoint = `https://doaboardsandcomms.la.gov/Entity/${feed}_JSON`
            const body: unknown = JSON.parse(
              await page(source, endpoint, {
                method: 'POST',
                body: `id=${id}`,
                headers: {
                  'User-Agent': USER_AGENT,
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
              }),
            )
            const rows: unknown =
              typeof body === 'string' ? JSON.parse(body) : body
            if (!Array.isArray(rows))
              throw new Error('Unexpected board response')
            const out: FoundDocument[] = []
            for (const row of rows.slice(0, 12) as (BoardRow | null)[]) {
              if (!row || typeof row !== 'object') {
                report('Invalid board row')
                continue
              }
              const path = row.fpath || row.uri
              const minutes = feed === 'Minutes'
              const prefix = `/Files/Entity/${folder}/${minutes ? 'Minutes' : 'Notice'}/`
              const old = `https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/Meeting${feed}/${legacy}_`
              const date = row.date
              if (
                typeof path !== 'string' ||
                typeof date !== 'string' ||
                extractPublishedDate('', date) !== date ||
                !/\.pdf$/i.test(path) ||
                !(path.startsWith(prefix) || path.startsWith(old))
              ) {
                report(`No usable ${feed} PDF on ${date}`)
                continue
              }
              const url = new URL(path, source.rootUrl)
              if (!(
                url.pathname.startsWith(prefix) || url.href.startsWith(old)
              )) {
                report('Unexpected board path')
                continue
              }
              const name = String(row.fname || row.label || '').replace(
                /\.pdf$/i,
                '',
              )
              out.push({
                url: url.href,
                title:
                  `${source.name} ${minutes ? 'minutes' : 'notice'} ${date} ${name}`.trim(),
                meetingDay: date,
                recordKind: minutes ? 'minutes' : 'agenda',
              })
            }
            return out
          },
          report,
          feed,
        )),
      )
    }
    return docs
  }
}

// The calendar links to meeting pages, not to their attachments. Each source
// only follows events for the body in its slug. Council event attachments are
// annual schedules, so those stay with the existing OnBase source.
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
        if (!/\/default\/(?:Detail|Month)/i.test(html))
          throw new Error('Missing month view')
        for (const doc of documentLinks(
          html,
          url,
          /\/default\/Detail\/20\d\d-/i,
          source.allowedHosts,
        )) {
          const path = new URL(doc.url).pathname
          const m =
            /^\/default\/Detail\/(20\d\d-\d\d-\d\d)-\d{4}-([^/]+)$/i.exec(path)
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
        ...(await part(
          async () => {
            const html = await page(source, url)
            const parent = new URL(url).pathname.toLowerCase()
            return documentLinks(
              html,
              url,
              /\/default\/Detail\/[^/ ]+\/[\da-f-]{36} /i,
              source.allowedHosts,
            )
              .filter((doc) =>
                new URL(doc.url).pathname
                  .toLowerCase()
                  .startsWith(parent + '/'),
              )
              .filter(
                (doc) => !/schedule|cancelled for the year/i.test(doc.title),
              )
              .map((doc): FoundDocument => {
                const minutes = /minutes/i.test(doc.title)
                // Minutes are often for the previous month. The parent event
                // cannot supply a missing date for them.
                const meetingDay = minutes
                  ? extractPublishedDate(
                      '',
                      doc.title
                        .replace(/_/g, ' ')
                        .replace(/(\d{1,2}) (\d{1,2}) (20\d{2})/, '$1/$2/$3'),
                    )
                  : day
                return {
                  url: doc.url,
                  title: `${source.name} ${doc.title}`,
                  recordKind: minutes
                    ? 'minutes'
                    : /agenda/i.test(doc.title)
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

// Year blocks move independently on the two Wix pages. A global reversal
// returns the wrong year for both the council and planning commission.
export const scott: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const years = [...html.matchAll(/<h([24])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => ({ year: clean(m[2]), index: m.index }))
    .filter((h) => /^20\d\d$/.test(h.year))
  const groups = years
    .map(({ year, index }, i) => ({
      year,
      section: html.slice(index, years[i + 1]?.index),
    }))
    .sort((a, b) => b.year.localeCompare(a.year))
  return groups.slice(0, 2).flatMap(({ year, section }) =>
    documentLinks(
      section,
      source.rootUrl,
      /\/_files\/ugd\/66f8d9_[a-z0-9]+\.pdf .*(?:Agenda|Minut|Cancel)/i,
      source.allowedHosts,
      'desc',
    ).map((doc) => ({
      ...doc,
      title: `${source.name} ${year} ${doc.title}`,
    })),
  )
}

export function posts(post: RegExp, upload: RegExp): Discover {
  return async (source, _now, report) => {
    const html = await page(source, source.rootUrl)
    const entries = documentLinks(
      html,
      source.rootUrl,
      post,
      source.allowedHosts,
    )
    const docs: FoundDocument[] = []
    for (const { url, title } of entries.slice(0, 5)) {
      docs.push(
        ...(await part(
          async () => {
            const detail = await page(source, url)
            const day =
              extractPublishedDate('', title) ||
              extractPublishedDate(
                '',
                new URL(url).pathname
                  .split('/')
                  .filter(Boolean)
                  .at(-1)
                  ?.replaceAll('-', ' ') ?? '',
              )
            return documentLinks(detail, url, upload, source.allowedHosts).map(
              (doc): FoundDocument => ({
                url: doc.url,
                title: `${source.name} ${title} ${doc.title}`,
                ...(day && { meetingDay: day }),
                ...(/minutes/i.test(title)
                  ? { recordKind: 'minutes' }
                  : /agenda/i.test(title)
                    ? { recordKind: 'agenda' }
                    : {}),
              }),
            )
          },
          report,
          url,
        )),
      )
    }
    return docs
  }
}

// The Lake Charles Agenda Center interleaves boards on one page. Minutes
// often have image-only links. Read them in the context of their own section
// and retain prior files under their actual (different) archived URLs.
export function civicCenter(
  heading?: string,
  mode?: 'land' | 'council',
): Discover {
  return async (source, now, report) => {
    let html = await page(source, source.rootUrl)
    if (heading) {
      const sections = html.split(
        /<h2\b[^>]*aria-controls="category-panel-\d+"[^>]*>/i,
      )
      html =
        sections.slice(1).find((s) => clean(s.split('</h2>')[0]) === heading) ??
        ''
      if (!html) throw new Error('Missing Agenda Center category: ' + heading)
    }
    const docs: FoundDocument[] = []
    const archive: string[] = []
    for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const links = documentLinks(
        row,
        source.rootUrl,
        /\/AgendaCenter\/(?:ViewFile\/(?:Agenda|Minutes)|PreviousVersions)\/_\d{8}-\d+ /i,
        source.allowedHosts,
      )
      for (const doc of links) {
        const path = new URL(doc.url).pathname
        if (/\/PreviousVersions\//i.test(path)) {
          if (archive.length < 3) archive.push(doc.url)
          continue
        }
        // On Dec 17 item 269 was a byte-identical copy of zoning item
        // 268, whose only page is headed Board of Zoning Adjustment.
        if (mode === 'land' && path.endsWith('/Agenda/_12212026-269')) {
          if (now.toISOString().slice(0, 10) <= '2027-02-23')
            report('Land use item 269 links to the zoning agenda')
          continue
        }
        const minutes = /\/Minutes\//i.test(path)
        const resolutions = /Resolutions and Ordinances/i.test(doc.title)
        if (mode === 'council' && !minutes && !resolutions) continue
        const revised = /Amended\s+([a-z]+ \d{1,2},\s*20\d{2})/i.exec(
          clean(row),
        )
        const day = extractPublishedDate(doc.url, '')
        docs.push({
          url: doc.url,
          title:
            `${source.name} ${minutes ? 'minutes' : doc.title} ${day ?? ''}`.trim(),
          recordKind: minutes ? 'minutes' : resolutions ? 'other' : 'agenda',
          ...(day && { meetingDay: day }),
          ...(!minutes &&
            revised && { revisedDay: extractPublishedDate('', revised[1]) }),
        })
      }
    }
    for (const url of archive) {
      docs.push(
        ...(await part(
          async () => {
            const versions = await page(source, url)
            return documentLinks(
              versions,
              url,
              /\/AgendaCenter\/ViewFile\/Archived(?:Agenda|Minutes)\/_\d{8}-\d+ /i,
              source.allowedHosts,
            )
              .filter(
                (doc) =>
                  doc.publishedDate &&
                  doc.publishedDate === extractPublishedDate(url, ''),
              )
              .map((doc): FoundDocument => {
                const minutes = /\/ArchivedMinutes\//i.test(doc.url)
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
}

// The APC and library pages list months forward but move year blocks around.
// Prefer dates printed on links and filenames. The upload month alone and
// filenames without a day are not evidence of a posting or meeting date.
export function yearFiles(match: RegExp): Discover {
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const docs = documentLinks(html, source.rootUrl, match, source.allowedHosts)
    for (const doc of docs) {
      const file = new URL(doc.url).pathname.split('/').pop() ?? ''
      const named = file.replace(/%20|%2C|[-_]/gi, ' ')
      if (!doc.publishedDate)
        doc.publishedDate = extractPublishedDate('', named)
      const day = /(?:^|[^\d])(\d{1,2})[-_](\d{1,2})[-_](\d{2})(?!\d)/.exec(
        file,
      )
      if (!doc.publishedDate && day)
        doc.publishedDate = extractPublishedDate(
          '',
          `${day[1]}/${day[2]}/20${day[3]}`,
        )
    }
    return docs.sort((a, b) =>
      (b.publishedDate ?? '').localeCompare(a.publishedDate ?? ''),
    )
  }
}

// Calcasieu publishes some voted decisions as news releases. A separate
// public minutes viewer requires an anonymous session and is checked by hand.
export const parishNews: Discover = async (source, _now, report) => {
  const docs: FoundDocument[] = []
  for (const url of [source.rootUrl, source.rootUrl + '/-arch-1']) {
    try {
      const html = await page(source, url)
      const items = [
        ...html.matchAll(/<a\b[^>]*class="item-title"[^>]*>[\s\S]*?<\/a>/gi),
      ]
      if (!items.length) report('No news items at ' + url)
      for (const [anchor] of items) {
        const doc = documentLinks(
          anchor,
          url,
          /\/Home\/Components\/News\/News\/\d+\/252(?:\?arch=1)? .*(?:Police Jur(?:y|ors)|Council).*(?:Budget|Millage|Tax|Approv|Adopt|Contract|Award|Levy|Levies|Elected|Elects|Annual Financial|Rescind|Deni)/i,
          source.allowedHosts,
        ).at(0)
        if (!doc) continue
        const postedDay = extractPublishedDate(
          '',
          /published on ([\d/]+)/i.exec(anchor)?.[1] ?? '',
        )
        docs.push({
          url: doc.url,
          title: doc.title,
          recordKind: 'other',
          ...(postedDay && { postedDay }),
        })
      }
    } catch (error) {
      report(String(error))
    }
  }
  return docs
}

// The state notice opens an iCompass split-screen wrapper ending in .docx.
// The public /document/{id} view contains the agenda and the city's own
// links to minutes, proposals and staff reports. No account is required.
export const westlake: Discover = async (source, _now, report) => {
  const html = await page(source, source.rootUrl)
  const docs: FoundDocument[] = []
  const agendaIds = new Set<string>()
  for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    if (clean(cells[0]?.[1] ?? '').toLowerCase() !== 'city of westlake')
      continue
    const link =
      /href="https:\/\/cityofwestlake\.civicweb\.net\/document\/(\d+)\/[^"]*"/i.exec(
        cells[2]?.[1] ?? '',
      )
    if (link) agendaIds.add(link[1])
    else report('Unrecognized City of Westlake notice')
  }
  for (const id of [...agendaIds].slice(-4)) {
    const url = 'https://cityofwestlake.civicweb.net/document/' + id
    docs.push(
      ...(await part(
        async () => {
          const detail = await page(source, url)
          const council =
            /WESTLAKE CITY COUNCIL AGENDA\s+([a-z]+ \d{1,2},\s*20\d\d)/i.exec(
              clean(detail),
            )
          if (!council) throw new Error('Missing city council agenda')
          const day = extractPublishedDate('', council[1])
          if (!day) throw new Error('Missing city council date')
          const links = documentLinks(
            detail,
            url,
            /^https:\/\/cityofwestlake\.civicweb\.net\/document\/\d+ .*(?:minutes|ordinance|resolution|budget|engineering update|water & gas|financial report)/i,
            source.allowedHosts,
          )
          return [
            {
              url,
              title: 'Westlake City Council agenda ' + day,
              meetingDay: day,
              recordKind: 'agenda' as const,
            },
            ...links.map((doc): FoundDocument => {
              const minutes = /minutes/i.test(doc.title)
              const meetingDay = minutes
                ? extractPublishedDate('', doc.title)
                : day
              return {
                url: doc.url,
                title: 'Westlake City Council · ' + doc.title,
                recordKind: minutes ? 'minutes' : 'other',
                ...(meetingDay && { meetingDay }),
              }
            }),
          ]
        },
        report,
        url,
      )),
    )
  }
  if (agendaIds.size > 4) report('More than four Westlake notices')
  return docs
}

export const schoolBudgets: Discover = async (source) => {
  let html: string
  try {
    html = await page(source, source.rootUrl, { headers: identified })
  } catch {
    html = await page(
      source,
      'https://www.cpsb.org/fs/elements/158880?element_id=158880&page_id=10158',
      { headers: identified },
    )
  }
  return documentLinks(
    html,
    source.rootUrl,
    /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/cpsborg\/\S*(?:Budget|Millages)\S*\.pdf /i,
    source.allowedHosts,
  )
}

// This WordPress archive prints full notices and proceedings inline without
// per-entry links. Keep one versioned page, not a fabricated URL per meeting.
export const vermilionLibrary: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const items = [
    ...html.matchAll(
      /<h2\b[^>]*class="post-title entry-title"[^>]*>([\s\S]*?)<\/h2>/gi,
    ),
  ].map((m) => clean(m[1]))
  const notice = items.find((s) => /notice of public meeting/i.test(s))
  const minutes = items.find((s) => /proceedings for public meeting/i.test(s))
  if (!notice || !minutes)
    throw new Error('Expected inline library notices and proceedings')
  return [
    {
      url: source.rootUrl,
      title: `${source.name} · ${notice} · ${minutes}`,
      recordKind: 'other',
    },
  ]
}

// LDEQ publishes its notice register as a server-rendered table. EDMS viewer
// links return a separate JavaScript application, so capture the register
// itself. Publication, comment deadline and issue dates belong to each row.
export function permitRegister(applicant: string): Discover {
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
      .map((row) =>
        [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) =>
          clean(cell[1]),
        ),
      )
      .filter((cells) => cells.length > 0)
    if (
      !rows.length ||
      rows.some(
        (cells) =>
          !cells[0].toLowerCase().startsWith(applicant.toLowerCase()) ||
          !/^AI \d+$/.test(cells[1]) ||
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

// A rate table can be the only official schedule. Keep its original URL.
// News and footer dates do not establish the effective date of any tier.
export function rateSchedule(heading: RegExp): Discover {
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const text = clean(
      html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ''),
    )
    const start = text.search(heading)
    const schedule = start < 0 ? '' : text.slice(start, start + 4500)
    if (
      !/\$\s*\d+\.\d{2}/.test(schedule) ||
      !/\b(?:gallons?|gal|gals|per 000)\b/i.test(schedule)
    )
      throw new Error('Missing service rates or units')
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

// Each Erath card gives the meeting date in its heading. The link text
// is always "Download" and the upload month can be a month later.
export const erathMeetings: Discover = async (source, _now, report) => {
  const documents: FoundDocument[] = []
  for (const kind of ['agenda', 'minutes'] as const) {
    const url =
      kind === 'agenda'
        ? source.rootUrl
        : new URL('../meeting-minutes-custom/', source.rootUrl).href
    documents.push(
      ...(await part(
        async () => {
          const cards = (await page(source, url))
            .split(/<div\b[^>]*class="list-box"[^>]*>/i)
            .slice(1)
          const found: FoundDocument[] = []
          let missed = 0
          for (const card of cards) {
            const title = clean(
              /<h3\b[^>]*>([\s\S]*?)<\/h3>/i.exec(card)?.[1] ?? '',
            ).replace(/&#8211;/g, '-')
            const file = documentLinks(
              card,
              url,
              /\/wp-content\/uploads\/\d{4}\/\d{2}\/\S+\.pdf Download/i,
              source.allowedHosts,
            ).at(0)
            if (!file || !title.toLowerCase().startsWith(kind)) {
              missed++
              continue
            }
            const day = extractPublishedDate('', title)
            found.push({
              url: file.url,
              title,
              recordKind: kind,
              ...(day ? { meetingDay: day } : { dateConflict: true as const }),
            })
          }
          if (missed)
            report(`Erath ${kind} cards missing a title or PDF: ${missed}`)
          return found
        },
        report,
        url,
      )),
    )
  }
  return documents
}

// The hospital uses six-digit file prefixes, Westlake uses MT/SP and the
// water district misspells "minutes" on its special meeting. The links alone
// don't carry the record kind, so keep the series and check both dates.
export function datedFiles(
  groups: Partial<Record<'agenda' | 'minutes', RegExp>>,
): Discover {
  return async (source, _now, report) => {
    const html = await page(source, source.rootUrl)
    const found: FoundDocument[] = []
    for (const kind of ['agenda', 'minutes'] as const) {
      const match = groups[kind]
      if (!match) continue
      const links = documentLinks(
        html,
        source.rootUrl,
        match,
        source.allowedHosts,
      )
      if (!links.length) report('Missing ' + kind + ' from ' + source.rootUrl)
      for (const doc of links) {
        const file = new URL(doc.url).pathname.split('/').at(-1) ?? ''
        const short = /^(\d{1,2}\/\d{1,2}\/)(\d{2})\b/.exec(doc.title)
        const label = extractPublishedDate(
          '',
          short ? short[1] + '20' + short[2] : doc.title.split(' (')[0],
        )
        const stamp = /^(\d{2})(\d{2})(\d{2})[A-Za-z]/.exec(file)
        const filenameDay = stamp
          ? extractPublishedDate('', `20${stamp[1]}-${stamp[2]}-${stamp[3]}`)
          : extractPublishedDate('', file)
        const conflict = label && filenameDay && label !== filenameDay
        // The Westlake link says Aug 18, the path says Aug 17, and the
        // minutes themselves are from July. Never infer a date in this case.
        if (conflict) report('Conflicting dates for ' + doc.url)
        found.push({
          url: doc.url,
          title: doc.title,
          recordKind: kind,
          ...(label && !conflict
            ? { meetingDay: label }
            : { dateConflict: true as const }),
        })
      }
    }
    return found
  }
}
