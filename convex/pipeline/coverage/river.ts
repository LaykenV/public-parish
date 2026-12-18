import { contracts, legistarPackets } from './riverDiscovery'
import { granicusSources } from './riverGranicus'
import { cityArchive, councilMeasures } from './riverMeetings'
import { bernardPort, portRecords } from './riverPorts'
import {
  bernardSchoolFinance,
  plaqueminesSchoolMeetings,
  schoolCalendar,
} from './riverSchools'
import {
  htmlListing as page,
  htmlListings,
  htmlSource as html,
  makeSource,
  readListing,
} from './shared'
import type { HtmlTuple } from './shared'
import type { ExtraSource } from './types'

const NO = 'orleans-parish'
const SB = 'st-bernard-parish'
const PP = 'plaquemines-parish'
const stBernard = 'https://www.sbpg.net'
const plaquemines = 'https://www.plaqueminesparish.gov'
const city = 'https://nola.gov/next'
const planning = city + '/city-planning/meetings/'
const swb = 'https://www.swbno.org/BoardMeetings/Past'
const ppSchools =
  'https://www.ppsb.org/apps/pages/index.jsp?uREC_ID=170425&type=d&pREC_ID=1029106'
const noSchools = 'https://nolapublicschools.com/community'
const noPort = 'https://portnola.com/info/board-and-staff/'
const ARCHIVE_FILE = /\/Archive\.aspx\?ADID=\d+ /i
const AGENDA_CENTER =
  /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i
const TRUMBA_HEADING =
  /City of New Orleans (?:&#187;|») Public Meetings\/Hearings/i
const TRUMBA_SPONSOR = /Meeting sponsor:/i

const meeting = (
  parish: typeof SB | typeof PP,
  slug: string,
  name: string,
  path: string,
  match = AGENDA_CENTER,
  category: ExtraSource['category'] = 'parish',
) =>
  html(parish, slug, name, category, [
    page(
      name,
      `${parish === SB ? stBernard : plaquemines}/AgendaCenter/${path}`,
      match,
    ),
  ])

const pages = (
  parish: typeof NO | typeof SB | typeof PP,
  slug: string,
  name: string,
  category: ExtraSource['category'],
  rows: readonly HtmlTuple[],
  otherHosts: string[] = [],
  defaultUrl?: string,
) =>
  html(parish, slug, name, category, htmlListings(rows, defaultUrl), otherHosts)

const archive = (site: string, label: string, id: number): HtmlTuple => [
  label,
  `${site}/Archive.aspx?AMID=${id}`,
  ARCHIVE_FILE,
]

const calendar = (
  parish: typeof NO | typeof SB,
  slug: string,
  name: string,
  id: number,
) =>
  makeSource(
    parish,
    slug,
    name,
    `https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=${id}`,
    schoolCalendar,
    { category: 'school_board' },
  )

const cityMeetings = (slug: string, name: string, match: RegExp) =>
  makeSource(NO, 'orleans-' + slug, name, planning, cityArchive(match))

export const sources: ExtraSource[] = [
  meeting(
    PP,
    'plaquemines-port',
    'Plaquemines Port, Harbor and Terminal District',
    'Plaquemines-Port-3',
    /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ .*\b(?:Port|PPHTD)\b/i,
  ),
  meeting(
    PP,
    'plaquemines-hearings',
    'Plaquemines Parish Council hearings and cancellations',
    'Parish-Council-2',
    /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ .*(?:PPG Budget Hearings?|CANCELED)/i,
  ),
  meeting(
    PP,
    'plaquemines-itep',
    'Plaquemines Industrial Tax Exemption Program Committee',
    'Industrial-Tax-Exemption-Program-ITEP-Com-10',
    AGENDA_CENTER,
    'tax_breaks',
  ),
  pages(
    PP,
    'plaquemines-port-budget',
    'Plaquemines Port public budget notices',
    'budget',
    [
      [
        'Budget summary, proposed budget and hearings',
        'https://www.louisianagatewayport.com/public-agendas-{year}',
        /\/hubfs\/(?:[^ ]*budget[^ ]*\.pdf|[^ ]*\.pdf(?:\?[^ ]*)? .*\bbudget\b)/i,
      ],
    ],
  ),
  pages(PP, 'plaquemines-budget', 'Plaquemines Parish budgets', 'budget', [
    [
      'Current proposal',
      plaquemines + '/269/Budget-Information',
      /\/DocumentCenter\/View\/\d+\/[^ ]*Proposed-Budget/i,
    ],
    archive(plaquemines, 'Adopted budgets', 38),
    archive(plaquemines, 'Proposed budgets', 39),
  ]),
  pages(
    PP,
    'plaquemines-water',
    'Plaquemines Parish water system reports',
    'utility',
    [archive(plaquemines, 'Consumer confidence reports by system', 36)],
  ),
  meeting(
    SB,
    'st-bernard-planning',
    'St. Bernard Parish Planning Commission',
    'Planning-Commission-9',
  ),
  meeting(
    SB,
    'st-bernard-zoning',
    'St. Bernard Parish Board of Zoning Adjustment',
    'Board-of-Zoning-Adjustment-12',
  ),
  ...(['Ordinance', 'Resolution'] as const).map((kind) =>
    makeSource(
      SB,
      `st-bernard-${kind.toLowerCase()}s`,
      `St. Bernard Parish council ${kind.toLowerCase()}s`,
      `${stBernard}/Archive.aspx?AMID=${kind === 'Ordinance' ? 49 : 50}`,
      councilMeasures(kind),
    ),
  ),
  pages(
    SB,
    'st-bernard-public-notices',
    'St. Bernard Parish public notices',
    'parish',
    [
      [
        'Hearing notices and council calendars',
        stBernard + '/CivicAlerts.aspx?CID=10',
        /\/m\/newsflash\/Home\/Detail\/\d+ /i,
      ],
    ],
  ),
  pages(
    SB,
    'st-bernard-budget',
    'St. Bernard Parish budget and spending',
    'budget',
    [
      archive(stBernard, 'Budgets and professional services', 39),
      archive(stBernard, 'Monthly financial statements', 36),
      archive(stBernard, 'Check registers', 37),
    ],
  ),
  pages(
    SB,
    'st-bernard-water',
    'St. Bernard Parish water system reports',
    'utility',
    [archive(stBernard, 'Water quality reports', 45)],
  ),
  makeSource(
    SB,
    'st-bernard-port',
    'St. Bernard Port, Harbor and Terminal District',
    'https://www.stbernardport.com/meeting-agendas-and-minutes',
    bernardPort,
    { otherHosts: ['static1.squarespace.com'] },
  ),

  // Schools
  makeSource(
    PP,
    'plaquemines-school-meetings',
    'Plaquemines Parish School Board notices and agendas',
    'https://www.ppsb.org/apps/events/ical/?id=3',
    plaqueminesSchoolMeetings,
    { category: 'school_board' },
  ),
  calendar(
    SB,
    'st-bernard-school-board',
    'St. Bernard Parish School Board calendar',
    36031969,
  ),
  calendar(
    NO,
    'orleans-school-calendar',
    'Orleans Parish School Board calendar',
    36031512,
  ),
  makeSource(
    SB,
    'st-bernard-school-finance',
    'St. Bernard Parish School Board budget and bids',
    'https://www.sbpsb.org/departments/business-finance',
    bernardSchoolFinance,
    {
      category: 'school_board',
      otherHosts: ['resources.finalsite.net'],
      cadenceHours: 24,
      maxDocsPerRun: 6,
    },
  ),
  pages(
    PP,
    'plaquemines-school-board',
    'Plaquemines Parish School Board finances',
    'school_board',
    [
      [
        'Original and amended budgets',
        /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Budget (?:Amended )?20/i,
        'desc',
      ],
      [
        'Monthly budget comparisons',
        /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Budget vs/i,
        'desc',
      ],
      ['Financial audits', /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Audit/i, 'desc'],
    ],
    ['4.files.edl.io'],
    ppSchools,
  ),
  pages(
    NO,
    'orleans-school-board',
    'Orleans Parish School Board finances and bids',
    'school_board',
    [
      [
        'Budget proposals, messages and adopted budgets',
        noSchools + '/financials',
        /\/documents\/(?:adopted-budget|proposed-budget|budget-message)-[^ ]+\/download /i,
      ],
      [
        'Financial audits',
        noSchools + '/financials',
        /\/documents\/audit-report-[^ ]+\/download /i,
      ],
      [
        'Requests for proposals and invitations to bid',
        noSchools + '/business-resources/solicitations',
        /\/documents\/(?:final-)?(?:rfp|itb|rfq)-[^ ]+\/download /i,
      ],
    ],
    ['www.nolapublicschools.com'],
  ),
  pages(
    NO,
    'orleans-school-actions',
    'Orleans Parish School Board public announcements',
    'school_board',
    [
      [
        'Board action summaries',
        'https://www.nolapublicschools.com/news/press-releases',
        /\/news\/press-releases\/opsb-(?:approves|votes|adopts|authorizes|renews|rejects)-/i,
      ],
    ],
    ['nolapublicschools.com'],
  ),

  // Orleans
  makeSource(
    NO,
    'orleans-contracts',
    'New Orleans city contracts',
    'https://contracts.nola.gov/',
    contracts,
    { cadenceHours: 24, maxDocsPerRun: 12 },
  ),
  makeSource(
    NO,
    'orleans-council-attachments',
    'New Orleans City Council meeting attachments',
    'https://cityofno.legistar.com/Calendar.aspx',
    legistarPackets('cityofno'),
    {
      otherHosts: [
        'webapi.legistar.com',
        'cityofno.legistar1.com',
        'cityofno.granicus.com',
      ],
      maxDocsPerRun: 24,
    },
  ),
  pages(
    NO,
    'orleans-budget',
    'New Orleans city budget presentations',
    'budget',
    [
      [
        'Adopted capital improvement plans',
        city + '/city-planning/topics/capital-improvement-plan-%28cip%29/',
        /\/(?:getattachment\/NEXT|nola\/media)\/City-Planning\/[^ ]*(?:Capital[-_]Improvement|Adopted-final-CIP)[^ ]*\.pdf/i,
      ],
      [
        'Proposed budgets presented to council',
        city + '/mayors-office/topics/budget/',
        /\/nola\/media\/Mayor-s-Office\/Budget\/\d{4}\/[^ ]*\.pdf /i,
      ],
    ],
  ),
  cityMeetings(
    'planning',
    'New Orleans City Planning Commission',
    /\/City-Planning\/Meetings\/[^ ]+\/City-Plannin?g-Commission[^ ]+\.pdf\/?/i,
  ),
  cityMeetings(
    'zoning',
    'New Orleans Board of Zoning Adjustments',
    /\/City-Planning\/Meetings\/[^ ]+\/Board-of-Zoning-Adjustments[^ ]+\.pdf\/?/i,
  ),
  pages(
    NO,
    'orleans-swbno-records',
    'Sewerage and Water Board of New Orleans minutes and packets',
    'utility',
    [
      [
        'Board and committee minutes',
        /\/swbno-documents\/[^ ]+_Minutes_[^ ]*\.pdf /i,
      ],
      [
        'Board and committee packets',
        /\/swbno-documents\/[^ ]+_Packet_[^ ]*\.pdf /i,
      ],
      [
        'Other committee agendas',
        /\/swbno-documents\/(?![^ ]*(?:Board%20of%20Directors|Finance%20and%20Administration|Audit%20Committee|Infrastructure%20Advisory%20Board))[^ ]+_Agenda_[^ ]*\.pdf /i,
      ],
    ],
    ['webwstprodstussc1.blob.core.windows.net'],
    swb,
  ),
  makeSource(
    NO,
    'orleans-port',
    'Board of Commissioners of the Port of New Orleans',
    noPort + 'board-meetings',
    portRecords(noPort + 'past-board-meetings'),
  ),
  makeSource(
    NO,
    'orleans-rta',
    'New Orleans RTA Board of Commissioners',
    'https://norta.legistar.com/Calendar.aspx',
    [
      {
        kind: 'legistar_json',
        label: 'Board of Commissioners',
        client: 'norta',
        bodyFilter: /^Board of Commissioners$/i,
        includeMinutes: true,
      },
    ],
    {
      otherHosts: ['norta.legistar1.com', 'webapi.legistar.com'],
      maxDocsPerRun: 6,
    },
  ),
  ...granicusSources,
  makeSource(
    NO,
    'orleans-public-notices',
    'City of New Orleans public meetings and hearings',
    'https://www.trumba.com/events-calendar/la/new-orleans/city-of-new-orleans/calendar/public-notices',
    async (source) => {
      const cal = await readListing(source, source.rootUrl)
      if (!TRUMBA_HEADING.test(cal) || !TRUMBA_SPONSOR.test(cal))
        throw new Error('Missing city hearing notices.')
      return [{ url: source.rootUrl, title: source.name, recordKind: 'other' }]
    },
  ),
]
