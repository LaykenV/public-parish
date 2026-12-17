import type { Listing } from '../../sources/registry'
import type { ExtraSource } from './types'
import {
  board,
  calcasieuSchool,
  civicCenter,
  civicSupplement,
  datedFiles,
  erathMeetings,
  parishNews,
  permitRegister,
  rateSchedule,
  yearFiles,
  westlake,
  schoolBudgets,
  vermilionLibrary,
  granicus,
  lafayetteEvents,
  notices,
  posts,
  schoolCommittee,
  scott,
} from './westAdapters'

type Parish = 'lafayette' | 'calcasieu' | 'vermilion'
type Discover = NonNullable<ExtraSource['discover']>
type Category = ExtraSource['category']

function source(
  parish: Parish,
  key: string,
  name: string,
  rootUrl: string,
  read: Listing[] | Discover,
  extraHosts: string[] = [],
  category: Category = 'parish',
): ExtraSource {
  return {
    slug: `${parish}-${key}`,
    name,
    jurisdictionSlug: `${parish}-parish`,
    category,
    rootUrl,
    allowedHosts: [new URL(rootUrl).hostname, ...extraHosts],
    cadenceHours: category === 'budget' ? 24 : 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    ...(typeof read === 'function'
      ? { listings: [], discover: read }
      : { listings: read }),
  }
}

function html(
  url: string,
  label: string,
  match: RegExp,
  order: 'asc' | 'desc' = 'asc',
): Listing {
  return { kind: 'html', url, label, match, order }
}
function files(
  parish: Parish,
  key: string,
  name: string,
  url: string,
  match: RegExp,
  category: Category = 'parish',
  order: 'asc' | 'desc' = 'asc',
) {
  return source(
    parish,
    key,
    name,
    url,
    [html(url, name, match, order)],
    [],
    category,
  )
}
function stateNotice(
  parish: Parish,
  key: string,
  name: string,
  asFiled = name,
) {
  return source(
    parish,
    key,
    name,
    'https://www.doa.la.gov/doa/comm/acts-617-and-374-notifications/publication-notices-617-and-374/',
    notices(asFiled),
  )
}
function stateBoard(
  parish: Parish,
  key: string,
  name: string,
  id: number,
  folder: string,
  legacy: number,
  feeds: ('Notices' | 'Minutes')[] = ['Notices', 'Minutes'],
) {
  return source(
    parish,
    key,
    name,
    `https://doaboardsandcomms.la.gov/Entity?id=${id}`,
    board(id, folder, legacy, feeds),
    ['wwwcfprd.doa.louisiana.gov'],
  )
}
function calendar(key: string, name: string, event: RegExp) {
  return source(
    'lafayette',
    key,
    name,
    'https://events.lafayettela.gov/default/Month',
    lafayetteEvents(event),
  )
}
const scottHost = 'https://www.cityofscott.org/'
const cpsb = 'https://www.cpsb.org/our-district/board'
const finalsite = ['resources.finalsite.net']
function committee(key: string, name: string, id: number) {
  return source(
    'calcasieu',
    'school-' + key,
    'Calcasieu Parish School Board ' + name,
    cpsb + '/boardmeetingagendas',
    schoolCommittee(id),
    finalsite,
    'school_board',
  )
}
const granicusRoot =
  'https://calcasieuparishla.granicus.com/ViewPublisher.php?view_id='
const granicusFiles = [
  'granicus_production_attachments.s3.amazonaws.com',
  'd3n9y02raazwpg.cloudfront.net',
]
const sulphur = 'https://www.sulphurla.gov/AgendaCenter/'
const civicPlus = /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ /i
const council =
  'https://cityofbroussard.com/i-want-to/view/city-council-meeting-agendas-and-minutes'
const carencro = 'https://carencro.org/council-meetings/'
const youngsville = 'https://www.youngsville.us/livestream/'
const dequincy = 'https://dequincy.org/city-council-meetings/'
const abbeville = 'https://abbevillela.portal.civicclerk.com/'
const abbevilleFiles = ['abbevillela.api.civicclerk.com']
const erath = 'https://townoferath.com/home/government/'
const gueydan = 'https://gueydan.org/resource-center/agendas/'
const port = 'https://portlc.com/our-port/meeting-annoucements-agendas-minutes/'
const leda = 'https://lafayette.org/ledaboard'
const lcgBids =
  'https://www.lafayettela.gov/business-development/bids-and-purchasing/'
const lakeFinance = 'https://www.cityoflakecharles.com/Archive.aspx?AMID=37'
const apc = 'https://www.planacadiana.org/news-and-events/agendas-and-minutes'
const clib = 'https://calcasieulibrary.org/library-board-of-control-6006'
const llib = 'https://lafayettepubliclibrary.org/board/{year}'
const finance = 'https://www.calcasieu.gov/services/finance/'
const water9 = 'https://carlysswater.com/'
const water14 = 'https://starkswater.myruralwater.com/'
const drainage = 'https://gdd2east.com/'
const lft =
  'https://lftairport.com/business/media-stats/agendas-budget-minutes/'
const lftFiles = ['lftairport.wpenginepowered.com']
const downtown = 'https://www.downtownlafayette.org/board-minutes'
const bayou = 'https://bayouvermiliondistrict.org/commission/'
const vintonPort = 'https://portofvinton.com/about/board-meetings/'
const ward3 = 'https://lcward3recreation.com/agenda-minutes/'
const abg = 'https://abbevillegeneral.com/board-meetings/'
function lakeCharles(key: string, title: string) {
  return source(
    'calcasieu',
    'lake-charles-' + key,
    'Lake Charles ' + title,
    'https://www.cityoflakecharles.com/agendacenter',
    civicCenter(title),
  )
}
const makeBoardListing = (label: string, meetingFilter: RegExp): Listing => ({
  kind: 'diligent_json',
  label,
  tenant: 'vpsb-net',
  meetingFilter,
  documentFilter: /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
  lookbackDays: 110,
})
const vpsb = 'https://vpsb-net.community.diligentoneplatform.com/Portal/'

function permits(parish: Parish, key: string, applicant: string) {
  return source(
    parish,
    key + '-permits',
    'LDEQ public notices for ' + applicant,
    'https://www.deq.louisiana.gov/public-notices?q=' +
      encodeURIComponent(applicant),
    permitRegister(applicant),
  )
}

const rpc = 'https://www.planswla.com/notices.php'
const rpcArchive = 'https://www.planswla.com/notices_expired.php'
const rpcBoard = /\/notices\/(?:minutes\/)?\S*BOARD_MTG_\S*\.pdf /i
const lcvc =
  'https://www.lafayettetravel.com/about-us/board-of-directors/board-meeting-agendas/'
export const sources: ExtraSource[] = [
  files(
    'lafayette',
    'carencro-budget',
    'Carencro budgets',
    'https://carencro.org/city-budget/',
    /\/wp-content\/uploads\/\S+\.pdf .*Budget/i,
    'budget',
  ),
  source(
    'lafayette',
    'scott-budget',
    'Scott city budget',
    scottHost + '2019-2020-budget',
    [
      html(
        scottHost + '2019-2020-budget',
        'Municipal budget',
        /\/_files\/ugd\/66f8d9_\w+\.pdf .*budget/i,
      ),
    ],
    ['static.wixstatic.com'],
    'budget',
  ),
  source(
    'lafayette',
    'water-north-rates',
    'Lafayette Parish Waterworks District North rates',
    'https://www.lpwdn.com/rates-and-policies',
    rateSchedule(/residential meters/i),
    [],
    'utility',
  ),
  source(
    'lafayette',
    'scott-rates',
    'Scott municipal water and sewer rates',
    scottHost + 'utility-services-1',
    rateSchedule(/flat rate charges per month/i),
    [],
    'utility',
  ),
  source(
    'lafayette',
    'youngsville-rates',
    'Youngsville municipal utility rates',
    'https://www.youngsville.us/city-services/utility-services/water-garbage-pickup-and-sewerage/',
    rateSchedule(/utility service rates/i),
    [],
    'utility',
  ),
  source(
    'calcasieu',
    'water-14-rates',
    'Waterworks District 14 of Ward 5 rate table',
    water14 + 'rates-and-policies',
    rateSchedule(/residential service rates/i),
    [],
    'utility',
  ),
  files(
    'calcasieu',
    'water-1-rates',
    'Waterworks District 1 of Ward 1 rates and billing',
    'https://waterdistrictone.com/rates-and-policies',
    /\/documents\/1420\/\S*(?:rates|billing)\S*\.pdf /i,
    'utility',
  ),
  files(
    'calcasieu',
    'water-9-rates',
    'Waterworks District 9 of Ward 4 rates',
    water9 + 'rates-and-policies',
    /\/documents\/1279\/\S*rate\S*\.pdf /i,
    'utility',
  ),
  files(
    'calcasieu',
    'iowa-rates',
    'Iowa municipal water rates',
    'https://iowala.org/water-rates-and-policies',
    /\/documents\/484\/\S+\.pdf .*rates/i,
    'utility',
  ),
  source(
    'vermilion',
    'water-1-rates',
    'Vermilion Parish Waterworks District 1',
    'https://vpwwd1.com/rates-and-policies',
    rateSchedule(/standard residential service rates/i),
    [],
    'utility',
  ),
  source(
    'vermilion',
    'water-2-rates',
    'Southeast Waterworks District 2 rate schedule',
    'https://seww2.com/rates-and-policies',
    rateSchedule(/residential water rates/i),
    [],
    'utility',
  ),
  source(
    'vermilion',
    'water-3-rates',
    'Pecan Island Waterworks District 3 rate schedule',
    'https://www.piwaterdist3.com/rates-and-policies',
    rateSchedule(/standard residential service rates/i),
    [],
    'utility',
  ),
  files(
    'lafayette',
    'youngsville-finance',
    'Youngsville budget, fees and annual report',
    'https://www.youngsville.us/city-services/ordinances/',
    /\/wp-content\/uploads\/\S*(?:Budget|capital-investment-fee|audit-report)\S*\.pdf /i,
    'budget',
  ),
  permits('lafayette', 'lcg', 'Lafayette Consolidated Government'),
  permits('calcasieu', 'jury', 'Calcasieu Parish Police Jury'),
  permits('calcasieu', 'lake-charles', 'City of Lake Charles'),
  permits('calcasieu', 'sulphur', 'City of Sulphur'),
  permits('calcasieu', 'port', 'Lake Charles Harbor and Terminal District'),
  permits('vermilion', 'jury', 'Vermilion Parish Police Jury'),
  permits('vermilion', 'abbeville', 'City of Abbeville'),
  source(
    'vermilion',
    'school-board',
    'Vermilion Parish School Board',
    vpsb,
    [
      makeBoardListing(
        'Regular and special meetings',
        /^Vermilion Parish School Board (?:Regular|Special)/i,
      ),
    ],
    [],
    'school_board',
  ),
  source(
    'vermilion',
    'school-committees',
    'Vermilion Parish School Board committees',
    vpsb,
    [makeBoardListing('Committee meetings', /Committee/i)],
    [],
    'school_board',
  ),
  source(
    'calcasieu',
    'school-board',
    'Calcasieu Parish School Board',
    cpsb,
    calcasieuSchool,
    finalsite,
    'school_board',
  ),
  committee('budget', 'Budget Fiscal Management Committee', 590),
  committee('personnel', 'Auxiliary and Personnel Committee', 589),
  committee('curriculum', 'Curriculum and Instruction Committee', 591),
  committee('benefits', 'Employee Benefits Committee', 592),

  // Existing sources take the VPPJ agendas and notices and the archived
  // CPPJ clip agendas. Neither includes these records.
  files(
    'vermilion',
    'police-jury-minutes',
    'Vermilion Parish Police Jury minutes',
    'https://www.vppj.org/',
    /\/PDFforms\/minutes\/20\d\d\/\S+\.pdf /i,
    'parish',
    'desc',
  ),
  source(
    'calcasieu',
    'jury-packets',
    'Calcasieu Parish Police Jury upcoming agendas and packets',
    granicusRoot + '3',
    granicus('Calcasieu Parish Police Jury'),
    granicusFiles,
  ),
  source(
    'calcasieu',
    'planning',
    'Calcasieu Parish Planning and Zoning Board',
    granicusRoot + '2',
    granicus('Calcasieu Parish Planning and Zoning Board'),
    granicusFiles,
  ),
  files(
    'calcasieu',
    'budget',
    'Calcasieu Parish Police Jury annual budgets',
    finance + 'parish-budget/annual-budget-documents',
    /\/home\/showpublisheddocument\/\d+\/\d+ (?:Proposed )?Annual Budget/i,
    'budget',
  ),
  files(
    'calcasieu',
    'bid-tabs',
    'Calcasieu Parish Police Jury construction and road bid tabs',
    finance + 'construction-and-road-projects-bid-tabs',
    /\/home\/showpublisheddocument\/\d+\/\d+ \d\s?\d\s?-\d/i,
  ),

  // Lafayette Consolidated Government shares an events calendar across
  // independent commissions. The city and parish planners sit separately.
  calendar(
    'city-planning',
    'Lafayette City Planning Commission',
    /^city-planning-commission\b/i,
  ),
  calendar(
    'parish-planning',
    'Lafayette Parish Planning Commission',
    /^parish-planning-commission\b/i,
  ),
  calendar(
    'city-zoning',
    'Lafayette City Zoning Commission',
    /^city-zoning-commission\b/i,
  ),
  calendar(
    'zoning-adjustment',
    'Lafayette Board of Zoning Adjustment',
    /^board-of-zoning-adjustment\b/i,
  ),
  calendar(
    'hearing-examiner',
    'Lafayette hearing examiner',
    /^hearing-examiner\b/i,
  ),
  calendar(
    'professional-services',
    'Lafayette Professional Services Review Committee',
    /^professional-services-review-committee\b/i,
  ),
  calendar(
    'municipal-civil-service',
    'Lafayette Municipal Civil Service Board',
    /^municipal-civil-service-board\b/i,
  ),
  calendar(
    'fire-police',
    'Lafayette Municipal Fire and Police Civil Service Board',
    /^(?:lafayette-municipal-)?fire-and-police-(?:civil-service-)?board\b/i,
  ),
  calendar(
    'preservation',
    'Lafayette Historic Preservation Commission',
    /^lafayette-historic-preservation-commission\b/i,
  ),

  source('lafayette', 'broussard', 'Broussard City Council', council, [
    html(
      council,
      'Council packets',
      /\/documents\/(?:city-)?council\/\S+\.pdf .*Agenda/i,
    ),
    html(
      council,
      'Council minutes',
      /\/documents\/(?:city-)?council\/\S+\.pdf .*Minutes/i,
    ),
  ]),
  stateNotice(
    'lafayette',
    'broussard-planning',
    'Broussard Planning/Zoning Commission',
  ),
  source('lafayette', 'carencro', 'Carencro City Council', carencro, [
    html(
      carencro,
      'Council agendas',
      /\/wp-content\/uploads\/\S+\.pdf .*Agenda/i,
    ),
    html(
      carencro,
      'Council minutes',
      /\/wp-content\/uploads\/\S+\.pdf .*Minutes/i,
    ),
  ]),
  source(
    'lafayette',
    'duson',
    'Duson Town Council',
    'https://townofduson.com/',
    posts(
      /\/duson-city-council-meeting-[\w-]+\/ /i,
      /\/wp-content\/uploads\/20\d\d\/\d\d\/(?![^\s]*(?:CCR|WaterGrade))\S+\.pdf /i,
    ),
  ),
  source(
    'lafayette',
    'scott',
    'Scott City Council',
    scottHost + 'council-meeting-agendas-minutes',
    scott,
    ['static.wixstatic.com'],
  ),
  source(
    'lafayette',
    'scott-planning',
    'Scott Planning Commission',
    scottHost + 'scott-planning-commission-agenda-min',
    scott,
    ['static.wixstatic.com'],
  ),
  stateNotice(
    'lafayette',
    'scott-planning-notices',
    'City of Scott Planning Commission',
  ),
  source('lafayette', 'youngsville', 'Youngsville City Council', youngsville, [
    html(
      youngsville,
      'Council packets',
      /\/wp-content\/uploads\/\S+\.pdf Agenda/i,
    ),
    html(
      youngsville,
      'Council minutes',
      /\/wp-content\/uploads\/\S+\.pdf Minutes/i,
    ),
  ]),

  source(
    'calcasieu',
    'lake-charles-supplement',
    'Lake Charles supplemental council meetings',
    'https://lakecharlesla.portal.civicclerk.com/',
    civicSupplement(
      'lakecharlesla',
      /\bSupplemental (?:City Council Agenda|Minutes)\b/i,
    ),
    ['lakecharlesla.api.civicclerk.com'],
  ),
  source(
    'calcasieu',
    'sulphur-minutes',
    'Sulphur City Council',
    sulphur + 'City-Council-3',
    civicCenter(undefined, 'council'),
  ),
  source(
    'calcasieu',
    'sulphur-land',
    'Sulphur Land Use Commission',
    sulphur + 'Land-Use-Commission-4',
    civicCenter(undefined, 'land'),
  ),
  files(
    'calcasieu',
    'sulphur-civil-service',
    'Sulphur Civil Service Board',
    sulphur + 'Civil-Service-Board-5',
    civicPlus,
  ),
  files(
    'calcasieu',
    'sulphur-zoning',
    'Sulphur Board of Zoning Adjustment',
    sulphur + 'Board-of-Zoning-Adjustment-6',
    civicPlus,
  ),
  source('calcasieu', 'dequincy', 'DeQuincy City Council', dequincy, [
    html(
      dequincy,
      'Council agendas',
      /\/wp-content\/uploads\/\S*agenda\S*\.pdf /i,
    ),
    html(
      dequincy,
      'Council minutes',
      /\/wp-content\/uploads\/\S*minutes\S*\.pdf /i,
    ),
  ]),
  source('calcasieu', 'iowa', 'Town of Iowa', 'https://iowala.org/agendas', [
    html(
      'https://iowala.org/agendas',
      'Agendas',
      /\/documents\/484\/\S+\.pdf /i,
    ),
    html(
      'https://iowala.org/minutes',
      'Minutes',
      /\/documents\/484\/\S+\.pdf /i,
    ),
  ]),
  stateNotice('calcasieu', 'vinton', 'Town of Vinton'),
  source(
    'calcasieu',
    'westlake',
    'Westlake City Council minutes',
    'https://www.cityofwestlake.com/departments/council-meetings/',
    datedFiles({ minutes: /\/wp-content\/uploads\/(?:MT|SP)-\S+\.pdf /i }),
  ),

  source(
    'vermilion',
    'abbeville',
    'Abbeville City Council',
    abbeville,
    [
      {
        kind: 'civicclerk_json',
        label: 'Council agendas, packets and minutes',
        tenant: 'abbevillela',
        eventFilter: /^Regular City Council Meeting/i,
        fileTypeFilter: /^(?:Agenda(?: Packet)?|Minutes)$/i,
      },
    ],
    abbevilleFiles,
  ),
  source(
    'vermilion',
    'abbeville-committees',
    'Abbeville City Council committees',
    abbeville,
    [
      {
        kind: 'civicclerk_json',
        label: 'Committee agendas and minutes',
        tenant: 'abbevillela',
        eventFilter: /^(?:Public Safety )?Committee Meetings?$/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
    ],
    abbevilleFiles,
  ),
  source(
    'vermilion',
    'abbeville-special-committee',
    'Abbeville committee special listings',
    abbeville,
    civicSupplement('abbevillela', /\bCommittee\b/i),
    abbevilleFiles,
  ),
  stateNotice('vermilion', 'delcambre', 'Town of Delcambre'),
  source(
    'vermilion',
    'erath',
    'Town of Erath',
    erath + 'agendas-custom/',
    erathMeetings,
  ),
  source('vermilion', 'gueydan', 'Town of Gueydan', gueydan, [
    html(gueydan, 'Town agendas', /\/wp-content\/uploads\/\S+\.pdf Agenda/i),
    html(gueydan, 'Town minutes', /\/wp-content\/uploads\/\S+\.pdf Minutes/i),
  ]),
  stateNotice('vermilion', 'maurice', 'Town of Maurice'),
  stateNotice(
    'vermilion',
    'industrial-development',
    'Vermilion Parish Industrial Development Board',
    'Vermillion Parish Industrial Development Board',
  ),

  source(
    'calcasieu',
    'lake-charles-port',
    'Lake Charles Harbor and Terminal District',
    port,
    [
      html(
        port,
        'Notices and agendas',
        /\/wp-content\/uploads\/\S+\.pdf Notice and Agenda/i,
      ),
      html(
        port,
        'Meeting minutes',
        /\/wp-content\/uploads\/\S*Minutes-\S+\.pdf /i,
      ),
    ],
  ),
  stateBoard(
    'calcasieu',
    'west-port',
    'West Calcasieu Port Board of Commissioners',
    88,
    'E62FE234-D7A6-4152-B226-247A1D6ECBAA',
    134,
  ),
  stateBoard(
    'vermilion',
    'abbeville-port',
    'Abbeville Harbor and Terminal District',
    55,
    '4FC20DC6-FEBF-40CC-8B7C-F2367BAF93B8',
    100,
    ['Minutes'],
  ),
  files(
    'vermilion',
    'twin-parish-port',
    'Twin Parish Port Commission',
    'https://portofdelcambre.com/minutes/',
    /\/wp-content\/uploads\/\S*Meeting-Reports?\S*\.pdf /i,
  ),
  stateBoard(
    'calcasieu',
    'west-airport',
    'West Calcasieu Parish Airport Managing Board',
    417,
    'E5289F29-3FCA-41FA-9470-9AB9B6D92F5B',
    545,
  ),
  source(
    'calcasieu',
    'chennault',
    'Chennault International Airport Authority',
    'https://chennault.org/about-us/meetings-agenda-minutes/',
    posts(
      /\/20\d\d\/\d\d\/\d\d\/[\w-]+-meeting-(?:agenda|minutes)\/ /i,
      /\/wp-content\/uploads\/20\d\d\/\d\d\/(?!\S*(?:fraud|harassment))\S+\.pdf /i,
    ),
  ),
  source(
    'calcasieu',
    'regional-airport',
    'Lake Charles Regional Airport Authority',
    'https://flylakecharles.com/airport-authority-board/',
    [
      html(
        'https://flylakecharles.com/airport-authority-board/',
        'Board agendas',
        /\/wp-content\/uploads\/\S*Board-Agenda-\S+\.pdf /i,
      ),
      html(
        'https://flylakecharles.com/airport-authority-board/',
        'Board minutes',
        /\/wp-content\/uploads\/\S*Minutes\S*\.pdf /i,
      ),
    ],
  ),

  source(
    'lafayette',
    'lus-rates',
    'Lafayette Utilities System rates',
    'https://lus.org/rates/electric-rates/',
    [
      html(
        'https://lus.org/rates/electric-rates/',
        'Electric schedules',
        /\/wp-content\/uploads\/\S*Electric-Rates\S*\.pdf /i,
      ),
      html(
        'https://lus.org/rates/electric-rates/',
        'Monthly fuel charge',
        /\/wp-content\/uploads\/\S*Monthly-Fuel-Charge\S*\.pdf /i,
      ),
      html(
        'https://lus.org/rates/water-rates/',
        'Water schedules',
        /\/wp-content\/uploads\/\S*[_-]Water-Rates\S*\.pdf /i,
      ),
      html(
        'https://lus.org/rates/wastewater-rates/',
        'Wastewater schedules',
        /\/wp-content\/uploads\/\S*Wastewater-Rates\S*\.pdf /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    'lafayette',
    'power-authority',
    'Lafayette Public Power Authority',
    'https://www.lafayettela.gov/your-government/finance-management/lafayette-public-power-authority/',
    [
      html(
        'https://www.lafayettela.gov/your-government/finance-management/lafayette-public-power-authority/',
        'Adopted budgets',
        /\/media\/\S*lppa\S*budget\S*\.pdf/i,
      ),
      html(
        'https://www.lafayettela.gov/your-government/finance-management/lafayette-public-power-authority/',
        'Financial reports',
        /\/media\/\S*lppa-financial-report-\d{4}\.pdf/i,
      ),
    ],
    [],
    'utility',
  ),
  files(
    'lafayette',
    'water-south',
    'Lafayette Parish Waterworks District South capital improvement fees',
    'https://lpwds.com/news-and-reports/',
    /\/pdfs\/capital-improvement-fee-(?:policy|resolution)\.pdf /i,
    'utility',
  ),
  source(
    'lafayette',
    'water-north',
    'Lafayette Parish Waterworks District North',
    'https://www.lpwdn.com/board-meeting-minutes',
    [
      html(
        'https://www.lpwdn.com/board-meeting-agendas',
        'Agendas',
        /\/documents\/587\/\S+\.pdf /i,
      ),
      html(
        'https://www.lpwdn.com/board-meeting-minutes',
        'Minutes',
        /\/documents\/587\/\S+\.pdf /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    'calcasieu',
    'water-9',
    'Waterworks District 9 of Ward 4',
    water9 + 'board-agendas',
    [
      html(
        water9 + 'board-agendas',
        'Board agendas',
        /\/documents\/1279\/\S+\.pdf /i,
      ),
      html(
        water9 + 'board-meetings-and-minutes',
        'Board minutes',
        /\/documents\/1279\/\S+\.pdf /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    'calcasieu',
    'water-14',
    'Waterworks District 14 of Ward 5',
    water14 + 'board-agendas',
    [
      html(
        water14 + 'board-agendas',
        'Board agendas',
        /\/documents\/1412\/\S+\.pdf /i,
      ),
      html(
        water14 + 'board-meetings-and-minutes',
        'Board minutes',
        /\/documents\/1412\/\S+\.pdf /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    'calcasieu',
    'drainage-2',
    'Consolidated Gravity Drainage District 2',
    drainage,
    [
      html(
        drainage,
        'District agendas',
        /\/wp-content\/uploads\/\S*Agenda\S*\.pdf /i,
      ),
      html(
        drainage,
        'District minutes',
        /\/wp-content\/uploads\/\S*Minutes\S*\.pdf /i,
      ),
    ],
  ),
  stateBoard(
    'vermilion',
    'freshwater',
    'Teche-Vermilion Freshwater District',
    286,
    '6385FA78-DD79-4BC3-8C75-C36FCCCDF8A7',
    382,
    ['Notices'],
  ),
  stateBoard(
    'calcasieu',
    'west-community-center',
    'West Calcasieu Parish Community Center Authority',
    295,
    '49BD3631-C677-4E95-9F08-DD569C2F0C72',
    393,
    ['Minutes'],
  ),
  stateBoard(
    'lafayette',
    'human-services',
    'Acadiana Area Human Services District Governing Board',
    254,
    '19098EFF-321B-485C-9608-048AD3CB6D39',
    343,
  ),
  stateBoard(
    'lafayette',
    'ul-development',
    'University of Louisiana at Lafayette Economic Development District',
    581,
    '65DDDC21-241D-4CEF-B44C-EC7AC072AE9D',
    725,
  ),
  source(
    'lafayette',
    'leda',
    'Lafayette Economic Development Authority',
    leda + 'agendas',
    [
      html(
        leda + 'agendas',
        'Board agendas',
        /\/_board_secure\/\S*%20Board%20\S*\.pdf /i,
      ),
      html(
        leda + 'minutes',
        'Board minutes',
        /\/_board_secure\/\S*%20Board%20\S*\.pdf /i,
      ),
    ],
  ),
  source(
    'lafayette',
    'leda-committees',
    'Lafayette Economic Development Authority committees',
    leda + 'agendas',
    [
      html(
        leda + 'agendas',
        'Executive and finance agendas',
        /\/_board_secure\/\S*(?:Executive|Finance)%20Committee\S*\.pdf /i,
      ),
      html(
        leda + 'minutes',
        'Executive and finance minutes',
        /\/_board_secure\/\S*(?:Executive|Finance)%20Committee\S*\.pdf /i,
      ),
    ],
  ),
  source(
    'lafayette',
    'library',
    'Lafayette Public Library Board of Control',
    'https://lafayettepubliclibrary.org/board',
    [
      html(
        llib,
        'Board agendas',
        /\/ld\.php\?content_id=\d+ .*Agenda .*Board Meeting/i,
        'desc',
      ),
      html(
        llib,
        'Approved minutes',
        /\/ld\.php\?content_id=\d+ .*Minutes .*Board Meeting \(Approved\)/i,
        'desc',
      ),
      html(
        llib,
        'Financial reports',
        /\/ld\.php\?content_id=\d+ Financial Report/i,
        'desc',
      ),
    ],
  ),

  source(
    'lafayette',
    'planning-commission',
    'Acadiana Planning Commission board',
    apc,
    yearFiles(/\/board-meeting-materials\/\S*(?:agenda|minutes)\S*\.pdf /i),
  ),
  source(
    'lafayette',
    'watershed',
    'Acadiana Watershed District board',
    apc,
    yearFiles(
      /\/Acadiana%20Watershed%20District\/(?!\S*TAC)\S*(?:Agenda|Min(?:ute|tue)s)\S*\.pdf /i,
    ),
  ),
  source(
    'lafayette',
    'watershed-advisory',
    'Acadiana Watershed District Technical Advisory Committee',
    apc,
    yearFiles(
      /\/(?:Acadiana%20Watershed%20District|AWD%20Technical%20Advisory%20Committee)\/\S*TAC\S*\.pdf /i,
    ),
  ),
  source(
    'lafayette',
    'transportation-policy',
    'Acadiana Metropolitan Planning Organization Transportation Policy Committee',
    apc,
    yearFiles(/\/TPC\/\S*TPC[_%-](?:Agenda|Action)\S*\.pdf /i),
  ),
  source(
    'lafayette',
    'transportation-technical',
    'Acadiana Metropolitan Planning Organization Transportation Technical Committee',
    apc,
    yearFiles(/\/TTC\/\S*TTC\S*\.pdf /i),
  ),
  source(
    'calcasieu',
    'library',
    'Calcasieu Parish Library Board of Control',
    clib,
    yearFiles(
      /\/calcasieulibrary\/Board_(?:Agendas|Minutes)\/20\d\d\/(?!\S*(?:Finance|Nominating|Committee|Personnel|Policy))\S+\.pdf /i,
    ),
    ['static.libnet.info'],
  ),
  source(
    'calcasieu',
    'library-committees',
    'Calcasieu Parish Library board committees',
    clib,
    yearFiles(
      /\/calcasieulibrary\/Board_(?:Agendas|Minutes)\/20\d\d\/\S*(?:Finance|Nominating|Committee|Personnel|Policy)\S*\.pdf /i,
    ),
    ['static.libnet.info'],
  ),
  source(
    'calcasieu',
    'jury-releases',
    'Calcasieu Parish Police Jury announcements',
    'https://www.calcasieu.gov/residents/news-and-updates',
    parishNews,
  ),
  lakeCharles('downtown', 'Downtown Development Authority'),
  lakeCharles('civil-service', 'Civil Service Board'),
  lakeCharles('alcohol', 'Alcohol Review Board'),
  lakeCharles('preservation', 'Historic Preservation Commission'),
  lakeCharles('armed-forces', "Mayor's Armed Forces Commission"),
  source(
    'calcasieu',
    'sulphur-parks',
    'Sulphur Parks and Recreation Board of Commissioners',
    'https://www.sulphurparks.com/AgendaCenter',
    civicCenter(),
  ),
  files(
    'calcasieu',
    'water-1',
    'Waterworks District 1 of Ward 1',
    'https://waterdistrictone.com/archived-minutes',
    /\/documents\/1420\/\S*MINUTES\S*\.pdf /i,
    'utility',
  ),
  source(
    'calcasieu',
    'ward-3-recreation',
    'Recreation District 1 of Ward 3',
    ward3,
    [
      html(
        ward3,
        'Board agendas',
        /\/wp-content\/uploads\/\S+\.pdf (?!.*Minutes).*Agenda/i,
      ),
      html(
        ward3,
        'Board minutes',
        /\/wp-content\/uploads\/\S+\.pdf .*Minutes/i,
      ),
    ],
  ),
  source(
    'calcasieu',
    'vinton-port',
    'Vinton Harbor and Terminal District',
    vintonPort,
    [
      html(
        vintonPort,
        'Commission agendas',
        /\/wp-content\/uploads\/\S+\.pdf .*Agenda/i,
      ),
      html(
        vintonPort,
        'Commission minutes',
        /\/wp-content\/uploads\/\S+\.pdf .*Minutes/i,
      ),
    ],
  ),
  source(
    'calcasieu',
    'tourism',
    'Lake Charles and Southwest Louisiana Convention and Visitors Bureau',
    'https://www.visitlakecharles.org/about-us/board-of-directors/',
    yearFiles(/\/clients\/lakecharles\/\S*(?:Agenda|Minutes)\S*\.pdf /i),
    ['assets.simpleviewinc.com'],
  ),
  source(
    'vermilion',
    'abbeville-hospital',
    'Vermilion Hospital Service District 2, Abbeville General',
    abg,
    datedFiles({
      agenda: /\/wp-content\/uploads\/\d{6}\w*Adg\S*\.pdf /i,
      minutes: /\/wp-content\/uploads\/\d{6}\w*Min\S*\.pdf /i,
    }),
  ),
  files(
    'vermilion',
    'tourism',
    'Vermilion Parish Tourist Commission',
    'https://mostcajun.com/news/agendas-minutes/',
    /\/wp-content\/uploads\/\S*(?:VPTC|Agenda-Minutes)\S*\.pdf /i,
    'parish',
    'desc',
  ),
  source(
    'lafayette',
    'airport',
    'Lafayette Airport Commission',
    lft,
    [
      html(
        lft,
        'Commission agendas',
        /\/minutes-agendas-newsletters\/Agenda_(?!\S*(?:committee|rfq|selection))\S+\.pdf /i,
      ),
      html(
        lft,
        'Commission minutes',
        /\/minutes-agendas-newsletters\/Minutes_(?!\S*(?:committee|rfq|selection))\S+\.pdf /i,
      ),
      html(
        lft,
        'Airport budget',
        /\/wp-content\/uploads\/\S*(?:budget-for-website|budget)\S*\.pdf .*budget/i,
      ),
    ],
    lftFiles,
  ),
  source(
    'lafayette',
    'airport-selection',
    'Lafayette Airport selection committee',
    lft,
    [
      html(
        lft,
        'Selection committee agendas and minutes',
        /\/minutes-agendas-newsletters\/(?:Minutes|Agenda)_\S*(?:rfq|selection)\S*\.pdf /i,
      ),
    ],
    lftFiles,
  ),
  source(
    'lafayette',
    'downtown',
    'Lafayette Downtown Development Authority',
    downtown,
    [
      html(
        downtown,
        'Agendas',
        /\/677d7e7d030b3da33b0a1060\/\S+\.pdf .*Agenda/i,
      ),
      html(
        downtown,
        'Minutes',
        /\/677d7e7d030b3da33b0a1060\/\S+\.pdf .*Minutes/i,
      ),
    ],
    ['cdn.prod.website-files.com'],
  ),
  files(
    'lafayette',
    'bayou-executive',
    'Bayou Vermilion District Executive Committee',
    bayou,
    /\/wp-content\/uploads\/\S*Executive\S*\.pdf /i,
    'parish',
    'desc',
  ),

  source(
    'lafayette',
    'bayou-vermilion',
    'Bayou Vermilion District',
    bayou,
    yearFiles(
      /\/wp-content\/uploads\/(?!\S*(?:Executive|Committee|Open-House))\S*(?:Agenda|Notice|Minutes)\S*\.pdf /i,
    ),
  ),
  source(
    'vermilion',
    'library',
    'Vermilion Parish Library Board of Control',
    'https://www.vermilionparishlibrary.com/minutes/',
    vermilionLibrary,
  ),
  source(
    'calcasieu',
    'westlake-packets',
    'Westlake City Council public notice packets',
    'https://www.doa.la.gov/doa/comm/acts-617-and-374-notifications/publication-notices-617-and-374/',
    westlake,
    ['cityofwestlake.civicweb.net'],
  ),
  source(
    'calcasieu',
    'school-budget-books',
    'Calcasieu Parish School Board financial reports',
    'https://www.cpsb.org/our-district/financial-reports',
    schoolBudgets,
    finalsite,
    'budget',
  ),
  source(
    'calcasieu',
    'lake-charles-finance',
    'Lake Charles annual financial records',
    lakeFinance,
    [
      html(
        lakeFinance,
        'Operating and capital budget archive',
        /\/Archive\.aspx\?ADID=\d+ .*Budget/i,
      ),
      html(
        lakeFinance,
        'Annual financial reports',
        /\/Archive\.aspx\?ADID=\d+ .*Comprehensive Financial Report/i,
      ),
    ],
    [],
    'budget',
  ),
  files(
    'calcasieu',
    'lake-charles-bids',
    'Lake Charles bid tabulations',
    'https://www.cityoflakecharles.com/359/Bid-Opportunities-Tabulations',
    /\/DocumentCenter\/View\/\d+\/Bid-[0-9]\S*-PDF /i,
    'parish',
    'desc',
  ),
  source(
    'lafayette',
    'purchasing',
    'Lafayette Consolidated Government purchasing',
    lcgBids,
    [
      html(
        lcgBids + 'notices-to-award/',
        'Notices to award',
        /\/media\/\S+\.pdf .*notice of award/i,
      ),
      html(
        lcgBids + 'tabulating-bids/',
        'Bid tabulations',
        /\/media\/\S*(?:bid-tab|tabulation)\S*\.pdf /i,
      ),
    ],
  ),
  files(
    'lafayette',
    'financial-reports',
    'Lafayette Consolidated Government financial reports',
    'https://www.lafayettela.gov/your-government/finance-management/financial-reports/',
    /\/media\/\S*annual-comprehensive-financial-report-\d{4}\.pdf/i,
    'budget',
  ),
  source(
    'vermilion',
    'water-2',
    'Southeast Waterworks District 2',
    'https://seww2.com/minutes',
    datedFiles({
      minutes: /\/documents\/633\/\S*(?:minutes|mintues)\S*\.pdf /i,
    }),
    [],
    'utility',
  ),
  source(
    'vermilion',
    'water-3',
    'Pecan Island Waterworks District 3',
    'https://www.piwaterdist3.com/board-meetings-and-minutes',
    [
      html(
        'https://www.piwaterdist3.com/board-agendas',
        'District agendas',
        /\/documents\/1306\/\S*agenda\S*\.pdf /i,
      ),
      html(
        'https://www.piwaterdist3.com/board-meetings-and-minutes',
        'District minutes',
        /\/documents\/1306\/\S*minutes\S*\.pdf /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    'lafayette',
    'tourism',
    'Lafayette Convention and Visitors Commission',
    lcvc,
    yearFiles(
      /\/clients\/lafayette\/(?!\S*Executive_Board)\S*(?:notice|agenda|minutes)\S*\.pdf /i,
    ),
    ['assets.simpleviewinc.com'],
  ),
  source(
    'lafayette',
    'tourism-executive',
    'Lafayette Convention and Visitors Commission Executive Board',
    lcvc,
    yearFiles(/\/clients\/lafayette\/\S*Executive_Board\S*\.pdf /i),
    ['assets.simpleviewinc.com'],
  ),
  source(
    'calcasieu',
    'regional-planning',
    'Southwest Louisiana Regional Planning Commission',
    rpc,
    [
      html(rpc, 'Current board notices', rpcBoard),
      html(rpcArchive, 'Board agendas and minutes', rpcBoard),
    ],
  ),
  files(
    'calcasieu',
    'regional-executive',
    'Southwest Louisiana Regional Planning Commission Executive Committee',
    rpcArchive,
    /\/notices\/(?:minutes\/)?\S*EXEC\S*\.pdf /i,
  ),
  files(
    'calcasieu',
    'regional-resolutions',
    'Southwest Louisiana Regional Planning Commission resolutions',
    'https://www.planswla.com/resolutions.php',
    /\/resolutions\/20\d\d\/\S*(?:BUDGET|SOWELA|VINTON|HUB_LC|MOBILITY|FHWA|FTA_AGREEMENT|CALCASIEU)\S*\.pdf /i,
  ),
  files(
    'calcasieu',
    'regional-ceds',
    'Southwest Louisiana Regional Planning Commission CEDS Steering Committee',
    rpcArchive,
    /\/notices\/(?:minutes\/)?\S*CEDS\S*\.pdf /i,
  ),
]
