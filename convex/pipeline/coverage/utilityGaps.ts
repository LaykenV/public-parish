import { boardRecords, publishedNotices } from './northDiscovery'
import { rateSchedule } from './westAdapters'
import {
  checkWordFiles,
  livingstonDrainage,
  pontchartrainMinutes,
  portCommittees,
  powerMeetings,
  waterAgendas,
  waterNotices,
} from './utilityGapsDiscovery'
import type { ExtraSource } from './types'

const lepa = 'https://lepa.com/lepa-meetings/'
const board = 'https://doaboardsandcomms.la.gov/Entity?id='
const notices =
  'https://www.doa.la.gov/doa/comm/acts-617-and-374-notifications/publication-notices-617-and-374/'
const ebr = 'east-baton-rouge-parish'
const tangipahoa = 'tangipahoa-parish'
const vermilion = 'vermilion-parish'
const legacy = 'wwwcfprd.doa.louisiana.gov'
const portHost = 'static1.squarespace.com'

function source(
  jurisdictionSlug: ExtraSource['jurisdictionSlug'],
  slug: string,
  name: string,
  rootUrl: string,
  read: NonNullable<ExtraSource['discover']> | RegExp,
  hosts: string[] = [],
  category: ExtraSource['category'] = 'utility',
): ExtraSource {
  return {
    jurisdictionSlug,
    slug,
    name,
    rootUrl,
    category,
    allowedHosts: [new URL(rootUrl).hostname, ...hosts],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    ...(typeof read === 'function'
      ? { discover: read, listings: [] }
      : {
          listings: [
            { kind: 'html' as const, url: rootUrl, label: name, match: read },
          ],
        }),
  }
}

export const sources: ExtraSource[] = [
  source(
    'lafayette-parish',
    'lafayette-lepa',
    'Louisiana Energy and Power Authority board',
    lepa,
    powerMeetings('Board Meetings'),
  ),
  source(
    'lafayette-parish',
    'lafayette-lepa-operating',
    'LEPA Operating Committee',
    lepa,
    powerMeetings('Operating Committee'),
  ),
  source(
    'lafayette-parish',
    'lafayette-lepa-participants',
    'LEPA Unit No. 1 Participants Committee',
    lepa,
    powerMeetings('LEPA 1 Participants Committee'),
  ),
  source(
    'livingston-parish',
    'livingston-drainage-2',
    'Livingston Parish Gravity Drainage District 2',
    'https://lpgdd2.net/district-2-meetings',
    livingstonDrainage,
    ['lpgdd2.primtek.net'],
  ),
  source(
    'livingston-parish',
    'livingston-ward-two-water-rates',
    'Ward Two Water District rates and fees',
    'https://ward2water.com/index.php/rates-and-fees/',
    rateSchedule(/water rates for single users/i),
  ),
  source(
    tangipahoa,
    'tangipahoa-water-agendas',
    'Tangipahoa Water District agendas',
    'https://tangiwater.com/agendas',
    waterAgendas,
  ),
  source(
    tangipahoa,
    'tangipahoa-water-notices',
    'Tangipahoa Water District public notices',
    notices,
    waterNotices,
  ),
  source(
    tangipahoa,
    'tangipahoa-water-rates',
    'Tangipahoa Water District rates',
    'https://tangiwater.com/rates-and-policies',
    rateSchedule(/standard residential service rates/i),
  ),
  source(
    tangipahoa,
    'port-manchac-notices',
    'South Tangipahoa Parish Port Commission state notices',
    notices,
    checkWordFiles(
      publishedNotices(
        /^South Tangipahoa Parish Port Commission$/i,
        /(?:agenda|hearing|meeting-notice).*\.(?:pdf|docx?)$/i,
      ),
    ),
    [],
    'parish',
  ),
  source(
    vermilion,
    'vermilion-freshwater-minutes',
    'Teche-Vermilion Fresh Water District minutes',
    board + '286',
    checkWordFiles(
      boardRecords(286, '6385FA78-DD79-4BC3-8C75-C36FCCCDF8A7', 382, [
        'Minutes',
      ]),
    ),
    [legacy],
  ),
  source(
    vermilion,
    'vermilion-abbeville-port-notices',
    'Abbeville Harbor and Terminal District agendas',
    board + '55',
    checkWordFiles(
      boardRecords(55, '4FC20DC6-FEBF-40CC-8B7C-F2367BAF93B8', 100, [
        'Notices',
      ]),
    ),
    [legacy],
    'parish',
  ),
  source(
    'ascension-parish',
    'ascension-atchafalaya-levee',
    'Atchafalaya Basin Levee District',
    board + '92',
    checkWordFiles(
      boardRecords(92, 'E7133B06-4DAF-4543-8CE9-ADCBED42331E', 138),
    ),
    [legacy],
    'parish',
  ),
  source(
    'ascension-parish',
    'ascension-pontchartrain-levee',
    'Pontchartrain Levee District board minutes',
    'https://leveedistrict.org/minutes/',
    pontchartrainMinutes,
    [],
    'parish',
  ),
  source(
    ebr,
    'greater-baton-rouge-port-committees',
    'Greater Baton Rouge Port Commission committees',
    'https://www.portgbr.com/meetingsminutes',
    portCommittees,
    [portHost],
    'parish',
  ),
  source(
    ebr,
    'greater-baton-rouge-port-tariff',
    'Greater Baton Rouge Port Commission general tariff',
    'https://www.portgbr.com/tariffrates',
    /^https:\/\/www\.portgbr\.com\/s\/[\w.-]*General[_-]Tariff[_-]Full[\w.-]*\.pdf /i,
    [portHost],
    'parish',
  ),
  source(
    'ouachita-parish',
    'ouachita-prairie-road-rates',
    'Prairie Road Water District rate sheets',
    'https://prairieroadwater.com/rates-and-policies',
    /^https:\/\/prairieroadwater\.com\/documents\/1753\/[\w.%-]*rate[\w.%-]*\.pdf /i,
  ),
  source(
    'orleans-parish',
    'orleans-flood-west-state',
    'SLFPA West Bank state records',
    board + '107',
    async (config, now, report) => {
      const read = boardRecords(
        107,
        '8DA75A6C-881C-45D9-91FB-D5B461647FAD',
        153,
      )
      const docs = await read(config, now, report)
      // The same state listing also carries Administration and O&M.
      return docs.filter(
        (doc) =>
          /\b(?:RBM|Board Meeting)\b/i.test(doc.title) &&
          !/\b(?:committee|schedule)\b/i.test(doc.title),
      )
    },
    [legacy],
    'parish',
  ),
  source(
    'orleans-parish',
    'orleans-port-tariff',
    'Port of New Orleans tariff and rate changes',
    'https://portnola.com/business/cargo/tariffs',
    /^https:\/\/portnola\.com\/assets\/pdf\/tariff\/(?:PortNOLA-Tariff|Summary-of-Tariff-Changes)-20\d\d[\w.-]*\.pdf /i,
    [],
    'parish',
  ),
  source(
    'orleans-parish',
    'orleans-swbno-rates',
    'Sewerage and Water Board of New Orleans rates',
    'https://www.swbno.org/CustomerService/RatesFeesAndCharges',
    rateSchedule(/water quantity rates/i),
  ),
]
