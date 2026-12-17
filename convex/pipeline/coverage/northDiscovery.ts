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

type Loader = NonNullable<ExtraSource['discover']>
type Report = Parameters<Loader>[2]

const headers = { 'User-Agent': USER_AGENT }

async function readIndex(source: SourceConfig, url: string) {
  const { response, finalUrl } = await fetchAllowed(
    url,
    { headers },
    source.allowedHosts,
    15_000,
  )
  if (!response.ok || new URL(finalUrl).origin !== new URL(url).origin) {
    await response.body?.cancel()
    throw new Error(
      'Could not read listing at ' + url + ' (HTTP ' + response.status + ').',
    )
  }
  const html = new TextDecoder().decode(
    await readBoundedBytes(response, url, 2 * 1024 * 1024),
  )
  if (
    !html.trim() ||
    BLOCKED_PAGE.test(html) ||
    /<title>Client Challenge<\/title>/i.test(html)
  )
    throw new Error('Blocked or empty listing at ' + url)
  return html
}

// Keep successful siblings when a detail page or an annual index disappears.
async function collect(
  urls: string[],
  report: Report,
  read: (url: string) => Promise<FoundDocument[]>,
) {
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

// Part of Shreveport is in Bossier. Restrict the public search to council
// items named for shared agencies. Full text also matches mailing addresses.
// A meeting can have many appointments in one heading. Only take the link
// on the line that names the shared board, never a whole Shreveport packet.
export const sharedShreveport: Loader = async (source, now, report) => {
  const origin = 'https://shreveportla.primegov.com'
  const endpoint = origin + '/api/v2/PublicPortal/search'
  const date = (offset: number) => {
    const day = new Date(now.getTime() + offset * 86400000)
      .toISOString()
      .slice(0, 10)
    return day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
  }
  const body = new URLSearchParams({
    MeetingDateFrom: date(-365),
    MeetingDateTo: date(14),
    ItemTitle: 'Bossier',
    IsFromAdvanceSearch: 'true',
  })
  const { response, finalUrl } = await fetchAllowed(
    endpoint,
    {
      method: 'POST',
      body: body.toString(),
      headers: {
        ...headers,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
    },
    source.allowedHosts,
    15000,
  )
  if (!response.ok || finalUrl !== endpoint) {
    await response.body?.cancel()
    throw new Error('Shreveport public council search unavailable.')
  }
  const rows: unknown = JSON.parse(
    new TextDecoder().decode(
      await readBoundedBytes(response, endpoint, 1024 * 1024),
    ),
  )
  if (!Array.isArray(rows))
    throw new Error('Unexpected Shreveport search response.')
  const port = /Caddo[- ]Bossier Parishes Port Commission/i
  const tourism = /Visit Shreveport[- ]Bossier Board/i
  const docs: FoundDocument[] = []
  const pages = new Map<number, string>()
  if (rows.length > 40) report('More than 40 Bossier council search results.')
  for (const row of rows.slice(0, 40)) {
    if (
      row?.info !== 'Item' ||
      row.systemItemIsRestricted !== false ||
      typeof row.title !== 'string' ||
      !/(?:^| )City Council Meeting$/i.test(row.meetingTitle) ||
      !Number.isSafeInteger(row.id) ||
      !Number.isSafeInteger(row.meetingId) ||
      !Array.isArray(row.documentList)
    )
      continue
    const isPort = port.test(row.title)
    if (!isPort && !tourism.test(row.title)) continue
    const meetingDay =
      typeof row.meetingDate === 'string' &&
      extractPublishedDate('', row.meetingDate)
    const agenda = row.documentList.find(
      (doc: unknown) =>
        doc &&
        typeof doc === 'object' &&
        'templateName' in doc &&
        doc.templateName === 'HTML Agenda' &&
        'publishStatus' in doc &&
        doc.publishStatus === 1 &&
        'meetingId' in doc &&
        doc.meetingId === row.meetingId,
    )
    if (!meetingDay || !Number.isSafeInteger(agenda?.id) || agenda.id <= 0) {
      report('Missing published Shreveport agenda or date.')
      continue
    }
    const url =
      origin + '/Portal/Meeting?compiledMeetingDocumentFileId=' + agenda.id
    let page = pages.get(agenda.id)
    // A single inaccessible agenda can appear under many different items.
    if (page === '') continue
    if (!page) {
      if (pages.size >= 4) {
        report('More than four shared council agendas.')
        break
      }
      pages.set(agenda.id, '')
      try {
        page = await readIndex(source, url)
        pages.set(agenda.id, page)
      } catch {
        report('Could not read ' + url)
        continue
      }
    }
    // The item heading precedes its uniquely numbered attachment container.
    const position = page.indexOf('id="agenda_item_area_' + row.id + '"')
    const start = page.lastIndexOf('<h3', position)
    const end = page.indexOf('</h3>', start)
    if (position < 0 || start < 0 || end < 0 || end > position) {
      report('No matching council attachment section for ' + meetingDay)
      continue
    }
    const heading = page.slice(start, end)
    let files: FoundDocument[] = []
    if (isPort && port.test(heading)) {
      const block = page
        .slice(position, position + 20000)
        .split(/<h3\b|id="agenda_item_area_/i, 2)
      files = documentLinks(
        block[1] ?? '',
        url,
        /^https:\/\/shreveportla\.primegov\.com\/api\/compilemeetingattachmenthistory\/historyattachment\/\?historyId=[a-f\d-]{36} /i,
        source.allowedHosts,
      )
    } else if (!isPort) {
      const line = heading
        .split(/<br\s*\/?>/i)
        .find((part) => tourism.test(part))
      if (line)
        files = documentLinks(
          line,
          url,
          /^https:\/\/www\.shreveportla\.gov\/DocumentCenter\/View\/\d+\/[\w-]+ /i,
          source.allowedHosts,
        )
    }
    if (files.length !== 1) {
      report('Ambiguous shared council attachment for ' + meetingDay)
      continue
    }
    docs.push({
      url: files[0].url,
      title:
        'Shreveport City Council · ' +
        (isPort ? 'Caddo-Bossier port' : 'Visit Shreveport-Bossier board') +
        ' attachment · ' +
        meetingDay,
      meetingDay,
      recordKind: 'other',
    })
  }
  return docs
}

export function linkedFiles(detail: RegExp, file: RegExp, limit = 4): Loader {
  return async (source, _now, report) => {
    const index = await readIndex(source, source.rootUrl)
    const pages = documentLinks(
      index,
      source.rootUrl,
      detail,
      source.allowedHosts,
    )
    // The indexes are newest first. Include rescheduled notices and all
    // attachments for each meeting, even when the agenda is not yet posted.
    return collect(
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

// Each Elementor widget has its own oldest-first pagination. Page 1 of the
// other widget appears again on every page. A filename alone cannot tell an
// agenda from approved minutes ("Regular Meeting" occurs in both sections).
export const richwood: Loader = async (source, _now, report) => {
  const root = source.rootUrl
  const html = await readIndex(source, root)
  const docs: FoundDocument[] = []
  for (const kind of ['agenda', 'minutes'] as const) {
    const section = (page: string) => {
      const parts = page.split(/<h1\b[^>]*>\s*(Agendas|Minutes)\s*<\/h1>/i)
      if (
        parts.length !== 5 ||
        parts[1].toLowerCase() === parts[3].toLowerCase()
      )
        return ''
      const heading = kind === 'agenda' ? 'agendas' : 'minutes'
      return parts[1].toLowerCase() === heading ? parts[2] : parts[4]
    }
    const pager = documentLinks(
      section(html),
      root,
      /\?e-page-[a-f\d]+=\d+ /i,
      source.allowedHosts,
    )
    const pages = new Map<number, string>([[1, root]])
    for (const link of pager) {
      const url = new URL(link.url)
      const n = /^\?e-page-[a-f\d]+=(\d{1,3})$/i.exec(url.search)?.[1]
      if (n && url.origin + url.pathname === root)
        pages.set(Number(n), url.href)
    }
    const recent = [...pages.entries()]
      .sort(([a], [b]) => b - a)
      .slice(0, 2)
      .map(([, url]) => url)
    const found = await collect(recent, report, async (url) => {
      const body = section(url === root ? html : await readIndex(source, url))
      return documentLinks(
        body,
        url,
        /\/wp-content\/uploads\/[^ ]+\.pdf [a-z]+ \d+, 20\d\d/i,
        source.allowedHosts,
        'desc',
      ).map((doc) => ({
        ...doc,
        title: 'Town Council ' + kind + ' · ' + doc.title,
        recordKind: kind,
        meetingDay: doc.publishedDate,
      }))
    })
    docs.push(...found)
  }
  return docs
}

// Plain Dealing's scan dates can be weeks after the meeting. The December
// agenda and minutes both print "Tuesday, December 9, 2026" (a Wednesday).
// The index labels the revision Dec 4. Keep both records for manual review.
export const plainDealing: Loader = async (source, _now, report) => {
  const agendas = source.rootUrl
  const minutes = new URL('/minutes', agendas).href
  return collect([agendas, minutes], report, async (url) => {
    const kind = url === agendas ? 'agenda' : 'minutes'
    const match =
      kind === 'agenda'
        ? /\/documents\/396\/[^ ]+\.pdf .*Agenda/i
        : /\/documents\/396\/[^ ]+\.pdf .*Minutes/i
    return documentLinks(
      await readIndex(source, url),
      url,
      match,
      source.allowedHosts,
    ).map((file): FoundDocument => {
      const name = new URL(file.url).pathname.split('/').pop()
      const row = {
        title: file.title,
        url: file.url,
        recordKind: kind,
      } as const
      if (
        name === 'Scan12-04-2026-111022__1_.pdf' ||
        name === 'Scan12-14-2026-090822__1_.pdf'
      ) {
        report('Conflicting December 2026 council date on ' + file.url)
        return { ...row, dateConflict: true }
      }
      // The updated July minutes are labeled July 17. The meeting named
      // in their text and in the revised agenda took place July 14.
      const day =
        name === '20260717_July_14__2026_min_changes_by_DCD.pdf'
          ? '2026-07-14'
          : extractPublishedDate(
              '',
              file.title.replace(/ \([^()]+\.pdf\)$/i, ''),
            )
      return day ? { ...row, meetingDay: day } : { ...row, dateConflict: true }
    })
  })
}

// The council labels all links for 2026 with the 26th. In the files the
// December agenda is dated Dec 3, November's Nov 5. Keep only month and year.
export const woodworth: Loader = async (source) => {
  const html = await readIndex(source, source.rootUrl)
  return documentLinks(
    html,
    source.rootUrl,
    /^https:\/\/townofwoodworth\.com\/(?:agenda|townminutes)[a-z\d-]+\/ Town Meeting (?:Agenda|Minutes)\b/i,
    source.allowedHosts,
  ).map((doc) => ({
    url: doc.url,
    title: doc.title.replace(/([A-Za-z]+) \d{1,2}, (20\d\d)/, '$1 $2'),
  }))
}

function tableRows(html: string) {
  return html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)
}

function rowDay(row: string) {
  const firstCell = /<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(row)?.[1]
  return (
    firstCell &&
    extractPublishedDate('', firstCell.replace(/<[^>]*>|&nbsp;/gi, ' '))
  )
}

export const rapidesCommittees: Loader = async (source, now, report) => {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const years = [year]
  if (month < 2) years.push(year - 1)
  if (month === 11) years.unshift(year + 1)
  return collect(
    years.map((y) => 'https://rppj.com/' + y + '-police-jury-meetings/'),
    report,
    async (url) => {
      const docs: FoundDocument[] = []
      for (const [, row] of tableRows(await readIndex(source, url))) {
        for (const item of documentLinks(
          row,
          url,
          /\/uploads\/[^ ]+\.pdf (?:\w+ )*Committee Agenda\b/i,
          source.allowedHosts,
        )) {
          const day = rowDay(row)
          if (!day || !url.includes('/' + day.slice(0, 4) + '-')) {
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
      return docs
    },
  )
}

// Pineville publishes a link to a Municode viewer. Its download button uses
// this city's public library ID and the same hex node ID. No hostname,
// tenant, or arbitrary path is copied from a link or redirect.
function pinevilleFile(viewer: string) {
  const id =
    /^https:\/\/library\.municode\.com\/la\/pineville\/munidocs\/munidocs\?nodeId=([a-f\d]{13})$/i.exec(
      viewer,
    )?.[1]
  return (
    id &&
    'https://mcclibraryfunctions.azurewebsites.us/api/munidocDownload/31105/' +
      id +
      '/pdf'
  )
}

export const pinevilleCouncil: Loader = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const docs: FoundDocument[] = []
  for (const [, row] of tableRows(html)) {
    const items = documentLinks(
      row,
      source.rootUrl,
      / (?:Agenda|Minutes)$/i,
      source.allowedHosts,
    )
    for (const item of items) {
      const url = pinevilleFile(item.url)
      const day = rowDay(row)
      if (!url || !day) {
        report('Unrecognized Pineville meeting link or date.')
        continue
      }
      const kind = /^Agenda\b/i.test(item.title) ? 'agenda' : 'minutes'
      docs.push({
        url,
        title: 'Pineville City Council ' + kind + ' · ' + day,
        meetingDay: day,
        recordKind: kind,
      })
    }
    if (docs.length >= 30) break
  }
  return docs.slice(0, 30)
}

export const pinevilleNotices: Loader = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const records = documentLinks(
    html,
    source.rootUrl,
    /^https:\/\/www\.pineville\.net\/egov\/apps\/document\/center\.egov\?view=item&id=\d+ Public Notice\b/i,
    source.allowedHosts,
  ).slice(0, 8)
  const docs: FoundDocument[] = []
  for (const item of records) {
    try {
      // The city redirects to the viewer, whose HTML may be a browser check.
      // Only use its validated identifier. The PDF is checked by the reader.
      const { response, finalUrl } = await fetchAllowed(
        item.url,
        { headers },
        source.allowedHosts,
        10_000,
      )
      await response.body?.cancel()
      const url = pinevilleFile(finalUrl)
      if (!url) report('Unrecognized city notice redirect for ' + item.url)
      else docs.push({ url, title: item.title, recordKind: 'other' })
    } catch {
      report('Could not resolve ' + item.url)
    }
  }
  return docs
}

// The communications district uses a new WordPress page ID every year.
// Both lists use an identical month-only filename, e.g. November.pdf.
export const bossier911: Loader = async (source, now, report) => {
  const index = await readIndex(source, source.rootUrl)
  const links = documentLinks(
    index,
    source.rootUrl,
    /^https?:\/\/bossiercommunications\.org\/\?page_id=\d+ 20\d\d (?:BOARD MEETING MINUTES|MEETING AGENDAS)\b/i,
    source.allowedHosts,
  )
  const year = now.getUTCFullYear()
  const years = new Set([year, year - 1])
  const current = links.filter((item) =>
    years.has(Number(item.title.slice(0, 4))),
  )
  if (current.filter((item) => item.title.startsWith(String(year))).length < 2)
    report('Missing current 911 agenda or minutes index.')
  return collect(
    current
      .slice(-4)
      .reverse()
      .map((item) => item.url.replace(/^http:/, 'https:')),
    report,
    async (url) => {
      const html = await readIndex(source, url)
      return documentLinks(
        html,
        url,
        /^https?:\/\/bossiercommunications\.org\/(?:Agendas|Minutes)\/20\d\d\/[^ ]+\.pdf /i,
        source.allowedHosts,
        'desc',
      ).map((doc) => {
        const kind = /\/Minutes\//i.test(doc.url) ? 'minutes' : 'agenda'
        const y = /\/(20\d\d)\//.exec(doc.url)?.[1]
        return {
          url: doc.url.replace(/^http:/, 'https:'),
          title:
            'Communications District ' + kind + ' · ' + y + ' ' + doc.title,
          recordKind: kind,
        } satisfies FoundDocument
      })
    },
  )
}

// The 911 archive uses the same dates in three different columns. Some
// WordPress attachment links redirect to PDFs and have no file extension.
export const rapides911: Loader = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const sections = html.split(
    /<h4\b[^>]*>\s*Meeting (Notices|Agendas|Minutes)\s*<\/h4>/i,
  )
  const result: FoundDocument[] = []
  const kinds = new Set<string>()
  for (let i = 1; i + 1 < sections.length; i += 2) {
    const type = sections[i].toLowerCase()
    const listing = sections[i + 1].split(/<h[1-6]\b/i)[0]
    const files = documentLinks(
      listing,
      source.rootUrl,
      /^https:\/\/rapides911\.org\/(?:wp-content\/uploads\/20\d\d\/\d\d\/[\w.-]+\.pdf|[\w-]+\/) [a-z]+\s*(?:\d{1,2},\s*)?20\d\d\b/i,
      source.allowedHosts,
      'desc',
    )
    if (files.length) kinds.add(type)
    for (const file of files.slice(0, 24)) {
      const label = file.title
        .split(' (')[0]
        .replace(/^([a-z]+)(\d)/i, '$1 $2')
        .replace(/,(\d)/, ', $1')
      const day = extractPublishedDate('', label)
      result.push({
        url: file.url,
        title: 'Rapides 911 ' + type + ' · ' + label,
        recordKind: type === 'minutes' ? 'minutes' : 'agenda',
        ...(day && { meetingDay: day }),
      })
    }
  }
  if (kinds.size !== 3)
    report('Missing Rapides 911 notice, agenda or minutes section.')
  return result
}

// A single Wix page has two columns, each with repeated "January" to
// "December" links. The nearest year and heading determine the record kind.
export const redRiverLevee: Loader = async (source, now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const parts = html.split(/>\s*(20\d\d)\s+(Agendas|Minutes)\s*</i)
  const docs: FoundDocument[] = []
  const current = new Set<string>()
  for (let i = 1; i + 2 < parts.length; i += 3) {
    const year = Number(parts[i])
    if (year < now.getUTCFullYear() - 1 || year > now.getUTCFullYear() + 1)
      continue
    const kind = /^Agendas$/i.test(parts[i + 1]) ? 'agenda' : 'minutes'
    const links = documentLinks(
      parts[i + 2],
      source.rootUrl,
      /\/_files\/ugd\/2acf2e_[a-f\d]+\.pdf /i,
      source.allowedHosts,
      'desc',
    )
    if (year === now.getUTCFullYear() && links.length) current.add(kind)
    for (const item of links)
      docs.push({
        ...item,
        title: 'Levee District ' + kind + ' · ' + year + ' ' + item.title,
        recordKind: kind,
      })
  }
  if (current.size !== 2)
    report('Missing current levee district agenda or minutes section.')
  return docs
}

// The board's Wix links have only a meeting date and an opaque file ID.
// The dedicated minutes page includes special calls and one "April 11. 2023".
export const monroeMinutes: Loader = async (source, _now, report) => {
  const html = await readIndex(source, source.rootUrl)
  const links = documentLinks(
    html,
    source.rootUrl,
    /^https:\/\/www\.mcschools\.net\/_files\/ugd\/c49263_[a-f\d]+\.pdf (?:Special Called Meeting (?:on|-) )?[a-z]+ \d+[,.] 20\d\d\b/i,
    source.allowedHosts,
  )
  return links.map((link) => {
    const title = link.title
      .split(' (c49263_')[0]
      .replace(/(\d)\. (20\d\d)\b/, '$1, $2')
    const day = extractPublishedDate('', title)
    if (!day) report('Undated school minutes at ' + link.url)
    return {
      url: link.url,
      title: 'Monroe City School Board minutes · ' + title,
      recordKind: 'minutes',
      ...(day && { meetingDay: day, publishedDate: day }),
    }
  })
}

function publicDriveFile(url: string) {
  const id =
    /^https:\/\/drive\.google\.com\/file\/d\/([\w-]{20,60})\/view(?:\?usp=sharing)?$/.exec(
      url,
    )?.[1]
  if (!id) throw new Error('Unexpected public Drive link.')
  return (
    'https://drive.usercontent.google.com/download?id=' +
    id +
    '&export=download'
  )
}

// Some indexes require an interactive browser while their published PDFs
// are public. Retry the index each time. A cached URL may rescue a
// document for review, but cannot make a failed listing look healthy.
export function publishedFiles(
  match: RegExp,
  recovery: FoundDocument[],
  kind: 'agenda' | 'minutes' | 'other' = 'other',
): Loader {
  return async (source, _now, report) => {
    const docs = new Map<string, FoundDocument>()
    const root = source.rootUrl
    try {
      const page = await readIndex(source, root)
      const links = documentLinks(page, root, match, source.allowedHosts)
      if (!links.length)
        report('Source listing exposed no matching links at ' + root)
      if (links.length > 12)
        report('More than 12 matching documents at ' + root)
      for (const item of links.slice(0, 12)) {
        if (item.url.startsWith('https://drive.google.com/file/d/')) {
          const url = publicDriveFile(item.url)
          docs.set(url, { url, title: item.title, recordKind: kind })
          continue
        }
        if (
          item.url.startsWith(
            new URL(root).origin + '/fs/resource-manager/view/',
          )
        ) {
          // Keep the versioned PDF, not the school's mutable "current" link.
          try {
            const { response, finalUrl } = await fetchAllowed(
              item.url,
              { headers },
              source.allowedHosts,
              10_000,
            )
            await response.body?.cancel()
            const district =
              /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/(opsbnet|rpsbus)\/[\w-]+\/[^/?]+\.pdf$/i.exec(
                finalUrl,
              )?.[1]
            const expected = root.startsWith('https://www.opsb.net/')
              ? 'opsbnet'
              : 'rpsbus'
            if (!response.ok || district !== expected) {
              report('Could not resolve a district PDF at ' + item.url)
              continue
            }
            const doc = {
              ...item,
              url: finalUrl,
              recordKind: kind,
              ...(kind === 'minutes' &&
                item.publishedDate && { meetingDay: item.publishedDate }),
            }
            docs.set(finalUrl, doc)
          } catch {
            report('Could not resolve a district PDF at ' + item.url)
          }
        } else docs.set(item.url, { ...item, recordKind: kind })
      }
    } catch {
      report('Source listing unavailable at ' + root)
    }
    // Some indexes drop last month's file on replacement. Preserve the
    // verified examples with their original meeting days until backfilled.
    for (const doc of recovery) docs.set(doc.url, doc)
    return [...docs.values()]
  }
}

// The assessor dates notices by posting day and minutes by meeting day.
// Only the two notices whose agendas we read establish both dates.
const assessorUploads = 'https://bossierparishassessor.org/wp-content/uploads/'
const assessorFiles = publishedFiles(
  /^https:\/\/bossierparishassessor\.org\/wp-content\/uploads\/[^ ]+\.pdf [A-Za-z]+ \d{1,2}, 20\d\d (?:Notice|Minutes)$/i,
  [
    {
      url:
        assessorUploads +
        'Notice_HEARING-not-MEETING_2027-Budget-Website-Use-ONLY.doc12.15.26.pdf',
      title: 'December 14, 2026 notice and agenda for the 2027 budget hearing',
      recordKind: 'agenda',
      postedDay: '2026-12-14',
      meetingDay: '2026-12-15',
    },
    {
      url: assessorUploads + 'doc00015120261215100728.pdf',
      title: 'December 15, 2026 budget hearing minutes',
      recordKind: 'minutes',
      meetingDay: '2026-12-15',
    },
    {
      url: assessorUploads + 'Notice_Meeting-Website-Use-ONLY-8.14.26.pdf',
      title: 'August 14, 2026 notice and agenda for the millage meeting',
      recordKind: 'agenda',
      postedDay: '2026-08-14',
      meetingDay: '2026-08-17',
    },
    {
      url: assessorUploads + 'doc03091220260817144955.pdf',
      title: 'August 17, 2026 millage meeting minutes',
      recordKind: 'minutes',
      meetingDay: '2026-08-17',
    },
  ],
)

export const assessorMeetings: Loader = async (...args) => {
  const files = await assessorFiles(...args)
  return files.map((doc) => {
    if (doc.recordKind !== 'other') return doc
    // The HTML adapter appends a filename to short labels. Restrict dates
    // to the label, even if the filename contains a different date.
    const label = /^([A-Za-z]+ \d{1,2}, 20\d\d) (Notice|Minutes)\b/i.exec(
      doc.title,
    )
    if (!label) return doc
    const day = extractPublishedDate('', label[1])
    return label[2].toLowerCase() === 'minutes'
      ? { ...doc, recordKind: 'minutes', publishedDate: day, meetingDay: day }
      : { ...doc, publishedDate: day }
  })
}

// The sheriff links three official Drive viewers. The title of the millage
// PDF has the wrong year, so use the office's link labels without a date.
export const sheriffNotices: Loader = async (source, _now, report) => {
  const page = await readIndex(source, source.rootUrl)
  const items = documentLinks(
    page,
    source.rootUrl,
    /^https:\/\/drive\.google\.com\/file\/d\/[\w-]{20,60}\/view(?:\?usp=sharing)? (?:Public Hearing Meeting|Tax Millage|Budget Summary)$/i,
    source.allowedHosts,
  )
  const types = new Set<string>()
  const result: FoundDocument[] = []
  for (const item of items.slice(0, 6)) {
    const label = item.title.replace(/ \(view\)$/, '')
    types.add(label.toLowerCase())
    result.push({
      url: publicDriveFile(item.url),
      title: source.name + ' · ' + label,
      recordKind: /Budget Summary/i.test(label) ? 'other' : 'agenda',
    })
  }
  if (types.size !== 3)
    report('Missing a sheriff hearing, millage or budget link.')
  return result
}

// The state's index labels every link "Notice" and mixes authorities.
// The second cell dates the filing, not the meeting. Keep original and
// amended notices as separate files even on the same meeting day.
export function publishedNotices(authority: RegExp, file: RegExp): Loader {
  return async (source) => {
    const html = await readIndex(source, source.rootUrl)
    const docs: FoundDocument[] = []
    for (const [, row] of tableRows(html)) {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
        (cell) =>
          cell[1]
            .replace(/<[^>]+>|&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
      )
      if (!authority.test(cells[0] ?? '')) continue
      for (const link of documentLinks(
        row,
        source.rootUrl,
        /^https:\/\/www\.doa\.la\.gov\/media\/[\w-]+\/[\w.-]+\.(?:pdf|docx?) /i,
        source.allowedHosts,
      )) {
        const name = new URL(link.url).pathname.split('/').pop() ?? ''
        if (!file.test(name)) continue
        const compact = /(?<!\d)(\d{2})(\d{2})(20\d\d)(?!\d)/.exec(name)
        const day = compact
          ? extractPublishedDate(
              '',
              compact[1] + '/' + compact[2] + '/' + compact[3],
            )
          : extractPublishedDate(
              '',
              name.replace(/^([a-z]+)-(\d{1,2})-(20\d\d)\./i, '$1 $2, $3.'),
            )
        const filed = (cells[1] ?? '').replace(
          /^(\d{1,2}\/\d{1,2}\/)(\d{2})\b/,
          (_, md: string, yy: string) => md + '20' + yy,
        )
        const filing = extractPublishedDate('', filed)
        docs.push({
          url: link.url,
          title:
            source.name +
            ' · ' +
            name.replace(/\.(?:pdf|docx?)$/i, '').replaceAll('-', ' '),
          ...(day && { meetingDay: day }),
          ...(filing && { publishedDate: filing, postedDay: filing }),
          recordKind: 'agenda',
        })
      }
    }
    return docs.reverse()
  }
}

// The portal date for item 400 is Nov 24. Its meeting label, agenda and
// signed minutes all give Nov 16. Preserve uploaded/amended dates unchanged.
export const westMonroePlanning: Loader = async (source, now, report) => {
  const docs = await listDocuments(
    source,
    {
      kind: 'html',
      url: source.rootUrl,
      label: source.name,
      match: /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i,
    },
    now,
    report,
    true,
  )
  return docs.map((doc) =>
    /\/_11242026-400$/.test(doc.url)
      ? { ...doc, meetingDay: '2026-11-16', publishedDate: '2026-11-16' }
      : doc,
  )
}

// The new Boards and Commissions site mixes files in the entity's own
// folder with older links carrying a different numeric board ID. Some
// rows are calendar entries with no public document.
export function boardRecords(
  id: number,
  folder: string | undefined,
  legacy: number,
  feeds: ('Notices' | 'Minutes')[] = ['Notices', 'Minutes'],
): Loader {
  return async (source, now, report) => {
    const docs: FoundDocument[] = []
    const origin = 'https://doaboardsandcomms.la.gov'
    const horizon = new Date(now.getTime() + 45 * 86400000)
      .toISOString()
      .slice(0, 10)
    for (const feed of feeds) {
      const endpoint = origin + '/Entity/' + feed + '_JSON'
      try {
        const { response, finalUrl } = await fetchAllowed(
          endpoint,
          {
            method: 'POST',
            body: 'id=' + id,
            headers: {
              ...headers,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
          source.allowedHosts,
          15_000,
        )
        if (!response.ok || finalUrl !== endpoint) {
          await response.body?.cancel()
          report('Could not read the state ' + feed + ' listing.')
          continue
        }
        const text = new TextDecoder().decode(
          await readBoundedBytes(response, endpoint, 1024 * 1024),
        )
        const json: unknown = JSON.parse(text)
        const rows: unknown = typeof json === 'string' ? JSON.parse(json) : json
        if (!Array.isArray(rows)) throw new Error('Unexpected meeting list')
        const minutes = feed === 'Minutes'
        const prefix =
          folder &&
          '/Files/Entity/' +
            folder +
            '/' +
            (minutes ? 'Minutes' : 'Notice') +
            '/'
        const older =
          '/boardsandcommissions/Meeting' + feed + '/' + legacy + '_'
        let count = 0
        for (const row of rows.slice(0, 36)) {
          if (
            !row ||
            typeof row.date !== 'string' ||
            extractPublishedDate('', row.date) !== row.date
          ) {
            report('Undated entry on the state ' + feed + ' listing.')
            continue
          }
          if (row.date > horizon) continue
          const path: unknown = row.fpath || row.uri
          if (typeof path !== 'string' || !path) {
            if (count < 2)
              report('No state ' + feed + ' attachment for ' + row.date)
            continue
          }
          let url: URL
          try {
            url = new URL(path, origin)
          } catch {
            report('Malformed state attachment URL.')
            continue
          }
          const local =
            prefix &&
            url.origin === origin &&
            url.pathname.startsWith(prefix) &&
            /^[a-f\d-]{36}\.(?:pdf|docx?)$/i.test(
              url.pathname.slice(prefix.length),
            )
          const old =
            url.origin === 'https://wwwcfprd.doa.louisiana.gov' &&
            url.pathname.startsWith(older) &&
            /^[^/]+\.(?:pdf|docx?)$/i.test(url.pathname.slice(older.length))
          if (
            (!local && !old) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
          ) {
            report('Unrecognized state attachment for ' + row.date)
            continue
          }
          const name =
            typeof row.fname === 'string'
              ? row.fname
              : typeof row.label === 'string'
                ? row.label
                : ''
          // The May 13 Greater Ouachita "minutes" file is headed GOPC Agenda.
          const mislabeled =
            minutes && /\bagenda\b/i.test(name.replaceAll('_', ' '))
          if (mislabeled) report('Agenda filed as minutes for ' + row.date)
          const kind = minutes && !mislabeled ? 'minutes' : 'agenda'
          docs.push({
            url: url.href,
            title:
              source.name +
              ' ' +
              (minutes && !mislabeled ? 'minutes' : 'notice or agenda') +
              ' · ' +
              row.date +
              ' ' +
              name,
            meetingDay: row.date,
            recordKind: kind,
          })
          if (++count === 8) break
        }
        if (!count) report('No usable state ' + feed + ' records.')
      } catch {
        report('Failed to read ' + endpoint)
      }
    }
    return docs
  }
}
