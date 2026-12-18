import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { readListing, stripHtml } from './shared'
import type { Discover, Report } from './shared'

const BLOG_TITLE = /<h1\b[^>]*class="blog-title"[^>]*>/i
const ARTICLE_CLOSE = /<\/article>/i
const H1_CLOSE = /<\/h1>/i
const SB_PORT_PDF = /\/s\/[^ ]+\.pdf Meeting (?:Agenda|Minutes)\b/i
const MINUTES_WORD = /\bminutes\b/i
const PONO_PDF = /\/assets\/pdf\/[^ ]*PONO[^ ]*(?:Agenda|Minutes)[^ ]*\.pdf /i
const H3_SPLIT = /<h3\b[^>]*>/i
const H3_CLOSE = /<\/h3>/i
const H4_DATE = /<h4\b[^>]*class="date"[^>]*>([^<]+)<\/h4>/i
const MONTH_DAY = /^([A-Za-z]+ \d{1,2})\b/
const PDF_YEAR = /\b(20\d\d)\.pdf$/i
const MINUTES_IN_URL = /minutes/i

// Keep the heading in the caption so canceled and replacement meetings stay distinct.
export function bernardPortFiles(
  html: string,
  base: string,
  hosts: string[],
  report: Report,
) {
  const files: FoundDocument[] = []
  for (const block of html.split(BLOG_TITLE).slice(1)) {
    const row = block.split(ARTICLE_CLOSE, 1)[0]
    const caption = stripHtml(row.split(H1_CLOSE, 1)[0])
    const day = extractPublishedDate('', caption)
    const links = documentLinks(row, base, SB_PORT_PDF, hosts)
    if (!day || !links.length) {
      report('Undated or unlinked St. Bernard port meeting.')
      continue
    }
    for (const link of links) {
      files.push({
        ...link,
        title: `${caption} · ${link.title}`,
        meetingDay: day,
        publishedDate: day,
        recordKind: MINUTES_WORD.test(link.title) ? 'minutes' : 'agenda',
      })
    }
  }
  return files
}

export const bernardPort: Discover = async (source, _now, report) =>
  bernardPortFiles(
    await readListing(source, source.rootUrl),
    source.rootUrl,
    source.allowedHosts,
    report,
  )

export function portArchive(
  html: string,
  base: string,
  hosts: string[],
  report: Report,
) {
  const files: FoundDocument[] = []
  for (const block of html.split(H3_SPLIT).slice(1)) {
    const caption = block.split(H3_CLOSE, 1)[0].trim()
    const date = H4_DATE.exec(block)?.[1]
    const links = documentLinks(block, base, PONO_PDF, hosts)
    if (!links.length) continue
    const day = date && extractPublishedDate('', date)
    if (!day || !caption.startsWith('PONO')) {
      report('Port archive heading or date is unclear.')
      continue
    }
    for (const link of links) {
      files.push({
        ...link,
        title: `${caption} · ${date}`,
        meetingDay: day,
        publishedDate: day,
        recordKind: MINUTES_IN_URL.test(link.url) ? 'minutes' : 'agenda',
      })
    }
  }
  return files
}

// The current meeting and the archive are on separate pages. A link
// labeled "December 17" gets its year from the actual file, never now.
export function portRecords(archive: string): Discover {
  return async (source, _now, report) => {
    const files: FoundDocument[] = []
    try {
      const html = await readListing(source, source.rootUrl)
      const agenda = documentLinks(
        html,
        source.rootUrl,
        PONO_PDF,
        source.allowedHosts,
      )
      if (!agenda.length) report('No current port meeting file.')
      for (const link of agenda) {
        const name = MONTH_DAY.exec(link.title)?.[1]
        const year = PDF_YEAR.exec(link.url)?.[1]
        const day = name && year && extractPublishedDate('', `${name}, ${year}`)
        if (!day) report('Undated current port meeting file.')
        files.push({
          ...link,
          title: `PONO · ${link.title}`,
          recordKind: MINUTES_IN_URL.test(link.url) ? 'minutes' : 'agenda',
          ...(day
            ? { meetingDay: day, publishedDate: day }
            : { dateConflict: true }),
        })
      }
    } catch {
      report('Could not read current port meeting.')
    }
    try {
      const rows = portArchive(
        await readListing(source, archive),
        archive,
        source.allowedHosts,
        report,
      )
      if (!rows.length) report('Port meeting archive empty.')
      files.push(...rows)
    } catch {
      report('Could not read port meeting archive.')
    }
    return files
  }
}
