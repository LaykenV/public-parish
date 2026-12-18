import { documentLinks } from '../../sources/adapters'
import { sourceConfig } from '../../sources/registry'
import { isCalendarDay } from '../../../src/lib/chicago-day'
import { readListing } from './shared'
import type { ExtraSource, BodyCheck } from './types'

const UPCOMING_LINK = / Council Agenda\s*\(Upcoming\)\s*$/i
const VIEW_DOC_PATH = /^\/OBCouncil\/ViewDocument\.aspx$/i
const DOC_ID_RE = /^\d{1,12}$/
const HEADING_RE =
  /\b(?:REGULAR|SPECIAL) MEETING LAFAYETTE (PARISH|CITY) COUNCIL .{1,260}?\b([A-Z]+DAY), ([A-Z]+) (\d{1,2}),? (20\d{2})\s+[\d:]+\s*[AP]\.?M\.?\s+AGENDA\b/
const MEASURE_CODE = /^\s*\d{1,3}\.\s+([CPJ])[OR]-\d{3}-20\d{2}\b/gim
const WHITESPACE = /\s+/g

const council = sourceConfig('lafayette-parish')!
const slug = 'lafayette-upcoming'
export const sources: ExtraSource[] = [
  {
    ...council,
    slug,
    name: 'Lafayette City and Parish Councils · combined upcoming agenda',
    cadenceHours: 6,
    firecrawl: 'never',
    listings: [],
    discover: async (source, _now, report) => {
      const page = await readListing(source, source.rootUrl)
      // Use the ID on the council page. It can keep the same link as a new
      // agenda replaces the prior one, so the version digest is essential.
      const links = documentLinks(page, source.rootUrl, UPCOMING_LINK, [
        'apps.lafayettela.gov',
      ])
      const records = links.flatMap((link) => {
        const u = new URL(link.url)
        const id = u.searchParams.get('docID')
        if (
          !VIEW_DOC_PATH.test(u.pathname) ||
          !id ||
          !DOC_ID_RE.test(id) ||
          u.searchParams.size !== 1
        ) {
          report('Unrecognized council agenda link.')
          return []
        }
        return [
          {
            url:
              'https://apps.lafayettela.gov/OBCouncil/api/Document/' + id + '/',
            title: 'Upcoming combined council agenda',
            officialId: 'onbase:upcoming:' + id,
            recordKind: 'agenda' as const,
          },
        ]
      })
      if (records.length !== 1)
        report('Check the number of upcoming agenda links.')
      return records
    },
  },
]
export const bodies: BodyCheck[] = [
  'Lafayette City Council',
  'Lafayette Parish Council',
].map((body) => ({
  parish: 'lafayette-parish',
  body,
  kind: body.includes('City') ? 'municipality' : 'parish',
  officialUrl: council.rootUrl,
  sourceSlugs: [slug],
  channels: ['agenda'],
  checkedOn: '2026-12-17',
  sampleUrls: ['https://apps.lafayettela.gov/OBCouncil/api/Document/2231983/'],
  gaps: [
    'The combined packet does not establish a vote or original posting time. Separate the city, parish and joint items.',
  ],
  fallback:
    'Compare the current council agenda with each numbered attachment on the meeting portal.',
}))

const months =
  'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(
    ' ',
  )
const weekdays =
  'SUNDAY MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY'.split(' ')
// Use the date printed under both meeting headings. A date in the
// appropriation text, the filename, or the website footer is insufficient.
export function combinedMeetingDay(pages: ReadonlyArray<{ text: string }>) {
  const days = new Map<string, string>()
  for (const page of pages) {
    const header = page.text
      .slice(0, 1200)
      .toUpperCase()
      .replace(WHITESPACE, ' ')
    const m = HEADING_RE.exec(header)
    if (!m) continue
    const day = [
      m[5],
      String(months.indexOf(m[3]) + 1).padStart(2, '0'),
      m[4].padStart(2, '0'),
    ].join('-')
    if (!isCalendarDay(day) || weekdays[new Date(day).getUTCDay()] !== m[2])
      return
    if (days.has(m[1]) && days.get(m[1]) !== day) return
    days.set(m[1], day)
  }
  if (days.size === 2 && days.get('CITY') === days.get('PARISH'))
    return days.get('CITY')
}
export function councilItemBody(
  sourceSlug: string,
  bodyKey: string,
  primary: string,
) {
  if (sourceSlug !== slug) return bodyKey
  const codes = new Set(
    [...primary.matchAll(MEASURE_CODE)].map((m) => m[1].toUpperCase()),
  )
  if (codes.size !== 1) return bodyKey
  if (codes.has('C')) return 'lafayette-city'
  if (codes.has('P')) return 'lafayette-parish-council'
  return 'lafayette-joint'
}
