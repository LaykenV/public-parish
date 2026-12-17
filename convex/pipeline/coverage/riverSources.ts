import { html, page } from './riverHtml'
import { districtSources } from './riverDistricts'
import {
  contracts,
  debtBoard,
  introductions,
  legistarPackets,
  millages,
} from './riverDiscovery'
import {
  bernardSchoolFinance,
  plaqueminesSchoolMeetings,
  schoolCalendar,
} from './riverSchools'
import { granicusSources } from './riverGranicus'
import { bernardPort, portRecords } from './riverPorts'
import {
  cityArchive,
  civilService,
  councilMeasures,
  development,
  medical,
  municipalComplex,
} from './riverMeetings'
import type { ExtraSource } from './types'

const NO = 'orleans-parish'
const SB = 'st-bernard-parish'
const PP = 'plaquemines-parish'
const stBernard = 'https://www.sbpg.net'
const plaquemines = 'https://www.plaqueminesparish.gov'
const city = 'https://nola.gov/next'
const planning = city + '/city-planning/meetings/'
const hdlc = city + '/hdlc/meetings/'
const vcc = city + '/vieux-carre-commission/meetings/'
const swb = 'https://www.swbno.org/BoardMeetings/Past'
const sbPort = 'https://www.stbernardport.com/meeting-agendas-and-minutes'
const ppSchools =
  'https://www.ppsb.org/apps/pages/index.jsp?uREC_ID=170425&type=d&pREC_ID=1029106'
const noSchools = 'https://nolapublicschools.com/community'
const noPort = 'https://portnola.com/info/board-and-staff/'
const rail = 'https://railnola.com/info/'
const archiveFile = /\/Archive\.aspx\?ADID=\d+ /i

type Local = typeof NO | typeof SB | typeof PP
// CivicPlus gives each public body a category. The same date can appear
// under several categories, including separate parish and port hearings.
function meeting(
  parish: typeof SB | typeof PP,
  slug: string,
  name: string,
  path: string,
  match = /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i,
  category: ExtraSource['category'] = 'parish',
) {
  const site = parish === SB ? stBernard : plaquemines
  return html(parish, slug, name, category, [
    page(name, site + '/AgendaCenter/' + path, match),
  ])
}

function archive(site: string, label: string, id: number) {
  return page(label, site + '/Archive.aspx?AMID=' + id, archiveFile)
}

const parishSources: ExtraSource[] = [
  // The two existing council filters already pick up icon-only minutes
  // through the shadow adapter. Add only records outside those filters.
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
  {
    slug: 'plaquemines-development',
    name: 'Plaquemines Parish Development Board',
    jurisdictionSlug: PP,
    category: 'parish',
    rootUrl:
      plaquemines + '/AgendaCenter/Plaquemines-Parish-Development-Board-6',
    allowedHosts: ['www.plaqueminesparish.gov'],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: development,
  },
  meeting(
    PP,
    'plaquemines-itep',
    'Plaquemines Industrial Tax Exemption Program Committee',
    'Industrial-Tax-Exemption-Program-ITEP-Com-10',
    /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i,
    'tax_breaks',
  ),
  meeting(
    PP,
    'plaquemines-audit-committee',
    'Plaquemines Parish Council Audit Committee',
    'Plaquemines-Parish-Council-Audit-Committe-4',
  ),
  meeting(
    PP,
    'plaquemines-civil-service',
    'Plaquemines Civil Service',
    'Civil-Service-5',
  ),
  {
    slug: 'plaquemines-introductions',
    name: 'Plaquemines Council and Port introductions',
    jurisdictionSlug: PP,
    category: 'parish',
    rootUrl: plaquemines + '/332/Introduced-Resolutions-Ordinances',
    allowedHosts: ['www.plaqueminesparish.gov'],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: introductions,
  },
  {
    slug: 'plaquemines-medical',
    name: 'Plaquemines Medical Center Board of Commissioners',
    jurisdictionSlug: PP,
    category: 'parish',
    rootUrl:
      'https://plaqueminesmedicalcenter.com/plaquemines-medical-center-board-meeting-agendas/',
    allowedHosts: [
      'plaqueminesmedicalcenter.com',
      'www.plaqueminesmedicalcenter.com',
    ],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: medical,
  },
  html(
    PP,
    'plaquemines-port-budget',
    'Plaquemines Port public budget notices',
    'budget',
    [
      page(
        'Budget summary and proposed budget',
        'https://www.louisianagatewayport.com/public-agendas-{year}',
        /\/hubfs\/20\d{2}[^ ]*budget[^ ]*\.pdf/i,
      ),
    ],
  ),
  html(PP, 'plaquemines-budget', 'Plaquemines Parish budgets', 'budget', [
    page(
      'Current proposal',
      plaquemines + '/269/Budget-Information',
      /\/DocumentCenter\/View\/\d+\/[^ ]*Proposed-Budget/i,
    ),
    archive(plaquemines, 'Adopted budgets', 38),
    archive(plaquemines, 'Proposed budgets', 39),
  ]),
  html(PP, 'plaquemines-audit', 'Plaquemines Parish audits', 'audit', [
    archive(plaquemines, 'Annual financial reports', 40),
    page(
      'Internal audit reports',
      plaquemines + '/437/Audit-Reports',
      /\/DocumentCenter\/View\/\d+\/20\d{2}[-_]/i,
    ),
  ]),
  html(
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
  meeting(
    SB,
    'st-bernard-assessment',
    'St. Bernard Parish Board of Assessment Review',
    'Council-2',
    /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ .*Board of Assessment Review/i,
  ),
  meeting(
    SB,
    'st-bernard-appointments',
    'St. Bernard Appointments Review Board',
    'Appointments-Review-Board-13',
  ),
  meeting(
    SB,
    'st-bernard-finance',
    'St. Bernard Parish Executive Finance Committee',
    'Executive-Finance-Committee-Agendas-3',
  ),
  meeting(
    SB,
    'st-bernard-housing',
    'St. Bernard Housing, Redevelopment and Quality of Life Commission',
    'Housing-Redevelopment-Quality-of-Life-Com-4',
  ),
  meeting(
    SB,
    'st-bernard-personnel',
    'St. Bernard Parish Personnel Board',
    'Personnel-Board-11',
  ),
  meeting(
    SB,
    'st-bernard-hospital',
    'St. Bernard Parish Hospital Service District',
    'St-Bernard-Parish-Hospital-Service-Distr-8',
  ),
  ...(['Ordinance', 'Resolution'] as const).map((kind): ExtraSource => ({
    slug: 'st-bernard-' + kind.toLowerCase() + 's',
    name: 'St. Bernard Parish council ' + kind.toLowerCase() + 's',
    jurisdictionSlug: SB,
    category: 'parish',
    rootUrl:
      stBernard + '/Archive.aspx?AMID=' + (kind === 'Ordinance' ? 49 : 50),
    allowedHosts: ['www.sbpg.net'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: councilMeasures(kind),
  })),
  html(
    SB,
    'st-bernard-president',
    'St. Bernard Parish President reports',
    'parish',
    [archive(stBernard, 'Reports to the council', 41)],
  ),
  html(SB, 'st-bernard-assessor', 'St. Bernard Parish Assessor', 'budget', [
    page(
      'Budget, millage and open book notices',
      'https://www.stbassessor.com/public-notices',
      /\/sites\/default\/files\/notices\/[^ ]+\.pdf /i,
    ),
  ]),
  html(
    SB,
    'st-bernard-public-notices',
    'St. Bernard Parish public notices',
    'parish',
    [
      page(
        'Hearing notices and council calendars',
        stBernard + '/CivicAlerts.aspx?CID=10',
        /\/m\/newsflash\/Home\/Detail\/\d+ /i,
      ),
    ],
  ),
  html(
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
  html(SB, 'st-bernard-audit', 'St. Bernard Parish annual audits', 'audit', [
    archive(stBernard, 'Annual audits', 38),
  ]),
  html(
    SB,
    'st-bernard-water',
    'St. Bernard Parish water system reports',
    'utility',
    [archive(stBernard, 'Water quality reports', 45)],
  ),
  {
    slug: 'st-bernard-port',
    name: 'St. Bernard Port, Harbor and Terminal District',
    jurisdictionSlug: SB,
    category: 'parish',
    rootUrl: sbPort,
    allowedHosts: ['www.stbernardport.com', 'static1.squarespace.com'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: bernardPort,
  },
  html(SB, 'st-bernard-library', 'St. Bernard Parish Library Board', 'parish', [
    page(
      'Board meetings and handouts',
      'https://mysbpl.org/BoardMeetingData/index.php?year={year}',
      /\/BoardMeetingData\/(?:Agenda|Minutes)\/[^ ]+\.pdf /i,
      'desc',
    ),
  ]),
]

function calendar(
  parish: Local,
  slug: string,
  name: string,
  id: number,
): ExtraSource {
  return {
    slug,
    name,
    jurisdictionSlug: parish,
    category: 'school_board',
    rootUrl:
      'https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=' +
      id,
    allowedHosts: ['simbli.eboardsolutions.com'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: schoolCalendar,
  }
}

const schools: ExtraSource[] = [
  {
    slug: 'plaquemines-school-meetings',
    name: 'Plaquemines Parish School Board notices and agendas',
    jurisdictionSlug: PP,
    category: 'school_board',
    rootUrl: 'https://www.ppsb.org/apps/events/ical/?id=3',
    allowedHosts: ['www.ppsb.org'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: plaqueminesSchoolMeetings,
  },
  calendar(
    SB,
    'st-bernard-school-board',
    'St. Bernard Parish School Board calendar',
    36031969,
  ),
  calendar(
    PP,
    'plaquemines-school-calendar',
    'Plaquemines Parish School Board calendar',
    36031623,
  ),
  calendar(
    NO,
    'orleans-school-calendar',
    'Orleans Parish School Board calendar',
    36031512,
  ),
  {
    slug: 'st-bernard-school-finance',
    name: 'St. Bernard Parish School Board budget and bids',
    jurisdictionSlug: SB,
    category: 'school_board',
    rootUrl: 'https://www.sbpsb.org/departments/business-finance',
    allowedHosts: ['www.sbpsb.org', 'resources.finalsite.net'],
    cadenceHours: 24,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: bernardSchoolFinance,
  },
  html(
    PP,
    'plaquemines-school-board',
    'Plaquemines Parish School Board finances',
    'school_board',
    [
      page(
        'Original and amended budgets',
        ppSchools,
        /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Budget (?:Amended )?20/i,
        'desc',
      ),
      page(
        'Monthly budget comparisons',
        ppSchools,
        /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Budget vs/i,
        'desc',
      ),
      page(
        'Financial audits',
        ppSchools,
        /\/\/4\.files\.edl\.io\/[^ ]+\.pdf Audit/i,
        'desc',
      ),
    ],
    ['4.files.edl.io'],
  ),
  html(
    NO,
    'orleans-school-board',
    'Orleans Parish School Board finances and bids',
    'school_board',
    [
      page(
        'Budget proposals, messages and adopted budgets',
        noSchools + '/financials',
        /\/documents\/(?:adopted-budget|proposed-budget|budget-message)-[^ ]+\/download /i,
      ),
      page(
        'Financial audits',
        noSchools + '/financials',
        /\/documents\/audit-report-[^ ]+\/download /i,
      ),
      page(
        'Requests for proposals and invitations to bid',
        noSchools + '/business-resources/solicitations',
        /\/documents\/(?:final-)?(?:rfp|itb|rfq)-[^ ]+\/download /i,
      ),
    ],
    ['www.nolapublicschools.com'],
  ),
  html(
    NO,
    'orleans-school-actions',
    'Orleans Parish School Board public announcements',
    'school_board',
    [
      page(
        'Board action summaries',
        'https://www.nolapublicschools.com/news/press-releases',
        /\/news\/press-releases\/opsb-(?:approves|votes|adopts|authorizes|renews|rejects)-/i,
      ),
    ],
    ['nolapublicschools.com'],
  ),
]

function transit(slug: string, name: string, bodyFilter: RegExp): ExtraSource {
  return {
    slug,
    name: 'New Orleans RTA ' + name,
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: 'https://norta.legistar.com/Calendar.aspx',
    allowedHosts: [
      'norta.legistar.com',
      'norta.legistar1.com',
      'webapi.legistar.com',
    ],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [
      {
        kind: 'legistar_json',
        label: name,
        client: 'norta',
        bodyFilter,
        includeMinutes: true,
      },
    ],
  }
}

function cityMeetings(
  slug: string,
  name: string,
  url: string,
  match: RegExp,
): ExtraSource {
  return {
    slug: 'orleans-' + slug,
    name,
    category: 'parish',
    jurisdictionSlug: NO,
    rootUrl: url,
    allowedHosts: ['nola.gov'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: cityArchive(match),
  }
}

const orleansSources: ExtraSource[] = [
  {
    slug: 'orleans-municipal-complex',
    name: 'Municipal Complex Advisory Committee',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: city + '/municipal-complex-advisory-committee/meetings/',
    allowedHosts: ['nola.gov'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: municipalComplex,
  },
  {
    slug: 'orleans-civil-service',
    name: 'New Orleans Civil Service Commission',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: city + '/civil-service/topics/commission/commission-meetings/',
    allowedHosts: ['nola.gov'],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: civilService,
  },
  cityMeetings(
    'retirement',
    'New Orleans Municipal Employees’ Retirement System Board of Trustees',
    city + '/new-orleans-municipal-employees-retirement-system/meetings/',
    /\/NOMERS\/Meetings\/Board-of-Trustees\/[^ ]+Minutes[^ ]*\.pdf/i,
  ),
  {
    slug: 'orleans-contracts',
    name: 'New Orleans city contracts',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: 'https://contracts.nola.gov/',
    allowedHosts: ['contracts.nola.gov'],
    cadenceHours: 24,
    maxDocsPerRun: 12,
    firecrawl: 'never',
    listings: [],
    discover: contracts,
  },
  {
    slug: 'orleans-millages',
    name: 'New Orleans Treasury levies and district fees',
    jurisdictionSlug: NO,
    category: 'budget',
    rootUrl: city + '/treasury/topics/millages-how-taxes-are-calculated/',
    allowedHosts: ['nola.gov'],
    cadenceHours: 24,
    maxDocsPerRun: 1,
    firecrawl: 'never',
    listings: [],
    discover: millages,
  },
  {
    slug: 'orleans-council-attachments',
    name: 'New Orleans City Council meeting attachments',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: 'https://cityofno.legistar.com/Calendar.aspx',
    allowedHosts: [
      'cityofno.legistar.com',
      'webapi.legistar.com',
      'cityofno.legistar1.com',
      'cityofno.granicus.com',
    ],
    cadenceHours: 6,
    maxDocsPerRun: 24,
    firecrawl: 'never',
    listings: [],
    discover: legistarPackets('cityofno'),
  },
  {
    slug: 'orleans-rta-attachments',
    name: 'New Orleans RTA board meeting attachments',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: 'https://norta.legistar.com/Calendar.aspx',
    allowedHosts: [
      'norta.legistar.com',
      'webapi.legistar.com',
      'norta.legistar1.com',
    ],
    cadenceHours: 6,
    maxDocsPerRun: 12,
    firecrawl: 'never',
    listings: [],
    discover: legistarPackets('norta'),
  },
  {
    slug: 'orleans-debt',
    name: 'Board of Liquidation, City Debt',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: 'https://bolcd.com/BoardMeetings?SelectedTabID=1',
    allowedHosts: ['bolcd.com'],
    cadenceHours: 6,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: debtBoard,
  },
  html(
    NO,
    'orleans-swbno-finance',
    'Sewerage and Water Board budgets and financial reports',
    'utility',
    [
      page(
        'Operating and capital budgets',
        'https://www.swbno.org/Reports/Budgets',
        /\.blob\.core\.windows\.net\/(?:swbno-documents|www-documents\/Reports)\/[^ ]+\.pdf /i,
      ),
      page(
        'Financial reports',
        'https://www.swbno.org/Reports/Financial',
        /\.blob\.core\.windows\.net\/(?:swbno-documents|www-documents\/Reports)\/[^ ]+\.pdf /i,
      ),
    ],
    ['webwstprodstussc1.blob.core.windows.net'],
  ),
  html(
    NO,
    'orleans-budget',
    'New Orleans city budget presentations',
    'budget',
    [
      page(
        'Adopted capital improvement plans',
        city + '/city-planning/topics/capital-improvement-plan-%28cip%29/',
        /\/(?:getattachment\/NEXT|nola\/media)\/City-Planning\/[^ ]*(?:Capital[-_]Improvement|Adopted-final-CIP)[^ ]*\.pdf/i,
      ),
      page(
        'Proposed budgets presented to council',
        city + '/mayors-office/topics/budget/',
        /\/nola\/media\/Mayor-s-Office\/Budget\/\d{4}\/[^ ]*\.pdf /i,
      ),
    ],
  ),
  html(NO, 'orleans-audit', 'New Orleans annual financial reports', 'audit', [
    page(
      'Annual comprehensive financial reports',
      city + '/finance/topics/annual-comprehensive-financial-report/',
      /\/nola\/media\/Finance\/[^ ]+\.pdf .*Financial Report/i,
    ),
  ]),
  cityMeetings(
    'planning',
    'New Orleans City Planning Commission',
    planning,
    /\/City-Planning\/Meetings\/[^ ]+\/City-Plannin?g-Commission[^ ]+\.pdf\/?/i,
  ),
  cityMeetings(
    'zoning',
    'New Orleans Board of Zoning Adjustments',
    planning,
    /\/City-Planning\/Meetings\/[^ ]+\/Board-of-Zoning-Adjustments[^ ]+\.pdf\/?/i,
  ),
  cityMeetings(
    'planning-advisory',
    'New Orleans Planning Advisory Committee',
    planning,
    /\/City-Planning\/Meetings\/[^ ]+\/Planning-Advisory-Committee\/[^ ]+\.pdf\/?/i,
  ),
  cityMeetings(
    'design-advisory',
    'New Orleans Design Advisory Committee',
    planning,
    /\/City-Planning\/Meetings\/[^ ]+\/Design-Advisory-Committee\/[^ ]+\.pdf\/?/i,
  ),
  cityMeetings(
    'hdlc',
    'New Orleans Historic District Landmarks Commission',
    hdlc,
    /\/HDLC\/Meetings\/Agendas\/New-Orleans-Agendas\/Commission\/[^ ]+\.pdf/i,
  ),
  cityMeetings(
    'hdlc-review',
    'New Orleans HDLC Architectural Review Committee',
    hdlc,
    /\/HDLC\/Meetings\/Agendas\/New-Orleans-Agendas\/Architectural-Review-Committee\/[^ ]+\.pdf/i,
  ),
  cityMeetings(
    'cbd-hdlc',
    'Central Business District Historic District Landmarks Commission',
    hdlc,
    /\/HDLC\/Meetings\/Agendas\/CBD-Agenda\/Commission\/[^ ]+\.pdf/i,
  ),
  cityMeetings(
    'cbd-hdlc-review',
    'CBD HDLC Architectural Review Committee',
    hdlc,
    /\/HDLC\/Meetings\/Agendas\/CBD-Agenda\/Architectural-Review-Committee\/[^ ]+\.pdf/i,
  ),
  cityMeetings(
    'vieux-carre',
    'Vieux Carré Commission',
    vcc,
    /\/Vieux-Carre-Commission\/Meetings\/Vieux-Carre-Commission\/[^ ]+\.pdf/i,
  ),
  cityMeetings(
    'vieux-carre-review',
    'Vieux Carré Commission Architectural Committee',
    vcc,
    /\/Vieux-Carre-Commission\/Meetings\/Architectural-Committee\/[^ ]+\.pdf/i,
  ),
  html(
    NO,
    'orleans-swbno-records',
    'Sewerage and Water Board of New Orleans minutes and packets',
    'utility',
    [
      page(
        'Board and committee minutes',
        swb,
        /\/swbno-documents\/[^ ]+_Minutes_[^ ]*\.pdf /i,
      ),
      page(
        'Board and committee packets',
        swb,
        /\/swbno-documents\/[^ ]+_Packet_[^ ]*\.pdf /i,
      ),
      page(
        'Other committee agendas',
        swb,
        /\/swbno-documents\/(?![^ ]*(?:Board%20of%20Directors|Finance%20and%20Administration|Audit%20Committee|Infrastructure%20Advisory%20Board))[^ ]+_Agenda_[^ ]*\.pdf /i,
      ),
    ],
    ['webwstprodstussc1.blob.core.windows.net'],
  ),
  {
    slug: 'orleans-port',
    name: 'Board of Commissioners of the Port of New Orleans',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: noPort + 'board-meetings',
    allowedHosts: ['portnola.com'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: portRecords('PONO', noPort + 'past-board-meetings'),
  },
  {
    slug: 'orleans-belt',
    name: 'New Orleans Public Belt Railroad Commission',
    jurisdictionSlug: NO,
    category: 'parish',
    rootUrl: rail + 'board-staff/board-meetings',
    allowedHosts: ['railnola.com'],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: portRecords('NOPB', rail + 'board-and-staff/past-board-meetings'),
  },
  transit('orleans-rta', 'Board of Commissioners', /^Board of Commissioners$/i),
  transit('orleans-rta-finance', 'Finance Committee', /^Finance Committee$/i),
  transit(
    'orleans-rta-operations',
    'Operations and Administration Committee',
    /^Operations (?:&|and) Administration Committee$/i,
  ),
  transit(
    'orleans-rta-riders',
    'Riders Advisory Committee',
    /^Riders Advisory Committee$/i,
  ),
]

export const riverListings: ExtraSource[] = [
  ...parishSources,
  ...schools,
  ...orleansSources,
  ...granicusSources,
  ...districtSources,
]
