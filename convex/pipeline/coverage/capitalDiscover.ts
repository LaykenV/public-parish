import { documentLinks, extractPublishedDate } from '../../sources/adapters'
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
const PUBLIC_AGENT = 'PublicParish/1.0 (+https://www.publicparish.com)'

async function page(source: SourceConfig, url: string, agent = USER_AGENT) {
  const { response } = await fetchAllowed(
    url,
    {
      headers: {
        'User-Agent': agent,
        ...(agent === PUBLIC_AGENT && { Accept: 'text/html' }),
      },
    },
    source.allowedHosts,
    12_000,
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Listing returned HTTP ${response.status}.`)
  }
  const bytes = await readBoundedBytes(response, url, 4 * 1024 * 1024)
  const text = new TextDecoder().decode(bytes)
  if (
    BLOCKED_PAGE.test(text.slice(0, 5000)) ||
    /<title>(?:Client Challenge|Pardon Our Interruption|Access Denied)|Incapsula incident ID/i.test(
      text.slice(0, 5000),
    )
  )
    throw new Error('Listing blocked.')
  return text
}

function recent(rows: FoundDocument[]) {
  const byUrl = new Map(rows.map((row) => [row.url, row]))
  const hint = (d: FoundDocument) => d.meetingDay ?? d.publishedDate ?? ''
  return [...byUrl.values()].sort((a, b) => hint(b).localeCompare(hint(a)))
}

function object(row: unknown): row is Record<string, unknown> {
  return !!row && typeof row === 'object' && !Array.isArray(row)
}

// Denham's public calendar embeds JSON in its page. A calendar entry can be
// a placeholder. Use only named files in that entry, including late minutes.
export function denham(authority: string): Discover {
  return async (source, _, report) => {
    const html = await page(source, source.rootUrl)
    const match = /\blet\s+monthlyMinutes\s*=\s*(\[[^;]*\])\s*;/.exec(html)
    if (!match) throw new Error('Missing Denham Springs meeting list.')
    const records: unknown = JSON.parse(match[1])
    if (!Array.isArray(records)) throw new Error('Invalid calendar.')
    const rows: FoundDocument[] = []
    for (const entry of records) {
      if (!object(entry) || entry.Type !== authority) continue
      for (const field of ['AgendaFilePath', 'FilePath']) {
        const path = entry[field]
        if (
          path == null ||
          path === '' ||
          (typeof path === 'string' && /\.docx?$/i.test(path))
        )
          continue
        const kind = field === 'FilePath' ? 'minutes' : 'agenda'
        const file =
          typeof path === 'string' &&
          /^\/Documents\/Meetings\/(Agendas|Minutes)\/(20\d\d)\/(\d{8})_[\w .()-]+\.pdf$/i.exec(
            path,
          )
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
          typeof entry.Date === 'string' &&
          /^\/Date\((\d{13})\)\/$/.exec(entry.Date)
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

// Springfield calls this public read-only endpoint after rendering its page.
// Its "Monthly Minutes" section can also contain hearing notices.
export const springfield: Discover = async (source, _, report) => {
  const data: unknown = JSON.parse(
    await page(source, source.rootUrl + '/GetAllMonthlyMinutes'),
  )
  if (!object(data) || !Array.isArray(data.monthlyMinutes))
    throw new Error('Missing Springfield archive.')
  const rows: FoundDocument[] = []
  for (const item of data.monthlyMinutes.flat()) {
    const path = object(item) && item.FilePath
    if (typeof path === 'string' && /\.docx?$/i.test(path)) continue
    if (
      typeof path !== 'string' ||
      !/^\/Documents\/MonthlyMinutes\/[^/\\?#]+\.pdf$/i.test(path)
    ) {
      report('Unexpected Springfield file.')
      continue
    }
    rows.push({
      url: new URL(path, source.rootUrl).href,
      title: path
        .slice(path.lastIndexOf('/') + 1)
        .replace(/\.pdf_[a-f\d-]+\.pdf$/i, ''),
    })
  }
  return rows
}

// The Drive pages expose server-rendered rows. Follow only public PDF
// files and named year folders. Never treat a shortcut or Word file as a PDF.
async function driveRows(source: SourceConfig, url: string, report: Report) {
  const html = await page(source, url)
  const rows: Array<{ id: string; name: string; folder: boolean }> = []
  let count = 0
  for (const row of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const id = /\bdata-id="([a-zA-Z0-9_-]{20,90})"/.exec(row[1])?.[1]
    if (!id) continue
    count++
    const label = /aria-label="([^"]+) PDF Shared"/i.exec(row[2])?.[1].trim()
    const folder = /aria-label="(20\d\d)(?: Minutes)? Shared folder"/i.exec(
      row[2],
    )?.[1]
    if (folder) rows.push({ id, name: folder, folder: true })
    else if (label && !/Shortcut to$/i.test(label))
      rows.push({ id, name: label, folder: false })
    else if (label) report('Drive shortcut requires separate review.')
  }
  if (count >= 50)
    report('Drive returned only its first page. Check the rest of the folder.')
  return rows
}

function driveUrl(id: string) {
  return (
    'https://drive.usercontent.google.com/download?id=' +
    id +
    '&export=download'
  )
}

function driveDay(label: string) {
  const date = /(?:^|\s)(\d{1,2})[-.](\d{1,2})[-.](\d{2}|20\d\d)(?!\d)/.exec(
    label,
  )
  return date
    ? extractPublishedDate(
        '',
        [date[1].padStart(2, '0'), date[2].padStart(2, '0'), date[3]].join('-'),
      )
    : undefined
}

export function driveFolder(
  kind: 'agenda' | 'minutes' | 'budget' | 'report',
): Discover {
  return async (source, _, report) => {
    const rows: FoundDocument[] = []
    for (const { id, name: label, folder } of await driveRows(
      source,
      source.rootUrl,
      report,
    )) {
      if (folder) continue
      const url = driveUrl(id)
      if (kind === 'budget' || kind === 'report') {
        const match = kind === 'budget' ? /\bbudget\b/i : /\breport\b/i
        if (match.test(label))
          rows.push({ url, title: label.replace(/^_/, '') })
        continue
      }
      const meetingDay = driveDay(label)
      rows.push({
        url,
        title: 'Ponchatoula City Council ' + kind + ' (' + label + ')',
        recordKind: kind,
        ...(meetingDay && { meetingDay }),
      })
    }
    if (kind === 'budget' || kind === 'report') {
      const year = (d: FoundDocument) =>
        Number(/20\d\d/.exec(d.title)?.[0] ?? 0)
      return rows.sort((a, b) => year(b) - year(a))
    }
    return recent(rows)
  }
}

// Downtown Hammond has one agenda tree and one minutes tree for each
// committee. Resolve at most two year folders on each side of New Year.
export function downtownHammond(minutes: string, body: RegExp): Discover {
  return async (source, now, report) => {
    const rows: FoundDocument[] = []
    const year = String(now.getUTCFullYear())
    const start = new Date(now.getTime() - 65 * 86400000).getUTCFullYear()
    const end = new Date(now.getTime() + 45 * 86400000).getUTCFullYear()
    const folderUrl = (id: string) =>
      'https://drive.google.com/drive/folders/' + id
    for (const kind of ['agenda', 'minutes'] as const) {
      try {
        const root = kind === 'agenda' ? source.rootUrl : folderUrl(minutes)
        const dirs = (await driveRows(source, root, report)).filter(
          (f) => f.folder && Number(f.name) >= start && Number(f.name) <= end,
        )
        if (!dirs.some((f) => f.name === year) || dirs.length > 2)
          report('Check the Downtown Hammond ' + kind + ' year folders.')
        for (const dir of dirs.slice(0, 2)) {
          const files = await driveRows(source, folderUrl(dir.id), report)
          if (!files.length) report('Empty Downtown Hammond year folder.')
          for (const file of files) {
            const wrongKind =
              kind === 'agenda' ? /\bmin(?:ute)?s\b/i : /\bagenda\b/i
            if (
              file.folder ||
              !body.test(file.name) ||
              wrongKind.test(file.name)
            ) {
              report('Check the Downtown Hammond folder and file titles.')
              continue
            }
            const day = driveDay(file.name)
            const conflict = !day || !day.startsWith(dir.name + '-')
            if (conflict) report('Check the date in the Downtown Hammond file.')
            rows.push({
              url: driveUrl(file.id),
              title: source.name + ' ' + file.name,
              recordKind: kind,
              ...(conflict ? { dateConflict: true } : { meetingDay: day }),
            })
          }
        }
      } catch {
        report('Could not check the Downtown Hammond ' + kind + ' folder.')
      }
    }
    return recent(rows)
  }
}

// Finalsite uses UUID redirects on the district site. Resolve the canonical
// district PDF without streaming it during discovery. The link caption can
// name the wrong committee, so retain the file's own name instead.
function schoolFile(url: string): FoundDocument {
  const file = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
  const minutes = /^minutes/i.test(file)
  const meetingDay = minutes && extractPublishedDate('', file)
  return {
    url,
    title: 'Ascension Parish School Board ' + file,
    recordKind: minutes ? 'minutes' : 'other',
    ...(meetingDay && { meetingDay }),
  }
}

// The agenda page is overwritten. These three public attachments from
// the December 1 agenda are a bounded backfill for that meeting only.
// A failed live check must remain visible even when the files are readable.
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
    // The school also publishes the same agenda on its Finalsite domain.
    listing = 'https://apsborg.finalsite.com/about/board/board-agenda'
    try {
      html = await page(source, listing, PUBLIC_AGENT)
    } catch {
      report('The current school agenda could not be checked.')
      return decemberBoardFiles(now)
    }
  }
  // An attachment headed “Minutes of School Board Meetings” is a board
  // policy. Match the filenames used by the minutes and the financial report.
  const material = isBudget
    ? html
    : [
        ...html.matchAll(
          /<a\b[^>]*\bdata-file-name="(?:Minutes|FinancialHighlights)[^"]+\.pdf"[^>]*>[\s\S]*?<\/a>/gi,
        ),
      ]
        .map((m) => m[0])
        .join(' ')
  const links = documentLinks(
    material,
    listing,
    /\/fs\/resource-manager\/view\/[a-f0-9-]{36} /i,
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
        !/^\/images\/v\d+\/apsborg\/[^/]+\/[^/]+\.pdf$/i.test(
          target.pathname,
        ) ||
        target.search
      ) {
        report('School attachment did not resolve to a district PDF.')
        continue
      }
      const file = decodeURIComponent(target.pathname.split('/').pop() ?? '')
      const minutes = /^minutes/i.test(file)
      if (
        isBudget
          ? !/budget/i.test(file)
          : !minutes && !/^financialhighlights/i.test(file)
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

// Five categories share the same archive template, including the site-wide
// council calendar. Only follow posts in the requested category and retain
// PDFs matching that body's filenames.
const bakerFiles = {
  agenda: [/\/Council-[\w-]*Agenda-[\d-]+\.pdf$/i, 'agenda'],
  minutes: [/\/Council-[\w-]*Minutes-[\d-]+\.pdf$/i, 'minutes'],
  'planning-and-zoning-commission': [
    /\/Planning-and-Zoning-Commission-Agenda-[\d-]+\.pdf$/i,
    'agenda',
  ],
  ordinance: [/\/Ordinance-20\d\d-\d+\.pdf$/i, 'order'],
  budgets: [/\/FY20\d\d-Budget-[\w-]+\.pdf$/i, 'other'],
} as const

export function bakerPosts(
  ...categories: (keyof typeof bakerFiles)[]
): Discover {
  return async (source, _, report) => {
    const rows: FoundDocument[] = []
    for (const category of categories) {
      const [pattern, kind] = bakerFiles[category]
      try {
        const url = new URL('/cat_doc/' + category + '/', source.rootUrl).href
        const links = await posts(source, url, /\/ova_doc\/[^/ ]+\/ /i, report)
        for (const post of links) {
          try {
            const html = await page(source, post.url)
            const docs = documentLinks(
              html,
              post.url,
              /\/wp-content\/uploads\/20\d\d\/\d\d\/[^ ]+\.pdf /i,
              source.allowedHosts,
            ).filter((d) => pattern.test(d.url))
            if (!docs.length) report('Missing Baker ' + category + ' file.')
            for (const doc of docs) {
              rows.push({
                ...doc,
                title: kind === 'other' ? doc.title : post.title,
                recordKind: kind,
                ...((kind === 'agenda' || kind === 'minutes') &&
                  post.publishedDate && { meetingDay: post.publishedDate }),
              })
            }
          } catch {
            report('Could not read a Baker ' + category + ' post.')
          }
        }
      } catch {
        report('Missing Baker ' + category + ' archive.')
      }
    }
    return recent(rows)
  }
}

// The sheriff's finance page links to the public WordPress API, but
// does not link to the hearing minutes. Ignore media upload timestamps.
export const ebrSheriff: Discover = async (source, _, report) => {
  const rows: FoundDocument[] = []
  const origin = new URL(source.rootUrl).origin
  for (const search of ['minutes', 'public notice']) {
    try {
      const url =
        origin +
        '/wp-json/wp/v2/media?search=' +
        encodeURIComponent(search) +
        '&mime_type=application%2Fpdf&per_page=30&_fields=source_url,title,date'
      const records: unknown = JSON.parse(await page(source, url))
      if (!Array.isArray(records)) throw new Error('Invalid media listing.')
      if (records.length >= 30)
        report('Checked only the first 30 sheriff uploads.')
      const before = rows.length
      for (const item of records.slice(0, 30)) {
        if (!object(item) || typeof item.source_url !== 'string') continue
        const link = item.source_url
        if (!link.startsWith(origin + '/wp-content/uploads/')) continue
        const file =
          /^\/wp-content\/uploads\/20\d\d\/\d\d\/([\w-]+\.pdf)$/i.exec(
            link.slice(origin.length),
          )?.[1]
        if (!file) continue
        const minutes = search === 'minutes'
        if (
          minutes
            ? !/^Minutes-(?:Budget|Millage)-Adoption-/i.test(file)
            : !/^(?:[\w-]*JAG[\w-]*)?Public[-_]Notice/i.test(file)
        )
          continue
        rows.push({
          url: link,
          title: source.name + ' ' + file,
          recordKind: minutes ? 'minutes' : 'other',
          // May 18 is the posting date. The meeting was May 19.
          ...(!minutes &&
            /Public-Notice-\d{1,2}-\d{1,2}-20\d\d/i.test(file) && {
              dateConflict: true,
            }),
        })
      }
      if (rows.length === before)
        report('No matching sheriff ' + search + ' files.')
    } catch {
      report('Could not check sheriff ' + search + ' files.')
    }
  }
  return rows
}

// The current solicitations are a readable HTML bulletin. In the separate
// opening log every link says "View Bid Results as Read". Keep each PDF
// with its own project. The log date can differ from the quotation date.
export const ebrPurchasing: Discover = async (source, _, report) => {
  const rows: FoundDocument[] = []
  try {
    const bulletin = await page(source, source.rootUrl)
    if (
      /divTableHead['"]>\s*Date:/i.test(bulletin) &&
      /divTableHead['"]>\s*Description:/i.test(bulletin)
    ) {
      rows.push({
        url: source.rootUrl,
        title: source.name + ' current bid notices',
        recordKind: 'other',
      })
    } else report('No current city-parish bid notices found.')
  } catch {
    report('Could not read the current city-parish bid list.')
  }
  try {
    const url = new URL('bidresults.asp', source.rootUrl).href
    const html = await page(source, url)
    const blocks = html
      .split(/<div class=['"]divTableHead['"]>\s*Date:\s*<\/div>/i)
      .slice(1)
    if (blocks.length > 600)
      report('More bid entries than the opening log limit.')
    const before = rows.length
    for (const block of blocks.slice(0, 600)) {
      if (!/loadbidresults\.asp/i.test(block)) continue
      const name =
        /Description:\s*<\/div>\s*<div class=['"]divTableCell['"]>([^<]+)<\/div>/i
          .exec(block)?.[1]
          .replace(/[\s\uFFFD]+/g, ' ')
          .trim()
      const docs = documentLinks(
        block,
        url,
        /\/dept\/purchase\/loadbidresults\.asp\?GetBid=\d+ /i,
        source.allowedHosts,
      )
      if (docs.length !== 1 || !name) {
        report('Could not associate a bid opening with one project.')
        continue
      }
      const title = 'Bid tabulation as read, ' + name.slice(0, 250)
      rows.push({
        url: docs[0].url,
        title,
        recordKind: 'other',
        // The description can include a pre-bid conference or addendum
        // date. Neither establishes when the tabulation was posted.
        ...(extractPublishedDate('', title) && { dateConflict: true }),
      })
    }
    if (rows.length === before) report('No bid opening files found.')
  } catch {
    report('Could not read the city-parish bid opening log.')
  }
  return rows
}

// The same month appears under two headings. Several filenames are just
// scanner counters. Keep the heading and committee caption with each PDF.
export const recreationDistrict: Discover = async (source, _, report) => {
  const html = await page(source, source.rootUrl)
  function section(heading: RegExp, recordKind: 'minutes' | 'agenda') {
    const start = heading.exec(html)
    const block = start
      ? html.slice(start.index + start[0].length).split(/<h[1-6]\b/i, 1)[0]
      : ''
    const docs = documentLinks(
      block,
      source.rootUrl,
      /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf /i,
      source.allowedHosts,
    )
    if (!docs.length)
      report('Missing recreation district ' + recordKind + ' links.')
    return docs.map((doc) => ({
      ...doc,
      title: doc.title + ' ' + recordKind,
      recordKind,
    }))
  }
  const minutes = section(/<h5\b[^>]*>\s*Meeting Minutes\s*<\/h5>/i, 'minutes')
  const agendas = section(/<h5\b[^>]*>\s*Agendas\s*<\/h5>/i, 'agenda')
  return interleave(agendas, minutes)
}

// Read from both newest-first sections on the first run.
function interleave(agendas: FoundDocument[], minutes: FoundDocument[]) {
  const rows: FoundDocument[] = []
  for (let i = 0; i < Math.max(agendas.length, minutes.length); i++) {
    if (agendas[i]) rows.push(agendas[i])
    if (minutes[i]) rows.push(minutes[i])
  }
  return rows
}

// Visit Baton Rouge uses the same link captions for its board, its
// committees and a separate public benefit corporation. Read the heading.
export function visitBatonRouge(authority: RegExp): Discover {
  return async (source, _, report) => {
    const html = await page(source, source.rootUrl)
    const rows: FoundDocument[] = []
    for (const block of html.split(/<h2\b/i).slice(1)) {
      const match = /^[^>]*>([^<]+)<\/h2>/i.exec(block)
      if (!match) continue
      const heading = match[1].trim()
      if (!authority.test(heading)) continue
      const minutes = /\bminutes\b/i.test(heading)
      const budget = /\bbudget\b/i.test(heading)
      const files = documentLinks(
        block,
        source.rootUrl,
        /\/images\/files\/(?:Board-Meeting-Files\/|Minutes-)\S+\.pdf(?:\?\S*)? /i,
        source.allowedHosts,
      )
      if (!files.length) report('Missing file in a Visit Baton Rouge section.')
      for (const doc of files) {
        const day = extractPublishedDate('', doc.title.split(' (')[0])
        rows.push({
          url: doc.url,
          title:
            source.name +
            (budget
              ? ' budget hearing notice '
              : minutes
                ? ' minutes '
                : ' agenda ') +
            doc.title,
          recordKind: budget ? 'other' : minutes ? 'minutes' : 'agenda',
          ...(day ? { meetingDay: day } : { dateConflict: true }),
        })
      }
    }
    return recent(rows)
  }
}

// The June 29 minutes link points to a May 13 executive committee
// agenda. Keep the document and leave the disputed date for review.
export const laneHospital: Discover = async (source, _, report) => {
  const docs = documentLinks(
    await page(source, source.rootUrl),
    source.rootUrl,
    /\/hubfs\/\S*(?:Board|BOC)\S*\.pdf /i,
    source.allowedHosts,
  )
  const rows: FoundDocument[] = []
  for (const doc of docs) {
    const file = new URL(doc.url).pathname.split('/').pop() ?? ''
    if (!/agenda|minutes/i.test(file)) continue
    const agenda = /agenda/i.test(file)
    const caption = extractPublishedDate('', doc.title.split(' (')[0])
    const date = extractPublishedDate(file, '')
    const conflict = !!date && !!caption && caption !== date
    if (conflict) report('Lane hospital caption and file have different dates.')
    rows.push({
      url: doc.url,
      title: doc.title,
      recordKind: agenda ? 'agenda' : 'minutes',
      ...(conflict ? { dateConflict: true } : { meetingDay: date ?? caption }),
    })
  }
  if (!rows.some((d) => d.recordKind === 'minutes'))
    report('Check the Lane board minutes archive.')
  return recent(rows)
}

// This is the same public JSON the bureau uses to build its archive.
// One day can have two sets of minutes, including a budget hearing.
export const livingstonTourism: Discover = async (source, _, report) => {
  const json: unknown = JSON.parse(
    await page(source, source.rootUrl + '/GetAllMonthlyMinutes'),
  )
  if (!object(json) || !Array.isArray(json.monthlyMinutes))
    throw new Error('No Livingston tourism meeting groups.')
  const rows: FoundDocument[] = []
  let unsupported = false
  for (const year of json.monthlyMinutes) {
    if (!Array.isArray(year)) {
      report('Invalid Livingston tourism meeting group.')
      continue
    }
    for (const entry of year) {
      if (!object(entry)) continue
      const date = typeof entry.Date === 'string' ? entry.Date : ''
      const day = extractPublishedDate('', date)
      for (const [field, kind] of [
        ['AgendaFilePath', 'agenda'],
        ['FilePath', 'minutes'],
      ] as const) {
        const path = entry[field]
        if (!path) continue
        if (
          typeof path !== 'string' ||
          !/^\/Documents\/MonthlyMinutes(?:Agendas)?\/{1,2}[^/\\?#]+\.pdf$/i.test(
            path,
          )
        ) {
          unsupported = true
          continue
        }
        const url = new URL(path, source.rootUrl).href
        const fileDate = extractPublishedDate(url, '')
        const hearing = /budget|hearing/i.test(path)
        // The October 2026 budget file names October in the URL and
        // August inside. Do not copy a date across to the second record.
        const fileYear = /(?:^|\D)((?:19|20)\d{2})(?!\d)/.exec(
          path.split('_')[0],
        )?.[1]
        const conflict =
          !day ||
          hearing ||
          (fileDate && fileDate !== day) ||
          (fileYear && fileYear !== day.slice(0, 4))
        rows.push({
          url,
          title:
            source.name +
            (hearing ? ' budget hearing ' : ' ') +
            kind +
            ' ' +
            date,
          recordKind: kind,
          ...(conflict ? { dateConflict: true } : { meetingDay: day }),
        })
      }
    }
  }
  if (unsupported)
    report('Check the Livingston tourism archive for non-PDF records.')
  return recent(rows)
}

// The board puts the date before the link. On the minutes page the date
// is the entire caption and files can be labeled only "approved".
export const tangipahoaMosquito: Discover = async (source, _, report) => {
  const notices: FoundDocument[] = []
  const minutes: FoundDocument[] = []
  for (const isMinutes of [false, true]) {
    const url = isMinutes ? source.rootUrl + 'board-meetings/' : source.rootUrl
    const records = isMinutes ? minutes : notices
    try {
      const html = await page(source, url)
      for (const item of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        if (!/\.pdf/i.test(item[1])) continue
        const doc = documentLinks(
          item[1],
          url,
          /\/(?:Portals\/0|wp-content\/uploads)\/\S+\.pdf /i,
          source.allowedHosts,
        ).at(0)
        if (
          !doc ||
          (!isMinutes && !/^(?:Agenda|Meeting Cancel)/i.test(doc.title))
        )
          continue
        const day = extractPublishedDate('', item[1].replace(/<[^>]*>/g, ' '))
        if (!day) {
          report('Check the date on a mosquito board link.')
          continue
        }
        const conflict = doc.publishedDate && day !== doc.publishedDate
        records.push({
          url: doc.url,
          title: isMinutes ? 'Minutes ' + doc.title : day + ' ' + doc.title,
          recordKind: isMinutes
            ? 'minutes'
            : /cancel/i.test(doc.title)
              ? 'other'
              : 'agenda',
          ...(conflict ? { dateConflict: true } : { meetingDay: day }),
        })
      }
    } catch {
      report('Could not check a mosquito board listing.')
    }
    if (!records.length)
      report('Missing mosquito board ' + (isMinutes ? 'minutes.' : 'notices.'))
  }
  return interleave(recent(notices), recent(minutes))
}

// The bureau sometimes keeps the original filename after rescheduling.
// September 2026 says the 16th in the URL and the 23rd in both PDFs.
export const tangipahoaTourism: Discover = async (source, _, report) => {
  const html = await page(source, source.rootUrl)
  const docs = documentLinks(
    html,
    source.rootUrl,
    /\/Portals\/0\/Documents\/(?:Agendas|Minutes)\/\S+\.pdf /i,
    source.allowedHosts,
  )
  const agendas: FoundDocument[] = []
  const minutes: FoundDocument[] = []
  const byMonth = new Map<string, Set<string>>()
  for (const doc of docs) {
    const day = doc.publishedDate
    if (/\/Documents\/Agendas\//i.test(doc.url)) {
      agendas.push({
        ...doc,
        recordKind: 'agenda',
        ...(day && { meetingDay: day }),
      })
    } else {
      minutes.push({
        ...doc,
        recordKind: 'minutes',
        ...(day && { meetingDay: day }),
      })
      if (!day) continue
      const month = day.slice(0, 7)
      const dates = byMonth.get(month) ?? new Set<string>()
      dates.add(day)
      byMonth.set(month, dates)
    }
  }
  if (!agendas.length || !minutes.length)
    report('Check the tourism board archive sections.')
  for (const agenda of agendas) {
    const day = agenda.publishedDate
    const sameMonth = day && byMonth.get(day.slice(0, 7))
    if (day && sameMonth && !sameMonth.has(day)) {
      delete agenda.publishedDate
      delete agenda.meetingDay
      agenda.dateConflict = true
    }
  }
  return interleave(agendas, minutes)
}

// RecDesk groups files by year, then lists January first. Keep a
// cancellation or rescheduling notice separate from the meeting itself.
export const ponchatoulaRecreation: Discover = async (source, _, report) => {
  const html = await page(source, source.rootUrl)
  const docs = documentLinks(
    html,
    source.rootUrl,
    /\/RecDeskPortal\/Portals\/1161\/\S+\.pdf .*(?:agenda|minutes|meeting|cancel|reschedul|budget|hearing)/i,
    source.allowedHosts,
  )
  if (!docs.length) report('No recreation board files found.')
  const rows: FoundDocument[] = []
  for (const doc of docs) {
    if (/meeting dates|budget/i.test(doc.title)) {
      rows.push({ url: doc.url, title: doc.title, recordKind: 'other' })
      continue
    }
    const caption = doc.title.split(' (')[0]
    const day = extractPublishedDate('', caption)
    const file = extractPublishedDate(doc.url, '')
    const conflict = /reschedul/i.test(caption) || (day && file && day !== file)
    const kind = /cancel|reschedul/i.test(caption)
      ? 'other'
      : /minutes/i.test(caption)
        ? 'minutes'
        : /agenda/i.test(caption)
          ? 'agenda'
          : 'other'
    rows.push({
      url: doc.url,
      title: doc.title,
      recordKind: kind,
      ...(conflict ? { dateConflict: true } : day && { meetingDay: day }),
    })
  }
  return recent(rows)
}

// Hood takes events off the news page but keeps their full HTML agendas
// in its sitemap. A Webflow modification date is only a sorting hint.
export const hoodMemorial: Discover = async (source, _, report) => {
  const xml = await page(source, source.rootUrl)
  const notices: { url: string; modified: string }[] = []
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const url =
      /<loc>(https:\/\/www\.hoodmemorial\.com\/event\/(?:notice-of-public-meeting|[\w-]*board-meeting)[\w-]*)<\/loc>/i.exec(
        match[1],
      )?.[1]
    const modified = /<lastmod>(\d{4}-\d\d-\d\d)/i.exec(match[1])?.[1]
    if (url && modified) notices.push({ url, modified })
  }
  if (!notices.length) throw new Error('No Hood Memorial board links.')
  notices.sort((a, b) => b.modified.localeCompare(a.modified))
  const rows: FoundDocument[] = []
  for (const { url } of notices.slice(0, 5)) {
    try {
      const html = await page(source, url)
      if (!/Board of Commissioners[^<]{0,80}Meeting Agenda/i.test(html)) {
        report('Check the Hood Memorial notice for an agenda.')
        continue
      }
      const heading = /<h3 class="event-heading-date">([^<]+)<\/h3>/i.exec(
        html,
      )?.[1]
      const date = /\bDate:\s*([^<]{1,80})</i.exec(html)?.[1]
      const day = heading && extractPublishedDate('', heading)
      const confirmed = day && date && day === extractPublishedDate('', date)
      if (!confirmed)
        report('Check the Hood Memorial heading against the agenda date.')
      rows.push({
        url,
        title:
          'Hood Memorial Hospital Board of Commissioners agenda' +
          (confirmed ? ' ' + day : ' (date needs review)'),
        recordKind: 'agenda',
        ...(confirmed ? { meetingDay: day } : { dateConflict: true }),
      })
    } catch {
      report('Could not read a Hood Memorial notice.')
    }
  }
  return rows
}

export const hammondCouncil: Discover = async (source, _, report) => {
  const links = await posts(
    source,
    source.rootUrl,
    /\/hammond-city-council-agenda-[\w-]+\/ /i,
    report,
  )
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
      const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? ''
      const docs = documentLinks(
        main,
        post.url,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\d{1,2}[-.]\d{1,2}[-.]\d{2,4}[^ ]*\.pdf /i,
        source.allowedHosts,
      )
      if (!docs.length || docs.length > 40)
        report('Check the Hammond meeting attachments.')
      for (const doc of docs.slice(0, 40)) {
        // The filename uses the later meeting that considers these minutes.
        // Only the link caption can supply a date for the earlier meeting.
        const minutes = /min(?:ut|tu)es/i.test(doc.url + ' ' + doc.title)
        const captionDay =
          minutes && extractPublishedDate('', doc.title.split(' (')[0])
        const priorDay =
          captionDay && meetingDay && captionDay < meetingDay
            ? captionDay
            : undefined
        // On October 27 both the caption and filename said October 27,
        // but the document was the October 13 hearing. Leave it undated.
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

// The listing is itself a readable meeting calendar. Individual ViewMeeting
// links load a script shell. Keep one notice, never one copy per grid row.
export const simbliCalendar: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const id = new URL(source.rootUrl).searchParams.get('S')
  if (
    !id ||
    !html.includes(`ViewMeeting("${id}","`) ||
    !/MeetingGrid_sptxt_\d+_\d+['"]\s+title=['"]\d\d?\/\d\d?\/20\d\d\s+-/i.test(
      html,
    )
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
      /\/6733b3b5f23ee9b5362a8864\/\S+\.pdf \d\d-\d\d-\d\d (?:agenda|minutes)/i,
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

// Divi binds an entire card to a document through its public script data.
// The HTML meeting page alone contains no minutes.
export const tangipahoaVillage: Discover = async (source, _, report) => {
  const links = await posts(
    source,
    source.rootUrl,
    /\/public-meeting\/[\w-]*minutes\/ /i,
    report,
  )
  const rows: FoundDocument[] = []
  for (const post of links) {
    try {
      const html = await page(source, post.url)
      const url =
        /"(https:\/\/villageoftangipahoa\.com\/wp-content\/uploads\/20\d\d\/\d\d\/[\w%.-]*minutes[\w%.-]*\.pdf)"/i.exec(
          html,
        )?.[1]
      if (!url) report('Missing village minutes PDF.')
      else rows.push({ ...post, url, recordKind: 'minutes' })
    } catch {
      report('Could not read a village meeting post.')
    }
  }
  return rows
}

// Apptegy renders Central's annual folders on the client. Its page data
// contains the same paths and file links as the public Documents view.
// Follow only the selected archive and this city's own asset directory.
function folders(html: string, pattern: RegExp) {
  const found = new Set<string>()
  for (const match of html.matchAll(/"(\/documents\/[a-z\d%._/-]+\/\d+)"/gi)) {
    if (pattern.test(match[1])) found.add(match[1])
  }
  return [...found]
}

function centralPdfs(html: string, match: RegExp) {
  const files: FoundDocument[] = []
  for (const link of html.matchAll(
    /"(https:\/\/files-backend\.assets\.thrillshare\.com\/documents\/asset\/uploaded_file\/3989\/Central\/[a-f\d-]{36}\/([\w.()%,-]+\.pdf)\?disposition=inline)"/gi,
  )) {
    const title = decodeURIComponent(link[2]).replace(/[_-]+/g, ' ')
    if (match.test(title)) files.push({ url: link[1], title })
  }
  return files
}

export function centralMeetings(section: string): Discover {
  return async (source, _, report) => {
    const root = await page(source, source.rootUrl)
    const year = folders(
      root,
      new RegExp('^/documents/archives/' + section + '/20\\d\\d/\\d+$'),
    )
      .sort()
      .pop()
    if (!year) throw new Error('Missing Central annual archive.')
    const html = await page(source, new URL(year, source.rootUrl).href)
    const entries = folders(
      html,
      new RegExp('^/documents/archives/' + section + '/20\\d\\d/[.\\d]+/\\d+$'),
    )
    const rows: FoundDocument[] = []
    for (const path of entries.slice(-4).reverse()) {
      const parts = path.split('/')
      const day = extractPublishedDate('', parts[parts.length - 2])
      try {
        const detail = await page(source, new URL(path, source.rootUrl).href)
        const files = centralPdfs(detail, /\b(?:agenda|minutes|ad)\b/i)
        if (!files.length) report('Empty Central meeting folder.')
        for (const doc of files) {
          const minutes = /\bminutes\b/i.test(doc.title)
          const printed = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|20\d{2})\b/.exec(
            doc.title,
          )
          const printedDay = printed
            ? extractPublishedDate(
                '',
                printed[1] +
                  '-' +
                  printed[2] +
                  '-' +
                  (printed[3].length === 2 ? '20' : '') +
                  printed[3],
              )
            : extractPublishedDate('', doc.title)
          const meetingDay = printedDay || (!minutes && day)
          if (day && printedDay && day !== printedDay)
            report('Check the date in the Central attachment.')
          rows.push({
            ...doc,
            recordKind: minutes ? 'minutes' : 'agenda',
            // An attachment can refer to another meeting. Keep the folder
            // date only on the agenda explicitly filed for that meeting.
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

export function centralReports(
  archive: RegExp,
  filter: RegExp,
  years = 1,
): Discover {
  return async (source, _, report) => {
    const root = await page(source, source.rootUrl)
    const paths = folders(root, archive).sort().reverse().slice(0, years)
    const rows: FoundDocument[] = []
    for (const path of paths) {
      try {
        const html = await page(source, new URL(path, source.rootUrl).href)
        const files = centralPdfs(html, filter)
        if (!files.length) report('Empty Central report folder.')
        rows.push(...files.reverse())
      } catch {
        report('Could not read a Central report folder.')
      }
    }
    return rows
  }
}

export const ebrLibrary: Discover = async (source, _, report) => {
  const rows: FoundDocument[] = []
  for (const part of ['', 'meeting-minutes/']) {
    const url = new URL(part, source.rootUrl).href
    try {
      const html = await page(source, url, PUBLIC_AGENT)
      const docs = documentLinks(
        html,
        url,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S*LBOC\S*\.pdf /i,
        source.allowedHosts,
      )
      if (!docs.length) report('Missing library board files.')
      rows.push(...(part ? recent(docs) : docs))
    } catch {
      report('Could not read the library board archive.')
    }
  }
  return rows
}

// The drainage district and Sorrento use the original GoDaddy builder.
// The public share links are stable. Keep their query strings intact.
// Sorrento uses a separate text block for each commission on one page.
export function goDaddy(kind: 'agenda' | 'minutes', block?: string): Discover {
  return async (source) => {
    const html = await page(source, source.rootUrl)
    const content = block
      ? [
          ...html.matchAll(
            /<div id="wsb-element-([a-f\d-]+)" class="wsb-element-text"[^>]*>\s*<div class="txt [^"]*">([\s\S]*?)<\/div>\s*<\/div>/gi,
          ),
        ].find((m) => m[1] === block)?.[2]
      : html
    if (!content) throw new Error('Missing minutes section.')
    const links = documentLinks(
      content,
      source.rootUrl,
      /^https:\/\/nebula\.wsimg\.com\/[a-f\d]{32}\?[^ ]+ [a-z]+ \d{1,2},? 20\d\d/i,
      source.allowedHosts,
    )
    return recent(
      links
        .filter((d) => d.publishedDate && !/\.docx?/i.test(d.title))
        .map((d) => ({
          ...d,
          title: source.name + ' ' + kind + ' ' + d.title.split(' (')[0],
          meetingDay: d.publishedDate,
          recordKind: kind,
        })),
    )
  }
}

// Walker groups months January through December within each year. A
// whole-page reversal would start with October 2023.
export const walker: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const files = documentLinks(
    html,
    source.rootUrl,
    /\/sites\/default\/files\/+(?:(?:january|february|march|april|may|june|july|august|september|october|november|december)(?:%20|-)20\d\d|\S+special\S*meeting\S*)\.pdf /i,
    source.allowedHosts,
    'desc',
  )
  const year = (doc: FoundDocument) =>
    Number(/(20\d\d)\.pdf/i.exec(doc.url)?.[1] ?? 0)
  return files
    .sort((a, b) => year(b) - year(a))
    .map((doc) => ({ ...doc, recordKind: 'minutes' }))
}

// OCV's recent files use short-lived signed links. Never persist those
// links, their credentials, or a URL inferred from an older storage path.
export function livingstonCommission(label: RegExp): Discover {
  return async (source, _, report) => {
    const html = (await page(source, source.rootUrl))
      .replaceAll('\\"', '"')
      .replaceAll('\\u0026', '&')
    const rows: FoundDocument[] = []
    let missing = false
    for (const row of html.matchAll(
      /"title":"([^"]{1,240})","date":\{[^}]{1,100}\},"type":"pdf","url":"([^"]+)"/gi,
    )) {
      const [, title, url] = row
      if (!label.test(title)) continue
      if (
        !/^https:\/\/cdn\.myocv\.com\/ocvapps\/a128970754\/fileGalleries\/68829d97e8b4b43fb800e7e4\/[\w%.-]+\.pdf$/i.test(
          url,
        )
      ) {
        missing = true
        continue
      }
      const meetingDay = extractPublishedDate('', title)
      rows.push({
        url,
        title,
        recordKind: /minutes/i.test(title) ? 'minutes' : 'agenda',
        ...(meetingDay && { meetingDay }),
      })
    }
    if (missing) report('The current commission files lack permanent links.')
    return recent(rows)
  }
}

// Tickfaw posts the minutes as the page body and reuses the URL.
export const tickfaw: Discover = async (source) => {
  const html = await page(source, source.rootUrl)
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  const header =
    /Village Monthly Council Meeting Minutes(.{1,90})Monthly Council Meeting Minutes/i.exec(
      text,
    )
  const meetingDay = header && extractPublishedDate('', header[1])
  if (!meetingDay) throw new Error('Missing Tickfaw minutes heading.')
  return [
    {
      url: source.rootUrl,
      title: source.name + ' minutes ' + meetingDay,
      meetingDay,
      recordKind: 'minutes',
    },
  ]
}

// This is the basin commission's own Wix listing. Each row can have several
// buttons with the same labels, and a Minutes button may have no link yet.
export const amiteBasin: Discover = async (source, _, report) => {
  const html = await page(source, source.rootUrl)
  const rows: FoundDocument[] = []
  for (const block of html.split('role="listitem"').slice(1, 9)) {
    const heading =
      /<h4\b[^>]*>\s*([A-Za-z]+ \d{1,2},\s+20\d\d [^<]{1,120})<\/h4>/i
        .exec(block)?.[1]
        .replace(/\s+/g, ' ')
    const meetingDay = heading && extractPublishedDate('', heading)
    if (!heading || !meetingDay) {
      report('Missing basin meeting heading.')
      continue
    }
    const links = documentLinks(
      block,
      source.rootUrl,
      /^https:\/\/drive\.google\.com\/file\/d\/[\w-]{20,90}\/view(?:\?[^ ]*)? (?:Agenda|Minutes)\b/i,
      ['drive.google.com'],
    )
    if (!links.length) report('Missing public basin meeting files.')
    for (const link of links) {
      const id = new URL(link.url).pathname.split('/')[3]
      const kind = /^Minutes/i.test(link.title) ? 'minutes' : 'agenda'
      rows.push({
        url: driveUrl(id),
        title: heading + ' ' + kind,
        meetingDay,
        recordKind: kind,
      })
    }
  }
  return recent(rows)
}

// Some historic district pages link prior minutes from both the agenda
// button and the approval item. Prefer the dated PDF on the new site. Fall
// back to the actual agenda text where the detail page contains it.
export const hammondHistoric: Discover = async (source, _, report) => {
  const links = await posts(
    source,
    source.rootUrl,
    /\/meeting\/[\w-]+ /i,
    report,
  )
  const rows: FoundDocument[] = []
  for (const link of links) {
    try {
      const html = await page(source, link.url)
      const heading =
        /Meeting Date<\/h2><\/div><div>([A-Za-z]+ \d{1,2}, 20\d\d)<\/div>/i.exec(
          html,
        )?.[1]
      const day = heading && extractPublishedDate('', heading)
      if (!day || (link.publishedDate && day !== link.publishedDate)) {
        report('Check the historic district meeting date.')
        continue
      }
      const title = link.title
        .replace(/^20\d\d-\d\d-\d\d-/, '')
        .replace(/-/g, ' ')
      if (/cancel(?:ed|led)/i.test(title)) {
        rows.push({
          url: link.url,
          title,
          meetingDay: day,
          recordKind: 'other',
        })
        continue
      }
      const files = documentLinks(
        html,
        link.url,
        /^https:\/\/cdn\.prod\.website-files\.com\/6a4eafd934f9431a291dd2a4\/[^ ]+Agenda\.pdf View Agenda PDF/i,
        source.allowedHosts,
      )
      const pdf = files.find(
        (file) => extractPublishedDate(file.url, file.title) === day,
      )
      if (pdf || /CALL TO ORDER/i.test(html)) {
        rows.push({
          url: pdf?.url ?? link.url,
          title: source.name + ' ' + title + ' agenda',
          meetingDay: day,
          recordKind: 'agenda',
        })
      } else {
        report('No dated historic district agenda.')
      }
    } catch {
      report('Could not read a historic district meeting.')
    }
  }
  return recent(rows)
}

// The sheriff's Svelte page includes the public asset buttons as serialized
// data. The jail funds have their own adopted budgets for each year.
export const ascensionSheriff: Discover = async (source) => {
  const html = (await page(source, source.rootUrl)).replaceAll('\\"', '"')
  const files = new Map<string, FoundDocument>()
  for (const [, url, file] of html.matchAll(
    /"__typename":"button_Asset_LinkType","url":"(https:\/\/ascension-sheriffs\.files\.svdcdn\.com\/production\/Documents\/(?:Adopted-Budgets\/)?((?:\d\d-\d\d-Adopted-(?:Jail-(?:Maintenance|Capital)-)?Budget|20\d\d-Annual-Comprehensive-Financial-Report(?:-compressed)?)\.pdf)(?:\?dm=\d+)?)"/gi,
  )) {
    files.set(url, {
      url,
      title:
        'Ascension Parish Sheriff ' +
        file.replace(/\.pdf$/i, '').replace(/-/g, ' '),
      recordKind: 'other',
    })
  }
  return [...files.values()]
}
