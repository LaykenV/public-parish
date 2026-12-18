import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { daysFrom } from '../policy'
import { htmlListing as page, readListing } from './shared'
import type { Discover, Report } from './shared'

const FOLDER_DAY = /\/(\d{1,2}-\d{1,2}-20\d\d)-\d{1,2}-\d\d-\d\d-(?:AM|PM)\//i
const PATH_YEAR = /\/(20\d\d)\//
const MINUTES_FILE_DAY = /\b(\d{1,2})-(\d{1,2})-(\d\d)(?=-Minutes|\.pdf$)/i
const H2_SPLIT = /<h2\b[^>]*>/i
const H2_CLOSE = /<\/h2>/i
const TAGS = /<[^>]*>/g
const ADID_NUM = /\/Archive\.aspx\?ADID=\d+ \d{4}\b/i
const SHORT_DATE = /^(\d{1,2}-\d{1,2}-)(\d\d)$/
const LEADING_NUM = /^\d{4}\b/
const MEASURE_LINK =
  /\/Archive\.aspx\?ADID=\d+ (?:Ordinance|Resolution) \d{4}-/i
const YEAR_LINK = /\/Archive\.aspx\?ADID=\d+ 20\d\d\b/i
const MEASURE_TITLE = /^(Ordinance|Resolution) (\d{4})-(\d\d)-(\d\d)\b/i

// In /12-15-2026-12-30-05-PM/ the 12-30 is a time, not December 30.
// A prior meeting's minutes can sit inside the next hearing's folder.
export function cityMeetingDates(
  docs: FoundDocument[],
  start: string,
  report: Report,
) {
  const rows: FoundDocument[] = []
  const startYear = start.slice(0, 4)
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
    const folder = FOLDER_DAY.exec(path)?.[1]
    const meeting = folder && extractPublishedDate('', folder)
    if (meeting && meeting < start) continue
    if (!meeting) {
      const year = PATH_YEAR.exec(path)?.[1]
      if (year && year < startYear) continue
      report('City meeting link without a recognized meeting folder.')
      rows.push({ ...doc, dateConflict: true })
      continue
    }
    let day: string | undefined = meeting
    if (doc.recordKind === 'minutes') {
      const file = path.split('/').filter(Boolean).pop() ?? ''
      const date = MINUTES_FILE_DAY.exec(file)
      day = date
        ? extractPublishedDate('', `${date[1]}-${date[2]}-20${date[3]}`)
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

// The annual lists group measures by meeting. Require both archive ID and number.
export function measureDates(
  html: string,
  base: string,
  hosts: string[],
  year: string,
  report: Report,
) {
  const days = new Map<string, string>()
  for (const part of html.split(H2_SPLIT).slice(1)) {
    const heading = part.split(H2_CLOSE, 1)[0].replace(TAGS, '').trim()
    const links = documentLinks(part, base, ADID_NUM, hosts)
    if (!links.length) continue
    const short = SHORT_DATE.exec(heading)
    const day = extractPublishedDate(
      '',
      short ? short[1] + '20' + short[2] : heading,
    )
    if (!day || day.slice(0, 4) !== year) {
      report('Unrecognized St. Bernard meeting heading.')
      continue
    }
    for (const link of links) {
      const number = LEADING_NUM.exec(link.title)?.[0]
      if (number) days.set(`${link.url}#${number}`, day)
    }
  }
  return days
}

export function councilMeasures(kind: 'Ordinance' | 'Resolution'): Discover {
  const lowerKind = kind.toLowerCase()
  return async (source, now, report) => {
    const all = source.rootUrl
    const annual = new URL(
      kind === 'Ordinance' ? '/294/Ordinances' : '/295/Resolutions',
      all,
    ).href
    const files = documentLinks(
      await readListing(source, all),
      all,
      MEASURE_LINK,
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
        YEAR_LINK,
        source.allowedHosts,
      )
      for (const year of years) {
        const index = links.find((link) => link.title.startsWith(year))
        if (!index) {
          report(`Missing annual St. Bernard ${kind} index.`)
          continue
        }
        for (const [key, value] of measureDates(
          await readListing(source, index.url),
          index.url,
          source.allowedHosts,
          year,
          report,
        ))
          days.set(key, value)
      }
    } catch {
      report(`Could not check annual St. Bernard ${kind} dates.`)
    }
    const docs: FoundDocument[] = []
    for (const file of files) {
      const match = MEASURE_TITLE.exec(file.title)
      if (
        !match ||
        match[1].toLowerCase() !== lowerKind ||
        !years.has('20' + match[4])
      )
        continue
      const key = `${file.url}#${match[2]}`
      const day = days.get(key)
      days.delete(key)
      if (!day || day.slice(5, 7) !== match[3]) {
        report('Measure number or file disagrees with the annual index.')
        docs.push({
          url: file.url,
          title: `${kind} ${match[2]} · verify archive date`,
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
