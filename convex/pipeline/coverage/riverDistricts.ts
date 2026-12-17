import { documentLinks, extractPublishedDate } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { daysFrom } from '../policy'
import { readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'
import { html as sourcePages, page as listing } from './riverHtml'
import type { ExtraSource } from './types'

const NO = 'orleans-parish'
const directory = 'https://wwwcfprd.doa.louisiana.gov/boardsandcommissions/'
const hall = 'https://exhallnola.com/board-notices/'
const airport = 'https://flymsy.com/public-notices'
const downtown = 'https://downtownnola.com/public-notices/'
const quarter = 'https://www.fqmd.org/documents/'
const harbor = 'https://nomyh.com/governance/agendas-minutes/'
const library = 'https://nolalibrary.org/about-us/board-of-directors/'

function district(
  slug: string,
  name: string,
  url: string,
  match: RegExp,
  hosts: string[] = [],
) {
  return sourcePages(
    NO,
    'orleans-' + slug,
    name,
    'parish',
    [listing(name, url, match)],
    hosts,
  )
}

function portal(
  slug: string,
  name: string,
  rootUrl: string,
  discover: Discover,
  category: ExtraSource['category'] = 'parish',
): ExtraSource {
  return {
    slug: 'orleans-' + slug,
    name,
    jurisdictionSlug: NO,
    category,
    rootUrl,
    allowedHosts: [new URL(rootUrl).hostname],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover,
  }
}

// The state directory calls every file "View Notice" or "View Minutes".
// Read the date printed in that very cell and retain "Draft" in captions.
export function stateFiles(
  html: string,
  board: number,
  kind: 'Minutes' | 'Notices',
  start: string,
  report: Report,
) {
  const found: FoundDocument[] = []
  const folder = directory + 'Meeting' + kind + '/' + board + '_'
  for (const part of html.split(/<td\b[^>]*>/i).slice(1)) {
    const cell = part.split(/<\/td>/i, 1)[0]
    const links = documentLinks(
      cell,
      directory,
      /\/Meeting(?:Minutes|Notices)\/\d+_[^ ]+\.pdf /i,
      ['wwwcfprd.doa.louisiana.gov'],
    )
    for (const doc of links) {
      if (!doc.url.startsWith(folder)) continue
      const stamp = cell.split(/<br\b/i, 1)[0].replace(/<[^>]+>/g, ' ')
      const year = /\b(20\d\d)\b/.exec(stamp)?.[1]
      if (year && year < start.slice(0, 4)) continue
      const day = extractPublishedDate('', stamp)
      if (!day) {
        report('Public board file with no meeting date.')
        continue
      }
      // Include infrequent boards and both cycles of a quarterly board.
      if (day < start) continue
      found.push({
        ...doc,
        title: day + ' · ' + doc.title,
        meetingDay: day,
        publishedDate: day,
        recordKind: kind === 'Minutes' ? 'minutes' : 'agenda',
      })
    }
  }
  return found
}

function stateBoard(
  id: number,
  slug: string,
  name: string,
  category: ExtraSource['category'] = 'parish',
) {
  const link = (kind: string) =>
    directory + 'viewMeeting' + kind + '.cfm?board=' + id
  return portal(
    slug,
    name,
    link('Notices'),
    async (source, now, report) => {
      const files: FoundDocument[] = []
      for (const kind of ['Notices', 'Minutes'] as const) {
        try {
          const rows = stateFiles(
            await readListing(source, link(kind)),
            id,
            kind,
            daysFrom(now.toISOString().slice(0, 10), -366),
            report,
          )
          if (!rows.length)
            report('Missing board ' + kind + ' in the last year.')
          files.push(...rows)
        } catch {
          report('Could not read board ' + kind + '.')
        }
      }
      return files
    },
    category,
  )
}

// These archives put documents behind event, month or reporting-year links.
function folders(
  index: RegExp,
  files: RegExp,
  limit: number,
  select: (pages: FoundDocument[]) => FoundDocument[] = (pages) => pages,
): Discover {
  return async (source, _now, report) => {
    const html = await readListing(source, source.rootUrl)
    const pages = select(
      documentLinks(html, source.rootUrl, index, source.allowedHosts),
    )
    const found: FoundDocument[] = []
    for (const page of pages.slice(0, limit)) {
      try {
        const detail = await readListing(source, page.url)
        const links = documentLinks(
          detail,
          page.url,
          files,
          source.allowedHosts,
        )
        // The West Bank's file names include an upload date or malformed
        // date. Its own event record gives the local meeting time.
        if (source.slug === 'orleans-flood-west') {
          const day = /"startDate"\s*:\s*"(20\d\d-\d\d-\d\d)T/.exec(detail)?.[1]
          if (!day) report('No West Bank event date.')
          else
            for (const link of links) {
              link.meetingDay = day
              link.publishedDate = day
            }
        }
        if (!links.length)
          report('No linked reports on a district meeting page.')
        found.push(...links)
      } catch {
        report('Could not open a district meeting page.')
      }
    }
    return found
  }
}

function monthNumber(doc: FoundDocument) {
  const parts = /\/([a-z]+)-(20\d\d)\/$/.exec(doc.url)
  return parts
    ? (extractPublishedDate('', parts[1] + ' 1, ' + parts[2]) ?? '')
    : ''
}

export const districtSources: ExtraSource[] = [
  portal(
    'public-notices',
    'City of New Orleans public meetings and hearings',
    'https://www.trumba.com/events-calendar/la/new-orleans/city-of-new-orleans/calendar/public-notices',
    async (source) => {
      const calendar = await readListing(source, source.rootUrl)
      if (
        !/City of New Orleans (?:&#187;|») Public Meetings\/Hearings/i.test(
          calendar,
        ) ||
        !/Meeting sponsor:/i.test(calendar)
      )
        throw new Error('Missing city hearing notices.')
      return [{ url: source.rootUrl, title: source.name, recordKind: 'other' }]
    },
  ),
  district(
    'city-park',
    'New Orleans City Park Improvement Association',
    'https://neworleanscitypark.org/about/governance/',
    /\/wp-content\/uploads\/[^ ]+CPIA[^ ]*minutes[^ ]*\.pdf /i,
  ),
  district(
    'business-park',
    'New Orleans Regional Business Park',
    'https://www.norbp.net/park/events',
    /\/images\/[^ ]*agenda[^ ]*\.pdf /i,
  ),
  district(
    'french-market',
    'French Market Corporation',
    'https://www.frenchmarket.org/public-notices/',
    /\/wp-content\/uploads\/[^ ]*(?:BOD|Board)-(?:Agenda|Minutes)[^ ]*\.pdf /i,
  ),
  stateBoard(
    152,
    'flood-east',
    'Southeast Louisiana Flood Protection Authority East',
    'coastal',
  ),
  stateBoard(
    349,
    'regional-planning',
    'Regional Planning Commission and Transportation Policy Committee',
  ),
  stateBoard(309, 'human-services', 'Metropolitan Human Services District'),
  stateBoard(263, 'biodistrict', 'BioDistrict New Orleans'),
  portal(
    'flood-west',
    'Southeast Louisiana Flood Protection Authority West',
    'https://slfpaw.org/events/category/regular-board-meeting/list/?eventDisplay=past',
    folders(
      /\/event\/[^ ]+\/ Regular Board Meeting/i,
      /\/wp-content\/uploads\/[^ ]+\.pdf (?:Agenda|Minutes)\b/i,
      4,
      (pages) => pages.reverse(),
    ),
    'coastal',
  ),
  portal(
    'lakefront',
    'Lakefront Management Authority',
    'https://nolalakefront.com/agenda-minutes/',
    folders(
      /\/agenda-minutes\/[a-z]+-20\d\d\/ /i,
      /\/wp-content\/uploads\/[^ ]+(?:agenda|minutes|notice)[^ ]*\.pdf /i,
      4,
      (pages) =>
        pages.sort((a, b) => monthNumber(b).localeCompare(monthNumber(a))),
    ),
  ),
  portal(
    'mid-city',
    'Mid-City Security District',
    'https://midcitysecuritydistrict.org/agenda-minutes/',
    folders(
      /\/(?:agenda|minutes)-[^ ]+\/ /i,
      /\/wp-content\/uploads\/[^ ]+(?:agenda|minutes)[^ ]*\.pdf /i,
      6,
    ),
  ),
  district(
    'lake-bullard',
    'Lake Bullard Neighborhood Improvement District',
    'https://www.lakebullard.org/minutes',
    /\/_files\/ugd\/[^ ]+\.pdf .*(?:20\d\d)/i,
    ['7a9bdf50-eb9e-46d2-be32-d69184f6407a.filesusr.com'],
  ),
  sourcePages(
    NO,
    'orleans-redevelopment',
    'New Orleans Redevelopment Authority',
    'parish',
    [
      listing(
        'Board and committee PDFs',
        'https://www.noraworks.org/about/meetings',
        /\/images\/[^ ]+(?:Agenda|Minutes)[^ ]*\.pdf /i,
      ),
      listing(
        'Published resolutions',
        'https://www.noraworks.org/',
        /\/images\/NORA_Board_Resolution_[^ ]+\.pdf /i,
      ),
    ],
  ),
  district(
    'algiers',
    'Algiers Development District',
    'https://algiersdevelopment.com/public-notices/',
    /\/wp-content\/uploads\/[^ ]+\.pdf .*(?:Agenda|Minutes|Notice)/i,
  ),
  sourcePages(
    NO,
    'orleans-downtown',
    'Downtown Development District',
    'parish',
    [
      listing(
        'Board and committee agendas',
        downtown,
        /\/wp-content\/uploads\/[^ ]*Agenda[^ ]*\.pdf /i,
      ),
      listing(
        'Board and committee minutes',
        downtown,
        /\/wp-content\/uploads\/[^ ]*Minutes[^ ]*\.pdf /i,
      ),
    ],
  ),
  sourcePages(
    NO,
    'orleans-quarter-management',
    'French Quarter Management District',
    'parish',
    [
      listing(
        'Commission agendas',
        quarter,
        /\/wp-content\/uploads\/[^ ]*Board[^ ]*Agenda[^ ]*\.pdf /i,
      ),
      listing(
        'Commission minutes',
        quarter,
        /\/wp-content\/uploads\/[^ ]*Board[^ ]*Minutes[^ ]*\.pdf /i,
      ),
    ],
  ),
  sourcePages(
    NO,
    'orleans-yacht-harbor',
    'New Orleans Municipal Yacht Harbor Management Corporation',
    'parish',
    [
      listing(
        'Board and committee agendas',
        harbor,
        /\/wp-content\/uploads\/(?![^ ]*Jefferson-Parish)[^ ]*Agenda[^ ]*\.pdf /i,
      ),
      listing(
        'Board and committee minutes',
        harbor,
        /\/wp-content\/uploads\/[^ ]*Minutes[^ ]*\.pdf /i,
      ),
    ],
  ),
  district(
    'aviation',
    'New Orleans Aviation Board',
    airport,
    /\/wp-content\/uploads\/[^ ]*(?:Agenda|Hearing)[^ ]*\.pdf /i,
  ),
  district(
    'audubon',
    'Audubon Commission',
    'https://audubonnatureinstitute.org/audubon-commission',
    /\/assets\/2848\/[^ ]*minutes[^ ]*\.pdf /i,
    ['assets.speakcdn.com'],
  ),
  district(
    'recreation',
    'New Orleans Recreation Development Commission',
    'https://nordc.org/about-us/nord-commission',
    /\/nordc\/media\/Assets\/[^ ]*(?:Commission|CPA|NORDC)[^ ]*\.pdf /i,
  ),
  district(
    'housing',
    'Housing Authority of New Orleans',
    'https://www.hano.org/media/board-meetings/',
    /\/wp-content\/uploads\/[^ ]*AGENDA[^ ]*\.pdf (?:View Full Agenda|Full Agenda)/i,
  ),
  portal(
    'library',
    'New Orleans Public Library Board of Directors',
    library,
    folders(
      /\/board-of-directors\/20\d\d(?:-\d+)?\/ /i,
      /\/wp-content\/uploads\/[^ ]*(?:agenda|minutes)[^ ]*\.pdf /i,
      2,
      (pages) => pages.sort((a, b) => b.url.localeCompare(a.url)),
    ),
  ),
  district(
    'exhibition',
    'New Orleans Exhibition Hall Authority and Public Facility Management, Inc.',
    hall,
    /\/wp-content\/uploads\/[^ ]*(?:NOPFMI|Board-Book|FA-Agenda)[^ ]*\.pdf /i,
  ),
  district(
    'exhibition-edd',
    'Exhibition Hall Authority Economic Growth and Development District',
    hall,
    /\/wp-content\/uploads\/[^ ]*-EDD-(?:Agenda|Book)[^ ]*\.pdf /i,
  ),
  district(
    'exhibition-hotel',
    'Exhibition Hall Authority Headquarters Hotel Subdistrict',
    hall,
    /\/wp-content\/uploads\/[^ ]*-HQH-Subdistrict-[^ ]*\.pdf /i,
  ),
  district(
    'exhibition-parcel',
    'Exhibition Hall Authority Parcel 3A Subdistrict',
    hall,
    /\/wp-content\/uploads\/[^ ]*-Parcel-3A-Subdistrict-[^ ]*\.pdf /i,
  ),
]
