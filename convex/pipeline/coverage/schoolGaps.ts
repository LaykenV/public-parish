import { documentLinks } from '../../sources/adapters'
import { publishedFiles } from './northDiscovery'
import { readListing } from './shared'
import type { BodyCheck, ExtraSource } from './types'

const MONROE_SCHEDULE_BLOCK =
  /The (20\d\d) Monroe City School Board Meeting Schedule is now available\s*(?:<\/span>\s*){0,8}(<a\b[^>]*>[\s\S]{1,900}?<\/a>)/gi
const MONROE_HERE_PDF =
  /^https:\/\/www\.mcschools\.net\/_files\/ugd\/c49263_[a-f\d]{32}\.pdf HERE$/i

const calendar =
  'https://resources.finalsite.net/images/v1796954684/rpsbus/ktwclebop2j06pjadujd/RPSBCalendar2027-2028.pdf'
const schedule =
  'https://www.mcschools.net/_files/ugd/c49263_ad8ad395ac6348bc97c0f12d0a75f711.pdf'

// Both are calendars. Neither supplies the meeting outcome or a posting date.
// Keep BoardDocs renders and Simbli JSON out of the PDF/HTML worker.
export const sources: ExtraSource[] = [
  {
    slug: 'rapides-school-calendar',
    name: 'Rapides Parish School Board printable school calendars',
    jurisdictionSlug: 'rapides-parish',
    category: 'school_board',
    rootUrl: 'https://www.rpsb.us/families/calendar',
    allowedHosts: ['www.rpsb.us', 'resources.finalsite.net'],
    cadenceHours: 24,
    maxDocsPerRun: 4,
    firecrawl: 'never',
    listings: [],
    discover: publishedFiles(
      /^https:\/\/www\.rpsb\.us\/fs\/resource-manager\/view\/[a-f0-9-]{36} CLICK HERE (?:TO ACCESS|FOR) THE 20\d\d-20\d\d PRINTABLE CALENDAR$/i,
      [
        {
          url: calendar,
          title: 'Rapides school calendar for 2027-2028',
          recordKind: 'other',
        },
      ],
    ),
  },
  {
    slug: 'monroe-city-school-schedule',
    name: 'Monroe City School Board meeting schedule',
    jurisdictionSlug: 'ouachita-parish',
    category: 'school_board',
    rootUrl: 'https://www.mcschools.net/',
    allowedHosts: ['www.mcschools.net'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    firecrawl: 'never',
    listings: [],
    discover: async (source, now, report) => {
      // Several unrelated homepage links say HERE. Bind the anchor to the
      // immediately preceding year and board name, including Wix span tags.
      const html = await readListing(source, source.rootUrl)
      const year = now.getUTCFullYear()
      const files = []
      for (const hit of html.matchAll(MONROE_SCHEDULE_BLOCK)) {
        if (![year, year + 1].includes(Number(hit[1]))) continue
        const doc = documentLinks(
          hit[2],
          source.rootUrl,
          MONROE_HERE_PDF,
          source.allowedHosts,
        ).at(0)
        if (doc)
          files.push({
            url: doc.url,
            title: hit[1] + ' Monroe City School Board meeting schedule',
            recordKind: 'other' as const,
          })
      }
      if (!files.some((doc) => doc.title.startsWith(String(year))))
        report('Missing current Monroe City board schedule.')
      if (files.length > 2) report('Unexpected Monroe City schedule links.')
      return files.slice(0, 2)
    },
  },
]

export const bodies: BodyCheck[] = [
  {
    parish: 'rapides-parish',
    kind: 'school',
    body: 'Rapides Parish School Board',
    officialUrl: sources[0].rootUrl,
    sourceSlugs: [sources[0].slug],
    checkedOn: '2026-12-17',
    channels: ['attachment'],
    sampleUrls: [calendar],
    gaps: [
      'The calendar shows the resulting dates. The December 1 vote is in BoardDocs item 10. A saved calendar can outlast a revision.',
    ],
    fallback:
      'Review the public roll call at https://go.boarddocs.com/la/rpsb/Board.nsf/goto?open&id=DZZP9S638576 and check later amendments.',
  },
  {
    parish: 'ouachita-parish',
    kind: 'school',
    body: 'City of Monroe School Board',
    officialUrl: sources[1].rootUrl,
    sourceSlugs: [sources[1].slug],
    checkedOn: '2026-12-17',
    channels: ['notice'],
    sampleUrls: [schedule],
    gaps: [
      'The annual schedule lists December 8 subject to change. It cannot establish attendance, action or individual notice time.',
    ],
    fallback:
      'Check https://www.mcschools.net/board-minutes for each meeting and special call.',
  },
]
