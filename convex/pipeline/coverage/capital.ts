import type { Listing, SourceConfig } from '../../sources/registry'
import * as discover from './capitalDiscover'
import {
  civicClerkSource,
  htmlListing,
  htmlListings,
  makeSource,
} from './shared'
import type { Discover, HtmlTuple } from './shared'
import type { ExtraSource } from './types'

const ascension = 'ascension-parish'
const ebr = 'east-baton-rouge-parish'
const livingston = 'livingston-parish'
const tangipahoa = 'tangipahoa-parish'
type Parish =
  typeof ascension | typeof ebr | typeof livingston | typeof tangipahoa

const src = (
  parish: Parish,
  slug: string,
  name: string,
  rootUrl: string,
  feed: Listing[] | Discover,
  otherHosts: string[] = [],
  category: SourceConfig['category'] = 'parish',
) =>
  makeSource(parish, slug, name, rootUrl, feed, {
    category,
    otherHosts,
    cadenceHours: category === 'budget' ? 24 : 6,
  })

const pages = (
  parish: Parish,
  slug: string,
  name: string,
  rootUrl: string,
  rows: readonly HtmlTuple[],
  otherHosts: string[] = [],
  category: SourceConfig['category'] = 'parish',
) =>
  src(
    parish,
    slug,
    name,
    rootUrl,
    htmlListings(rows, rootUrl),
    otherHosts,
    category,
  )

const clerk = (
  parish: typeof ascension | typeof tangipahoa,
  slug: string,
  name: string,
  eventFilter: RegExp,
  fileTypeFilter: RegExp,
) =>
  civicClerkSource(
    parish,
    slug,
    name,
    parish === ascension ? 'ascensionparishla' : 'tangipahoaparishla',
    name,
    eventFilter,
    fileTypeFilter,
  )

const diligent = (
  slug: string,
  name: string,
  tenant: string,
  documentFilter: RegExp,
) =>
  src(
    ebr,
    slug,
    name,
    `https://${tenant}.community.diligentoneplatform.com/Portal/`,
    [{ kind: 'diligent_json', label: name, tenant, documentFilter }],
    [],
    'school_board',
  )

const ebrCenter = 'https://www.brla.gov/AgendaCenter'
const minutes = /\/AgendaCenter\/ViewFile\/Minutes\/_\d{8}-\d+ /i
const notice = /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ .*notice/i
const results = /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ .*with results/i

const cityParish = (
  slug: string,
  name: string,
  id: number,
  files: RegExp[],
) => {
  const url = `${ebrCenter}/UpdateCategoryList?year={year}&catID=${id}`
  return src(
    ebr,
    'ebr-' + slug,
    name,
    `${ebrCenter}?catID=${id}`,
    files.map((match) =>
      htmlListing(
        name +
          (match === minutes
            ? ' minutes'
            : match === notice
              ? ' notices'
              : ' results'),
        url,
        match,
      ),
    ),
  )
}

const simbli = (parish: Parish, slug: string, name: string, site: string) =>
  src(
    parish,
    slug,
    name,
    `https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=${site}`,
    discover.simbliCalendar,
    [],
    'school_board',
  )

const drive = (
  parish: Parish,
  slug: string,
  name: string,
  folderId: string,
  kind: 'agenda' | 'minutes' | 'budget',
  category: SourceConfig['category'] = 'parish',
) =>
  src(
    parish,
    slug,
    name,
    `https://drive.google.com/drive/folders/${folderId}`,
    discover.driveFolder(kind),
    ['drive.usercontent.google.com'],
    category,
  )

const ocv = (slug: string, name: string, label: RegExp) =>
  src(
    livingston,
    slug,
    name,
    'https://www.livingstonparishla.gov/agendasMinutes',
    discover.livingstonCommission(label),
    ['cdn.myocv.com'],
  )

const denham = (
  slug: string,
  name: string,
  authority: string,
  category: SourceConfig['category'] = 'parish',
) =>
  src(
    livingston,
    slug,
    name,
    'https://cityofdenhamsprings.com/MonthlyMinutesDocument',
    discover.denham(authority),
    [],
    category,
  )

const schoolResources = ['resources.finalsite.net', 'apsborg.finalsite.com']
const webflow = ['cdn.prod.website-files.com']
const packets = /^Agenda Packet$/i
const meetingFiles = /^(?:Agenda(?: Packet)?|Minutes)$/i
const wardTwo =
  'https://ward2water.com/index.php/reports-in-agenda-and-minutes-'
const hammondAccounting = 'https://hammond.org/departments/accounting/'

export const sources: ExtraSource[] = [
  // Schools
  src(
    ascension,
    'ascension-school-board',
    'Ascension Parish School Board',
    'https://www.ascensionschools.org/about/board/board-agenda',
    discover.ascensionSchools,
    schoolResources,
    'school_board',
  ),
  src(
    ascension,
    'ascension-school-budget',
    'Ascension Parish School Board annual operating plans',
    'https://www.ascensionschools.org/about/departments/business-services/accounting-and-financial-reporting/budget-plan',
    discover.ascensionSchools,
    schoolResources,
    'budget',
  ),
  diligent(
    'ebr-school-agendas',
    'East Baton Rouge Parish School Board packets',
    'ebr-schools',
    /Agenda\s*-\s*Pdf$/i,
  ),
  pages(
    ebr,
    'ebr-school-finances',
    'East Baton Rouge Parish School Board budget documents',
    'https://ebrschools.org/finance/',
    [
      [
        'Community guides, revised budget and Form A',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/(?:FY\d\d-EBR-Community-Budget-Guide-|Revised-Budget-Book-|Finance-20\d\d-EBR-School-System-Consolidated-Form-A)\S*\.pdf /i,
      ],
    ],
    [],
    'budget',
  ),
  diligent(
    'zachary-school-board',
    'Zachary Community School Board',
    'zachary-schools',
    /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
  ),
  pages(
    ebr,
    'zachary-school-finances',
    'Zachary Community School Board budgets, millages and financial reports',
    'https://zacharyschools.org/departments/operations/business/',
    [
      [
        'General fund budget, tax resolution and financial statements',
        /\/Documents\/Departments\/Operations\/Business\/(?:GeneralFundBudget|AdValoremTaxResolution|\d\d_\d\dZCSDAnnualFinancials)\S*\.pdf /i,
      ],
    ],
    ['www.zacharyschools.org'],
    'school_board',
  ),
  pages(
    ebr,
    'baker-school-board',
    'City of Baker School Board',
    'https://www.bakerschools.org/board/agendas-online',
    [
      [
        'Board and committee meetings',
        /\/uploads\/application\/files\/[^ ]+\.pdf /i,
      ],
    ],
    [],
    'school_board',
  ),
  pages(
    ebr,
    'baker-school-finances',
    'City of Baker School Board budgets and audits',
    'https://www.bakerschools.org/departments-services/accounting-business-budgets',
    [
      [
        'Budget and audit reports',
        /\/uploads\/files\/Departments-and-Services\/Finance\/[^ ]*(?:budget|auditreport)\.pdf(?:\?v=\d+)? /i,
      ],
    ],
    [],
    'school_board',
  ),
  simbli(
    ebr,
    'central-community-school-board',
    'Central Community School Board',
    '180001',
  ),
  drive(
    ebr,
    'central-school-budget',
    'Central Community School System budgets',
    '1WawH76f9z4VwZA0i33xuOQAIqn_jk-Vw',
    'budget',
    'budget',
  ),
  simbli(
    livingston,
    'livingston-school-board',
    'Livingston Parish School Board',
    '36031128',
  ),
  pages(
    livingston,
    'livingston-school-finances',
    'Livingston Parish School Board finances',
    'https://www.lpsb.org/our_district/business_department',
    [
      [
        'Operating budgets',
        /\/UserFiles\/Servers\/Server_546\/File\/Business\/\S*Budget\S*\.pdf /i,
      ],
      [
        'Audited statements',
        /\/UserFiles\/Servers\/Server_546\/File\/Business\/\S*(?:Audited|Statements)\S*\.pdf /i,
      ],
    ],
    ['cdnsm5-ss4.sharpschool.com'],
    'school_board',
  ),

  // Ascension
  pages(
    ascension,
    'gonzales-planning',
    'Gonzales planning and zoning hearing archive',
    'https://gonzalesla.com/about/commissions/',
    [
      [
        'Planning and zoning agendas',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/20\d\d-\d\d-\d\d-\S*(?:PZ|Planning|Zoning)\S*\.pdf /i,
      ],
    ],
  ),
  pages(
    ascension,
    'gonzales-budget',
    'Gonzales adopted budgets',
    'https://gonzalesla.com/department/finance/',
    [
      [
        'Approved budgets',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S*Budget\S*\.pdf .*Approved Budget/i,
      ],
    ],
    [],
    'budget',
  ),
  pages(
    ascension,
    'ascension-budget',
    'Ascension Parish annual budgets',
    'https://www.ascensionparish.net/departments/annual-budgets',
    [
      [
        'Adopted budget books',
        /\/675b4de85b0ddbece422b6ee\/\S+\.pdf 20\d\d Adopted Budget Book/i,
      ],
    ],
    webflow,
    'budget',
  ),
  clerk(
    ascension,
    'ascension-council-packets',
    'Ascension Parish Council packets',
    /Council Meeting/i,
    packets,
  ),
  clerk(
    ascension,
    'ascension-planning-packets',
    'Ascension Planning Commission packets',
    /Planning Commission Meeting/i,
    packets,
  ),
  clerk(
    ascension,
    'east-ascension-drainage-packets',
    'East Ascension Consolidated Gravity Drainage District packets',
    /^East Ascension Consolidated Gravity Drainage/i,
    packets,
  ),
  clerk(
    ascension,
    'ascension-zoning',
    'Ascension Zoning Commission',
    /^Zoning Commission/i,
    meetingFiles,
  ),
  pages(
    ascension,
    'ascension-utilities',
    'Ascension Consolidated Utility District No. 1 and Parish Utilities of Ascension',
    'https://www.ascensionparish.net/departments/utilities',
    [
      [
        'Rate schedule',
        /\/67410b35076b8a28570e5271\/[^ ]*Rate%20Schedule[^ ]*\.pdf /i,
      ],
    ],
    webflow,
    'utility',
  ),

  // East Baton Rouge
  pages(
    ebr,
    'ebr-budget',
    'Baton Rouge City-Parish budgets',
    'https://www.brla.gov/1406/Annual-Operating-Budgets',
    [
      [
        'Annual operating budgets',
        /\/DocumentCenter\/View\/\d+\/20\d\d-\S*Budget\S* /i,
      ],
      [
        'Annual finance reports',
        'https://www.brla.gov/2124/Finance-Department-Annual-Reports',
        /\/DocumentCenter\/View\/\d+\/20\d\d-Finance-Department-Annual-Report-\S+ /i,
        'desc',
      ],
      [
        'Quarterly reports',
        'https://www.brla.gov/2035/Quarterly-Budget-Reports',
        /\/DocumentCenter\/View\/\d+\/(?:General|Special)-\S*through-\S+ /i,
      ],
    ],
    [],
    'budget',
  ),
  pages(
    ebr,
    'ebr-sewer-fees',
    'City-Parish sewer and solid waste user fees',
    'https://www.brla.gov/1133/Sewer-Garbage-User-Fees',
    [
      ['Billing notices', /\/DocumentCenter\/View\/\d+\/\S*Billing-\S+ /i],
      ['Sewer fees', /\/DocumentCenter\/View\/\d+\/\S*Sewer-User-Fee-\S+ /i],
      [
        'Solid waste fees',
        /\/DocumentCenter\/View\/\d+\/\S*Solid-Waste-User-Fee-\S+ /i,
      ],
    ],
    [],
    'utility',
  ),
  src(
    ebr,
    'central-council',
    'Central City Council',
    'https://cityofcentralla.sites.thrillshare.com/documents/archives/city-council-archives/492089',
    discover.centralMeetings('city-council-minutes-and-agendas'),
    ['files-backend.assets.thrillshare.com'],
  ),
  cityParish('metro', 'East Baton Rouge Metropolitan Council', 3, [
    notice,
    minutes,
  ]),
  cityParish('planning', 'East Baton Rouge Planning Commission', 12, [
    results,
    minutes,
  ]),
  src(
    ebr,
    'baker-council',
    'Baker City Council',
    'https://cityofbakerla.com/cat_doc/agenda/',
    discover.bakerPosts('agenda', 'minutes'),
  ),
  pages(
    ebr,
    'st-george-council',
    'St. George City Council',
    'https://stgeorgela.gov/resource-center/council-meetings/',
    [
      [
        'Council agendas',
        /\/wp-content\/uploads\/20\d{2}\/\d\d\/(?!\S*EDD)\S*Agenda\S*\.pdf /i,
      ],
      [
        'Council minutes',
        /\/wp-content\/uploads\/20\d{2}\/\d\d\/(?!\S*EDD)\S*Minutes\S*\.pdf /i,
      ],
    ],
  ),
  src(
    ebr,
    'zachary-council',
    'Zachary City Council',
    'https://www.cityofzachary.org/city-hall/city-council/agendas-minutes',
    discover.zachary(/city council/i),
    webflow,
  ),
  pages(
    ebr,
    'cats-board',
    'Capital Area Transit System Board',
    'https://www.brcats.com/page/meeting-agendas',
    [
      [
        'Board meetings',
        /\/assets\/20\d{2}\/MeetingAgendas\/BoardAgendas\/\S+\.pdf /i,
      ],
      [
        'Board minutes',
        'https://www.brcats.com/page/meeting-minutes',
        /\/assets\/20\d{2}\/MeetingMinutes\/\S+\.pdf /i,
      ],
    ],
  ),
  pages(
    ebr,
    'greater-baton-rouge-port',
    'Greater Baton Rouge Port Commission',
    'https://www.portgbr.com/meetingsminutes',
    [
      [
        'Commission meetings',
        /\/s\/(?!\S*(?:Committee|Joint|Minutes))\S*(?:Commission|Agenda)\S*\.pdf /i,
        'desc',
      ],
      ['Commission minutes', /\/s\/\S*Minutes\S*\.pdf /i, 'desc'],
    ],
    ['static1.squarespace.com'],
  ),

  // Livingston
  ocv(
    'livingston-planning-zoning',
    'Livingston Parish joint planning and zoning agendas',
    /planning\s*(?:&|and)\s*zoning.*(?:agenda|addendum)/i,
  ),
  ocv(
    'livingston-planning',
    'Livingston Parish Planning Commission',
    /\|\s*planning commission.*minutes/i,
  ),
  ocv(
    'livingston-zoning',
    'Livingston Parish Zoning Commission',
    /\|\s*zoning commission.*minutes/i,
  ),
  pages(
    livingston,
    'livingston-ward-two-water',
    'Ward Two Water District',
    wardTwo + '2/',
    [
      [
        'Board meetings',
        wardTwo + '{year}/',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf [a-z]+ \d{1,2}, 20\d\d/i,
        'desc',
      ],
    ],
    [],
    'utility',
  ),
  denham(
    'denham-springs-council',
    'Denham Springs City Council',
    'City Council',
  ),
  denham(
    'denham-springs-planning',
    'Denham Springs Planning and Zoning',
    'Planning and Zoning',
  ),
  denham(
    'denham-springs-sewer',
    'Denham Springs Sewerage District No. 1',
    'Sewer District',
    'utility',
  ),
  src(
    livingston,
    'walker-council',
    'Walker City Council',
    'https://walker.la.us/public-records',
    discover.walker,
  ),

  // Tangipahoa
  pages(
    tangipahoa,
    'tangipahoa-sewer-1',
    'Tangipahoa Sewer District No. 1',
    'https://www.tangisewerdistrict.com/board-meetings',
    [
      [
        'Board agendas',
        /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Agenda/i,
      ],
      [
        'Board minutes',
        /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Minutes/i,
      ],
    ],
    webflow,
    'utility',
  ),
  clerk(
    tangipahoa,
    'tangipahoa-council-packets',
    'Tangipahoa Parish Council packets',
    /(?:Tangipahoa Parish|TP) Council/i,
    packets,
  ),
  clerk(
    tangipahoa,
    'tangipahoa-finance-packets',
    'Tangipahoa Parish Finance Committee packets',
    /TPC Finance Committee/i,
    packets,
  ),
  pages(
    tangipahoa,
    'hammond-budget',
    'Hammond city budgets',
    hammondAccounting,
    [
      [
        'Adopted budgets',
        hammondAccounting + 'adopted-budgets/',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Adopted Budget 20\d\d/i,
      ],
      [
        'Proposal and year to date reports',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S*budget\S*\.pdf /i,
      ],
    ],
    [],
    'budget',
  ),
  pages(
    tangipahoa,
    'hammond-planning',
    'Hammond Planning Commission, Zoning Commission and Board of Adjustments',
    'https://hammond.org/planning-and-zoning-meeting-2/',
    [
      [
        'Joint agendas',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Planning and Zoning Meeting\b/i,
      ],
      [
        'Approved minutes',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Approved .{1,60}Minutes\b/i,
      ],
    ],
  ),
  src(
    tangipahoa,
    'hammond-council',
    'Hammond City Council',
    'https://hammond.org/category/council-agendas/',
    discover.hammondCouncil,
  ),
  pages(
    tangipahoa,
    'hammond-ordinances',
    'Hammond City Council ordinances',
    'https://hammond.org/city-council/council-ordinance/',
    [
      [
        'Annual ordinances',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/ORDINANCES[-_]?20\d\d\.pdf /i,
      ],
    ],
  ),
  drive(
    tangipahoa,
    'ponchatoula-agendas',
    'Ponchatoula City Council agendas',
    '1mzJoF11OBYY6eFjr1yY1dKBoznFNyH81',
    'agenda',
  ),
  drive(
    tangipahoa,
    'ponchatoula-minutes',
    'Ponchatoula City Council minutes',
    '1IQ4WxhXQ_E06E9Vq_2UZlyZc4q4Ho0dg',
    'minutes',
  ),
  pages(
    tangipahoa,
    'tangipahoa-water',
    'Tangipahoa Water District',
    'https://tangiwater.com/minutes',
    [['Board minutes', /\/documents\/531\/\S+\.pdf .*minutes/i]],
    [],
    'utility',
  ),
  pages(
    tangipahoa,
    'port-manchac',
    'South Tangipahoa Parish Port Commission',
    'https://portmanchac.com/',
    [
      [
        'Meeting notices',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/(?:MEETING|BUDGET|NOTICE|MN_)\S*\.pdf /i,
      ],
      [
        'Commission minutes',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/MINUTES\S*\.pdf /i,
      ],
    ],
  ),
]
