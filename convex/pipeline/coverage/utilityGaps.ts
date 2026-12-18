import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  DOA_NOTICES_URL,
  doaBoardSource,
  doaPublicNotices,
  makeSource,
  readListing,
  stripHtml,
} from './shared'
import type { Discover } from './shared'
import type { ExtraSource } from './types'

const H3_SPLIT = /<h3\b[^>]*>/i
const H3_CLOSE = /<\/h3>/i
const LI_ROW = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
const ANCHOR_START = /<a\b/i
const ANCHOR_CLOSE = /<\/a>/i
const LEPA_PDF =
  /^https:\/\/lepa\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/[\w.-]+\.pdf (?:Agenda|Minutes)$/i
const LEPA_MINUTES_TITLE = /^minutes\b/i
const LEPA_FILE_DATE = /([a-z]+)-(\d+)-(20\d\d)/i
const WATER_ROW =
  /<li\b[^>]*\bdata-client-id=["']531["'][^>]*>([\s\S]*?)<\/li>/gi
const WATER_PDF =
  /^https:\/\/tangiwater\.com\/documents\/531\/[\w.%-]+\.pdf (?:.*\b)?agenda\b/i
const POSTED_SPLIT = /\bPosted\b/i
const LEGACY_WORD_EXT = /\.doc$/i
const SCRIPT_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi
const DOLLAR_AMT = /\$\s*\d+\.\d{2}/
const WATER_UNITS = /\b(?:gallons?|gal|gals|per 000)\b/i

// LEPA has three calendars on one page; upload directories can lag the meeting.
const lepaBoard: Discover = async (source, _now, report) => {
  const html = await readListing(source, source.rootUrl)
  const section = html
    .split(H3_SPLIT)
    .slice(1)
    .find((block) => stripHtml(block.split(H3_CLOSE)[0]) === 'Board Meetings')
  if (!section) throw new Error('Missing LEPA section Board Meetings')
  const docs: FoundDocument[] = []
  for (const [, row] of section.matchAll(LI_ROW)) {
    const date = extractPublishedDate('', stripHtml(row.split(ANCHOR_START)[0]))
    const links = documentLinks(
      row,
      source.rootUrl,
      LEPA_PDF,
      source.allowedHosts,
    )
    if (date && !links.length) report('No LEPA attachment for ' + date)
    for (const link of links) {
      const kind = LEPA_MINUTES_TITLE.test(link.title) ? 'minutes' : 'agenda'
      const file = new URL(link.url).pathname.split('/').pop()!
      if (
        (kind === 'minutes' && /agenda/i.test(file)) ||
        (kind === 'agenda' && /minutes/i.test(file))
      ) {
        report('LEPA caption and file type disagree for ' + file)
        continue
      }
      const fileDay = extractPublishedDate(
        '',
        file.replace(LEPA_FILE_DATE, '$1 $2, $3'),
      )
      const conflict = !date || (fileDay && date !== fileDay)
      if (conflict) report('Check LEPA meeting date on ' + file)
      docs.push({
        url: link.url,
        title: `${source.name} ${kind} · ${date ?? file}`,
        recordKind: kind,
        ...(conflict ? { dateConflict: true as const } : { meetingDay: date }),
      })
    }
    if (docs.length >= 8) break
  }
  return docs
}

// The district replaces a single agenda link; keep its posted day on that row.
const waterAgendas: Discover = async (source, _now, report) => {
  const html = await readListing(source, source.rootUrl)
  const docs: FoundDocument[] = []
  for (const [, row] of html.matchAll(WATER_ROW)) {
    const links = documentLinks(
      row,
      source.rootUrl,
      WATER_PDF,
      source.allowedHosts,
    )
    for (const link of links) {
      const label = stripHtml(row.split(ANCHOR_CLOSE)[0])
      const meetingDay = extractPublishedDate('', label)
      const fileDay = extractPublishedDate(link.url, '')
      const postedDay = extractPublishedDate(
        '',
        stripHtml(row).split(POSTED_SPLIT)[1] ?? '',
      )
      const conflict = !meetingDay || (fileDay && meetingDay !== fileDay)
      if (conflict) report('Check the water agenda date against the file.')
      if (!postedDay) report('Water agenda has no posted date.')
      docs.push({
        url: link.url,
        title: `${source.name} · ${label}`,
        recordKind: 'agenda',
        ...(postedDay && { postedDay }),
        ...(conflict
          ? { dateConflict: true as const }
          : { meetingDay, publishedDate: postedDay }),
      })
    }
  }
  return docs
}

// DOCX files pass through the bounded packet reader. An unreadable packet
// holds its scan in packets.finish. A legacy DOC has no supported reader.
function checkWordFiles(read: Discover): Discover {
  return async (source, now, report) => {
    const docs = await read(source, now, report)
    if (docs.some((doc) => LEGACY_WORD_EXT.test(new URL(doc.url).pathname)))
      report(
        'Legacy Word attachments need manual reading. Verify each heading and action.',
      )
    return docs
  }
}

function rateSchedule(heading: RegExp): Discover {
  return async (source) => {
    const html = await readListing(source, source.rootUrl)
    const text = stripHtml(html.replace(SCRIPT_STYLE, ''))
    const start = text.search(heading)
    const schedule = start < 0 ? '' : text.slice(start, start + 4500)
    if (!DOLLAR_AMT.test(schedule) || !WATER_UNITS.test(schedule))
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

const source = (
  jurisdictionSlug: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  rootUrl: string,
  discover: Discover,
  otherHosts: string[] = [],
  category: ExtraSource['category'] = 'utility',
) =>
  makeSource(jurisdictionSlug, slug, name, rootUrl, discover, {
    category,
    otherHosts,
    cadenceHours: 6,
  })

export const sources: ExtraSource[] = [
  source(
    'lafayette-parish',
    'lafayette-lepa',
    'Louisiana Energy and Power Authority board',
    'https://lepa.com/lepa-meetings/',
    lepaBoard,
  ),
  source(
    'tangipahoa-parish',
    'tangipahoa-water-agendas',
    'Tangipahoa Water District agendas',
    'https://tangiwater.com/agendas',
    waterAgendas,
  ),
  source(
    'tangipahoa-parish',
    'port-manchac-notices',
    'South Tangipahoa Parish Port Commission state notices',
    DOA_NOTICES_URL,
    checkWordFiles(
      doaPublicNotices(
        /^South Tangipahoa Parish Port Commission$/i,
        /(?:agenda|hearing|meeting-notice).*\.(?:pdf|docx?)$/i,
      ),
    ),
    [],
    'parish',
  ),
  doaBoardSource(
    'vermilion-parish',
    'vermilion-freshwater-minutes',
    'Teche-Vermilion Fresh Water District minutes',
    286,
    '6385FA78-DD79-4BC3-8C75-C36FCCCDF8A7',
    382,
    {
      feeds: ['Minutes'],
      category: 'utility',
      cadenceHours: 6,
      wrap: checkWordFiles,
    },
  ),
  doaBoardSource(
    'vermilion-parish',
    'vermilion-abbeville-port-notices',
    'Abbeville Harbor and Terminal District agendas',
    55,
    '4FC20DC6-FEBF-40CC-8B7C-F2367BAF93B8',
    100,
    {
      feeds: ['Notices'],
      category: 'parish',
      cadenceHours: 6,
      wrap: checkWordFiles,
    },
  ),
  source(
    'orleans-parish',
    'orleans-swbno-rates',
    'Sewerage and Water Board of New Orleans rates',
    'https://www.swbno.org/CustomerService/RatesFeesAndCharges',
    rateSchedule(/water quantity rates/i),
  ),
]
