import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'

// May, June and August each have a canceled meeting and a replacement.
// The canceled agenda file may still have the original name. Keep the
// heading in the caption and use that date instead of the post timestamp.
export function bernardPortFiles(
  html: string,
  base: string,
  hosts: string[],
  report: Report,
) {
  const files: FoundDocument[] = []
  for (const block of html
    .split(/<h1\b[^>]*class="blog-title"[^>]*>/i)
    .slice(1)) {
    const row = block.split(/<\/article>/i, 1)[0]
    const caption = row
      .split(/<\/h1>/i, 1)[0]
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const day = extractPublishedDate('', caption)
    const links = documentLinks(
      row,
      base,
      /\/s\/[^ ]+\.pdf Meeting (?:Agenda|Minutes)\b/i,
      hosts,
    )
    if (!day || !links.length) {
      report('Undated or unlinked St. Bernard port meeting.')
      continue
    }
    for (const link of links) {
      files.push({
        ...link,
        title: caption + ' · ' + link.title,
        meetingDay: day,
        publishedDate: day,
        recordKind: /\bminutes\b/i.test(link.title) ? 'minutes' : 'agenda',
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

type Authority = 'PONO' | 'NOPB'
const patterns = {
  PONO: /\/assets\/pdf\/[^ ]*PONO[^ ]*(?:Agenda|Minutes)[^ ]*\.pdf /i,
  NOPB: /\/assets\/pdf\/[^ ]*NOPB[^ ]*(?:Agenda|Minutes)[^ ]*\.pdf /i,
}

export function portArchive(
  html: string,
  base: string,
  hosts: string[],
  body: Authority,
  report: Report,
) {
  const files: FoundDocument[] = []
  for (const block of html.split(/<h3\b[^>]*>/i).slice(1)) {
    const caption = block.split(/<\/h3>/i, 1)[0].trim()
    const date = /<h4\b[^>]*class="date"[^>]*>([^<]+)<\/h4>/i.exec(block)?.[1]
    const links = documentLinks(block, base, patterns[body], hosts)
    if (!links.length) continue
    const day = date && extractPublishedDate('', date)
    if (!day || !caption.startsWith(body)) {
      report('Port archive heading or date is unclear.')
      continue
    }
    for (const link of links) {
      files.push({
        ...link,
        title: caption + ' · ' + date,
        meetingDay: day,
        publishedDate: day,
        recordKind: /minutes/i.test(link.url) ? 'minutes' : 'agenda',
      })
    }
  }
  return files
}

// The current meeting and the archive are on separate pages. A link
// labeled "December 17" gets its year from the actual file, never now.
export function portRecords(body: Authority, archive: string): Discover {
  return async (source, _now, report) => {
    const files: FoundDocument[] = []
    try {
      const html = await readListing(source, source.rootUrl)
      const agenda = documentLinks(
        html,
        source.rootUrl,
        patterns[body],
        source.allowedHosts,
      )
      if (!agenda.length) report('No current port meeting file.')
      for (const link of agenda) {
        const name = /^([A-Za-z]+ \d{1,2})\b/.exec(link.title)?.[1]
        const year = /\b(20\d\d)\.pdf$/i.exec(link.url)?.[1]
        const day = name && year && extractPublishedDate('', name + ', ' + year)
        if (!day) report('Undated current port meeting file.')
        files.push({
          ...link,
          title: body + ' · ' + link.title,
          recordKind: /minutes/i.test(link.url) ? 'minutes' : 'agenda',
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
        body,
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
