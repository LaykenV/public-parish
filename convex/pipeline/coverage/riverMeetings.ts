import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { daysFrom } from '../policy'
import { readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'
import { page } from './riverHtml'

// These CivicPlus links served a joint annual hearing schedule. The
// February "Minutes" file is also a schedule. The February agenda is real.
// Keep one copy of the schedule. A later repair warrants another check.
export const development: Discover = async (source, now, report) => {
  const listing = page(
    source.name,
    source.rootUrl,
    /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i,
  )
  const docs = await listDocuments(source, listing, now, report, true)
  const rows: FoundDocument[] = []
  let schedule = false
  for (const doc of docs) {
    if (
      /\/Agenda\/(?:_10272026-636|_09082026-635|_06092026-634)$|\/Minutes\/_02242026-633$/i.test(
        doc.url,
      )
    ) {
      if (!schedule) {
        report(
          'The 2026 hearing schedule appeared under multiple agenda and minutes links.',
        )
        rows.push({
          url: doc.url,
          title:
            'Development Board and Board of Adjustments 2026 hearing schedule',
          recordKind: 'other',
          dateConflict: true,
        })
        schedule = true
      }
    } else rows.push(doc)
  }
  return rows
}

// In /12-15-2026-12-30-05-PM/ the 12-30 is a time, not December 30.
// A prior meeting's minutes can sit inside the next hearing's folder.
export function cityMeetingDates(
  docs: FoundDocument[],
  start: string,
  report: Report,
) {
  const rows: FoundDocument[] = []
  for (const doc of docs) {
    const path = new URL(doc.url).pathname
    // The zoning notice in this folder says 2027. Street Name Change
    // 005/26 prints 2026 twice. Hold just that file for a correction.
    if (path.endsWith('/1-12-2027-1-30-00-PM/SNC-005-26-PH-Notice.pdf/')) {
      report(
        'Street name hearing notice disagrees with its 2027 meeting folder.',
      )
      rows.push({ ...doc, dateConflict: true })
      continue
    }
    const folder =
      /\/(\d{1,2}-\d{1,2}-20\d\d)-\d{1,2}-\d\d-\d\d-(?:AM|PM)\//i.exec(
        path,
      )?.[1]
    const meeting = folder && extractPublishedDate('', folder)
    if (meeting && meeting < start) continue
    if (
      !meeting &&
      /\/20\d\d\//.test(path) &&
      (path.match(/\/(20\d\d)\//)?.[1] ?? '') < start.slice(0, 4)
    )
      continue
    if (!meeting) {
      report('City meeting link without a recognized meeting folder.')
      rows.push({ ...doc, dateConflict: true })
      continue
    }
    let day: string | undefined = meeting
    if (doc.recordKind === 'minutes') {
      const file = path.split('/').filter(Boolean).pop() ?? ''
      const date = /\b(\d{1,2})-(\d{1,2})-(\d\d)(?=-Minutes|\.pdf$)/i.exec(file)
      day = date
        ? extractPublishedDate('', date[1] + '-' + date[2] + '-20' + date[3])
        : extractPublishedDate(file, '')
      if (!day || day > meeting) {
        report('Minutes date unclear on city meeting page.')
        rows.push({ ...doc, dateConflict: true })
        continue
      }
    }
    rows.push({ ...doc, publishedDate: day, meetingDay: day })
  }
  return rows
}

export function cityArchive(match: RegExp): Discover {
  return async (source, now, report) => {
    const docs = await listDocuments(
      source,
      page(source.name, source.rootUrl, match),
      now,
      report,
      true,
    )
    return cityMeetingDates(
      docs,
      daysFrom(now.toISOString().slice(0, 10), -120),
      report,
    )
  }
}

// The public sessions have a second table. On November 10 both tables
// carry an agenda, and the evening meeting involves a second body.
export const municipalComplex: Discover = async (source, now, report) => {
  const html = await readListing(source, source.rootUrl)
  const start = daysFrom(now.toISOString().slice(0, 10), -120)
  const docs: Array<FoundDocument & { meetingDay: string }> = []
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = match[1]
    const links = documentLinks(
      row,
      source.rootUrl,
      /\/(?:getattachment\/NEXT|nola\/media)\/Municipal-Complex-Advisory-Committee\/[^ ]+\.pdf\/?(?:\?[^ ]*)? /i,
      source.allowedHosts,
    )
    if (!links.length) continue
    const cell = row.split(/<\/td>/i, 1)[0].replace(/<[^>]+>|&nbsp;/gi, ' ')
    const day = extractPublishedDate('', cell)
    if (!day) {
      report('Municipal complex files without a dated meeting row.')
      continue
    }
    if (day < start) continue
    const body = /ENONAC\s*\/\s*MCAC Joint Meeting/i.test(row)
      ? 'ENONAC/MCAC joint meeting'
      : source.name
    for (const link of links) {
      const recordKind = /\bmeeting minutes\b/i.test(link.title)
        ? 'minutes'
        : /^agenda\b/i.test(link.title)
          ? 'agenda'
          : 'other'
      docs.push({
        url: link.url,
        title: body + ' · ' + day + ' · ' + link.title,
        meetingDay: day,
        publishedDate: day,
        recordKind,
      })
    }
  }
  return docs.sort((a, b) => b.meetingDay.localeCompare(a.meetingDay))
}

export const civilService: Discover = async (source, now, report) => {
  const html = await readListing(
    source,
    source.rootUrl,
    undefined,
    undefined,
    30_000,
  )
  const start = daysFrom(now.toISOString().slice(0, 10), -120)
  const docs: FoundDocument[] = []
  for (const part of html.split(/<h5\b[^>]*>/i).slice(1)) {
    const row = part.split(/<\/ul>/i, 1)[0]
    const links = documentLinks(
      row,
      source.rootUrl,
      /\/getattachment\/[\da-f-]{36}\/attachment\.aspx Agenda/i,
      source.allowedHosts,
    )
    if (!links.length) continue
    const heading = row.split(/<\/h5>/i, 1)[0]
    const year = /\b(20\d\d)\b/.exec(heading)?.[1]
    if (year && year < start.slice(0, 4)) continue
    const day = extractPublishedDate('', heading)
    if (!day) report('Civil service agenda without a dated heading.')
    else if (day >= start)
      for (const link of links) {
        docs.push({
          url: link.url,
          title: source.name + ' agenda · ' + day,
          recordKind: 'agenda',
          meetingDay: day,
          publishedDate: day,
        })
      }
  }
  return docs
}

// Medical Center links are labeled "here". In some months the notice
// date precedes the meeting by one day. Only minutes identify a meeting
// day on the page itself. A notice's day is only a filing hint.
export function medicalFiles(
  html: string,
  base: string,
  hosts: string[],
  report: Report,
) {
  const docs: FoundDocument[] = []
  for (const row of html.split(
    /<br\s*\/?\s*>|\r?\n\s*(?=[A-Za-z]+ \d{1,2}, 20\d\d)/i,
  )) {
    const links = documentLinks(
      row,
      base,
      /\/wp-content\/uploads\/[^ ]+\.pdf here\b/i,
      hosts,
    )
    if (!links.length) continue
    const caption = row
      .split(/<a\b/i, 1)[0]
      .replace(/<[^>]*>|&[#\w]+;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const day = extractPublishedDate('', caption)
    const minutes = /Board Meeting Minutes/i.test(caption)
    if (
      !day ||
      !(minutes || /Notice of Public Meeting|Millage Rate/i.test(caption)) ||
      links.length !== 1
    ) {
      report('Unrecognized Medical Center board record.')
      continue
    }
    docs.push({
      url: links[0].url,
      title:
        'Plaquemines Medical Center · ' + caption.replace(/\s+Click$/i, ''),
      publishedDate: day,
      recordKind: minutes ? 'minutes' : 'agenda',
      ...(minutes && { meetingDay: day }),
    })
  }
  return docs
}

export const medical: Discover = async (source, now, report) => {
  const index = await readListing(source, source.rootUrl)
  const years = documentLinks(
    index,
    source.rootUrl,
    /\/20\d\d-pmc-board-meeting-agendas\/ /i,
    source.allowedHosts,
  ).sort((a, b) => b.url.localeCompare(a.url))
  const docs: FoundDocument[] = []
  if (!years.some((row) => row.url.includes('/' + now.getUTCFullYear() + '-')))
    report('Current Medical Center year is missing.')
  for (const year of years.slice(0, 2)) {
    try {
      const html = await readListing(source, year.url)
      const rows = medicalFiles(html, year.url, source.allowedHosts, report)
      if (!rows.length) report('Empty Medical Center board year.')
      docs.push(...rows.reverse())
    } catch {
      report('Could not read Medical Center board year.')
    }
  }
  return docs
}

// The annual lists group measures by meeting. The full lists identify the
// signed files. The January 20 resolution links pointed at an ordinance
// index and an ordinance. Require both the archive ID and measure number.
export function measureDates(
  html: string,
  base: string,
  hosts: string[],
  year: string,
  report: Report,
) {
  const days = new Map<string, string>()
  for (const part of html.split(/<h2\b[^>]*>/i).slice(1)) {
    const heading = part
      .split(/<\/h2>/i, 1)[0]
      .replace(/<[^>]*>/g, '')
      .trim()
    const links = documentLinks(
      part,
      base,
      /\/Archive\.aspx\?ADID=\d+ \d{4}\b/i,
      hosts,
    )
    if (!links.length) continue
    const short = /^(\d{1,2}-\d{1,2}-)(\d\d)$/.exec(heading)
    const day = extractPublishedDate(
      '',
      short ? short[1] + '20' + short[2] : heading,
    )
    if (!day || day.slice(0, 4) !== year) {
      report('Unrecognized St. Bernard meeting heading.')
      continue
    }
    for (const link of links) {
      const number = /^\d{4}\b/.exec(link.title)?.[0]
      if (number) days.set(link.url + '#' + number, day)
    }
  }
  return days
}

export function councilMeasures(kind: 'Ordinance' | 'Resolution'): Discover {
  return async (source, now, report) => {
    const all = source.rootUrl
    const annual = new URL(
      kind === 'Ordinance' ? '/294/Ordinances' : '/295/Resolutions',
      all,
    ).href
    const files = documentLinks(
      await readListing(source, all),
      all,
      /\/Archive\.aspx\?ADID=\d+ (?:Ordinance|Resolution) \d{4}-/i,
      source.allowedHosts,
    )
    const days = new Map<string, string>()
    const years = new Set([
      String(now.getUTCFullYear()),
      daysFrom(now.toISOString().slice(0, 10), -65).slice(0, 4),
    ])
    try {
      const links = documentLinks(
        await readListing(source, annual),
        annual,
        /\/Archive\.aspx\?ADID=\d+ 20\d\d\b/i,
        source.allowedHosts,
      )
      for (const year of years) {
        const index = links.find((link) => link.title.startsWith(year))
        if (!index) {
          report('Missing annual St. Bernard ' + kind + ' index.')
          continue
        }
        const dates = measureDates(
          await readListing(source, index.url),
          index.url,
          source.allowedHosts,
          year,
          report,
        )
        for (const [key, value] of dates) days.set(key, value)
      }
    } catch {
      report('Could not check annual St. Bernard ' + kind + ' dates.')
    }
    const docs: FoundDocument[] = []
    for (const file of files) {
      const match = /^(Ordinance|Resolution) (\d{4})-(\d\d)-(\d\d)\b/i.exec(
        file.title,
      )
      if (
        !match ||
        match[1].toLowerCase() !== kind.toLowerCase() ||
        !years.has('20' + match[4])
      )
        continue
      const key = file.url + '#' + match[2]
      const day = days.get(key)
      days.delete(key)
      if (!day || day.slice(5, 7) !== match[3]) {
        report('Measure number or file disagrees with the annual index.')
        docs.push({
          url: file.url,
          title: kind + ' ' + match[2] + ' · verify archive date',
          recordKind: 'other',
          dateConflict: true,
        })
      } else {
        docs.push({
          url: file.url,
          title: file.title,
          recordKind: 'other',
          meetingDay: day,
          publishedDate: day,
        })
      }
    }
    if (days.size) report('Council measures with unmatched archive links.')
    return docs
  }
}
