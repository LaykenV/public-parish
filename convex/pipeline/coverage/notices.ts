import {
  bernardCharters,
  calcasieuNews,
  livingstonNews,
} from './noticesDiscovery'
import type { BodyCheck, ExtraSource } from './types'

const school = {
  category: 'school_board',
  cadenceHours: 6,
  firecrawl: 'never',
  listings: [],
} as const satisfies Pick<
  ExtraSource,
  'category' | 'cadenceHours' | 'firecrawl' | 'listings'
>

const calcasieu: ExtraSource = {
  ...school,
  slug: 'calcasieu-school-news',
  name: 'Calcasieu Parish School Board announcements',
  jurisdictionSlug: 'calcasieu-parish',
  rootUrl: 'https://www.cpsb.org/news-page',
  allowedHosts: ['www.cpsb.org'],
  maxDocsPerRun: 10,
  discover: calcasieuNews,
}

const livingston: ExtraSource = {
  ...school,
  slug: 'livingston-school-news',
  name: 'Livingston Parish Public Schools announcements',
  jurisdictionSlug: 'livingston-parish',
  rootUrl: 'https://www.lpsb.org/l_p_p_s_news',
  allowedHosts: ['www.lpsb.org'],
  maxDocsPerRun: 20,
  discover: livingstonNews,
}

const bernard: ExtraSource = {
  ...school,
  slug: 'st-bernard-school-charters',
  name: 'St. Bernard Parish School Board charter notices',
  jurisdictionSlug: 'st-bernard-parish',
  rootUrl:
    'https://www.sbpsb.org/our-district/legislative-compliance/operational',
  allowedHosts: ['www.sbpsb.org', 'resources.finalsite.net'],
  maxDocsPerRun: 4,
  discover: bernardCharters,
}

export const sources: ExtraSource[] = [calcasieu, livingston, bernard]

// These are additional channels for the existing boards. Keep the roster
// names so a newsroom cannot count as another authority or prove a vote.
function notice(
  source: ExtraSource,
  body: string,
  sample: string,
  gap: string,
  fallback: string,
): BodyCheck {
  return {
    parish: source.jurisdictionSlug,
    body,
    kind: 'school',
    officialUrl: source.rootUrl,
    sourceSlugs: [source.slug],
    channels: ['notice'],
    checkedOn: '2026-12-17',
    sampleUrls: [sample],
    gaps: [gap],
    fallback,
  }
}

export const bodies: BodyCheck[] = [
  notice(
    calcasieu,
    'Calcasieu Parish School Board',
    'https://www.cpsb.org/news-page/news-details/~board/cpsb-news-feed/post/cpsb-update-on-federal-court-order-in-desegregation-case',
    'The feed links ten releases. Direct retrieval of the transfer update returned 403. The summary omits the new permit rule.',
    'Open the district news page and read the full release. Check the board minutes and the court order separately.',
  ),
  notice(
    livingston,
    'Livingston Parish School Board',
    'https://www.lpsb.org/l_p_p_s_news/doyle_high_school_football_program',
    'The district announced a facility plan. A construction award or payment needs separate evidence.',
    'Check the news cards at https://www.lpsb.org/ and use the school board records to verify authorization.',
  ),
  notice(
    bernard,
    'St. Bernard Parish School Board',
    'https://resources.finalsite.net/images/v1787601009/sbpsborg/nvlzfi1a5ta52op1mtcf/2026-2027CharterSchoolApplicationProcess.pdf',
    'The compliance page can return 403. The schedule sets deadlines. Applications received and decisions remain unverified.',
    'Check the charter PDF on the Operational page for the current cycle. For a decision, check the board minutes.',
  ),
]
