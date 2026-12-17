import type { BodyCheck } from './types'

const city = 'https://nola.gov/next/government/boards/browse/'
const older = 'https://nola.gov/next/government/boards-commissions/browse-all/'
const fees =
  'https://nola.gov/next/treasury/topics/millages-how-taxes-are-calculated/'
const checkedOn = '2026-12-17'
const NO = 'orleans-parish'
const SB = 'st-bernard-parish'
const PP = 'plaquemines-parish'

// The appointments directory and the Treasury tax roll are different
// lists. A levy or fee is one financial record, never a board meeting.
function cityEntry(
  name: string,
  kind: BodyCheck['kind'],
  path?: string,
  fee = false,
): BodyCheck {
  const slug =
    path ??
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-$/, '')
  return {
    body: name,
    parish: NO,
    kind,
    checkedOn,
    officialUrl: city + slug + '/',
    sourceSlugs: fee ? ['orleans-millages'] : [],
    channels: fee ? ['attachment'] : [],
    ...(fee && { sampleUrls: [fees] }),
    gaps: [
      fee
        ? 'The 2026 city levy or fee table includes this authority. No independent current budget or meeting archive verified.'
        : 'The city lists this body. Confirm current activity and authority before treating it as an independent decision maker.',
    ],
    fallback:
      'Use the city appointments page to identify the current custodian. Request meeting notices, the last two signed minutes and the current budget.',
  }
}

export const directory: BodyCheck[] = [
  ...[
    'Audubon Area Security District',
    'Broadmoor Neighborhood Improvement District',
    'Garden District Security District',
    'Huntington Park Subdivision Improvement District',
    'Kenilworth Improvement District',
    'Kingswood Subdivision Improvement District',
    'Lake Barrington Subdivision Improvement District',
    'Lake Carmel Subdivision Improvement District',
    'Lake Forest Estates Improvement District',
    'Lake Oaks Subdivision Improvement District',
    'Lake Terrace Crime Prevention District',
    'Lake Vista Crime Prevention District',
    'Lake Willow Subdivision Improvement District',
    'Lakeshore Crime Prevention District',
    'Lakeview Crime Prevention District',
    'Lakewood Crime Prevention and Improvement District',
    'North Kenilworth Improvement and Security District',
    'Spring Lake Subdivision Improvement District',
    'Tamaron Subdivision Improvement District',
    'Touro-Bouligny Security District',
    'Twinbrook Security District',
    'Upper Audubon Security District',
    'Upper Hurstville Security District',
    'Orleans Parish Law Enforcement District',
  ].map((name) => cityEntry(name, 'district', undefined, true)),
  cityEntry(
    'Hurstville Security and Neighborhood Improvement District',
    'district',
    'hurstville-security-and-neighborhood-improvement-d',
    true,
  ),
  cityEntry(
    'Lakewood East Security and Neighborhood Improvement District',
    'district',
    'lakewood-east-security-and-neighborhood-improvemen',
    true,
  ),
  cityEntry(
    'McKendall Estates Neighborhood Improvement District',
    'district',
    'mckendall-estates-neighborhood-improvement-distric',
    true,
  ),
  cityEntry(
    'Seabrook Neighborhood Improvement and Security District',
    'district',
    'seabrook-neighborhood-improvement-and-security-dis',
    true,
  ),
  ...[
    'Gentilly Development District',
    'Gentilly Terrace and Gardens Improvement District',
    'Milneburg Neighborhood and Improvement District',
    'Oak Island Neighborhood Improvement District',
    'Orleans Parish Communication District',
  ].map((name) => cityEntry(name, 'district')),
  cityEntry(
    'Orleans Parish Hospital Service District-District A',
    'district',
    'orleans-parish-hospital-service-district-district',
  ),
  cityEntry(
    'Pressburg East Neighborhood Improvement and Security District',
    'district',
    'pressburg-east-neighborhood-improvement-and-securi',
  ),
  ...[
    'Alcoholic Beverage Control Board',
    'Arts Council of New Orleans',
    'Board of City Trusts',
    'Board of Trustees of the Police Pension Fund',
    'Children and Youth Planning Board',
    'Delgado Albania Plantation Commission',
    'Economic Development Advisory Committee',
    'Edward Wisner Donation Advisory Committee',
    'Ethics Review Board',
    'Fairgrounds Citizen Advisory Committee',
    'Health Education Authority of Louisiana',
    'Industrial Development Board',
    "Mayor's Military Advisory Committee",
    'New Orleans Access Television Board',
    'New Orleans Building Corporation',
    'New Orleans Center for Creative Arts',
    'New Orleans Museum of Art',
    'New Orleans Recreation Development Foundation',
    'New Orleans Regional AIDS Planning Council',
    'NOLA Business Alliance',
    'Parking Facilities Corporation',
  ].map((name) => cityEntry(name, 'other')),
  cityEntry(
    "Firefighter's Pension and Relief Fund",
    'other',
    'board-of-trustees-of-the-firemen-s-pension-and-rel',
  ),
  cityEntry(
    "Mayor's Advisory Council for Citizens with Disabilities",
    'other',
    'mayor-s-advisory-council-for-citizens-with-disabil',
  ),
  cityEntry(
    'New Orleans Mosquito, Termite & Rodent Control Board',
    'other',
    'new-orleans-mosquito,-termite-rodent-control-board',
  ),
  cityEntry(
    'New Orleans Tourism and Cultural Foundation',
    'other',
    'new-orleans-tourism-cultural-fund',
  ),
  cityEntry(
    'New Orleans Workforce Development Board',
    'other',
    'new-orleans-workforce-investment-board',
  ),
  cityEntry(
    'Quality Assurance Review Advisory Committee for the Office of Inspector General',
    'other',
    'quality-assurance-review-advisory-committee-for-th',
  ),
  cityEntry(
    'Sanford "Sandy" Krasnoff New Orleans Criminal Justice Council',
    'other',
    'criminal-justice-coordination-council',
  ),
  ...[
    'University Neighborhood Security & Improvement District',
    'Delachaise Neighborhood Security & Improvement District',
    'Eastover Neighborhood Improvement & Security District',
    "Tall Timbers Owners' Association",
  ].map((body): BodyCheck => ({
    body,
    kind: 'district',
    parish: NO,
    checkedOn,
    officialUrl: fees,
    sampleUrls: [fees],
    channels: ['attachment'],
    sourceSlugs: ['orleans-millages'],
    gaps: [
      'Fee entry only. Verify who can set and spend it. The fee label alone does not identify the governing body.',
    ],
    fallback:
      'Ask Treasury for the authorizing resolution, levy year, boundaries and recipient before matching a similarly named board.',
  })),
]

// A statute, office title or old audit is a lead. Check active status,
// actual boundaries, collections and governing records independently.
function missing(
  parish: BodyCheck['parish'],
  body: string,
  kind: BodyCheck['kind'],
  officialUrl: string,
  reason: string,
): BodyCheck {
  return {
    parish,
    body,
    kind,
    officialUrl,
    checkedOn,
    sourceSlugs: [],
    channels: [],
    gaps: [reason],
    fallback:
      'Confirm current operations, posting site and reporting period with the named office or its appointing authority. Check the Louisiana Legislative Auditor separately.',
  }
}
const districtLeads: Array<[string, number]> = [
  ['Bouligny Improvement District', 1296319],
  ['Castle Manor Improvement District', 1389662],
  ['Delachaise Security and Improvement District', 1107439],
  ['Fairway Estates Subdivision Improvement District', 963954],
  ['Faubourg Marigny Security and Improvement District', 963955],
  ['Fourteenth and Sixteenth Wards Neighborhood Development District', 91719],
  ['Gentilly Taxing District', 631532],
  ['Lafitte Greenway Development District', 1389658],
  ['Lake Forest Plaza District', 208888],
  ['Lakeview Street Maintenance District', 727560],
  ['Louisiana Sports and Entertainment District', 763286],
  ['Lower Ninth Ward Economic Development District', 90012],
  ['Maple Area Residents Security Tax District', 631547],
  ['New Orleans Central City Economic Development District', 90004],
  ['New Orleans City Park Taxing District', 452746],
  ['Seventh Ward Neighborhood Development District', 91717],
  ['Tall Timbers Crime Prevention and Improvement District', 1389663],
  ['Twelfth and Thirteenth Wards Neighborhood Development District', 91718],
]
const statute = 'https://www.legis.la.gov/legis/Law.aspx?d='
const officers =
  'https://voterportal.sos.la.gov/ElectedOfficials/Parish/Offices?parishId='
const districtLimit =
  'No verified local meeting or spending series. Confirm whether the district is active before matching it to an assessment or similarly named entity.'
const officeLimit =
  'The state lists this office. Confirm the budget holder and the office’s own receipts, costs and transfers.'
directory.push(
  ...districtLeads.map(([name, id]) =>
    missing(NO, name, 'district', statute + id, districtLimit),
  ),
  missing(
    NO,
    'Magnolia Economic Development District',
    'district',
    'https://www2.census.gov/programs-surveys/gus/datasets/2025/gov_units_2025.zip',
    districtLimit,
  ),
  missing(
    NO,
    'Law Enforcement Management District of Orleans Parish',
    'district',
    older + 'law-enforcement-management-district-of-orleans-parish/',
    'The city entry displays a server error. Check the legal name against the separate law enforcement district before assigning any receipts.',
  ),
  missing(
    NO,
    'Orleans Parish Law Enforcement Streamline and Accountability Commission',
    'other',
    older +
      'orleans-parish-law-enforcement-streamline-and-accountability-commission/',
    'Historical only. The city gives a March 14, 2016 termination date. Check the creating resolution and any extension before treating this commission as active.',
  ),
  missing(
    NO,
    'Neighborhood Housing Advisory Committee',
    'other',
    older + 'neighborhood-housing-advisory-committee/',
    'The city lists expired terms. Check current appointments and budget recommendations with the Office of Community Development.',
  ),
  missing(
    NO,
    'New Orleans Fire Department',
    'other',
    'https://nola.gov/nofd/',
    'City budget authority. Check department purchases and fire pension obligations independently.',
  ),
  missing(
    PP,
    'Economic Development Board',
    'other',
    'https://app.lla.state.la.us/publicreports.nsf/0/cc31db2d617d0da886258e3c0065606a/$file/0000b195.pdf#page=23',
    'Check status separately from the Development Board that hears zoning cases.',
  ),
  missing(
    PP,
    'Plaquemines Parish Soil and Water Conservation District',
    'district',
    'https://lla.la.gov/go.nsf/get?OpenAgent&arlkey=72262713APPP-DZPMMP',
    districtLimit,
  ),
  missing(
    PP,
    'Plaquemines Parish Courthouse District',
    'district',
    'https://www.plaqueminesparish.gov/AgendaCenter',
    districtLimit,
  ),
  missing(
    SB,
    'Consolidated Fire Protection District No. 1-2',
    'district',
    'https://app.lla.state.la.us/publicreports.nsf/0/df1c6631a208a06386258e6c00544e36/$file/0000bc45.pdf#page=43',
    'Reconcile the combined financial presentation with the two separately named millages.',
  ),
  missing(
    SB,
    'St. Bernard Home Mortgage Authority',
    'other',
    'https://lla.la.gov/go.nsf/get?OpenAgent&arlkey=72254303APPP-DS3RSC',
    districtLimit,
  ),
  missing(
    SB,
    'St. Bernard Parish Economic Development Commission',
    'other',
    statute + '921374',
    districtLimit,
  ),
  missing(
    SB,
    'Thirty-Fourth Judicial District Court',
    'other',
    statute + '77849',
    officeLimit,
  ),
  ...[
    'Civil District Court',
    'Criminal District Court',
    'Orleans Parish Clerk of Court - Civil District Court',
    ...['1st', '2nd'].flatMap((ordinal) =>
      ['', 'Clerk - ', 'Constable - '].map(
        (title) => title + ordinal + ' City Court, City of New Orleans',
      ),
    ),
  ].map((name) => missing(NO, name, 'other', officers + '37', officeLimit)),
  ...([NO, SB, PP] as const).map((parish) =>
    missing(
      parish,
      'Parish board of election supervisors',
      'other',
      statute + '81559',
      'Confirm the local certification meeting and budget. City election deadlines alone do not establish a board meeting.',
    ),
  ),
)
for (const parish of [PP, SB] as const) {
  const name = parish === PP ? 'Plaquemines Parish ' : 'St. Bernard Parish '
  const index = officers + (parish === PP ? '39' : '45')
  const wards = parish === PP ? '1 2 3 4 5 6 7 8 9 10' : 'A B C D E F G H I J K'
  directory.push(
    missing(
      parish,
      'Assessment district',
      'district',
      statute + '101403',
      districtLimit,
    ),
    missing(
      parish,
      'Law enforcement district',
      'district',
      statute + '763552',
      districtLimit,
    ),
    missing(
      parish,
      'Registrar of voters',
      'other',
      statute + '81559',
      officeLimit,
    ),
    missing(parish, name + 'Coroner', 'other', index, officeLimit),
  )
  for (const ward of wards.split(' ')) {
    for (const office of ['Constable', 'Justice of the Peace']) {
      directory.push(
        missing(
          parish,
          name + office + ' Ward ' + ward,
          'other',
          index,
          officeLimit,
        ),
      )
    }
  }
}
