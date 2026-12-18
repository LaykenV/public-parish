import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { fetchAllowed, USER_AGENT } from '../../sources/http'
import type { SourceConfig } from '../../sources/registry'
import {
  object,
  PUBLIC_AGENT,
  readListing,
  stripHtml,
  recentByDate as recent,
} from './shared'
import type { Discover, Report } from './shared'

const page = (source: SourceConfig, url: string, agent = USER_AGENT) =>
  readListing(source, url, {
    headers: {
      'User-Agent': agent,
      ...(agent === PUBLIC_AGENT && { Accept: 'text/html' }),
    },
    limit: 4 * 1024 * 1024,
  })

const DENHAM_JSON = /\blet\s+monthlyMinutes\s*=\s*(\[[^;]*\])\s*;/
const WORD_EXT = /\.docx?$/i
const DENHAM_PATH =
  /^\/Documents\/Meetings\/(Agendas|Minutes)\/(20\d\d)\/(\d{8})_[\w .()-]+\.pdf$/i
const ASP_DATE = /^\/Date\((\d{13})\)\/$/
const TR_ATTRS = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi
const DRIVE_DATA_ID = /\bdata-id="([a-zA-Z0-9_-]{20,90})"/
const DRIVE_PDF_LABEL = /aria-label="([^"]+) PDF Shared"/i
const DRIVE_SHORTCUT = /Shortcut to$/i
const DRIVE_DAY = /(?:^|\s)(\d{1,2})[-.](\d{1,2})[-.](\d{2}|20\d\d)(?!\d)/
const BUDGET_WORD = /\bbudget\b/i
const YEAR_RE = /20\d\d/
const MINUTES_PREFIX = /^minutes/i
const APSB_ANCHORS =
  /<a\b[^>]*\bdata-file-name="(?:Minutes|FinancialHighlights)[^"]+\.pdf"[^>]*>[\s\S]*?<\/a>/gi
const FINALSITE_VIEW = /\/fs\/resource-manager\/view\/[a-f0-9-]{36} /i
const APSB_CDN_PATH = /^\/images\/v\d+\/apsborg\/[^/]+\/[^/]+\.pdf$/i
const FIN_HIGHLIGHTS_PREFIX = /^financialhighlights/i
const OVA_DOC = /\/ova_doc\/[^/ ]+\/ /i
const WP_PDF = /\/wp-content\/uploads\/20\d\d\/\d\d\/[^ ]+\.pdf /i
const HAMMOND_POST = /\/hammond-city-council-agenda-[\w-]+\/ /i
const MAIN_TAG = /<main\b[^>]*>([\s\S]*?)<\/main>/i
const HAMMOND_ATTACH =
  /\/wp-content\/uploads\/20\d\d\/\d\d\/\d{1,2}[-.]\d{1,2}[-.]\d{2,4}[^ ]*\.pdf /i
const HAMMOND_MINUTES = /min(?:ut|tu)es/i
const SIMBLI_ROW =
  /MeetingGrid_sptxt_\d+_\d+['"]\s+title=['"]\d\d?\/\d\d?\/20\d\d\s+-/i
const ZACHARY_PDF =
  /\/6733b3b5f23ee9b5362a8864\/\S+\.pdf \d\d-\d\d-\d\d (?:agenda|minutes)/i
const CENTRAL_FOLDER = /"(\/documents\/[a-z\d%._/-]+\/\d+)"/gi
const CENTRAL_PDF =
  /"(https:\/\/files-backend\.assets\.thrillshare\.com\/documents\/asset\/uploaded_file\/3989\/Central\/[a-f\d-]{36}\/([\w.()%,-]+\.pdf)\?disposition=inline)"/gi
const CENTRAL_MEETING_TITLE = /\b(?:agenda|minutes|ad)\b/i
const CENTRAL_MINUTES = /\bminutes\b/i
const CENTRAL_DOT_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|20\d{2})\b/
const WALKER_PDF =
  /\/sites\/default\/files\/+(?:(?:january|february|march|april|may|june|july|august|september|october|november|december)(?:%20|-)20\d\d|\S+special\S*meeting\S*)\.pdf /i
const PDF_YEAR = /(20\d\d)\.pdf/i
const OCV_ROW =
  /"title":"([^"]{1,240})","date":\{[^}]{1,100}\},"type":"pdf","url":"([^"]+)"/gi
const OCV_URL =
  /^https:\/\/cdn\.myocv\.com\/ocvapps\/a128970754\/fileGalleries\/68829d97e8b4b43fb800e7e4\/[\w%.-]+\.pdf$/i
const MINUTES_RE = /minutes/i

// Denham's public calendar embeds JSON in its page. Use only named PDF files.
export function denham(authority: string): Discover {
  return async (source, _, report) => {
    const html = await page(source, source.rootUrl)
    const match = DENHAM_JSON.exec(html)
    if (!match) throw new Error('Missing Denham Springs meeting list.')
    const records: unknown = JSON.parse(match[1])
    if (!Array.isArray(records)) throw new Error('Invalid calendar.')
    const rows: FoundDocument[] = []
    for (const entry of records) {
      if (!object(entry) || entry.Type !== authority) continue
      for (const field of ['AgendaFilePath', 'FilePath'] as const) {
        const path = entry[field]
        if (
          path == null ||
          path === '' ||
          (typeof path === 'string' && WORD_EXT.test(path))
        )
          continue
        const kind = field === 'FilePath' ? 'minutes' : 'agenda'
        const file = typeof path === 'string' && DENHAM_PATH.exec(path)
        if (
          !file ||
          file[1] !== (kind === 'minutes' ? 'Minutes' : 'Agendas') ||
          !file[3].startsWith(file[2])
        ) {
          report('Unexpected Denham Springs file.')
          continue
        }
        const meetingDay = extractPublishedDate('', file[3])
        if (!meetingDay) {
          report('Missing meeting date on Denham Springs file.')
          continue
        }
        const timestamp =
          typeof entry.Date === 'string' && ASP_DATE.exec(entry.Date)
        if (
          timestamp &&
          new Date(Number(timestamp[1])).toISOString().slice(0, 10) !==
            meetingDay
        ) {
          report('Denham Springs file and calendar dates differ.')
          continue
        }
        rows.push({
          url: new URL(String(path), source.rootUrl).href,
          title: `${source.name} ${kind} (${meetingDay})`,
          meetingDay,
          recordKind: kind,
        })
      }
    }
    return recent(rows)
  }
}

function driveDocument(
  id: string,
  label: string,
  kind: 'agenda' | 'minutes' | 'budget',
): FoundDocument {
  const url = `https://drive.usercontent.google.com/download?id=${id}&export=download`
  if (kind === 'budget') return { url, title: label.replace(/^_/, '') }
  const date = DRIVE_DAY.exec(label)
  const meetingDay =
    date &&
    extractPublishedDate(
      '',
      `${date[1]}-${date[2]}-${date[3].length === 2 ? '20' : ''}${date[3]}`,
    )
  return {
    url,
    title: `Ponchatoula City Council ${kind} (${label})`,
    recordKind: kind,
    ...(meetingDay && { meetingDay }),
  }
}

// Drive's ordinary folder page renders only 50 items. The public embedded
// list includes additional files. Require the same folder and every
// first-page ID before using the additional rows.
async function embeddedFolder(
  source: SourceConfig,
  kind: 'agenda' | 'minutes',
  first: Map<string, FoundDocument>,
) {
  const folder = new URL(source.rootUrl).pathname.split('/').pop()
  const html = await page(
    source,
    'https://drive.google.com/embeddedfolderview?id=' + folder,
  )
  const title =
    kind === 'agenda' ? 'Council Meeting Agendas' : 'Council Meeting Minutes'
  if (
    !html.includes('<title>' + title + '</title>') ||
    !html.trimEnd().endsWith('</body></html>') ||
    /nextPageToken|load more|show more/i.test(html)
  )
    return
  const entries = html.split('<div class="flip-entry"').slice(1)
  if (entries.length <= first.size || entries.length >= 100) return
  const docs = new Map<string, FoundDocument>()
  for (const entry of entries) {
    const id = /^ id="entry-([\w-]{20,90})"/.exec(entry)?.[1]
    const label = /<div class="flip-entry-title">([^<]+\.pdf)<\/div>/i.exec(
      entry,
    )?.[1]
    if (
      !id ||
      !label ||
      docs.has(id) ||
      !entry.includes(
        'href="https://drive.google.com/file/d/' + id + '/view?usp=drive_web"',
      ) ||
      !entry.includes('/type/application/pdf"')
    )
      return
    const file = driveDocument(id, stripHtml(label), kind)
    if (first.has(id) && first.get(id)?.title !== file.title) return
    docs.set(id, file)
  }
  if ([...first.keys()].some((id) => !docs.has(id))) return
  return recent([...docs.values()])
}

export function driveFolder(kind: 'agenda' | 'minutes' | 'budget'): Discover {
  return async (source, _, report) => {
    const html = await page(source, source.rootUrl)
    const rows = new Map<string, FoundDocument>()
    let count = 0
    for (const row of html.matchAll(TR_ATTRS)) {
      const id = DRIVE_DATA_ID.exec(row[1])?.[1]
      if (!id) continue
      count++
      const label = DRIVE_PDF_LABEL.exec(row[2])?.[1].trim()
      if (!label) continue
      if (DRIVE_SHORTCUT.test(label)) {
        report('Drive shortcut requires separate review.')
        continue
      }
      if (kind !== 'budget' || BUDGET_WORD.test(label))
        rows.set(id, driveDocument(id, stripHtml(label), kind))
    }
    if (count >= 50) {
      if (kind !== 'budget' && count === rows.size) {
        try {
          const all = await embeddedFolder(source, kind, rows)
          if (all) return all
        } catch {
          // Keep the first page and flag the missing inventory below.
        }
      }
      report(
        'Drive returned only its first page. Check the rest of the folder.',
      )
    }
    if (kind === 'budget') {
      const year = (d: FoundDocument) => Number(YEAR_RE.exec(d.title)?.[0] ?? 0)
      return [...rows.values()].sort((a, b) => year(b) - year(a))
    }
    return recent([...rows.values()])
  }
}

// Finalsite uses UUID redirects on the district site. Resolve the canonical PDF.
function schoolFile(url: string): FoundDocument {
  const file = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
  const minutes = MINUTES_PREFIX.test(file)
  const meetingDay = minutes && extractPublishedDate('', file)
  return {
    url,
    title: 'Ascension Parish School Board ' + file,
    recordKind: minutes ? 'minutes' : 'other',
    ...(meetingDay && { meetingDay }),
  }
}

function decemberBoardFiles(now: Date): FoundDocument[] {
  const day = now.toISOString().slice(0, 10)
  if (day < '2026-11-30' || day > '2027-02-03') return []
  return [
    'v1796075401/apsborg/muzakznlgc1zfeffnk47/MinutesPolicy11-17-2026.pdf',
    'v1796075394/apsborg/xl8psctvexzvthtfk4ik/Minutes-PersonnelCommittee11-17-2026.pdf',
    'v1796075529/apsborg/br5igk2yvvnr9onztygp/FinancialHighlightsOCTOBER2026FINAL.pdf',
  ].map((path) => schoolFile('https://resources.finalsite.net/images/' + path))
}

export const ascensionSchools: Discover = async (source, now, report) => {
  const isBudget = source.category === 'budget'
  let listing = source.rootUrl
  let html: string
  try {
    html = await page(source, listing, PUBLIC_AGENT)
  } catch (failure) {
    if (isBudget) throw failure
    listing = 'https://apsborg.finalsite.com/about/board/board-agenda'
    try {
      html = await page(source, listing, PUBLIC_AGENT)
    } catch {
      report('The current school agenda could not be checked.')
      return decemberBoardFiles(now)
    }
  }
  const material = isBudget
    ? html
    : [...html.matchAll(APSB_ANCHORS)].map((m) => m[0]).join(' ')
  const links = documentLinks(
    material,
    listing,
    FINALSITE_VIEW,
    source.allowedHosts,
  )
  const rows: FoundDocument[] = []
  const limit = isBudget ? 2 : 6
  if (!isBudget && links.length > limit)
    report('More school attachments than the listing limit.')
  for (const link of links.slice(0, limit)) {
    try {
      const { response, finalUrl } = await fetchAllowed(
        link.url,
        { method: 'HEAD', headers: { 'User-Agent': PUBLIC_AGENT } },
        source.allowedHosts,
        8000,
      )
      const target = new URL(finalUrl)
      if (
        !response.ok ||
        target.hostname !== 'resources.finalsite.net' ||
        !APSB_CDN_PATH.test(target.pathname) ||
        target.search
      ) {
        report('School attachment did not resolve to a district PDF.')
        continue
      }
      const file = decodeURIComponent(target.pathname.split('/').pop() ?? '')
      const minutes = MINUTES_PREFIX.test(file)
      if (
        isBudget
          ? !BUDGET_WORD.test(file)
          : !minutes && !FIN_HIGHLIGHTS_PREFIX.test(file)
      ) {
        report('The linked school file has changed type.')
        continue
      }
      rows.push(schoolFile(finalUrl))
    } catch {
      report('Could not check a school attachment.')
    }
  }
  if (!isBudget && !rows.length) {
    report('No current school attachments resolved.')
    return decemberBoardFiles(now)
  }
  return recent(rows)
}

async function posts(
  source: SourceConfig,
  listing: string,
  match: RegExp,
  report: Report,
) {
  const html = await page(source, listing)
  const links = documentLinks(html, listing, match, source.allowedHosts)
  if (!links.length) report('No meeting posts found.')
  return links.slice(0, 4)
}

const bakerFiles = {
  agenda: [/\/Council-[\w-]*Agenda-[\d-]+\.pdf$/i, 'agenda'],
  minutes: [/\/Council-[\w-]*Minutes-[\d-]+\.pdf$/i, 'minutes'],
} as const

export function bakerPosts(
  ...categories: (keyof typeof bakerFiles)[]
): Discover {
  return async (source, _, report) => {
    const rows: FoundDocument[] = []
    for (const category of categories) {
      const [pattern, kind] = bakerFiles[category]
      try {
        const url = new URL(`/cat_doc/${category}/`, source.rootUrl).href
        const links = await posts(source, url, OVA_DOC, report)
        for (const post of links) {
          try {
            const html = await page(source, post.url)
            const docs = documentLinks(
              html,
              post.url,
              WP_PDF,
              source.allowedHosts,
            ).filter((d) => pattern.test(d.url))
            if (!docs.length) report(`Missing Baker ${category} file.`)
            for (const doc of docs) {
              rows.push({
                ...doc,
                title: post.title,
                recordKind: kind,
                ...(post.publishedDate && { meetingDay: post.publishedDate }),
              })
            }
          } catch {
            report(`Could not read a Baker ${category} post.`)
          }
        }
      } catch {
        report(`Missing Baker ${category} archive.`)
      }
    }
    return recent(rows)
  }
}

export const hammondCouncil: Discover = async (source, _, report) => {
  const links = await posts(source, source.rootUrl, HAMMOND_POST, report)
  const rows: FoundDocument[] = []
  for (const post of links) {
    const meetingDay = extractPublishedDate('', post.title)
    rows.push({
      ...post,
      recordKind: 'agenda',
      ...(meetingDay && { meetingDay }),
    })
    try {
      const html = await page(source, post.url)
      const main = MAIN_TAG.exec(html)?.[1] ?? ''
      const docs = documentLinks(
        main,
        post.url,
        HAMMOND_ATTACH,
        source.allowedHosts,
      )
      if (!docs.length || docs.length > 40)
        report('Check the Hammond meeting attachments.')
      for (const doc of docs.slice(0, 40)) {
        const minutes = HAMMOND_MINUTES.test(`${doc.url} ${doc.title}`)
        const captionDay =
          minutes && extractPublishedDate('', doc.title.split(' (')[0])
        const priorDay =
          captionDay && meetingDay && captionDay < meetingDay
            ? captionDay
            : undefined
        if (minutes && !priorDay)
          report('Confirm the date inside the Hammond minutes.')
        rows.push({
          url: doc.url,
          title: doc.title,
          recordKind: minutes ? 'minutes' : 'other',
          ...(priorDay
            ? { meetingDay: priorDay, publishedDate: priorDay }
            : minutes
              ? { dateConflict: true }
              : meetingDay
                ? { meetingDay }
                : {}),
        })
      }
    } catch {
      report('Could not read a Hammond meeting post.')
    }
  }
  return [...new Map(rows.map((doc) => [doc.url, doc])).values()]
}

export const simbliCalendar: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const id = new URL(source.rootUrl).searchParams.get('S')
  if (
    !id ||
    !html.includes(`ViewMeeting("${id}","`) ||
    !SIMBLI_ROW.test(html)
  ) {
    throw new Error('No public school meeting calendar.')
  }
  return [
    {
      url: source.rootUrl,
      title: source.name + ' meeting calendar and publication status',
      recordKind: 'other',
    },
  ]
}

export function zachary(body: RegExp): Discover {
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const files = documentLinks(
      html,
      source.rootUrl,
      ZACHARY_PDF,
      source.allowedHosts,
    )
    return recent(
      files
        .filter((d) => body.test(d.title.split(' (')[0]))
        .map((doc) => {
          const meetingDay = extractPublishedDate('', doc.title.slice(0, 8))
          return { ...doc, ...(meetingDay && { meetingDay }) }
        }),
    )
  }
}

function folders(html: string, pattern: RegExp) {
  const found = new Set<string>()
  for (const match of html.matchAll(CENTRAL_FOLDER)) {
    if (pattern.test(match[1])) found.add(match[1])
  }
  return [...found]
}

export function centralMeetings(section: string): Discover {
  const yearPattern = new RegExp(
    `^/documents/archives/${section}/20\\d\\d/\\d+$`,
  )
  const entryPattern = new RegExp(
    `^/documents/archives/${section}/20\\d\\d/[.\\d]+/\\d+$`,
  )
  return async (source, _, report) => {
    const root = await page(source, source.rootUrl)
    const year = folders(root, yearPattern).sort().pop()
    if (!year) throw new Error('Missing Central annual archive.')
    const html = await page(source, new URL(year, source.rootUrl).href)
    const entries = folders(html, entryPattern)
    const rows: FoundDocument[] = []
    for (const path of entries.slice(-4).reverse()) {
      const parts = path.split('/')
      const day = extractPublishedDate('', parts[parts.length - 2])
      try {
        const detail = await page(source, new URL(path, source.rootUrl).href)
        const files: FoundDocument[] = []
        for (const link of detail.matchAll(CENTRAL_PDF)) {
          const title = decodeURIComponent(link[2]).replace(/[_-]+/g, ' ')
          if (CENTRAL_MEETING_TITLE.test(title))
            files.push({ url: link[1], title })
        }
        if (!files.length) report('Empty Central meeting folder.')
        for (const doc of files) {
          const minutes = CENTRAL_MINUTES.test(doc.title)
          const printed = CENTRAL_DOT_DATE.exec(doc.title)
          const printedDay = printed
            ? extractPublishedDate(
                '',
                `${printed[1]}-${printed[2]}-${printed[3].length === 2 ? '20' : ''}${printed[3]}`,
              )
            : extractPublishedDate('', doc.title)
          const meetingDay = printedDay || (!minutes && day)
          if (day && printedDay && day !== printedDay)
            report('Check the date in the Central attachment.')
          rows.push({
            ...doc,
            recordKind: minutes ? 'minutes' : 'agenda',
            ...(meetingDay && { meetingDay }),
          })
        }
      } catch {
        report('Could not read a Central meeting folder.')
      }
    }
    return recent(rows)
  }
}

export const walker: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const files = documentLinks(
    html,
    source.rootUrl,
    WALKER_PDF,
    source.allowedHosts,
    'desc',
  )
  const year = (doc: FoundDocument) => Number(PDF_YEAR.exec(doc.url)?.[1] ?? 0)
  return files
    .sort((a, b) => year(b) - year(a))
    .map((doc) => ({ ...doc, recordKind: 'minutes' }))
}

export function livingstonCommission(label: RegExp): Discover {
  return async (source, _, report) => {
    const html = (await page(source, source.rootUrl))
      .replaceAll('\\"', '"')
      .replaceAll('\\u0026', '&')
    const rows: FoundDocument[] = []
    let missing = false
    for (const [, title, url] of html.matchAll(OCV_ROW)) {
      if (!label.test(title)) continue
      if (!OCV_URL.test(url)) {
        missing = true
        continue
      }
      const meetingDay = extractPublishedDate('', title)
      rows.push({
        url,
        title,
        recordKind: MINUTES_RE.test(title) ? 'minutes' : 'agenda',
        ...(meetingDay && { meetingDay }),
      })
    }
    if (missing) report('The current commission files lack permanent links.')
    return recent(rows)
  }
}
