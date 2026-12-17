import type { BodyCheck } from './types'

type Parish = BodyCheck['parish']
type Kind = BodyCheck['kind']
const lafayette = 'lafayette-parish'
const calcasieu = 'calcasieu-parish'
const vermilion = 'vermilion-parish'
const checkedOn = '2026-12-17'
const cityBoards =
  'https://www.lafayettela.gov/your-government/boards-and-commissions/'
const juryBoards = 'https://www.vppj.org/2012GOVTboards.html'
const services = 'https://www.calcasieu.gov/services/special-service-districts/'
const audits = 'https://www.lla.la.gov/reports/audit-reports?tab=by-parish'
const local = 'https://www.louisiana.gov/local-louisiana/'

// Directory rows are leads for finding public business. A roster, contact or
// annual audit cannot show that the board met or approved a particular item.
function missing(
  parish: Parish,
  kind: Kind,
  officialUrl: string,
  names: string[],
  gap: string,
  fallback: string,
): BodyCheck[] {
  return names.map((body) => ({
    parish,
    kind,
    body,
    officialUrl,
    sourceSlugs: [],
    channels: [],
    checkedOn,
    gaps: [gap],
    fallback,
  }))
}
const askSecretary =
  'Use the appointing body’s directory to locate the board secretary. Check notice postings, records of action and attachments directly.'
const askDistrict =
  'Verify the district and ward with the parish. Ask its board office for the public posting location, two recent packets and signed minutes.'
const checkAuditor =
  'Confirm the legal name, activity and reporting period in the Auditor’s parish list. Request the authority’s own current records.'
const checkSchool =
  'Follow the governance menu to the board calendar and packets. Request the dated agenda, approved minutes and budget from the charter governing authority.'
const districtGap =
  'The directory lists the district. A current board agenda and action archive remain unverified.'
const auditGap =
  'A financial filing is a lead. A current public meeting archive and the exact service area remain unverified.'
const charterGap =
  'The governance pages have calendar and document tabs. No repeatable meeting file series confirmed.'
const housing = (parish: Parish, towns: string[]) =>
  missing(
    parish,
    'district',
    audits,
    towns.map((t) => 'Housing Authority of ' + t),
    auditGap,
    checkAuditor,
  )
const subdivisions = (entries: [number, number][], name: string) =>
  entries.map(([d, w]) => `${name} ${d} of Ward ${w}`)

export const gaps: BodyCheck[] = [
  {
    parish: vermilion,
    kind: 'municipality',
    body: 'City of Kaplan',
    checkedOn,
    officialUrl: 'https://www.kaplanla.com/meetings/recent',
    sampleUrls: [
      'https://www.kaplanla.com/media/2041',
      'https://www.kaplanla.com/media/2056',
    ],
    sourceSlugs: [],
    channels: ['agenda', 'minutes'],
    gaps: [
      'December 15 agenda and minutes are public in a browser. Direct checks of the index, pagination and meeting page returned a challenge.',
    ],
    fallback:
      'Check Recent Meetings and open the agenda and minutes by date. Verify replacements with the city clerk.',
  },
  ...([lafayette, calcasieu, vermilion] as const).flatMap((parish) => {
    const prefix =
      parish.slice(0, 1).toUpperCase() +
      parish.slice(1).split('-')[0] +
      ' Parish '
    return missing(
      parish,
      'other',
      local + parish,
      [
        'Sheriff',
        'Clerk of Court',
        'Assessor',
        'Justices of the Peace and Constables',
      ].map((name) => prefix + name),
      'Independent offices have separate records. The statewide parish directory links the offices, without a local action feed.',
      'Use the office and ward directories, then verify budget, contract or public notice records with that office.',
    )
  }),

  ...missing(
    lafayette,
    'other',
    cityBoards,
    [
      'Alarm Review Board',
      'City-Parish Recreation Advisory Commission',
      'Downtown Management Committee',
      'Emergency Medical Services Advisory Board',
      'Evangeline Thruway Redevelopment Team',
      'Heymann Performing Arts Center and Frem F. Boustany Convention Center Advisory Commission',
      'Industrial Development Board of Lafayette',
      'Keep Lafayette Beautiful Committee',
      'Lafayette Advisory Commission on Crime Prevention',
      'Lafayette Animal Care Center Advisory Board',
      'Lafayette Mayor-President’s Awareness Committee on Citizens with Disabilities',
      'Lafayette Science Museum Board',
      'Lafayette Trust Innovation Alliance',
      'Mayor-President’s Veterans Affairs Commission',
      'Mayor-President’s Youth Advisory Council',
    ],
    'LCG lists a seat or function. No recurring public meeting file series confirmed.',
    askSecretary,
  ),
  ...missing(
    lafayette,
    'district',
    'https://www.cajundome.com/about-us',
    ['Cajundome Commission'],
    'The November 30 agenda is a Word file. No supported series of minutes confirmed.',
    'Read the posted Word agenda. Request earlier notices and adopted minutes from the commission.',
  ),
  ...missing(
    lafayette,
    'district',
    'https://lptfa.org/',
    ['Lafayette Public Trust Finance Authority'],
    'The trust describes meetings every two months. No current trustee records feed confirmed.',
    askSecretary,
  ),
  ...missing(
    lafayette,
    'district',
    'https://lptfa.org/economic-development-districts/',
    [
      'Downtown Lafayette',
      'Holy Rosary',
      'Northway',
      'Trappey',
      'University Gateway',
    ].map((name) => name + ' Economic Development District'),
    'The shared 2026 meeting schedule has a prior-year December date and no reliable district-specific packet links.',
    'Confirm the date and district with the trust. Retrieve each district’s agenda and resolution separately.',
  ),
  ...missing(
    lafayette,
    'district',
    audits,
    [
      'Lafayette Metropolitan Expressway Commission',
      'Lafayette Parish Communications District',
      'Lafayette Parish Law Library Commission',
      'Carencro Recreation District',
      'Lafayette Parish Soil and Water Conservation District',
    ],
    auditGap,
    checkAuditor,
  ),
  ...housing(lafayette, ['Lafayette', 'Duson', 'Youngsville']),
  ...missing(
    lafayette,
    'school',
    'https://www.acadianacharter.org/apps/pages/index.jsp?pREC_ID=1134720&termREC_ID=&type=d&uREC_ID=593794',
    ['Lafayette Charter Foundation'],
    charterGap,
    checkSchool,
  ),

  ...missing(
    calcasieu,
    'utility',
    services + 'waterworks',
    [
      'Waterworks District 2 of Ward 4',
      'Waterworks District 5 of Wards 3 and 8',
      'Waterworks District 12 of Ward 3',
    ],
    'The parish identifies these as managed water systems. Jury items may act for the district. No separate board archive confirmed.',
    'Check the jury minutes for the exact ward and district and request operating records from parish public works.',
  ),
  ...missing(
    calcasieu,
    'utility',
    services + 'waterworks',
    [
      'Waterworks District 4 of Ward 4',
      'Waterworks District 7 of Wards 4 and 6',
      'Waterworks District 10 of Ward 7',
      'Waterworks District 11 of Wards 4 and 7',
    ],
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'utility',
    services + 'waterworks',
    ['Waterworks District 8 of Wards 3 and 8'],
    'The public works navigation includes District 8. The special districts page lists three managed systems and omits it from that group.',
    'Confirm current management with the parish before attributing any board decisions.',
  ),
  ...missing(
    calcasieu,
    'utility',
    services + 'sewerage',
    ['Sewerage District 8 of Ward 4', 'Sewerage District 11 of Wards 3 and 8'],
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'district',
    services + 'gravity-drainage',
    ['Consolidated Gravity Drainage District 1 of West Calcasieu'],
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'district',
    services + 'community-center-recreation',
    [
      ...subdivisions(
        [
          [4, 1],
          [7, 2],
          [1, 4],
          [5, 5],
          [1, 6],
          [3, 7],
        ],
        'Community Center and Playground District',
      ),
      'Recreation District 1 of Ward 8',
    ],
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'district',
    services + 'fire-protection',
    subdivisions(
      [
        [1, 1],
        [1, 2],
        [2, 3],
        [2, 4],
        [3, 4],
        [1, 5],
        [1, 6],
        [1, 7],
        [2, 8],
      ],
      'Fire Protection District',
    ),
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'district',
    audits,
    [
      'Calcasieu Parish Economic Development District of Ward 1',
      'Calcasieu Parish Industrial Development Board',
      'Calcasieu Parish Public Trust Authority',
      'Creole Nature Trail Scenic Byway District',
      'West Calcasieu-Cameron Hospital Service District',
      'West Trace Community Development District',
    ],
    auditGap,
    checkAuditor,
  ),
  ...housing(calcasieu, [
    'Lake Charles',
    'Sulphur',
    'Iowa',
    'Vinton',
    'DeQuincy',
  ]),
  ...missing(
    calcasieu,
    'school',
    'https://www.lakecharlescollegeprep.org/apps/pages/index.jsp?uREC_ID=445596&type=d&termREC_ID=&pREC_ID=859488',
    ['Lake Charles Charter Academy Foundation'],
    charterGap,
    checkSchool,
  ),

  ...missing(
    vermilion,
    'district',
    juryBoards,
    [
      'Consolidated Gravity Drainage District 1 of Ward 1',
      'Consolidated Gravity Drainage District 2-A',
      'Coulee Baton Drainage District',
      'Coulee Des Jons Drainage District',
      'Coulee Kinney Drainage District',
      'Gravity Drainage District 2',
      'Gueydan Sub Drainage District 5',
      'Isle Marrone Drainage District',
      'Prairie Gregg Drainage District',
      'Seventh Ward Gravity Drainage District 2',
      'Hospital Service District 1, Abrom Kaplan Memorial',
      'Hospital Service District 3, Gueydan Memorial',
      'Vermilion Fire Protection District 7',
      'Pecan Island Fire Protection District 16',
      'Ward 8 Cemetery Board',
      'Vermilion and Iberia Railroad Development District',
    ],
    districtGap,
    askDistrict,
  ),
  ...missing(
    calcasieu,
    'planning',
    'https://www.cityofwestlake.com/departments/variance-zoning/',
    ['Westlake Variance Board', 'Westlake Zoning Board'],
    'The city lists two different boards and a contact roster. No dated board files on the listing.',
    'Check city events and obtain the hearing file from the board listed for that case.',
  ),
  ...missing(
    vermilion,
    'district',
    juryBoards,
    ['Vermilion Economic Development Alliance'],
    'The parish links the alliance. Its own site timed out. The industrial board notice cannot establish alliance action.',
    askSecretary,
  ),
  ...missing(
    vermilion,
    'district',
    audits,
    [
      'Vermilion Parish Economic Development District',
      'Vermilion Parish Soil and Water Conservation District',
    ],
    auditGap,
    checkAuditor,
  ),
  ...housing(vermilion, [
    'Abbeville',
    'Delcambre',
    'Erath',
    'Gueydan',
    'Kaplan',
  ]),
  ...missing(
    vermilion,
    'school',
    'https://www.vermilioncharter.org/apps/pages/index.jsp?pREC_ID=1079836&termREC_ID=&type=d&uREC_ID=614211',
    ['Vermilion Charter Foundation'],
    charterGap,
    checkSchool,
  ),
]
