import type { Listing } from '../../sources/registry'
import {
  civicClerkSource,
  doaBoardSource,
  htmlListing,
  htmlListings,
  makeSource,
} from './shared'
import type { Discover, HtmlTuple } from './shared'
import type { ExtraSource } from './types'
import {
  calcasieuSchool,
  civicSupplement,
  granicus,
  lafayetteEvents,
  permitRegister,
  schoolBudgets,
  sulphurCouncilMinutes,
} from './westAdapters'

type Parish = 'lafayette' | 'calcasieu' | 'vermilion'
type Category = ExtraSource['category']

const src = (
  parish: Parish,
  key: string,
  name: string,
  rootUrl: string,
  read: Listing[] | Discover,
  otherHosts: string[] = [],
  category: Category = 'parish',
) =>
  makeSource(`${parish}-parish`, `${parish}-${key}`, name, rootUrl, read, {
    category,
    otherHosts,
  })

const files = (
  parish: Parish,
  key: string,
  name: string,
  url: string,
  match: RegExp,
  category: Category = 'parish',
  order: 'asc' | 'desc' = 'asc',
) =>
  src(
    parish,
    key,
    name,
    url,
    [htmlListing(name, url, match, order)],
    [],
    category,
  )

const pages = (
  parish: Parish,
  key: string,
  name: string,
  rootUrl: string,
  rows: readonly HtmlTuple[],
  category: Category = 'parish',
) => src(parish, key, name, rootUrl, htmlListings(rows, rootUrl), [], category)

const stateBoard = (
  parish: Parish,
  key: string,
  name: string,
  id: number,
  folder: string,
  legacy: number,
  feeds?: ('Notices' | 'Minutes')[],
) =>
  doaBoardSource(
    `${parish}-parish`,
    `${parish}-${key}`,
    name,
    id,
    folder,
    legacy,
    {
      feeds,
      maxRows: 12,
      strictPath: true,
    },
  )

const calendar = (key: string, name: string, event: RegExp) =>
  src(
    'lafayette',
    key,
    name,
    'https://events.lafayettela.gov/default/Month',
    lafayetteEvents(event),
  )

const permits = (parish: Parish, key: string, applicant: string) =>
  src(
    parish,
    key + '-permits',
    'LDEQ public notices for ' + applicant,
    'https://www.deq.louisiana.gov/public-notices?q=' +
      encodeURIComponent(applicant),
    permitRegister(applicant),
  )

const vpsb = (
  key: string,
  name: string,
  label: string,
  meetingFilter: RegExp,
) =>
  src(
    'vermilion',
    key,
    name,
    'https://vpsb-net.community.diligentoneplatform.com/Portal/',
    [
      {
        kind: 'diligent_json',
        label,
        tenant: 'vpsb-net',
        meetingFilter,
        documentFilter: /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
        lookbackDays: 110,
      },
    ],
    [],
    'school_board',
  )

const finalsite = ['resources.finalsite.net']
const granicusRoot =
  'https://calcasieuparishla.granicus.com/ViewPublisher.php?view_id='
const granicusFiles = [
  'granicus_production_attachments.s3.amazonaws.com',
  'd3n9y02raazwpg.cloudfront.net',
]

export const sources: ExtraSource[] = [
  permits('vermilion', 'jury', 'Vermilion Parish Police Jury'),
  permits('vermilion', 'abbeville', 'City of Abbeville'),
  vpsb(
    'school-board',
    'Vermilion Parish School Board',
    'Regular and special meetings',
    /^Vermilion Parish School Board (?:Regular|Special)/i,
  ),
  vpsb(
    'school-committees',
    'Vermilion Parish School Board committees',
    'Committee meetings',
    /Committee/i,
  ),
  src(
    'calcasieu',
    'school-board',
    'Calcasieu Parish School Board',
    'https://www.cpsb.org/our-district/board',
    calcasieuSchool,
    finalsite,
    'school_board',
  ),
  files(
    'vermilion',
    'police-jury-minutes',
    'Vermilion Parish Police Jury minutes',
    'https://www.vppj.org/',
    /\/PDFforms\/minutes\/20\d\d\/\S+\.pdf /i,
    'parish',
    'desc',
  ),
  src(
    'calcasieu',
    'jury-packets',
    'Calcasieu Parish Police Jury upcoming agendas and packets',
    granicusRoot + '3',
    granicus('Calcasieu Parish Police Jury'),
    granicusFiles,
  ),
  src(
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
    'https://www.calcasieu.gov/services/finance/parish-budget/annual-budget-documents',
    /\/home\/showpublisheddocument\/\d+\/\d+ (?:Proposed )?Annual Budget/i,
    'budget',
  ),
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
  pages(
    'lafayette',
    'broussard',
    'Broussard City Council',
    'https://cityofbroussard.com/i-want-to/view/city-council-meeting-agendas-and-minutes',
    [
      [
        'Council packets',
        /\/documents\/(?:city-)?council\/\S+\.pdf .*Agenda/i,
        'asc',
      ],
      [
        'Council minutes',
        /\/documents\/(?:city-)?council\/\S+\.pdf .*Minutes/i,
        'asc',
      ],
    ],
  ),
  pages(
    'lafayette',
    'youngsville',
    'Youngsville City Council',
    'https://www.youngsville.us/livestream/',
    [
      ['Council packets', /\/wp-content\/uploads\/\S+\.pdf Agenda/i, 'asc'],
      ['Council minutes', /\/wp-content\/uploads\/\S+\.pdf Minutes/i, 'asc'],
    ],
  ),
  src(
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
  src(
    'calcasieu',
    'sulphur-minutes',
    'Sulphur City Council',
    'https://www.sulphurla.gov/AgendaCenter/City-Council-3',
    sulphurCouncilMinutes,
  ),
  civicClerkSource(
    'vermilion-parish',
    'vermilion-abbeville',
    'Abbeville City Council',
    'abbevillela',
    'Council agendas, packets and minutes',
    /^Regular City Council Meeting/i,
    /^(?:Agenda(?: Packet)?|Minutes)$/i,
    { rootTrail: '/' },
  ),
  pages(
    'calcasieu',
    'lake-charles-port',
    'Lake Charles Harbor and Terminal District',
    'https://portlc.com/our-port/meeting-annoucements-agendas-minutes/',
    [
      [
        'Notices and agendas',
        /\/wp-content\/uploads\/\S+\.pdf Notice and Agenda/i,
        'asc',
      ],
      [
        'Meeting minutes',
        /\/wp-content\/uploads\/\S*Minutes-\S+\.pdf /i,
        'asc',
      ],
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
  pages(
    'lafayette',
    'lus-rates',
    'Lafayette Utilities System rates',
    'https://lus.org/rates/electric-rates/',
    [
      [
        'Electric schedules',
        /\/wp-content\/uploads\/\S*Electric-Rates\S*\.pdf /i,
        'asc',
      ],
      [
        'Monthly fuel charge',
        /\/wp-content\/uploads\/\S*Monthly-Fuel-Charge\S*\.pdf /i,
        'asc',
      ],
      [
        'Water schedules',
        'https://lus.org/rates/water-rates/',
        /\/wp-content\/uploads\/\S*[_-]Water-Rates\S*\.pdf /i,
        'asc',
      ],
      [
        'Wastewater schedules',
        'https://lus.org/rates/wastewater-rates/',
        /\/wp-content\/uploads\/\S*Wastewater-Rates\S*\.pdf /i,
        'asc',
      ],
    ],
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
  pages(
    'lafayette',
    'water-north',
    'Lafayette Parish Waterworks District North',
    'https://www.lpwdn.com/board-meeting-minutes',
    [
      [
        'Agendas',
        'https://www.lpwdn.com/board-meeting-agendas',
        /\/documents\/587\/\S+\.pdf /i,
        'asc',
      ],
      ['Minutes', /\/documents\/587\/\S+\.pdf /i, 'asc'],
    ],
    'utility',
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
  files(
    'calcasieu',
    'water-1',
    'Waterworks District 1 of Ward 1',
    'https://waterdistrictone.com/archived-minutes',
    /\/documents\/1420\/\S*MINUTES\S*\.pdf /i,
    'utility',
  ),
  src(
    'calcasieu',
    'school-budget-books',
    'Calcasieu Parish School Board financial reports',
    'https://www.cpsb.org/our-district/financial-reports',
    schoolBudgets,
    finalsite,
    'budget',
  ),
]
