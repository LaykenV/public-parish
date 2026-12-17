import type { Listing } from '../../sources/registry'
import {
  assessorMeetings,
  bossier911,
  rapides911,
  boardRecords,
  pinevilleCouncil,
  pinevilleNotices,
  plainDealing,
  linkedFiles,
  rapidesCommittees,
  redRiverLevee,
  richwood,
  woodworth,
  publishedNotices,
  publishedFiles,
  sharedShreveport,
  sheriffNotices,
  westMonroePlanning,
} from './northDiscovery'
import { schools } from './northSchools'
import type { ExtraSource } from './types'

const B = 'bossier-parish'
const O = 'ouachita-parish'
const R = 'rapides-parish'

function source(
  jurisdictionSlug: typeof B | typeof O | typeof R,
  slug: string,
  name: string,
  rootUrl: string,
  feed: Listing[] | NonNullable<ExtraSource['discover']>,
  category: ExtraSource['category'] = 'parish',
  hosts: string[] = [],
): ExtraSource {
  return {
    jurisdictionSlug,
    slug,
    name,
    category,
    rootUrl,
    allowedHosts: [new URL(rootUrl).hostname, ...hosts],
    cadenceHours: 12,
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
  order: 'asc' | 'desc' = 'asc',
): Listing {
  return { kind: 'html', label, url, match, order }
}

const city = 'https://www.bossiercity.org'
const haughton = 'https://www.haughtonla.gov'
const west = 'https://www.cityofwestmonroe.com'
const jury = 'https://www.bossierparishla.gov/police-jury'
const meetings = jury + '/meetings-and-agendas'
const juryAgendas = meetings + '/upcoming-meeting-agenda'
const juryMinutes = meetings + '/meeting-minutes'
const water = jury + '/divisions/consolidated-waterworks-sewerage-district-no-1'
const benton =
  'https://www.bossierparishla.gov/benton-parish-metropolitan-planning-commission-(mpc)/agenda-minutes'
const plain = 'https://thetownofplaindealing.com'
const levee = 'https://bossierleveedistrict.com/meetings/monthly-meeting-'
const redRiver = 'https://redriverwaterway.com/commission/'
const oppj =
  'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php'
const sterlington = 'https://townofsterlington.com/meeting-agendas-minutes/'
const publicNotices =
  'https://www.doa.la.gov/doa/comm/acts-617-and-374-notifications/publication-notices-617-and-374/'
const alex = 'https://www.cityofalexandriala.com/government/city-council/'
const rapc = 'https://rapc.info/transportation/'
const lepc = 'https://rppj.com/departments/local-emergency-planning-committee/'
const pineHosts = [
  'library.municode.com',
  'mcclibraryfunctions.azurewebsites.us',
]
const forest = 'https://foresthill-la.com'
const wwd3 = 'https://www.wwd3.com/'

// CivicPlus publishes parallel links with ?html=true for the same meeting.
// Use category-specific indexes and the canonical, query-free file link.
function civic(
  origin: typeof city | typeof haughton | typeof west,
  slug: string,
  name: string,
  categories: string[],
  agendasOnly = false,
) {
  const root = origin + '/AgendaCenter/'
  // Both the "Audio file" and generic "Agenda" links for Bossier item 808
  // return the same MP3. Exclude that URL without losing bare agenda links
  // on other boards or the real administrative agenda for June 25 (789).
  const agenda =
    slug === 'bossier-administrative'
      ? /\/AgendaCenter\/ViewFile\/Agenda\/(?!_06252026-808 )_\d{8}-\d+ (?![\s\S]*\b(?:audio|video)\b)/i
      : /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ (?![\s\S]*\b(?:audio|video)\b)/i
  return source(
    origin === west ? O : B,
    slug,
    name,
    root + categories[0],
    categories.flatMap((category) => {
      const label = category.replace(/-\d+$/, '').replaceAll('-', ' ')
      const url = root + category
      const links = [html(label + ' agendas', url, agenda)]
      if (!agendasOnly)
        links.push(
          html(
            label + ' minutes',
            url,
            /\/AgendaCenter\/ViewFile\/Minutes\/_\d{8}-\d+ /i,
          ),
        )
      return links
    }),
  )
}

// The jury publishes its committees and special districts on the same two
// pages. Keep a separate authority for each. The live registry already reads
// "finance-committee", "waterworks", "regular-agenda" and CWSD 1 minutes.
function committee(slug: string, name: string, filename: string) {
  return source(B, 'bossier-' + slug, 'Bossier Parish ' + name, meetings, [
    html(
      name + ' notices',
      juryAgendas,
      new RegExp('/meeting-agendas/[^ ]*' + filename + '[^ ]*\\.pdf', 'i'),
    ),
    html(
      name + ' minutes',
      juryMinutes,
      new RegExp('/meeting-minutes/[^ ]*' + filename + '[^ ]*\\.pdf', 'i'),
    ),
  ])
}

function waterBoard(slug: string, body: string, match: RegExp) {
  return source(
    R,
    slug,
    'Rapides Water Works District No. 3 ' + body,
    wwd3,
    [
      html(
        body + ' minutes',
        slug === 'rapides-water-3' ? wwd3 : wwd3 + 'full-board',
        match,
      ),
    ],
    'utility',
  )
}

const cypress = 'https://www.cypressblackbayou.com/governance/meeting-records'
const bpFire = 'https://www.bpfd7.org/public-information/'
const oppjFinance =
  'https://www.oppj.org/departments/administration/accounting/audit_budget_other_docs.php'
const workforce =
  'https://www.oppj.org/departments/ouachita_parish_workforce_development_board_81/index.php'
const visitBossier =
  'https://www.visitshreveportbossier.org/about-us/board-of-directors/'
const swepco = 'https://www.swepco.com/company/about/rates/la'
const entergy = 'https://www.entergylouisiana.com/ell-tariffs'
const cleco =
  'https://www.cleco.com/docs/default-source/rates-and-fees/rate-schedule/2026/'
const buckeye = 'https://www.buckeyewaterdistrict50.com/'
const airpark = 'https://englandairpark.org/england-authority/commission-'
const touristNotices =
  'https://www.monroe-westmonroe.org/blog/board-of-directors-meeting-announcments/'
const touristFiles = ['discover-monroe.s3.amazonaws.com']

function stateBoard(
  parish: typeof B | typeof O | typeof R,
  slug: string,
  name: string,
  id: number,
  folder: string | undefined,
  legacy: number,
  feeds?: ('Notices' | 'Minutes')[],
) {
  return source(
    parish,
    slug,
    name,
    'https://doaboardsandcomms.la.gov/Entity?id=' + id,
    boardRecords(id, folder, legacy, feeds),
    'parish',
    ['wwwcfprd.doa.louisiana.gov'],
  )
}

function airparkCommittee(key: string, label: string) {
  const match = new RegExp(
    '/uploads/[^ ]+\\.pdf .*' + label + ' Committee',
    'i',
  )
  return source(
    R,
    'rapides-england-' + key,
    'England Authority ' + label + ' Committee',
    airpark + 'agendas/',
    [
      html(label + ' Committee agendas', airpark + 'agendas/', match),
      html(label + ' Committee minutes', airpark + 'minutes/', match),
    ],
  )
}

function tourismCommittee(key: string, label: string, match: RegExp) {
  const name = 'Discover Monroe-West Monroe ' + label + ' Committee'
  return source(
    O,
    'ouachita-tourism-' + key,
    name,
    touristNotices,
    [html(name, touristNotices, match)],
    'parish',
    touristFiles,
  )
}

export const sources: ExtraSource[] = [
  ...schools,
  source(
    B,
    'bossier-assessor-district',
    'Bossier Parish Assessor’s Special Taxing District',
    'https://bossierparishassessor.org/resources/link-center-minutes/',
    assessorMeetings,
  ),
  source(
    B,
    'bossier-shreveport',
    'Shreveport City Council shared board attachments',
    'https://shreveportla.primegov.com/public/portal?fromiframe=true',
    sharedShreveport,
    'parish',
    ['www.shreveportla.gov'],
  ),
  source(
    B,
    'bossier-swepco',
    'Southwestern Electric Power Company Louisiana rates',
    swepco,
    [
      html(
        'LPSC tariff book',
        swepco,
        /\/ratesandtariffs\/Louisiana\/LA_Tariff_Book[^ ]*\.pdf LPSC Electric Tariff/i,
      ),
      html(
        'Louisiana fuel adjustment factors',
        swepco,
        /\/ratesandtariffs\/Louisiana\/SWEPCO-FAF[^ ]+\.pdf .*Fuel Adjustment Factors Louisiana/i,
      ),
    ],
    'utility',
  ),
  source(
    O,
    'ouachita-entergy',
    'Entergy Louisiana residential rates and riders',
    entergy,
    [
      html(
        'ELL residential rates and fees',
        entergy,
        /\/uploads\/ell_elec_(?:rs|ms|ams)\.pdf /i,
      ),
      html(
        'ELL fuel adjustments and formula rate plan',
        entergy,
        /\/uploads\/(?:ell_frp|ell_elec_fa|fa-eli)\.pdf /i,
      ),
    ],
    'utility',
  ),
  source(
    R,
    'rapides-cleco',
    'Cleco Power residential and municipal rates',
    'https://www.cleco.com/residential/rates--billing---payment/rates---fees',
    publishedFiles(
      /^https:\/\/www\.cleco\.com\/docs\/default-source\/rates-and-fees\/rate-schedule\/[^ ]*\.pdf[^ ]* (?:RS|MGS) - /i,
      [
        {
          url:
            cleco +
            '01-residential-electric-service-06-01-2026-clean.pdf?sfvrsn=c5daaac1_1',
          title: 'Cleco residential service tariff revised June 1, 2026',
          recordKind: 'other',
        },
        {
          url:
            cleco +
            '06-municipal-general-service-06-01-2026-clean.pdf?sfvrsn=45a9f03a_1',
          title: 'Cleco municipal general service tariff revised June 1, 2026',
          recordKind: 'other',
        },
      ],
    ),
    'utility',
  ),
  source(
    B,
    'bossier-tourism',
    'Shreveport-Bossier Convention and Tourist Bureau',
    visitBossier,
    [
      html(
        'Directors agendas and budget hearings',
        visitBossier,
        /\/clients\/shreveport\/Board_Agenda_[\w-]+\.(?:docx?|pdf) Visit Shreveport-Bossier Board Meeting Agenda/i,
      ),
      html(
        'Directors minutes',
        visitBossier,
        /\/clients\/shreveport\/Board_Minutes_[\w-]+\.(?:docx?|pdf) Visit Shreveport-Bossier Board Meeting Minutes/i,
      ),
    ],
    'parish',
    ['assets.simpleviewinc.com'],
  ),
  source(
    R,
    'rapides-communications',
    'Rapides Parish Communications District',
    'https://rapides911.org/board/',
    rapides911,
  ),
  civic(
    city,
    'bossier-city-agendas',
    'Bossier City Council agendas',
    ['City-Council-7'],
    true,
  ),
  civic(city, 'bossier-administrative', 'Bossier City Administrative Council', [
    'Administrative-Council-11',
  ]),
  civic(
    city,
    'bossier-city-planning',
    'Bossier City-Parish Metropolitan Planning Commission',
    ['Metropolitan-Planning-Commission-6'],
  ),
  civic(
    city,
    'bossier-city-adjustment',
    'Bossier City-Parish Board of Adjustment',
    ['Board-Of-Adjustment-5'],
  ),
  civic(
    city,
    'bossier-city-civil-service',
    'Bossier City Fire and Police Civil Service Board',
    ['Fire-Police-Civil-Service-Board-4'],
  ),
  source(
    B,
    'bossier-city-finance',
    'Bossier City budgets and finance',
    city + '/164/Finance',
    [
      html(
        'Proposed and adopted budgets',
        city + '/164/Finance',
        /\/DocumentCenter\/View\/[^ ]+ .*Budget/i,
      ),
      html(
        'Capital projects plans',
        city + '/164/Finance',
        /\/DocumentCenter\/View\/[^ ]+ .*Capital Projects Plan/i,
      ),
      html(
        'Annual financial reports',
        city + '/164/Finance',
        /\/DocumentCenter\/View\/[^ ]+ .*Financial Report/i,
      ),
    ],
    'budget',
  ),
  source(
    B,
    'bossier-city-utilities',
    'Bossier City water and sewer',
    city + '/540/Water-Rates',
    [
      html('Water rates', city + '/sitemap', /\/540\/Water-Rates /i),
      html(
        'Discharge and construction ordinances',
        city + '/562/Ordinances',
        /\/DocumentCenter\/View\/[^ ]+ ORDINANCE/i,
      ),
    ],
    'utility',
  ),
  source(
    B,
    'bossier-jury-packets',
    'Bossier Parish Police Jury packets and additional agendas',
    meetings,
    [
      html(
        'Police Jury agenda packets',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*bppj-agenda-packet[^ ]*\.pdf/i,
      ),
      html(
        'Police Jury alternate and amended agenda filenames',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*(?:bppj-(?:amended-)?agenda(?!-packet)|regular-meeting-agenda|bppj-20\d\d-budget-workshop)[^ ]*\.pdf/i,
      ),
      html(
        'Public notices and bid deadlines',
        juryAgendas,
        /\/police-jury\/news-events\/public-notices /i,
      ),
    ],
  ),
  source(
    B,
    'bossier-jury-finances',
    'Bossier Parish Police Jury budget and audit reports',
    jury + '/parish-finance/budget',
    [
      html(
        'Annual parish budgets',
        jury + '/parish-finance/budget',
        /\/parish-finance\/budget\/[^ ]+\.pdf/i,
      ),
      html(
        'Parish audit reports',
        jury + '/parish-finance/audits',
        /\/parish-finance\/audits\/[^ ]+\.pdf/i,
      ),
    ],
    'budget',
  ),
  committee('roads', 'Road and Subdivision Regulations Committee', 'road-subd'),
  committee(
    'policy',
    'Policy and Procedures Committee',
    'policy-(?:and-)?procedures',
  ),
  committee('insurance', 'Insurance Committee', 'insurance-committee'),
  committee(
    'capital',
    'Capital Improvements, Building and Grounds Committee',
    'capital-improvements',
  ),
  committee('animal-control', 'Animal Control Committee', 'animal-control'),
  committee('broadband', 'Broadband Study Committee', 'broadband-study'),
  committee(
    'industry',
    'Industrial Development Committee',
    'industrial-development',
  ),
  committee(
    'health',
    'Health, Water, Sanitation and Sewer District Committee',
    'health-water-sanitation',
  ),
  source(
    B,
    'bossier-vehicle-appeals',
    'Bossier Commercial Vehicle Enforcement Unit Board of Appeals',
    juryAgendas,
    [
      html(
        'Board of Appeals notices',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*commercial-vehicle-enforcement[^ ]+\.pdf/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-property-standards',
    'Bossier Parish Property Standards Board of Review',
    juryAgendas,
    [
      html(
        'Board of Review notices',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*property-standards-board-of-review[^ ]+\.pdf/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-water-1',
    'Bossier Consolidated Waterworks and Sewerage District No. 1',
    water + '/rates',
    [
      html(
        'District 1 notices',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*cwsd-(?:no-)?1-[^ ]*\.pdf/i,
      ),
      html(
        'District 1 additional minutes',
        juryMinutes,
        /\/meeting-minutes\/[^ ]*waterworks-sewerage-district-(?:no-)?1-[^ ]*\.pdf/i,
      ),
      html(
        'District 1 service rates',
        water + '/meetings-and-agendas',
        /\/consolidated-waterworks-sewerage-district-no-1\/rates /i,
      ),
      html(
        'Water and sewer impact fee ordinance',
        water + '/rates',
        /\/benton-mpc\/[^ ]*impact-fees\.pdf/i,
      ),
    ],
    'utility',
  ),
  source(
    B,
    'bossier-water-2',
    'Bossier Consolidated Waterworks and Sewerage District No. 2',
    meetings,
    [
      html(
        'District 2 notices',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*cwsd-(?:no-)?2-[^ ]*\.pdf/i,
      ),
      html(
        'District 2 minutes',
        juryMinutes,
        /\/meeting-minutes\/[^ ]*(?:cwsd|waterworks-sewerage-district)-(?:no-)?2-[^ ]*\.pdf/i,
      ),
    ],
    'utility',
  ),
  source(
    B,
    'bossier-library',
    'Bossier Parish Library Board of Control',
    'https://www.bossierlibrary.org/minutes-reports',
    [
      html(
        'Library Board notices',
        juryAgendas,
        /\/meeting-agendas\/[^ ]*library-board-of-control[^ ]*\.pdf/i,
      ),
      html(
        'Library Board minutes',
        'https://www.bossierlibrary.org/minutes-reports/{year}',
        /\/minutes\/[^ ]+\.pdf/i,
      ),
    ],
    'parish',
    ['www.bossierparishla.gov'],
  ),
  source(
    B,
    'bossier-communications',
    'Bossier Parish Communications District No. 1',
    'https://bossiercommunications.org/',
    bossier911,
  ),
  civic(haughton, 'bossier-haughton', 'Haughton Town Council', [
    'Regular-Council-Meetings-5',
    'Special-Council-Meetings-6',
  ]),
  civic(
    haughton,
    'bossier-haughton-planning',
    'Haughton Metropolitan Planning Commission',
    ['Metropolitan-Planning-Commission-2'],
  ),
  source(
    B,
    'bossier-haughton-utilities',
    'Haughton utility rates',
    haughton + '/197/Rates-Fees-Charges',
    [
      html(
        'Rates, fees and charges',
        haughton + '/sitemap',
        /\/197\/Rates-Fees-Charges /i,
      ),
    ],
    'utility',
  ),
  source(
    B,
    'bossier-benton',
    'Benton Town Council',
    'https://townofbentonlouisiana.com/council-minutes',
    [
      html(
        'Benton council documents and budgets',
        'https://townofbentonlouisiana.com/council-minutes',
        /^https:\/\/img1\.wsimg\.com\/blobby\/go\/58e64963-2276-4433-8abb-a4fdbcd7a659\/downloads\/[^ ]+\.pdf\b/i,
      ),
    ],
    'parish',
    ['img1.wsimg.com'],
  ),
  source(
    B,
    'bossier-benton-planning',
    'Benton-Parish Metropolitan Planning Commission',
    benton + '/mpc-minutes',
    [
      html(
        'Benton planning minutes',
        benton + '/mpc-minutes/{year}',
        /\/benton-mpc\/mpc\/meeting-documents\/meeting-minutes\/[^ ]+\.pdf/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-plain-dealing',
    'Plain Dealing Town Council',
    plain + '/agendas',
    plainDealing,
  ),
  source(
    B,
    'bossier-plain-dealing-water',
    'Plain Dealing water and sewer rates',
    plain + '/water-rates-and-policies',
    [
      html(
        'Water rates',
        plain + '/water-rates-and-policies',
        /\/documents\/396\/[^ ]+\.pdf Water/i,
      ),
    ],
    'utility',
  ),
  source(B, 'bossier-levee', 'Bossier Levee District', levee + 'agendas', [
    html(
      'Board agendas',
      levee + 'agendas',
      /\/monthly-meeting-agendas\/\d+-[^ ]+ BLD Meeting Agenda/i,
    ),
    html(
      'Board minutes',
      levee + 'minutes',
      /\/monthly-meeting-minutes\/\d+-[^ ]+ Minutes/i,
    ),
  ]),
  source(
    B,
    'bossier-levee-applications',
    'Bossier Levee District Applications Review Committee',
    levee + 'agendas',
    [
      html(
        'Applications Review Committee agendas',
        levee + 'agendas',
        /\/monthly-meeting-agendas\/\d+-[^ ]+ BLD Applications Review Committee Agenda/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-port',
    'Caddo-Bossier Parishes Port Commission',
    'https://portcb.com/meetings/',
    linkedFiles(
      /^https:\/\/portcb\.com\/meetings_notices\/[a-z\d-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf Notice and Agenda/i,
    ),
  ),
  source(
    B,
    'bossier-red-river-waterway',
    'Red River Waterway Commission',
    redRiver,
    [
      html(
        'Commission and hearing notices',
        redRiver,
        /\/bsk-pdf-manager\/[^ ]+\.pdf .*Notice/i,
      ),
      html(
        'Commission minutes',
        redRiver,
        /\/bsk-pdf-manager\/[^ ]+\.pdf .*Minutes/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-nlcog',
    'Northwest Louisiana Council of Governments Board of Directors',
    'https://nlcog.org/bod.html',
    [
      html(
        'Board agendas and minutes',
        'https://nlcog.org/bod.html',
        /\/pdfs\/meetings\/[^ ]+\.pdf (?:Agenda|Minutes)\b/i,
        'desc',
      ),
    ],
  ),
  source(
    B,
    'bossier-nlcog-mpo',
    'Northwest Louisiana Metropolitan Planning Organization',
    'https://nlcog.org/mpo.html',
    [
      html(
        'MPO agendas and minutes',
        'https://nlcog.org/mpo.html',
        /\/pdfs\/meetings\/[^ ]+\.pdf (?:Agenda|Minutes)\b/i,
        'desc',
      ),
    ],
  ),
  source(
    O,
    'ouachita-jury-additional',
    'Ouachita Parish Police Jury additional minutes',
    oppj,
    [
      html(
        'Special and called meetings',
        oppj,
        /\/\d{1,2}\.\d{1,2}\.20\d\d%20special[^ ]*\.pdf[^ ]* Minutes/i,
      ),
      html(
        'Long-form dated minutes',
        oppj,
        /\/[a-z]+%20\d{1,2},?%2020\d\d[^ ]*\.pdf[^ ]* Minutes/i,
      ),
    ],
    'parish',
    ['cms4files.revize.com'],
  ),
  source(
    O,
    'ouachita-west-monroe-civicclerk',
    'West Monroe Board of Aldermen on CivicClerk',
    'https://westmonroela.portal.civicclerk.com/',
    [
      {
        kind: 'civicclerk_json',
        label: 'Board of Aldermen agendas and minutes',
        tenant: 'westmonroela',
        eventFilter: /Board of Aldermen/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
    ],
    'parish',
    ['westmonroela.api.civicclerk.com'],
  ),
  civic(
    west,
    'ouachita-west-monroe-adjustments',
    'West Monroe Board of Adjustments',
    ['Board-of-Adjustments-5'],
  ),
  source(
    O,
    'ouachita-west-monroe-planning',
    'West Monroe Planning Commission',
    west + '/AgendaCenter/Planning-Commission-6',
    westMonroePlanning,
  ),
  source(
    O,
    'ouachita-richwood',
    'Richwood Town Council',
    'https://www.townofrichwood.com/town-hall-agenda-minutes/',
    richwood,
  ),
  source(
    O,
    'ouachita-richwood-notices',
    'Richwood Town Council state notices',
    publicNotices,
    publishedNotices(/^Town of Richwood$/i, /^[a-z]+-\d{1,2}-20\d\d\.docx?$/i),
  ),
  source(
    O,
    'ouachita-sheriff',
    'Ouachita Parish Sheriff',
    'https://www.opso.net/public-notice',
    sheriffNotices,
    'budget',
    ['drive.google.com', 'drive.usercontent.google.com'],
  ),
  source(
    O,
    'ouachita-workforce',
    'Ouachita Parish Workforce Development Board 81',
    workforce,
    [
      html(
        'Full board minutes',
        workforce,
        /\/(?:FB|LWDB81%20Full%20Board)%20Meeting%20Minutes[^ ]+\.pdf[^ ]* Minutes/i,
      ),
      html(
        'WIOA grant contracts',
        workforce,
        /\/LWDA%2081%20PY\d\d%20FY\d\d%20WIOA%20Contract[^ ]*\.pdf\b/i,
      ),
      html(
        'Regional plans',
        workforce,
        /\/Region%208[^ ]*Combined%20Regional%20Plan[^ ]*\.pdf\b/i,
      ),
    ],
    'parish',
    ['cms4files.revize.com'],
  ),
  source(O, 'ouachita-sterlington', 'Sterlington Town Council', sterlington, [
    html(
      'Council minutes',
      sterlington,
      /\/uploads\/[^ ]+\.pdf (?:Regular|Special) Meeting/i,
    ),
    html(
      'Council agendas and hearings',
      sterlington,
      /\/uploads\/[^ ]+\.docx (?!.*(?:Planning|Zoning|P&Z)).*Meeting/i,
    ),
  ]),
  source(
    O,
    'ouachita-sterlington-planning',
    'Sterlington Planning and Zoning Commission',
    sterlington,
    [
      html(
        'Planning and zoning minutes',
        sterlington,
        /\/uploads\/[^ ]+\.pdf (?:P&Z|Planning) /i,
      ),
      html(
        'Planning and zoning agendas',
        sterlington,
        /\/uploads\/[^ ]+\.docx (?:P&Z|Planning) /i,
      ),
    ],
  ),
  source(
    O,
    'ouachita-library',
    'Ouachita Parish Public Library Board of Control',
    'https://www.oplib.org/board-of-directors',
    [
      html(
        'Library Board minutes',
        'https://www.oplib.org/board-of-directors',
        /\/_files\/ugd\/c7cf22_[a-f\d]+\.pdf View Minutes/i,
      ),
    ],
    'parish',
    ['8e0d5a5c-ddae-45cd-b1ee-9d5df63bc6c8.filesusr.com'],
  ),
  source(
    O,
    'ouachita-assessor',
    'Ouachita Parish Assessor',
    'https://www.opassessor.com/Tax/TaxInformation',
    [
      html(
        'Annual grand recaps',
        'https://www.opassessor.com/Tax/TaxInformation',
        /\/GrandRecap\/GrandRecap20\d\d\.pdf/i,
      ),
    ],
  ),
  source(
    O,
    'ouachita-tensas-levee',
    'Tensas Basin Levee District',
    'https://tbld.gov/meetings/',
    [
      html(
        'District agendas',
        'https://tbld.gov/meetings/',
        /\/uploads\/[^ ]+\.pdf View Agenda/i,
      ),
      html(
        'District minutes',
        'https://tbld.gov/meetings/',
        /\/uploads\/[^ ]+\.pdf View Minutes/i,
      ),
    ],
  ),
  source(
    O,
    'ouachita-governments',
    'Ouachita Council of Governments',
    'https://northdelta.org/meeting-documents/',
    [
      html(
        'Council packets',
        'https://northdelta.org/meeting-documents/',
        /\/uploads\/[^ ]+\.pdf [a-z]+ \d+, 20\d\d/i,
      ),
    ],
  ),
  source(
    O,
    'ouachita-water',
    'Greater Ouachita Water Company',
    'https://greaterouachita.org/',
    [
      html(
        'Annual drinking water reports',
        'https://greaterouachita.org/',
        /\/uploads\/[^ ]+-CCR\.pdf /i,
      ),
      html(
        'Water grades',
        'https://greaterouachita.org/',
        /\/uploads\/[^ ]+Water-Grade[^ ]*\.pdf /i,
      ),
      html(
        'Chlorine flushing notices',
        'https://greaterouachita.org/',
        /\/uploads\/[^ ]+chlorine-flush[^ ]*\.pdf /i,
      ),
    ],
    'utility',
  ),

  source(
    R,
    'rapides-jury-committees',
    'Rapides Parish Police Jury committee agendas',
    'https://rppj.com/',
    rapidesCommittees,
  ),
  source(
    R,
    'rapides-emergency-planning',
    'Rapides Parish Local Emergency Planning Committee',
    lepc,
    [
      html(
        'Emergency planning notices',
        lepc,
        /\/uploads\/[^ ]+\.pdf Meeting Notice/i,
      ),
      html('Emergency planning agendas', lepc, /\/uploads\/[^ ]+\.pdf Agenda/i),
      html(
        'Emergency planning minutes including drafts',
        lepc,
        /\/uploads\/[^ ]+\.pdf Minutes/i,
      ),
    ],
  ),
  source(
    R,
    'alexandria-city',
    'Alexandria City Council minutes and packets',
    alex + 'council-agenda/',
    [
      html(
        'City Council information packets',
        alex + 'council-agenda/',
        /\/uploads\/[^ ]+\.pdf .*Info Packet/i,
      ),
      html(
        'City Council minutes',
        alex + 'council-minutes/',
        /\/uploads\/(?:[^ ]+Council-Meeting-Minutes\.pdf |[^ ]+\.pdf City Council .*Minutes)/i,
      ),
    ],
  ),
  source(
    R,
    'alexandria-utilities',
    'City of Alexandria Utility Department',
    'https://www.cityofalexandriala.com/resident/utility-department/',
    [
      html(
        'Rates and service fees',
        'https://www.cityofalexandriala.com/resident/utility-department/',
        /\/uploads\/[^ ]+\.pdf .*Utility (?:Rates|Service Fees)/i,
      ),
    ],
    'utility',
  ),
  source(
    R,
    'rapides-pineville',
    'Pineville City Council',
    'https://www.pineville.net/topic/index.php?topicid=153&structureid=2',
    pinevilleCouncil,
    'parish',
    pineHosts,
  ),
  source(
    R,
    'rapides-pineville-notices',
    'Pineville public notices',
    'https://www.pineville.net/egov/apps/document/center.egov',
    pinevilleNotices,
    'parish',
    pineHosts,
  ),
  source(
    R,
    'rapides-forest-hill',
    'Forest Hill Village Council',
    forest + '/agendas',
    [
      html(
        'Council agendas',
        forest + '/agendas',
        /\/documents\/125\/[^ ]+\.pdf .*Agenda/i,
      ),
      html(
        'Council minutes',
        forest + '/minutes',
        /\/documents\/125\/[^ ]+\.pdf .*Minutes/i,
      ),
    ],
  ),
  source(
    R,
    'rapides-woodworth',
    'Woodworth Town Council',
    'https://townofwoodworth.com/government/town-council/',
    woodworth,
  ),
  source(
    R,
    'rapides-boyce',
    'Boyce Town Council',
    'https://www.townofboyce.com/copy-of-2025-agenda-1',
    [
      html(
        'Council agenda archive',
        'https://www.townofboyce.com/copy-of-2025-agenda-1',
        /\/_files\/ugd\/28c501_[a-f\d]+\.pdf /i,
      ),
    ],
  ),
  source(
    R,
    'rapides-assessor',
    'Rapides Parish Assessor',
    'https://www.rapidesassessor.org/',
    [
      html(
        'Annual millage schedules',
        'https://www.rapidesassessor.org/',
        /\/Content\/pdfs\/20\d\dMillages\.pdf /i,
      ),
    ],
  ),
  source(
    R,
    'rapides-port',
    'Central Louisiana Regional Port Board of Commissioners',
    'https://clrport.com/about/meetings/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[a-z]+-20\d\d-meeting\/ /i,
      /\/uploads\/[^ ]+\.pdf .*(?:Agenda|Notice)/i,
    ),
  ),
  source(
    R,
    'rapides-port-minutes',
    'Central Louisiana Regional Port minutes',
    'https://clrport.com/about/minutes-2/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[a-z]+-20\d\d-minutes\/ /i,
      /\/uploads\/[^ ]+\.pdf .*Minutes/i,
    ),
  ),
  source(
    R,
    'rapides-red-river-levee',
    'Red River, Atchafalaya and Bayou Boeuf Levee District',
    'https://www.rrabb.net/services',
    redRiverLevee,
    'parish',
    ['718f423f-7942-4509-b267-d01febf8359e.filesusr.com'],
  ),
  source(
    R,
    'rapides-transportation',
    'Alexandria-Pineville MPO Transportation Policy Committee',
    rapc,
    [
      html(
        'Transportation Policy Committee notices and agendas',
        rapc,
        /\/uploads\/[^ ]+\.pdf TPC Meeting (?:Agenda|Notice)/i,
      ),
      html(
        'Transportation Policy Committee minutes',
        rapc,
        /\/uploads\/[^ ]+\.pdf TPC Meeting Minutes/i,
      ),
    ],
  ),
  source(
    R,
    'rapides-transportation-technical',
    'Alexandria-Pineville MPO Technical Advisory Committee',
    rapc,
    [
      html(
        'Technical Advisory Committee notices and agendas',
        rapc,
        /\/uploads\/[^ ]+\.pdf TAC Meeting (?:Agenda|Notice)/i,
      ),
    ],
  ),
  source(
    R,
    'rapides-transportation-comments',
    'Alexandria-Pineville MPO public comment',
    rapc,
    [
      html(
        'Transportation plans open for comment',
        rapc,
        /\/uploads\/[^ ]+\.pdf (?:Public (?:Review & )?Comment Notice|Click Here to View the Full Public Notice)/i,
      ),
    ],
  ),
  source(
    R,
    'rapides-beltway',
    'Central Louisiana Regional Infrastructure Beltway Commission',
    rapc,
    [
      html(
        'Beltway Commission meetings',
        rapc,
        /\/uploads\/[^ ]+\.pdf CLRIBC Meeting/i,
      ),
    ],
  ),
  waterBoard('rapides-water-3', 'Board of Commissioners', /\/full-board /),
  waterBoard(
    'rapides-water-3-finance',
    'Finance Committee',
    /\/finance-committee /,
  ),
  waterBoard(
    'rapides-water-3-personnel',
    'Personnel Committee',
    /\/personnel-committee /,
  ),
  waterBoard('rapides-water-3-goals', 'Goals Committee', /\/goals-committee /),

  source(
    B,
    'bossier-jury-updates',
    'Bossier Parish Police Jury announcements',
    jury + '/news-events/news',
    [
      html(
        'Meeting schedules',
        jury + '/news-events/news',
        /\/news\/20\d\d\/\d\d\/\d\d\/[^ ]+ .*Meeting Schedule/i,
      ),
      html(
        'Jury announcements of actions',
        jury + '/news-events/news',
        /\/news\/20\d\d\/\d\d\/\d\d\/[^ ]+ .*Police Jury (?:Adopts|Approves)/i,
      ),
    ],
  ),
  source(
    B,
    'bossier-water-advisories',
    'Bossier Parish water advisories',
    jury + '/news-events/news',
    [
      html(
        'Parish boil advisories',
        jury + '/news-events/news',
        /\/news\/20\d\d\/\d\d\/\d\d\/[^ ]+ .*Boil Advisory/i,
      ),
    ],
    'utility',
  ),
  source(
    B,
    'bossier-haughton-workshops',
    'Haughton council workshops',
    publicNotices,
    publishedNotices(/^Town of Haughton$/i, /workshop/i),
  ),
  source(
    B,
    'bossier-fire-7',
    'Bossier Parish Fire Protection District No. 7',
    bpFire + 'minutes/',
    [
      html(
        'District 7 minutes',
        bpFire + 'minutes/',
        /\/uploads\/[^ ]+\.docx? Minutes [a-z]+ 20\d\d/i,
      ),
      html(
        'District 7 agendas and public hearings',
        bpFire + 'public-notices/',
        /\/uploads\/[^ ]+\.docx? (?:Agenda|.*Hearing)/i,
      ),
      html(
        'District 7 budgets',
        bpFire + 'budgets/',
        /\/uploads\/[^ ]+\.xlsx .*Budget/i,
        'desc',
      ),
    ],
  ),
  source(
    B,
    'bossier-cypress',
    'Cypress Black Bayou Recreation and Water Conservation District',
    cypress,
    [
      html(
        'Board meeting notices',
        cypress,
        /\/images\/[^ ]*Notice[^ ]*Meeting[^ ]*\.pdf /i,
        'desc',
      ),
      html(
        'Board minutes',
        cypress,
        /\/images\/[^ ]*Meeting[^ ]*Minutes[^ ]*\.pdf /i,
      ),
      html(
        'Proposed and amended budgets',
        cypress,
        /\/images\/[^ ]*Budget[^ ]*\.pdf /i,
        'desc',
      ),
    ],
  ),
  stateBoard(
    B,
    'bossier-port-minutes',
    'Caddo-Bossier Parishes Port Commission minutes',
    58,
    '8D439425-D355-4222-98BA-8F1A325FC666',
    103,
    ['Minutes'],
  ),
  source(
    B,
    'bossier-port-bids',
    'Caddo-Bossier Parishes Port procurement',
    'https://portcb.com/bids/',
    linkedFiles(
      /^https:\/\/portcb\.com\/bids\/[a-z\d-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf (?:here|addendum|bid|plans|specifications)/i,
    ),
  ),
  stateBoard(
    B,
    'bossier-human-services',
    'Northwest Louisiana Human Services District',
    257,
    '303583E2-C94F-41C5-BED0-87A7522B5BE9',
    346,
  ),

  source(
    O,
    'ouachita-monroe',
    'Monroe City Council',
    publicNotices,
    publishedNotices(/^City of Monroe$/i, /^notice-with-(?:amended-)?agenda/i),
  ),
  source(
    O,
    'ouachita-jury-finances',
    'Ouachita Parish Police Jury finance and property records',
    oppjFinance,
    [
      html(
        'Budget messages',
        oppjFinance,
        /\.pdf[^ ]* 20\d\d Budget Message/i,
        'desc',
      ),
      html(
        'Financial audits',
        oppjFinance,
        /\.pdf[^ ]* 20\d\d Financial Audit/i,
        'desc',
      ),
      html(
        'Adjudicated property',
        oppjFinance,
        /\.pdf Adjudicated Properties/i,
      ),
      html(
        'Parish permit fee schedule',
        oppjFinance,
        /Permit%20Fee%20Schedule\.pdf Fees/i,
      ),
    ],
    'budget',
    ['cms4files.revize.com', 'app2.lla.state.la.us', 'app.lla.la.gov'],
  ),
  stateBoard(
    O,
    'ouachita-port',
    'Greater Ouachita Port Commission',
    67,
    '654CFA31-63F4-4BA9-B43A-14023D952CF8',
    112,
  ),
  stateBoard(
    O,
    'ouachita-human-services',
    'Northeast Delta Human Services Authority',
    381,
    undefined,
    500,
  ),
  source(
    O,
    'ouachita-east-recreation',
    'East Ouachita Recreation District No. 1',
    'https://www.eastouachitarec.com/committee-meetings/',
    [
      html(
        'Board meeting notices and agendas',
        'https://www.eastouachitarec.com/committee-meetings/',
        /\/download-attachments\/includes\/download\.php\?id=\d+ Notice.*(?:Meeting|Agenda)/i,
        'desc',
      ),
    ],
  ),
  source(
    O,
    'ouachita-tourism',
    'Discover Monroe-West Monroe board',
    'https://www.monroe-westmonroe.org/about/board-meetings/',
    [
      html(
        'Directors and budget hearings',
        touristNotices,
        /\/images\/[^ ]+\.pdf[^ ]* .*\b(?:Board of Directors|Budget Hearing)\b/i,
      ),
      html(
        'Board minutes',
        'https://www.monroe-westmonroe.org/about/board-meetings/',
        /\/images\/[^ ]*Minutes[^ ]*\.pdf\b/i,
      ),
    ],
    'parish',
    touristFiles,
  ),
  tourismCommittee(
    'development',
    'Tourism Development',
    /\/images\/[^ ]+\.pdf[^ ]* .*Tourism (?:Development(?: Grant)?|and Grant) Committee/i,
  ),
  tourismCommittee(
    'personnel',
    'Personnel',
    /\/images\/[^ ]+\.pdf[^ ]* .*Personnel Committee/i,
  ),
  tourismCommittee(
    'finance',
    'Finance',
    /\/images\/[^ ]+\.pdf[^ ]* .*Finance Committee/i,
  ),
  tourismCommittee(
    'marketing',
    'Budget and Marketing',
    /\/images\/[^ ]+\.pdf[^ ]* .*Budget(?:-| and | & )Marketing Committee/i,
  ),

  source(
    R,
    'rapides-port-personnel',
    'Central Louisiana Regional Port Personnel Committee',
    'https://clrport.com/',
    linkedFiles(
      /^https:\/\/clrport\.com\/personnel-committee-[\w-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf Personnel/i,
    ),
  ),
  source(
    R,
    'rapides-port-budget',
    'Central Louisiana Regional Port budget hearings',
    'https://clrport.com/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[\w-]+budget-public-hearing-[\w-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf Public Hearing/i,
    ),
  ),
  source(
    R,
    'rapides-buckeye-water',
    'Buckeye Water District No. 50',
    buckeye + 'board-meetings',
    [
      html(
        'Buckeye service rates',
        buckeye + 'board-meetings',
        /\/rates-and-policies /i,
      ),
      html(
        'Buckeye water quality report',
        buckeye + 'board-meetings',
        /\/documents\/736\/[^ ]+\.pdf .*Water Quality/i,
      ),
      html(
        'Service cutoff notices',
        buckeye + 'board-meetings',
        /\/alerts CUTOFFS/i,
      ),
    ],
    'utility',
  ),
  stateBoard(
    R,
    'rapides-human-services',
    'Central Louisiana Human Services District',
    256,
    'C6A87230-F57D-4E03-BA83-CD046AA988B5',
    345,
  ),
  source(
    R,
    'alexandria-procurement',
    'City of Alexandria purchasing',
    'https://www.cityofalexandriala.com/business/rfp/',
    linkedFiles(
      /^https:\/\/www\.cityofalexandriala\.com\/rfp--rfq--rfi--bid\/[a-z\d-]+\/ (?:RFP|RFQ|RFI|Bid|Annual)/i,
      /\/uploads\/[^ ]+\.pdf (?!City Map)(?:.*\b(?:RFP|RFQ|RFI|Bid|Addendum|Volume)(?:\b|_))/i,
      8,
    ),
  ),
  source(
    R,
    'rapides-england',
    'England Economic and Industrial Development District',
    airpark + 'agendas/',
    [
      html(
        'Commission agendas and notices',
        airpark + 'agendas/',
        /\/uploads\/[^ ]+\.pdf (?!.*Committee)(?:DRAFT )?Commission Agenda/i,
      ),
      html(
        'Commission minutes',
        airpark + 'minutes/',
        /\/uploads\/[^ ]+\.pdf (?!.*Committee)Commission Minutes/i,
      ),
    ],
  ),
  airparkCommittee('finance', 'Finance/Audit'),
  airparkCommittee('capital', 'Capital Projects'),
  airparkCommittee('legal', 'Admin/Legal'),
  airparkCommittee('economic', 'Economic Development'),
  airparkCommittee('executive', 'Executive'),
]
