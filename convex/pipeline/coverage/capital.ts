import type { Listing, SourceConfig } from '../../sources/registry'
import type { ExtraSource } from './types'
import * as discover from './capitalDiscover'

const ascension = 'ascension-parish'
const ebr = 'east-baton-rouge-parish'
const livingston = 'livingston-parish'
const tangipahoa = 'tangipahoa-parish'
type Parish =
  typeof ascension | typeof ebr | typeof livingston | typeof tangipahoa

function source(
  jurisdictionSlug: Parish,
  slug: string,
  name: string,
  rootUrl: string,
  feed: Listing[] | NonNullable<ExtraSource['discover']>,
  otherHosts: string[] = [],
  category: SourceConfig['category'] = 'parish',
): ExtraSource {
  return {
    slug,
    name,
    jurisdictionSlug,
    category,
    rootUrl,
    allowedHosts: [new URL(rootUrl).hostname, ...otherHosts],
    cadenceHours: category === 'budget' ? 24 : 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    ...(Array.isArray(feed)
      ? { listings: feed }
      : { listings: [], discover: feed }),
  }
}

function html(
  label: string,
  url: string,
  match: RegExp,
  reverse = false,
): Listing {
  return {
    kind: 'html',
    label,
    url,
    match,
    ...(reverse && { order: 'desc' as const }),
  }
}

function clerk(
  parish: Parish,
  slug: string,
  name: string,
  eventFilter: RegExp,
  fileTypeFilter: RegExp,
) {
  const tenant =
    parish === ascension
      ? 'ascensionparishla'
      : parish === tangipahoa
        ? 'tangipahoaparishla'
        : 'brec'
  return source(
    parish,
    slug,
    name,
    'https://' + tenant + '.portal.civicclerk.com',
    [
      {
        kind: 'civicclerk_json',
        label: name,
        tenant,
        eventFilter,
        fileTypeFilter,
      },
    ],
    [tenant + '.api.civicclerk.com'],
  )
}

function diligent(
  slug: string,
  name: string,
  tenant: string,
  documentFilter: RegExp,
) {
  return source(
    ebr,
    slug,
    name,
    'https://' + tenant + '.community.diligentoneplatform.com/Portal/',
    [{ kind: 'diligent_json', label: name, tenant, documentFilter }],
    [],
    'school_board',
  )
}

const ebrCenter = 'https://www.brla.gov/AgendaCenter'
const agenda = /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ /i
const minutes = /\/AgendaCenter\/ViewFile\/Minutes\/_\d{8}-\d+ /i
const notice = /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ .*notice/i
const results = /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ .*with results/i

// The default category can already be showing next year's meetings.
// UpdateCategoryList returns each year's actual server-rendered links.
function cityParish(
  slug: string,
  name: string,
  id: number,
  files: RegExp[] = [agenda, minutes],
) {
  const url = ebrCenter + '/UpdateCategoryList?year={year}&catID=' + id
  return source(
    ebr,
    'ebr-' + slug,
    name,
    ebrCenter + '?catID=' + id,
    files.map((match) =>
      html(
        name +
          (match === minutes
            ? ' minutes'
            : match === notice
              ? ' notices'
              : match === results
                ? ' results'
                : ' meetings'),
        url,
        match,
      ),
    ),
  )
}

function simbli(parish: Parish, slug: string, name: string, site: string) {
  return source(
    parish,
    slug,
    name,
    'https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=' +
      site,
    discover.simbliCalendar,
    [],
    'school_board',
  )
}
const driveHost = ['drive.usercontent.google.com']
const schoolResources = ['resources.finalsite.net', 'apsborg.finalsite.com']
const webflow = ['cdn.prod.website-files.com']
const lpsb = 'https://www.lpsb.org/our_district/business_department'
const baker = 'https://www.bakerschools.org/board/agendas-online'
const bakerFinance =
  'https://www.bakerschools.org/departments-services/accounting-business-budgets'
const ebrFinance = 'https://ebrschools.org/finance/'
const zacharyFinance =
  'https://zacharyschools.org/departments/operations/business/'
const schools: ExtraSource[] = [
  source(
    ascension,
    'ascension-school-board',
    'Ascension Parish School Board',
    'https://www.ascensionschools.org/about/board/board-agenda',
    discover.ascensionSchools,
    schoolResources,
    'school_board',
  ),
  source(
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
  // The approved FY27 booklet, FY26 proposal and FY25 ACFR are larger
  // than the reader allows. The community guide calls itself a draft.
  source(
    ebr,
    'ebr-school-finances',
    'East Baton Rouge Parish School Board budget documents',
    ebrFinance,
    [
      html(
        'Community guides, revised budget and Form A',
        ebrFinance,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/(?:FY\d\d-EBR-Community-Budget-Guide-|Revised-Budget-Book-|Finance-20\d\d-EBR-School-System-Consolidated-Form-A)\S*\.pdf /i,
      ),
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
  source(
    ebr,
    'zachary-school-finances',
    'Zachary Community School Board budgets, millages and financial reports',
    zacharyFinance,
    [
      html(
        'General fund budget, tax resolution and financial statements',
        zacharyFinance,
        /\/Documents\/Departments\/Operations\/Business\/(?:GeneralFundBudget|AdValoremTaxResolution|\d\d_\d\dZCSDAnnualFinancials)\S*\.pdf /i,
      ),
    ],
    ['www.zacharyschools.org'],
    'school_board',
  ),
  source(
    ebr,
    'baker-school-board',
    'City of Baker School Board',
    baker,
    [
      html(
        'Board and committee meetings',
        baker,
        /\/uploads\/application\/files\/[^ ]+\.pdf /i,
      ),
    ],
    [],
    'school_board',
  ),
  source(
    ebr,
    'baker-school-finances',
    'City of Baker School Board budgets and audits',
    bakerFinance,
    [
      html(
        'Budget and audit reports',
        bakerFinance,
        /\/uploads\/files\/Departments-and-Services\/Finance\/[^ ]*(?:budget|auditreport)\.pdf(?:\?v=\d+)? /i,
      ),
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
  source(
    ebr,
    'central-school-budget',
    'Central Community School System budgets',
    'https://drive.google.com/drive/folders/1WawH76f9z4VwZA0i33xuOQAIqn_jk-Vw',
    discover.driveFolder('budget'),
    driveHost,
    'budget',
  ),
  simbli(
    livingston,
    'livingston-school-board',
    'Livingston Parish School Board',
    '36031128',
  ),
  source(
    livingston,
    'livingston-school-finances',
    'Livingston Parish School Board finances',
    lpsb,
    [
      html(
        'Operating budgets',
        lpsb,
        /\/UserFiles\/Servers\/Server_546\/File\/Business\/\S*Budget\S*\.pdf /i,
      ),
      html(
        'Audited statements',
        lpsb,
        /\/UserFiles\/Servers\/Server_546\/File\/Business\/\S*(?:Audited|Statements)\S*\.pdf /i,
      ),
    ],
    ['cdnsm5-ss4.sharpschool.com'],
    'school_board',
  ),
]

const packets = /^Agenda Packet$/i
const meetingFiles = /^(?:Agenda(?: Packet)?|Minutes)$/i
const libraryAscension = 'https://myapl.libnet.info/library-board'
const utilitiesAscension =
  'https://www.ascensionparish.net/departments/utilities'
const sorrento = 'http://www.sorrentola.gov/meeting-minutes.html'
const sharedFiles = ['nebula.wsimg.com']
const prairieville = 'https://ascensionfd3.gov/about/board-of-commissioners/'
const parishBudgets =
  'https://www.ascensionparish.net/departments/annual-budgets'
const ascensionEconomic =
  'https://ascensionedc.com/about-aedc/aedc-board-meetings/'
const ascensionIndustrial =
  'https://ascensionedc.com/industrial-development-board/board-meetings/'
const gonzalesBoards = 'https://gonzalesla.com/about/commissions/'
const gonzalesBudget = 'https://gonzalesla.com/department/finance/'
const ascensionSources: ExtraSource[] = [
  source(
    ascension,
    'ascension-tourism',
    'Ascension Parish Tourism Commission',
    'https://visitlasweetspot.com/about-us/board-and-staff/',
    [
      html(
        'Board agendas and minutes',
        'https://visitlasweetspot.com/about-us/board-and-staff/',
        /\/wp-content\/uploads\/20\d{2}\/\d{2}\/\S+\.pdf [a-z]+ \d\d?, 20\d\d/i,
        true,
      ),
    ],
  ),
  source(
    ascension,
    'ascension-economic-development',
    'Ascension Economic Development Corporation Board',
    ascensionEconomic,
    [
      html(
        'AEDC board agendas',
        ascensionEconomic,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/Agenda-Board-Meeting-[\d.]+\.pdf /i,
      ),
    ],
  ),
  source(
    ascension,
    'ascension-industrial-development',
    'Industrial Development Board of the Parish of Ascension',
    ascensionIndustrial,
    [
      html(
        'IDB board agendas',
        ascensionIndustrial,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/IDB-Agenda-[\d.]+(?:-pdf)?\.pdf /i,
      ),
    ],
  ),
  source(
    ascension,
    'gonzales-planning',
    'Gonzales planning and zoning hearing archive',
    gonzalesBoards,
    [
      html(
        'Planning and zoning agendas',
        gonzalesBoards,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/20\d\d-\d\d-\d\d-\S*(?:PZ|Planning|Zoning)\S*\.pdf /i,
      ),
    ],
  ),
  source(
    ascension,
    'gonzales-budget',
    'Gonzales adopted budgets',
    gonzalesBudget,
    [
      html(
        'Approved budgets',
        gonzalesBudget,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S*Budget\S*\.pdf .*Approved Budget/i,
      ),
    ],
    [],
    'budget',
  ),
  source(
    ascension,
    'ascension-budget',
    'Ascension Parish annual budgets',
    parishBudgets,
    [
      html(
        'Adopted budget books',
        parishBudgets,
        /\/675b4de85b0ddbece422b6ee\/\S+\.pdf 20\d\d Adopted Budget Book/i,
      ),
    ],
    webflow,
    'budget',
  ),
  source(
    ascension,
    'ascension-sheriff',
    'Ascension Parish Sheriff',
    'https://ascensionsheriff.com/special-reports-budget',
    discover.ascensionSheriff,
    ['ascension-sheriffs.files.svdcdn.com'],
    'budget',
  ),
  source(
    ascension,
    'ascension-fire-3',
    'Ascension Fire Protection District No. 3',
    prairieville,
    [
      html(
        'Board calendar',
        prairieville,
        /\/event\/board-of-commissioners-meeting\/20\d\d-\d\d-\d\d\/ Board of Commissioners Meeting/i,
      ),
      html(
        'Posted minutes',
        prairieville,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf [A-Z]+ \d{1,2}(?:st|nd|rd|th)?,? 20\d\d .{0,8}BOC Minutes/i,
      ),
    ],
  ),
  source(
    ascension,
    'sorrento-council',
    'Sorrento Town Council',
    sorrento,
    discover.goDaddy('minutes', '20cd9cb5-0e5f-4e3b-b966-4dbbd77a9a78'),
    sharedFiles,
  ),
  source(
    ascension,
    'sorrento-planning',
    'Sorrento Planning, Zoning and Adjustments',
    sorrento,
    discover.goDaddy('minutes', '061714ea-43c0-4f08-b4d3-fecde66e5f44'),
    sharedFiles,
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
  clerk(
    ascension,
    'ascension-adjustments',
    'Ascension Board of Adjustments',
    /^Board of Adjustments/i,
    meetingFiles,
  ),
  clerk(
    ascension,
    'ascension-recreation',
    'Ascension Recreation Committee',
    /^Recreation Committee/i,
    meetingFiles,
  ),
  source(
    ascension,
    'ascension-library',
    'Ascension Parish Library Board of Control',
    libraryAscension,
    [
      html(
        'Board minutes',
        libraryAscension,
        /\/frontend-images\/pdfs\/myapl\/\S*minutes\S*\.pdf /i,
      ),
    ],
    ['static.libnet.info'],
  ),
  source(
    ascension,
    'ascension-utilities',
    'Ascension Consolidated Utility District No. 1 and Parish Utilities of Ascension',
    utilitiesAscension,
    [
      html(
        'Rate schedule',
        utilitiesAscension,
        /\/67410b35076b8a28570e5271\/[^ ]*Rate%20Schedule[^ ]*\.pdf /i,
      ),
    ],
    webflow,
    'utility',
  ),
]

const stGeorge = 'https://stgeorgela.gov/resource-center/council-meetings/'
const zacharyCouncil =
  'https://www.cityofzachary.org/city-hall/city-council/agendas-minutes'
const zacharyPlanning =
  'https://www.cityofzachary.org/city-services/planning-zoning/agendas-minutes'
const cats = 'https://www.brcats.com/page/meeting-agendas'
const catsMinutes = 'https://www.brcats.com/page/meeting-minutes'
const brec = 'https://www.brec.org/page/2994'
const portGBR = 'https://www.portgbr.com/meetingsminutes'
const stGeorgeBoards =
  'https://stgeorgela.gov/resource-center/board-commission-meetings/'
const stGeorgeOrders = 'https://stgeorgela.gov/ordinances/'
const central = 'https://cityofcentralla.sites.thrillshare.com/documents/'
const centralAssets = ['files-backend.assets.thrillshare.com']
const airport =
  'https://www.flybtr.com/business-at-btr/brraa-board-meetings-agendas-and-notices'
const housing = 'https://www.ebrpha.org/resources?type_equal=board-meeting'
const urban = 'https://www.buildbatonrouge.org/board-of-commissioners'
const downtown = 'https://downtownbatonrouge.org/about-ddd/meetings'
const ebrBudget = 'https://www.brla.gov/1406/Annual-Operating-Budgets'
const ebrQuarterly = 'https://www.brla.gov/2035/Quarterly-Budget-Reports'
const ebrFees = 'https://www.brla.gov/1133/Sewer-Garbage-User-Fees'
const region = 'https://www.crpcla.org/events-calendar'
const squarespace = ['static1.squarespace.com']
const visitors =
  'https://www.visitbatonrouge.com/about-us/board-of-directors/public-notices/'
const visitorFiles = ['visit-baton-rouge.s3.amazonaws.com']
const ebrSources: ExtraSource[] = [
  source(
    ebr,
    'lane-regional',
    'East Baton Rouge Parish Hospital Service District No. 1 (Lane Regional Medical Center)',
    'https://www.lanermc.org/about-us/public-notices/board-minutes-agendas',
    discover.laneHospital,
  ),
  ...(
    [
      [
        'board',
        'Board of Directors',
        /^(?:Board Meeting|20\d\d Visit Baton Rouge Budget)/i,
      ],
      ['finance', 'Finance Committee', /^Finance Committee/i],
      ['personnel', 'Personnel Committee', /^Personnel Committee/i],
      ['nominating', 'Nominating Committee', /^Nominating Committee/i],
      [
        'selection',
        'Raising Cane’s River Center Selection Committee',
        /River Center Selection Committee/i,
      ],
      ['lafayette', 'VBR-232 Lafayette, Inc.', /VBR-232 Lafayette/i],
    ] as const
  ).map(([slug, name, heading]) =>
    source(
      ebr,
      'visit-br-' + slug,
      slug === 'lafayette' ? name : 'Visit Baton Rouge ' + name,
      visitors,
      discover.visitBatonRouge(heading),
      visitorFiles,
    ),
  ),
  source(
    ebr,
    'visit-br-procurement',
    'Visit Baton Rouge River Center management solicitation',
    visitors,
    [
      html(
        'Solicitation, floor plans and responses',
        visitors,
        /\/images\/(?:River-Center-RFP-Files|files\/RC-RFP)\/\S+\.pdf(?:\?\S*)? /i,
      ),
    ],
    visitorFiles,
  ),
  source(
    ebr,
    'amite-basin',
    'Amite River Basin Drainage and Water Conservation District',
    'https://www.amitebasin.org/meetings',
    discover.amiteBasin,
    driveHost,
  ),
  source(
    ebr,
    'capital-region-planning',
    'Capital Region Planning Commission',
    region,
    [
      html(
        'Commission agendas',
        region,
        /\/s\/\S*Commission[-_]+Agenda\S*\.pdf /i,
      ),
      html(
        'Commission minutes',
        region,
        /\/s\/\S*Commission[-_]+Minutes\S*\.pdf /i,
      ),
    ],
    squarespace,
  ),
  source(
    ebr,
    'capital-region-tac',
    'Capital Region Technical Advisory Committee',
    region,
    [
      html(
        'Technical committee meetings',
        region,
        /\/s\/(?=\S*TAC)(?=\S*(?:agenda|minutes))\S+\.pdf /i,
      ),
    ],
    squarespace,
  ),
  source(
    ebr,
    'capital-region-tpc',
    'Capital Region Transportation Policy Committee',
    region,
    [
      html(
        'Policy committee meetings',
        region,
        /\/s\/(?=\S*TPC)(?=\S*(?:agenda|minutes))\S+\.pdf /i,
      ),
    ],
    squarespace,
  ),
  source(
    ebr,
    'ebr-internal-audit',
    'Baton Rouge Internal Auditing Division',
    'https://www.brla.gov/Archive.aspx?AMID=55',
    [
      html(
        'Internal audit reports',
        'https://www.brla.gov/Archive.aspx?AMID=55',
        /\/Archive\.aspx\?ADID=\d+ /i,
      ),
    ],
    [],
    'audit',
  ),
  source(
    ebr,
    'ebr-budget',
    'Baton Rouge City-Parish budgets',
    ebrBudget,
    [
      html(
        'Annual operating budgets',
        ebrBudget,
        /\/DocumentCenter\/View\/\d+\/20\d\d-\S*Budget\S* /i,
      ),
      html(
        'Annual finance reports',
        'https://www.brla.gov/2124/Finance-Department-Annual-Reports',
        /\/DocumentCenter\/View\/\d+\/20\d\d-Finance-Department-Annual-Report-\S+ /i,
        true,
      ),
      html(
        'Quarterly reports',
        ebrQuarterly,
        /\/DocumentCenter\/View\/\d+\/(?:General|Special)-\S*through-\S+ /i,
      ),
    ],
    [],
    'budget',
  ),
  source(
    ebr,
    'ebr-sewer-fees',
    'City-Parish sewer and solid waste user fees',
    ebrFees,
    [
      html(
        'Billing notices',
        ebrFees,
        /\/DocumentCenter\/View\/\d+\/\S*Billing-\S+ /i,
      ),
      html(
        'Sewer fees',
        ebrFees,
        /\/DocumentCenter\/View\/\d+\/\S*Sewer-User-Fee-\S+ /i,
      ),
      html(
        'Solid waste fees',
        ebrFees,
        /\/DocumentCenter\/View\/\d+\/\S*Solid-Waste-User-Fee-\S+ /i,
      ),
    ],
    [],
    'utility',
  ),
  source(
    ebr,
    'ebr-airport',
    'Baton Rouge Regional Airport Authority',
    airport,
    [
      html(
        'Board meetings',
        airport,
        /\/655d1a488153550f70e117ee\/\S+\.pdf BRRAA Board Meeting/i,
      ),
      html(
        'Budgets',
        airport,
        /\/(?:65037146d1237a61085b181a|655d1a488153550f70e117ee)\/\S+\.pdf .*Budget/i,
      ),
    ],
    webflow,
  ),
  source(
    ebr,
    'ebr-airport-finance',
    'Airport Authority Finance Committee',
    airport,
    [
      html(
        'Committee meetings',
        airport,
        /\/655d1a488153550f70e117ee\/\S+\.pdf Finance Committee/i,
      ),
    ],
    webflow,
  ),
  source(
    ebr,
    'ebr-airport-personnel',
    'Airport Authority Personnel Committee',
    airport,
    [
      html(
        'Committee meetings',
        airport,
        /\/655d1a488153550f70e117ee\/\S+\.pdf Personnel Committee/i,
      ),
    ],
    webflow,
  ),
  source(
    ebr,
    'ebr-housing',
    'East Baton Rouge Parish Housing Authority',
    housing,
    [
      html(
        'Board meetings',
        housing,
        /\/6a8db06cfb9eff083a10aed1\/\S*(?:EBRPHA|Board)\S*\.pdf /i,
      ),
    ],
    webflow,
  ),
  source(
    ebr,
    'build-ebr',
    'Build EBR Board of Commissioners',
    urban,
    [
      html(
        'Board meetings',
        urban,
        /\/6862cd739c34ec8614c0173d\/\S+\.pdf .*(?:minutes|agenda)/i,
      ),
    ],
    webflow,
  ),
  source(
    ebr,
    'ebr-downtown',
    'Downtown Development District Commission',
    downtown,
    [
      html(
        'Commission meetings',
        downtown,
        /\/production\/userphotos\/\S+\.pdf (?:Minutes|Agenda) /i,
      ),
    ],
    ['br-ddd.files.svdcdn.com'],
  ),
  source(
    ebr,
    'ebr-library',
    'East Baton Rouge Parish Library Board of Control',
    'https://www.ebrpl.com/about/library-board-of-control/',
    discover.ebrLibrary,
  ),
  source(
    ebr,
    'central-council',
    'Central City Council',
    central + 'archives/city-council-archives/492089',
    discover.centralMeetings('city-council-minutes-and-agendas'),
    centralAssets,
  ),
  source(
    ebr,
    'central-adjustment',
    'Central Board of Adjustment',
    central + 'archives/board-of-adjustments-archives/492076',
    discover.centralMeetings('board-of-adjustment-archives'),
    centralAssets,
  ),
  source(
    ebr,
    'central-planning',
    'Central Planning and Zoning Commissions',
    central + 'archives/planning-and-zoning-archives/493363',
    discover.centralMeetings('planning-and-zoning-commissions-archives'),
    centralAssets,
  ),
  source(
    ebr,
    'central-payments',
    'Central disbursements',
    central + 'reports/monthly-disbursements-%26-payments-reports/492615',
    discover.centralReports(
      /^\/documents\/reports\/ap-disbursement-reports\/20\d\d-ap-disbursement-reports\/\d+$/,
      /disb/i,
    ),
    centralAssets,
    'budget',
  ),
  source(
    ebr,
    'central-budget',
    'Central adopted budgets',
    central + 'archives/budget/491980',
    discover.centralReports(
      /^\/documents\/archives\/budget\/20\d\d-20\d\d-+budget\/\d+$/,
      /adopted budget/i,
      2,
    ),
    centralAssets,
    'budget',
  ),
  source(
    ebr,
    'central-resolutions',
    'Central City Council resolutions',
    central + 'archives/resolutions/493533',
    discover.centralReports(
      /^\/documents\/archives\/resolutions\/20\d\d\/\d+$/,
      /signed/i,
    ),
    centralAssets,
  ),
  source(
    ebr,
    'central-ordinances',
    'Central City Council ordinances',
    central + 'archives/ordinances/492015',
    discover.centralReports(
      /^\/documents\/archives\/ordinances\/20\d\d\/\d+$/,
      /signed/i,
    ),
    centralAssets,
  ),
  source(ebr, 'st-george-ordinances', 'St. George ordinances', stGeorgeOrders, [
    html(
      'Ordinances',
      stGeorgeOrders,
      /\/wp-content\/uploads\/20\d\d\/\d\d\/Ordinance-20\d\d-\S+\.pdf /i,
    ),
  ]),
  source(
    ebr,
    'st-george-planning',
    'St. George Planning Commission',
    stGeorgeBoards,
    [
      html(
        'Planning meetings',
        stGeorgeBoards,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/PC_(?:Agenda|Minutes)_\S+\.pdf /i,
      ),
    ],
  ),
  source(
    ebr,
    'st-george-zoning',
    'St. George Zoning Commission',
    stGeorgeBoards,
    [
      html(
        'Zoning meetings',
        stGeorgeBoards,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/ZC_(?:Agenda|Minutes)_\S+\.pdf /i,
      ),
    ],
  ),
  source(
    ebr,
    'st-george-adjustment',
    'St. George Board of Adjustment',
    stGeorgeBoards,
    [
      html(
        'Adjustment meetings',
        stGeorgeBoards,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/BOA_(?:Agenda|Minutes)_\S+\.pdf /i,
      ),
    ],
  ),
  cityParish('metro', 'East Baton Rouge Metropolitan Council', 3, [
    notice,
    minutes,
  ]),
  cityParish('planning', 'East Baton Rouge Planning Commission', 12, [
    results,
    minutes,
  ]),
  cityParish('hpc', 'East Baton Rouge Historic Preservation Commission', 11),
  cityParish('adjustment', 'Metropolitan Board of Adjustment', 4),
  cityParish('abc', 'Alcoholic Beverage Control Board', 21),
  cityParish(
    'communications',
    'East Baton Rouge Parish Communications District',
    10,
    [notice],
  ),
  cityParish('retirement', 'Employees’ Retirement System Board of Trustees', 7),
  cityParish(
    'capitol-house',
    'Capitol House Economic Development District',
    37,
    [notice],
  ),
  cityParish(
    'complete-streets',
    'Complete Streets Citizens Advisory Committee',
    9,
  ),
  cityParish('mosquito', 'Mosquito Abatement and Rodent Control Board', 26),
  cityParish('itep', 'Local Industrial Tax Exemption Program Committee', 23, [
    agenda,
  ]),
  cityParish('river-center', 'River Center Project Oversight Committee', 36, [
    agenda,
  ]),
  cityParish('personnel', 'Personnel Board', 22),
  cityParish('ryan-white', 'Ryan White Advisory Council', 2),
  source(
    ebr,
    'baker-council',
    'Baker City Council',
    'https://cityofbakerla.com/cat_doc/agenda/',
    discover.bakerPosts('agenda', 'minutes'),
  ),
  source(
    ebr,
    'baker-planning',
    'Baker Planning and Zoning Commission',
    'https://cityofbakerla.com/cat_doc/planning-and-zoning-commission/',
    discover.bakerPosts('planning-and-zoning-commission'),
  ),
  source(
    ebr,
    'baker-ordinances',
    'Baker City Council ordinances',
    'https://cityofbakerla.com/cat_doc/ordinance/',
    discover.bakerPosts('ordinance'),
  ),
  source(
    ebr,
    'baker-budget',
    'Baker adopted operating budgets',
    'https://cityofbakerla.com/cat_doc/budgets/',
    discover.bakerPosts('budgets'),
    [],
    'budget',
  ),
  source(
    ebr,
    'ebr-sheriff',
    'East Baton Rouge Parish Sheriff',
    'https://www.ebrso.org/divisions/finance/',
    discover.ebrSheriff,
  ),
  source(
    ebr,
    'ebr-purchasing',
    'Baton Rouge City-Parish Purchasing Division',
    'https://city.brla.gov/dept/purchase/bids.asp',
    discover.ebrPurchasing,
  ),
  source(ebr, 'st-george-council', 'St. George City Council', stGeorge, [
    html(
      'Council agendas',
      stGeorge,
      /\/wp-content\/uploads\/20\d{2}\/\d\d\/(?!\S*EDD)\S*Agenda\S*\.pdf /i,
    ),
    html(
      'Council minutes',
      stGeorge,
      /\/wp-content\/uploads\/20\d{2}\/\d\d\/(?!\S*EDD)\S*Minutes\S*\.pdf /i,
    ),
  ]),
  source(
    ebr,
    'st-george-edd-1',
    'St. George Economic Development District No. 1',
    stGeorge,
    [
      html(
        'District agendas',
        stGeorge,
        /\/wp-content\/uploads\/20\d{2}\/\d\d\/\S*EDD-No\.?-1-Agenda\S*\.pdf /i,
      ),
    ],
  ),
  source(
    ebr,
    'zachary-council',
    'Zachary City Council',
    zacharyCouncil,
    discover.zachary(/city council/i),
    webflow,
  ),
  source(
    ebr,
    'zachary-aedd',
    'Americana Economic Development District',
    zacharyCouncil,
    discover.zachary(/\bAEDD\b/i),
    webflow,
  ),
  source(
    ebr,
    'zachary-planning',
    'Zachary Planning Commission',
    zacharyPlanning,
    discover.zachary(/\bplanning\b/i),
    webflow,
  ),
  source(
    ebr,
    'zachary-zoning',
    'Zachary Zoning Commission',
    zacharyPlanning,
    discover.zachary(/\bzoning\b/i),
    webflow,
  ),
  clerk(
    ebr,
    'brec-commission',
    'BREC Commission',
    /^BREC Commission Meeting/i,
    meetingFiles,
  ),
  clerk(
    ebr,
    'brec-finance',
    'BREC Finance Advisory Committee',
    /^Finance (Advisory )?Committee/i,
    meetingFiles,
  ),
  clerk(
    ebr,
    'brec-selection',
    'BREC Selection of Professionals Committee',
    /^Selection of Professionals Committee/i,
    meetingFiles,
  ),
  source(ebr, 'brec-minutes', 'BREC Commission minutes', brec, [
    html(
      'Commission minutes',
      brec,
      /\/assets\/Commission_Meetings\/Minutes\/\d{8}_\S+\.pdf /i,
    ),
  ]),
  source(ebr, 'cats-board', 'Capital Area Transit System Board', cats, [
    html(
      'Board meetings',
      cats,
      /\/assets\/20\d{2}\/MeetingAgendas\/BoardAgendas\/\S+\.pdf /i,
    ),
    html(
      'Board minutes',
      catsMinutes,
      /\/assets\/20\d{2}\/MeetingMinutes\/\S+\.pdf /i,
    ),
  ]),
  source(ebr, 'cats-finance', 'CATS Finance and Executive Committee', cats, [
    html(
      'Finance and executive meetings',
      cats,
      /\/assets\/20\d{2}\/MeetingAgendas\/FEAgendas\/\S+\.pdf /i,
    ),
  ]),
  source(
    ebr,
    'cats-planning',
    'CATS 504, Community Relations and Planning Committee',
    cats,
    [
      html(
        'Community relations and planning meetings',
        cats,
        /\/assets\/20\d{2}\/MeetingAgendas\/CRPlanningAgendas\/\S+\.pdf /i,
      ),
    ],
  ),
  source(
    ebr,
    'greater-baton-rouge-port',
    'Greater Baton Rouge Port Commission',
    portGBR,
    [
      html(
        'Commission meetings',
        portGBR,
        /\/s\/(?!\S*(?:Committee|Joint|Minutes))\S*(?:Commission|Agenda)\S*\.pdf /i,
        true,
      ),
      html('Commission minutes', portGBR, /\/s\/\S*Minutes\S*\.pdf /i, true),
    ],
    ['static1.squarespace.com'],
  ),
]

const denham = 'https://cityofdenhamsprings.com/MonthlyMinutesDocument'
const walker = 'https://walker.la.us/public-records'
const albany = 'https://www.townofalbanyla.com/meetings-agendas'
const killian = 'https://killianla.municipalimpact.com'
const portVincent = 'https://portvincent-la.gov/agendas/'
const lpl = 'https://www.mylpl.info/about-us/board-of-control/'
const wardTwo =
  'https://ward2water.com/index.php/reports-in-agenda-and-minutes-'
const lpcCommissions = 'https://www.livingstonparishla.gov/agendasMinutes'
const livingstonSources: ExtraSource[] = [
  source(
    livingston,
    'livingston-tourism',
    'Livingston Parish Convention and Visitors Bureau',
    'https://livingstontourism.com/MonthlyMinutes',
    discover.livingstonTourism,
  ),
  source(
    livingston,
    'livingston-recreation-3',
    'Livingston Parish Parks and Recreation District No. 3',
    'https://pardsds.com/public-notice/',
    discover.recreationDistrict,
  ),
  source(
    livingston,
    'livingston-planning-zoning',
    'Livingston Parish joint planning and zoning agendas',
    lpcCommissions,
    discover.livingstonCommission(
      /planning\s*(?:&|and)\s*zoning.*(?:agenda|addendum)/i,
    ),
    ['cdn.myocv.com'],
  ),
  source(
    livingston,
    'livingston-planning',
    'Livingston Parish Planning Commission',
    lpcCommissions,
    discover.livingstonCommission(/\|\s*planning commission.*minutes/i),
    ['cdn.myocv.com'],
  ),
  source(
    livingston,
    'livingston-zoning',
    'Livingston Parish Zoning Commission',
    lpcCommissions,
    discover.livingstonCommission(/\|\s*zoning commission.*minutes/i),
    ['cdn.myocv.com'],
  ),
  source(
    livingston,
    'livingston-ward-two-water',
    'Ward Two Water District',
    wardTwo + '2/',
    [
      html(
        'Board meetings',
        wardTwo + '{year}/',
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf [a-z]+ \d{1,2}, 20\d\d/i,
        true,
      ),
    ],
    [],
    'utility',
  ),
  source(
    livingston,
    'denham-springs-council',
    'Denham Springs City Council',
    denham,
    discover.denham('City Council'),
  ),
  source(
    livingston,
    'denham-springs-planning',
    'Denham Springs Planning and Zoning',
    denham,
    discover.denham('Planning and Zoning'),
  ),
  source(
    livingston,
    'denham-springs-sewer',
    'Denham Springs Sewerage District No. 1',
    denham,
    discover.denham('Sewer District'),
    [],
    'utility',
  ),
  source(
    livingston,
    'denham-springs-riverside',
    'Riverside Landing Economic Development District',
    denham,
    discover.denham('Riverside Landing EDD'),
  ),
  source(
    livingston,
    'denham-springs-finance',
    'Denham Springs Finance Committee',
    denham,
    discover.denham('Finance Committe'),
  ),
  source(
    livingston,
    'walker-council',
    'Walker City Council',
    walker,
    discover.walker,
  ),
  source(
    livingston,
    'albany-council',
    'Albany Board of Aldermen',
    albany,
    [
      html(
        'Agendas and minutes',
        albany,
        /\/5fa5bb9fbab6af686539149d\/\S+\.pdf .*?(?:Agenda|Minutes)/i,
      ),
    ],
    webflow,
  ),
  source(
    livingston,
    'killian-council',
    'Killian Board of Aldermen',
    killian + '/agendas',
    [
      html('Agendas', killian + '/agendas', /\/documents\/680\/\S+\.pdf /i),
      html('Minutes', killian + '/minutes', /\/documents\/680\/\S+\.pdf /i),
    ],
  ),
  source(
    livingston,
    'port-vincent-council',
    'Port Vincent Board of Aldermen',
    portVincent,
    [
      html(
        'Meeting posts',
        portVincent,
        /\/\w+-\d{1,2}-20\d{2}-agenda\/ /i,
        true,
      ),
    ],
  ),
  source(
    livingston,
    'springfield-council',
    'Springfield Board of Aldermen',
    'https://www.townofspringfield.org/MonthlyMinutes',
    discover.springfield,
  ),
  source(
    livingston,
    'livingston-library',
    'Livingston Parish Library Board of Control',
    lpl + 'meetings-agendas/',
    [
      html(
        'Board meetings',
        lpl + 'meetings-agendas/',
        /\/media\/\w+\/\S+\.pdf /i,
      ),
      html(
        'Operating budget',
        lpl + 'operating-budget/',
        /\/media\/\w+\/\S+\.pdf /i,
      ),
    ],
  ),
]

const hammondAccounting = 'https://hammond.org/departments/accounting/'
const hammondAdopted = hammondAccounting + 'adopted-budgets/'
const hammondPlanning = 'https://hammond.org/planning-and-zoning-meeting-2/'
const hammondAirport = 'https://hammond.org/airport/airport-authority-meetings/'
const hammondOrdinances = 'https://hammond.org/city-council/council-ordinance/'
const roseland = 'https://www.townofroseland.org/agendas-minutes'
const tWater = 'https://tangiwater.com/minutes'
const tVisitors =
  'https://www.tangitourism.com/About-Us/TPCVB-Board/TPCVB-Agendas-and-Minutes'
const manchac = 'https://portmanchac.com/'
const tLibrary = 'https://www.tangilibrary.com/About-Us/Board-Agendas-Minutes'
const drainage = 'http://www.tangipahoadrainage.org/'
const tSewer = 'https://www.tangisewerdistrict.com/board-meetings'
const independence = 'https://www.townofindy.com/Government/Agenda-Minutes'
const downtownDrive = 'https://drive.google.com/drive/folders/'
function hammondDistrict(
  slug: string,
  name: string,
  agendas: string,
  minutesFolder: string,
  body: RegExp,
) {
  return source(
    tangipahoa,
    'hammond-downtown-' + slug,
    'Hammond Downtown Development District ' + name,
    downtownDrive + agendas,
    discover.downtownHammond(minutesFolder, body),
    driveHost,
  )
}
const tangipahoaSources: ExtraSource[] = [
  source(
    tangipahoa,
    'tangipahoa-tourism',
    'Tangipahoa Parish Convention and Visitors Bureau',
    tVisitors,
    discover.tangipahoaTourism,
  ),
  source(
    tangipahoa,
    'tangipahoa-mosquito',
    'Tangipahoa Mosquito Abatement District No. 1',
    'https://tangimosquito.org/about/board/',
    discover.tangipahoaMosquito,
    ['5stonesmedia.com'],
  ),
  source(
    tangipahoa,
    'ponchatoula-recreation',
    'Ponchatoula Area Recreation District No. 1',
    'https://ponchatoularec.recdesk.com/Community/Page?pageId=35963',
    discover.ponchatoulaRecreation,
  ),
  source(
    tangipahoa,
    'hood-memorial',
    'Tangipahoa Parish Hospital Service District No. 2 (Hood Memorial Hospital)',
    'https://www.hoodmemorial.com/sitemap.xml',
    discover.hoodMemorial,
  ),
  hammondDistrict(
    'board',
    'Board of Directors',
    '1SRZSrP9EMnbmgxU1S2Ih9URYVFJAjbTF',
    '1EsV9CtkmYjEcAqb_Ax_kOWSmZrXsw189',
    /\b(?:BOD|Board)\b/i,
  ),
  hammondDistrict(
    'marketing',
    'Marketing Committee',
    '1WLiypsdUZl2ij3eeTxBHk3LLDywW28hn',
    '1Y1cnMlmKaXtgri8V-T1OnZUW3NAos4Vn',
    /Marketing/i,
  ),
  hammondDistrict(
    'design',
    'Design Committee',
    '1Y_XGSuWHu9tGqIBnqGsi1bnNhZcUIm6x',
    '19gw9ohNd3imruwPyzfG0g6A23BMABSX7',
    /Design/i,
  ),
  hammondDistrict(
    'events',
    'Events Committee',
    '12NnD7qC1u9bfbwFWixgcqK0Ohw8skzqw',
    '13belKN8li8HJMmVbwiPW-7Ppv7EyAeUm',
    /Events?/i,
  ),
  hammondDistrict(
    'market',
    'Farmers Market Committee',
    '1j9MLcIGV-1GsekiVfz10FwfKWiuthfWs',
    '1E7YDm6OC2O8AqhKz7DLsiI73FUgJiLf8',
    /HFAM|Farmers Market/i,
  ),
  hammondDistrict(
    'merchant',
    'Merchant Committee',
    '1wZfU3FdJO6fEGGTA6hZYZv5Qe5ex8qbC',
    '1BlESj3-APYcLK5ifhA3j4E-uYQbcJ9FN',
    /Merchant/i,
  ),
  hammondDistrict(
    'residential',
    'Residential Committee',
    '1KBZSj3p5qJgwixU3YSzPMGSMhUYV89PN',
    '1dnPYZzvm6BtSQVF7vZmoNm0DGyS0jJ-c',
    /Residential/i,
  ),
  source(
    tangipahoa,
    'hammond-downtown-reports',
    'Hammond Downtown Development District annual reports',
    downtownDrive + '1JvZzJCCEpYXFsAwdi7RlyFNLPp48s6EC',
    discover.driveFolder('report'),
    driveHost,
  ),
  source(
    tangipahoa,
    'independence-council',
    'Independence Board of Aldermen',
    independence,
    [
      html(
        'Agendas',
        independence,
        /\/Portals\/3\/Documents\/Agendas\/\S+\.pdf /i,
      ),
      html(
        'Minutes',
        independence,
        /\/Portals\/3\/Documents\/Minutes\/\S+\.pdf /i,
      ),
    ],
  ),
  source(
    tangipahoa,
    'tickfaw-council',
    'Village of Tickfaw council',
    'https://www.villageoftickfaw.com/minutes',
    discover.tickfaw,
  ),
  source(
    tangipahoa,
    'tangipahoa-sewer-1',
    'Tangipahoa Sewer District No. 1',
    tSewer,
    [
      html(
        'Board agendas',
        tSewer,
        /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Agenda/i,
      ),
      html(
        'Board minutes',
        tSewer,
        /\/62c8815c52f7f3e486feb744\/\S+\.pdf Download Meeting Minutes/i,
      ),
    ],
    webflow,
    'utility',
  ),
  source(
    tangipahoa,
    'tangipahoa-drainage-agendas',
    'Tangipahoa Consolidated Gravity Drainage District No. 1',
    drainage + 'agenda.html',
    discover.goDaddy('agenda'),
    sharedFiles,
  ),
  source(
    tangipahoa,
    'tangipahoa-drainage-minutes',
    'Tangipahoa Consolidated Gravity Drainage District No. 1 minutes',
    drainage + 'minutes.html',
    discover.goDaddy('minutes'),
    sharedFiles,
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
  clerk(
    tangipahoa,
    'tangipahoa-rural-fire-2',
    'Tangipahoa Rural Fire Protection District No. 2',
    /TP Rural Fire No\.? 2/i,
    meetingFiles,
  ),
  source(
    tangipahoa,
    'hammond-budget',
    'Hammond city budgets',
    hammondAccounting,
    [
      html(
        'Adopted budgets',
        hammondAdopted,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Adopted Budget 20\d\d/i,
      ),
      html(
        'Proposal and year to date reports',
        hammondAccounting,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S*budget\S*\.pdf /i,
      ),
    ],
    [],
    'budget',
  ),
  source(
    tangipahoa,
    'hammond-planning',
    'Hammond Planning Commission, Zoning Commission and Board of Adjustments',
    hammondPlanning,
    [
      html(
        'Joint agendas',
        hammondPlanning,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Planning and Zoning Meeting\b/i,
      ),
      html(
        'Approved minutes',
        hammondPlanning,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Approved .{1,60}Minutes\b/i,
      ),
    ],
  ),
  source(
    tangipahoa,
    'hammond-airport',
    'Hammond Northshore Regional Airport Advisory Board',
    hammondAirport,
    [
      html(
        'Advisory board agendas',
        hammondAirport,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Airport Advisory Board Meeting\b/i,
      ),
      html(
        'Approved minutes',
        hammondAirport,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/\S+\.pdf Approved .{1,60}Minutes\b/i,
      ),
    ],
  ),
  source(
    tangipahoa,
    'hammond-historic',
    'Hammond Historic District Commission',
    'https://www.hammondhistoricdistrict.org/commission/meetings',
    discover.hammondHistoric,
    webflow,
  ),
  source(
    tangipahoa,
    'hammond-council',
    'Hammond City Council',
    'https://hammond.org/category/council-agendas/',
    discover.hammondCouncil,
  ),
  source(
    tangipahoa,
    'hammond-ordinances',
    'Hammond City Council ordinances',
    hammondOrdinances,
    [
      html(
        'Annual ordinances',
        hammondOrdinances,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/ORDINANCES[-_]?20\d\d\.pdf /i,
      ),
    ],
  ),
  source(
    tangipahoa,
    'ponchatoula-agendas',
    'Ponchatoula City Council agendas',
    'https://drive.google.com/drive/folders/1mzJoF11OBYY6eFjr1yY1dKBoznFNyH81',
    discover.driveFolder('agenda'),
    driveHost,
  ),
  source(
    tangipahoa,
    'ponchatoula-minutes',
    'Ponchatoula City Council minutes',
    'https://drive.google.com/drive/folders/1IQ4WxhXQ_E06E9Vq_2UZlyZc4q4Ho0dg',
    discover.driveFolder('minutes'),
    driveHost,
  ),
  source(
    tangipahoa,
    'roseland-council',
    'Roseland Board of Aldermen',
    roseland,
    [html('Meetings', roseland, /\/_files\/ugd\/75f1c9_[a-f0-9]+\.pdf /i)],
  ),
  source(
    tangipahoa,
    'village-tangipahoa',
    'Village of Tangipahoa Board of Aldermen',
    'https://villageoftangipahoa.com/meeting-minutes/',
    discover.tangipahoaVillage,
  ),
  source(
    tangipahoa,
    'tangipahoa-water',
    'Tangipahoa Water District',
    tWater,
    [html('Board minutes', tWater, /\/documents\/531\/\S+\.pdf .*minutes/i)],
    [],
    'utility',
  ),
  source(
    tangipahoa,
    'port-manchac',
    'South Tangipahoa Parish Port Commission',
    manchac,
    [
      html(
        'Meeting notices',
        manchac,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/(?:MEETING|BUDGET|NOTICE|MN_)\S*\.pdf /i,
      ),
      html(
        'Commission minutes',
        manchac,
        /\/wp-content\/uploads\/20\d\d\/\d\d\/MINUTES\S*\.pdf /i,
      ),
    ],
  ),
  source(
    tangipahoa,
    'tangipahoa-library',
    'Tangipahoa Parish Library Board of Control',
    tLibrary,
    [
      html(
        'Agendas',
        tLibrary,
        /\/Portals\/51\/Documents\/BoardMeetingAgendas\/\S+\.pdf /i,
      ),
      html(
        'Minutes',
        tLibrary,
        /\/Portals\/51\/Documents\/BoardMeetingMinutes\/\S+\.pdf /i,
      ),
    ],
  ),
]

export const sources: ExtraSource[] = [
  ...schools,
  ...ascensionSources,
  ...ebrSources,
  ...livingstonSources,
  ...tangipahoaSources,
]
