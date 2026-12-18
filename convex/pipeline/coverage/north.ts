import type { FoundDocument } from '../../sources/adapters'
import type { Listing } from '../../sources/registry'
import {
  linkedFiles,
  monroeMinutes,
  pinevilleCouncil,
  publishedFiles,
  rapidesCommittees,
  westMonroePlanning,
} from './northDiscovery'
import {
  civicClerkSource,
  DOA_NOTICES_URL,
  doaBoardSource,
  doaPublicNotices,
  htmlListing,
  htmlListings,
  makeSource,
} from './shared'
import type { Discover, HtmlTuple } from './shared'
import type { ExtraSource } from './types'

const B = 'bossier-parish'
const O = 'ouachita-parish'
const R = 'rapides-parish'
type Parish = typeof B | typeof O | typeof R

const src = (
  parish: Parish,
  slug: string,
  name: string,
  rootUrl: string,
  feed: Listing[] | Discover,
  category: ExtraSource['category'] = 'parish',
  otherHosts: string[] = [],
  cadenceHours = 12,
  maxDocsPerRun?: number,
) =>
  makeSource(parish, slug, name, rootUrl, feed, {
    category,
    otherHosts,
    cadenceHours,
    maxDocsPerRun,
  })

const pages = (
  parish: Parish,
  slug: string,
  name: string,
  rootUrl: string,
  rows: readonly HtmlTuple[],
  category: ExtraSource['category'] = 'parish',
  otherHosts: string[] = [],
  cadenceHours = 12,
) =>
  src(
    parish,
    slug,
    name,
    rootUrl,
    htmlListings(rows, rootUrl),
    category,
    otherHosts,
    cadenceHours,
  )

const city = 'https://www.bossiercity.org'
const alex = 'https://www.cityofalexandriala.com/government/city-council/'
const ouachitaSchool = 'https://www.opsb.net/about-us/school-board/'
const cdn = 'https://resources.finalsite.net/images/'
const bossierAssets =
  'https://files-backend.assets.thrillshare.com/documents/asset/uploaded_file/4565/District/'

const CIVIC_AGENDA =
  /\/AgendaCenter\/ViewFile\/Agenda\/_\d{8}-\d+ (?![\s\S]*\b(?:audio|video)\b)/i
const CIVIC_MINUTES = /\/AgendaCenter\/ViewFile\/Minutes\/_\d{8}-\d+ /i

const schoolMeeting = (
  day: string,
  file: string,
  kind: 'agenda' | 'minutes',
  body = 'Ouachita Parish School Board',
): FoundDocument => ({
  url: cdn + file,
  title: `${body} ${kind} · ${day}`,
  meetingDay: day,
  recordKind: kind,
})

const opsb = (slug: string, name: string, suffix: string, discover: Discover) =>
  src(O, slug, name, ouachitaSchool + suffix, discover, 'school_board', [
    'resources.finalsite.net',
  ])

const civic = (
  slug: string,
  name: string,
  category: string,
  agendasOnly = false,
) => {
  const url = `${city}/AgendaCenter/${category}`
  const label = category.replace(/-\d+$/, '').replaceAll('-', ' ')
  const links = [htmlListing(label + ' agendas', url, CIVIC_AGENDA, 'asc')]
  if (!agendasOnly)
    links.push(htmlListing(label + ' minutes', url, CIVIC_MINUTES, 'asc'))
  return src(B, slug, name, url, links)
}

const rapidesRecovery: readonly [string, string][] = [
  [
    'v1786743447/rpsbus/sj4ex3jpjhgfzqjoqp4o/Proposed2026-2027Budget-AllFunds.pdf',
    'Rapides schools proposed 2026-27 budget',
  ],
  [
    'v1771621123/rpsbus/vme6kvqazk2cniewuddq/2025-2026BUDGET-ADOPTED1.pdf',
    'Rapides schools adopted 2025-26 budget',
  ],
  [
    'v1772461705/rpsbus/an1ghss1pf4so1esa1mt/2025-2026FORMA.pdf',
    'Rapides schools 2025-26 budget Form A',
  ],
  [
    'v1772461822/rpsbus/ipt0loiofwo0ndbngl3f/Budget_VS_Actual_Report12312025.pdf',
    'Rapides schools budget and actual expenditures through December 31, 2025',
  ],
  [
    'v1772461909/rpsbus/ao4dwrwsk4ojgopow2wb/2025ACFRREPORT-RPSB.pdf',
    'Rapides schools 2025 annual comprehensive financial report',
  ],
  [
    'v1772461862/rpsbus/akhdhgmk0gwi7rwjkiy2/2025SINGLEAUDITREPORT-RPSB.pdf',
    'Rapides schools 2025 single audit',
  ],
  [
    'v1771621066/rpsbus/a02j2vjftkvchzjtydda/2024-2025FormA2.pdf',
    'Rapides schools 2024-25 budget Form A',
  ],
  [
    'v1771621294/rpsbus/hzag3l5xrhapwnragqcw/Budget_VS_Actual_Report063020251.pdf',
    'Rapides schools budget and actual expenditures through June 30, 2025',
  ],
  [
    'v1737733262/rpsbus/zrzvmbpoez7jmmnxqse9/_operating-budget-2024-25---final-adoption-compressed.pdf',
    'Rapides schools adopted 2024-25 operating budget',
  ],
  [
    'v1771621184/rpsbus/xbec2pihvjhnwylfzvcy/CURRENTCOPY-SINGLEAUDIT-RPSB6-30-20241.pdf',
    'Rapides schools 2024 single audit',
  ],
]

const bossierRecovery: readonly [string, string][] = [
  [
    'c4486040-e329-48b9-aeb8-235bdb0cbb88/DRAFT-Consolidated-Budget-6-12-26.pdf?disposition=inline',
    'Bossier schools draft consolidated 2026-27 budget',
  ],
  [
    '44ab9c6e-7dc3-459c-b349-86508301a932/008-Bossier-Budget-Form-A.pdf?disposition=inline',
    'Bossier schools general fund budget Form A',
  ],
  [
    'eb68a62b-6c3a-4476-afbe-09e259b76137/BPSB-ACFR-6-30-2025-%281%29.pdf?disposition=inline',
    'Bossier schools 2024-25 financial report',
  ],
]

export const sources: ExtraSource[] = [
  // Schools
  opsb(
    'ouachita-school-board',
    'Ouachita Parish School Board agendas',
    '',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ CURRENT MEETING AGENDA$/i,
      [
        schoolMeeting(
          '2026-12-08',
          'v1796400376/opsbnet/dlfrpiuaexalxilzik8l/Agenda12082026.pdf',
          'agenda',
        ),
        schoolMeeting(
          '2026-11-10',
          'v1793976542/opsbnet/pzy4lcc4qqwxjdcxk6p6/Agenda11102026.pdf',
          'agenda',
        ),
      ],
      'agenda',
    ),
  ),
  opsb(
    'ouachita-school-minutes',
    'Ouachita Parish School Board minutes',
    'board-meeting-minutes/',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ [a-z]+ \d+, 20\d\d/i,
      [
        schoolMeeting(
          '2026-11-10',
          'v1796848631/opsbnet/v6rtooexxgjlwksdyr5k/Minutes11102026.pdf',
          'minutes',
        ),
        schoolMeeting(
          '2026-10-20',
          'v1794345523/opsbnet/jz27urkjpbja5mk2rbgj/Minutes10202026.pdf',
          'minutes',
        ),
      ],
      'minutes',
    ),
  ),
  opsb(
    'ouachita-school-finance',
    'Ouachita Parish School Board Finance Committee',
    'finance-committee',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ CURRENT FINANCE COMMITTEE MEETING AGENDA$/i,
      [
        schoolMeeting(
          '2026-08-13',
          'v1786541676/opsbnet/gweaiaajt200mppcww6l/FCagenda81326.pdf',
          'agenda',
          'Finance Committee',
        ),
      ],
      'agenda',
    ),
  ),
  src(
    O,
    'monroe-city-school-board',
    'Monroe City School Board',
    'https://www.mcschools.net/board-minutes',
    monroeMinutes,
    'school_board',
  ),
  pages(
    O,
    'monroe-city-school-finances',
    'Monroe City School Board financial reports',
    'https://www.mcschools.net/financial-information',
    [
      [
        'Monroe City schools budgets and Form A',
        /\/_files\/ugd\/c49263_[a-f\d]+\.pdf MCSB? Budget/i,
      ],
      [
        'Monroe City schools audit reports',
        /\/_files\/ugd\/c49263_[a-f\d]+\.pdf MCS Financial Audit Report/i,
      ],
    ],
    'school_board',
    [],
    24,
  ),
  src(
    R,
    'rapides-school-board',
    'Rapides Parish School Board financial reports',
    'https://www.rpsb.us/departments/finance',
    publishedFiles(
      /^(?:https:\/\/resources\.finalsite\.net\/images\/v\d+\/rpsbus\/[\w-]+\/[^ ]*(?:budget|forma|acfr|singleaudit)[^ ]*\.pdf |https:\/\/www\.rpsb\.us\/fs\/resource-manager\/view\/[a-f\d-]+ [^\n]*budget)/i,
      rapidesRecovery.map(([path, title]) => ({ url: cdn + path, title })),
    ),
    'school_board',
    ['resources.finalsite.net'],
    24,
    10,
  ),
  src(
    B,
    'bossier-school-finances',
    'Bossier Parish School Board financial reports',
    'https://www.bossierschools.org/documents/our-district/about-bossier-schools/financial-reports/16949666',
    publishedFiles(
      /^https:\/\/files-backend\.assets\.thrillshare\.com\/documents\/asset\/uploaded_file\/4565\/District\/[^ ]+\.pdf(?:\?disposition=inline)? /i,
      bossierRecovery.map(([path, title]) => ({
        url: bossierAssets + path,
        title,
      })),
    ),
    'school_board',
    ['files-backend.assets.thrillshare.com'],
    24,
    6,
  ),

  // Bossier, Ouachita & Rapides local bodies
  civic(
    'bossier-city-agendas',
    'Bossier City Council agendas',
    'City-Council-7',
    true,
  ),
  civic(
    'bossier-city-planning',
    'Bossier City-Parish Metropolitan Planning Commission',
    'Metropolitan-Planning-Commission-6',
  ),
  pages(
    B,
    'bossier-city-finance',
    'Bossier City budgets and finance',
    city + '/164/Finance',
    [
      [
        'Proposed and adopted budgets',
        /\/DocumentCenter\/View\/[^ ]+ .*Budget/i,
        'asc',
      ],
      [
        'Capital projects plans',
        /\/DocumentCenter\/View\/[^ ]+ .*Capital Projects Plan/i,
        'asc',
      ],
      [
        'Annual financial reports',
        /\/DocumentCenter\/View\/[^ ]+ .*Financial Report/i,
        'asc',
      ],
    ],
    'budget',
  ),
  pages(
    B,
    'bossier-city-utilities',
    'Bossier City water and sewer',
    city + '/540/Water-Rates',
    [
      ['Water rates', city + '/sitemap', /\/540\/Water-Rates /i, 'asc'],
      [
        'Discharge and construction ordinances',
        city + '/562/Ordinances',
        /\/DocumentCenter\/View\/[^ ]+ ORDINANCE/i,
        'asc',
      ],
    ],
    'utility',
  ),
  src(
    B,
    'bossier-port',
    'Caddo-Bossier Parishes Port Commission',
    'https://portcb.com/meetings/',
    linkedFiles(
      /^https:\/\/portcb\.com\/meetings_notices\/[a-z\d-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf Notice and Agenda/i,
    ),
  ),
  pages(
    O,
    'ouachita-jury-additional',
    'Ouachita Parish Police Jury additional minutes',
    'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php',
    [
      [
        'Special and called meetings',
        /\/\d{1,2}\.\d{1,2}\.20\d\d%20special[^ ]*\.pdf[^ ]* Minutes/i,
        'asc',
      ],
      [
        'Long-form dated minutes',
        /\/[a-z]+%20\d{1,2},?%2020\d\d[^ ]*\.pdf[^ ]* Minutes/i,
        'asc',
      ],
    ],
    'parish',
    ['cms4files.revize.com'],
  ),
  civicClerkSource(
    O,
    'ouachita-west-monroe-civicclerk',
    'West Monroe Board of Aldermen on CivicClerk',
    'westmonroela',
    'Board of Aldermen agendas and minutes',
    /Board of Aldermen/i,
    /^(?:Agenda|Minutes)$/i,
    { rootTrail: '/', cadenceHours: 12 },
  ),
  src(
    O,
    'ouachita-west-monroe-planning',
    'West Monroe Planning Commission',
    'https://www.cityofwestmonroe.com/AgendaCenter/Planning-Commission-6',
    westMonroePlanning,
  ),
  pages(
    O,
    'ouachita-water',
    'Greater Ouachita Water Company',
    'https://greaterouachita.org/',
    [
      ['Annual drinking water reports', /\/uploads\/[^ ]+-CCR\.pdf /i, 'asc'],
      ['Water grades', /\/uploads\/[^ ]+Water-Grade[^ ]*\.pdf /i, 'asc'],
      [
        'Chlorine flushing notices',
        /\/uploads\/[^ ]+chlorine-flush[^ ]*\.pdf /i,
        'asc',
      ],
    ],
    'utility',
  ),
  src(
    R,
    'rapides-jury-committees',
    'Rapides Parish Police Jury committee agendas',
    'https://rppj.com/',
    rapidesCommittees,
  ),
  pages(
    R,
    'alexandria-city',
    'Alexandria City Council minutes and packets',
    alex + 'council-agenda/',
    [
      [
        'City Council information packets',
        /\/uploads\/[^ ]+\.pdf .*Info Packet/i,
        'asc',
      ],
      [
        'City Council minutes',
        alex + 'council-minutes/',
        /\/uploads\/(?:[^ ]+Council-Meeting-Minutes\.pdf |[^ ]+\.pdf City Council .*Minutes)/i,
        'asc',
      ],
    ],
  ),
  pages(
    R,
    'alexandria-utilities',
    'City of Alexandria Utility Department',
    'https://www.cityofalexandriala.com/resident/utility-department/',
    [
      [
        'Rates and service fees',
        /\/uploads\/[^ ]+\.pdf .*Utility (?:Rates|Service Fees)/i,
        'asc',
      ],
    ],
    'utility',
  ),
  src(
    R,
    'rapides-pineville',
    'Pineville City Council',
    'https://www.pineville.net/topic/index.php?topicid=153&structureid=2',
    pinevilleCouncil,
    'parish',
    ['library.municode.com', 'mcclibraryfunctions.azurewebsites.us'],
  ),
  src(
    R,
    'rapides-port',
    'Central Louisiana Regional Port Board of Commissioners',
    'https://clrport.com/about/meetings/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[a-z]+-20\d\d-meeting\/ /i,
      /\/uploads\/[^ ]+\.pdf .*(?:Agenda|Notice)/i,
    ),
  ),
  src(
    R,
    'rapides-port-minutes',
    'Central Louisiana Regional Port minutes',
    'https://clrport.com/about/minutes-2/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[a-z]+-20\d\d-minutes\/ /i,
      /\/uploads\/[^ ]+\.pdf .*Minutes/i,
    ),
  ),
  doaBoardSource(
    B,
    'bossier-port-minutes',
    'Caddo-Bossier Parishes Port Commission minutes',
    58,
    '8D439425-D355-4222-98BA-8F1A325FC666',
    103,
    { feeds: ['Minutes'], cadenceHours: 12 },
  ),
  pages(
    B,
    'bossier-jury-updates',
    'Bossier Parish Police Jury announcements',
    'https://www.bossierparishla.gov/police-jury/news-events/news',
    [
      [
        'Meeting schedules',
        /\/news\/20\d\d\/\d\d\/\d\d\/[^ ]+ .*Meeting Schedule/i,
      ],
      [
        'Jury announcements of actions',
        /\/news\/20\d\d\/\d\d\/\d\d\/[^ ]+ .*Police Jury (?:Adopts|Approves)/i,
      ],
    ],
  ),
  src(
    O,
    'ouachita-monroe',
    'Monroe City Council',
    DOA_NOTICES_URL,
    doaPublicNotices(/^City of Monroe$/i, /^notice-with-(?:amended-)?agenda/i),
  ),
  pages(
    O,
    'ouachita-jury-finances',
    'Ouachita Parish Police Jury finance and property records',
    'https://www.oppj.org/departments/administration/accounting/audit_budget_other_docs.php',
    [
      ['Budget messages', /\.pdf[^ ]* 20\d\d Budget Message/i, 'desc'],
      ['Financial audits', /\.pdf[^ ]* 20\d\d Financial Audit/i, 'desc'],
      ['Adjudicated property', /\.pdf Adjudicated Properties/i, 'asc'],
      [
        'Parish permit fee schedule',
        /Permit%20Fee%20Schedule\.pdf Fees/i,
        'asc',
      ],
    ],
    'budget',
    ['cms4files.revize.com', 'app2.lla.state.la.us', 'app.lla.la.gov'],
  ),
  doaBoardSource(
    O,
    'ouachita-port',
    'Greater Ouachita Port Commission',
    67,
    '654CFA31-63F4-4BA9-B43A-14023D952CF8',
    112,
    { cadenceHours: 12 },
  ),
  src(
    R,
    'rapides-port-budget',
    'Central Louisiana Regional Port budget hearings',
    'https://clrport.com/',
    linkedFiles(
      /^https:\/\/clrport\.com\/[\w-]+budget-public-hearing-[\w-]+\/ /i,
      /\/uploads\/[^ ]+\.pdf Public Hearing/i,
    ),
  ),
]
