import type { FoundDocument } from '../../sources/adapters'
import { monroeMinutes, publishedFiles } from './northDiscovery'
import type { ExtraSource } from './types'

const ouachita = 'https://www.opsb.net/about-us/school-board/'
const cdn = 'https://resources.finalsite.net/images/'
const bonds = 'https://www.rpsb.us/our-district/bonds/'
const bossier =
  'https://files-backend.assets.thrillshare.com/documents/asset/uploaded_file/4565/District/'

function meeting(
  day: string,
  file: string,
  kind: 'agenda' | 'minutes',
  body = 'Ouachita Parish School Board',
): FoundDocument {
  return {
    url: cdn + file,
    title: body + ' ' + kind + ' · ' + day,
    meetingDay: day,
    recordKind: kind,
  }
}

function district(
  slug: string,
  name: string,
  rootUrl: string,
  discover: NonNullable<ExtraSource['discover']>,
): ExtraSource {
  return {
    slug,
    name,
    rootUrl,
    jurisdictionSlug: 'ouachita-parish',
    category: 'school_board',
    allowedHosts: ['www.opsb.net', 'resources.finalsite.net'],
    cadenceHours: 12,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover,
  }
}

const district52: [string, string][] = [
  [
    'Pineville High School building',
    'v1743450158/rpsbus/cp9l8bvxy2fkhwuibkfe/web_phsbuilding.pdf',
  ],
  [
    'Pineville High School football field',
    'v1743450208/rpsbus/yk6pr5nhg7oolnofbl6s/web_phsfootballfield.pdf',
  ],
  [
    'Pineville High School baseball and softball',
    'v1743450241/rpsbus/ewmkmk4burcpkyao6g7y/web_phsbaseball.pdf',
  ],
  [
    'Pineville Junior High',
    'v1743450275/rpsbus/aw0dssayb9tsbovnr3y0/web_pjh.pdf',
  ],
  [
    'J.I. Barron Elementary',
    'v1743450300/rpsbus/splwixus4xdarrrpvs8b/web_barron.pdf',
  ],
  [
    'Lessie Moore Elementary',
    'v1743450341/rpsbus/rwrnzcjrjt74fwygzpfc/web_lessiemoore.pdf',
  ],
  [
    'Pineville Elementary',
    'v1743450380/rpsbus/vosxz0y3gag99o8aazll/web_pinevilleelem.pdf',
  ],
  [
    'Illustrative millage chart',
    'v1741616963/rpsbus/g8tabejpqgehc0l7q0tj/MillageChart.pdf',
  ],
]

export const schools: ExtraSource[] = [
  district(
    'ouachita-school-board',
    'Ouachita Parish School Board agendas',
    ouachita,
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ CURRENT MEETING AGENDA$/i,
      [
        meeting(
          '2026-12-08',
          'v1796400376/opsbnet/dlfrpiuaexalxilzik8l/Agenda12082026.pdf',
          'agenda',
        ),
        meeting(
          '2026-11-10',
          'v1793976542/opsbnet/pzy4lcc4qqwxjdcxk6p6/Agenda11102026.pdf',
          'agenda',
        ),
      ],
      'agenda',
    ),
  ),
  district(
    'ouachita-school-minutes',
    'Ouachita Parish School Board minutes',
    ouachita + 'board-meeting-minutes/',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ [a-z]+ \d+, 20\d\d/i,
      [
        meeting(
          '2026-11-10',
          'v1796848631/opsbnet/v6rtooexxgjlwksdyr5k/Minutes11102026.pdf',
          'minutes',
        ),
        meeting(
          '2026-10-20',
          'v1794345523/opsbnet/jz27urkjpbja5mk2rbgj/Minutes10202026.pdf',
          'minutes',
        ),
      ],
      'minutes',
    ),
  ),
  district(
    'ouachita-school-policy',
    'Ouachita Parish School Board Policy Review Committee',
    ouachita + 'policy-review-committee',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ CURRENT POLICY REVIEW COMMITTEE MEETING AGENDA$/i,
      [
        meeting(
          '2026-12-10',
          'v1796314879/opsbnet/du9lh2gegpa0hwfgqx4u/AgendaPRCMeeting121026.pdf',
          'agenda',
          'Policy Review Committee',
        ),
      ],
      'agenda',
    ),
  ),
  district(
    'ouachita-school-finance',
    'Ouachita Parish School Board Finance Committee',
    ouachita + 'finance-committee',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ CURRENT FINANCE COMMITTEE MEETING AGENDA$/i,
      [
        meeting(
          '2026-08-13',
          'v1786541676/opsbnet/gweaiaajt200mppcww6l/FCagenda81326.pdf',
          'agenda',
          'Finance Committee',
        ),
      ],
      'agenda',
    ),
  ),
  district(
    'ouachita-school-audits',
    'Ouachita Parish School Board annual financial reports',
    'https://www.opsb.net/about-us/investor-relations',
    publishedFiles(
      /^https:\/\/www\.opsb\.net\/fs\/resource-manager\/view\/[a-f\d-]+ 20\d\d-20\d\d ACFR/i,
      [
        {
          url:
            cdn +
            'v1770238435/opsbnet/csvbdrdvlzqodb6uzwzu/ACFRYE6-30-2025.pdf',
          title: 'Ouachita Parish School Board 2024-25 financial report',
        },
        {
          url:
            cdn + 'v1742583773/opsbnet/wcaqlriqcu6vcccge4k2/2023-2024ACFR.pdf',
          title: 'Ouachita Parish School Board 2023-24 financial report',
        },
      ],
    ),
  ),
  {
    slug: 'monroe-city-school-board',
    name: 'Monroe City School Board',
    jurisdictionSlug: 'ouachita-parish',
    category: 'school_board',
    allowedHosts: ['www.mcschools.net'],
    rootUrl: 'https://www.mcschools.net/board-minutes',
    cadenceHours: 12,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: monroeMinutes,
  },
  {
    slug: 'monroe-city-school-finances',
    name: 'Monroe City School Board financial reports',
    jurisdictionSlug: 'ouachita-parish',
    category: 'school_board',
    allowedHosts: ['www.mcschools.net'],
    rootUrl: 'https://www.mcschools.net/financial-information',
    cadenceHours: 24,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [
      {
        kind: 'html',
        label: 'Monroe City schools budgets and Form A',
        url: 'https://www.mcschools.net/financial-information',
        match: /\/_files\/ugd\/c49263_[a-f\d]+\.pdf MCSB? Budget/i,
      },
      {
        kind: 'html',
        label: 'Monroe City schools audit reports',
        url: 'https://www.mcschools.net/financial-information',
        match:
          /\/_files\/ugd\/c49263_[a-f\d]+\.pdf MCS Financial Audit Report/i,
      },
    ],
  },
  {
    slug: 'rapides-school-board',
    name: 'Rapides Parish School Board financial reports',
    jurisdictionSlug: 'rapides-parish',
    category: 'school_board',
    rootUrl: 'https://www.rpsb.us/departments/finance',
    allowedHosts: ['www.rpsb.us', 'resources.finalsite.net'],
    cadenceHours: 24,
    maxDocsPerRun: 10,
    firecrawl: 'never',
    listings: [],
    discover: publishedFiles(
      /^(?:https:\/\/resources\.finalsite\.net\/images\/v\d+\/rpsbus\/[\w-]+\/[^ ]*(?:budget|forma|acfr|singleaudit)[^ ]*\.pdf |https:\/\/www\.rpsb\.us\/fs\/resource-manager\/view\/[a-f\d-]+ [^\n]*budget)/i,
      [
        {
          url:
            cdn +
            'v1786743447/rpsbus/sj4ex3jpjhgfzqjoqp4o/Proposed2026-2027Budget-AllFunds.pdf',
          title: 'Rapides schools proposed 2026-27 budget',
        },
        {
          url:
            cdn +
            'v1771621123/rpsbus/vme6kvqazk2cniewuddq/2025-2026BUDGET-ADOPTED1.pdf',
          title: 'Rapides schools adopted 2025-26 budget',
        },
        {
          url:
            cdn + 'v1772461705/rpsbus/an1ghss1pf4so1esa1mt/2025-2026FORMA.pdf',
          title: 'Rapides schools 2025-26 budget Form A',
        },
        {
          url:
            cdn +
            'v1772461822/rpsbus/ipt0loiofwo0ndbngl3f/Budget_VS_Actual_Report12312025.pdf',
          title:
            'Rapides schools budget and actual expenditures through December 31, 2025',
        },
        {
          url:
            cdn +
            'v1772461909/rpsbus/ao4dwrwsk4ojgopow2wb/2025ACFRREPORT-RPSB.pdf',
          title: 'Rapides schools 2025 annual comprehensive financial report',
        },
        {
          url:
            cdn +
            'v1772461862/rpsbus/akhdhgmk0gwi7rwjkiy2/2025SINGLEAUDITREPORT-RPSB.pdf',
          title: 'Rapides schools 2025 single audit',
        },
        {
          url:
            cdn + 'v1771621066/rpsbus/a02j2vjftkvchzjtydda/2024-2025FormA2.pdf',
          title: 'Rapides schools 2024-25 budget Form A',
        },
        {
          url:
            cdn +
            'v1771621294/rpsbus/hzag3l5xrhapwnragqcw/Budget_VS_Actual_Report063020251.pdf',
          title:
            'Rapides schools budget and actual expenditures through June 30, 2025',
        },
        {
          url:
            cdn +
            'v1737733262/rpsbus/zrzvmbpoez7jmmnxqse9/_operating-budget-2024-25---final-adoption-compressed.pdf',
          title: 'Rapides schools adopted 2024-25 operating budget',
        },
        {
          url:
            cdn +
            'v1771621184/rpsbus/xbec2pihvjhnwylfzvcy/CURRENTCOPY-SINGLEAUDIT-RPSB6-30-20241.pdf',
          title: 'Rapides schools 2024 single audit',
        },
      ],
    ),
  },
  {
    slug: 'rapides-school-bonds-11',
    name: 'Rapides schools District 11 bond oversight',
    jurisdictionSlug: 'rapides-parish',
    category: 'school_board',
    rootUrl: bonds + 'district-11-bond',
    allowedHosts: [
      'www.rpsb.us',
      'drive.google.com',
      'drive.usercontent.google.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    firecrawl: 'never',
    listings: [],
    discover: publishedFiles(
      /^https:\/\/drive\.google\.com\/file\/d\/[\w-]{20,60}\/view(?:\?usp=sharing)? DISTRICT 11 PROJECT OVERVIEW$/i,
      [
        {
          url: 'https://drive.usercontent.google.com/download?id=1wpXRV_OMGmkhyEzUKZR46ZT3UfgLOG9N&export=download',
          title:
            'Rapides schools District 11 bond projects · Oversight Committee meeting 16 · March 20, 2025',
          meetingDay: '2025-03-20',
          recordKind: 'other',
        },
      ],
    ),
  },
  {
    slug: 'rapides-school-bonds-52',
    name: 'Rapides schools District 52 bond project sheets',
    jurisdictionSlug: 'rapides-parish',
    category: 'school_board',
    rootUrl: bonds + 'district-52-bond',
    allowedHosts: ['www.rpsb.us', 'resources.finalsite.net'],
    cadenceHours: 24,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: publishedFiles(
      /^https:\/\/resources\.finalsite\.net\/images\/v\d+\/rpsbus\/[\w-]+\/(?:web_[\w-]+|MillageChart)\.pdf /i,
      district52.map(([name, file]) => ({
        url: cdn + file,
        title: 'Pineville School District 52 bond proposal · ' + name,
        recordKind: 'other',
      })),
    ),
  },
  {
    slug: 'bossier-school-finances',
    name: 'Bossier Parish School Board financial reports',
    jurisdictionSlug: 'bossier-parish',
    category: 'school_board',
    rootUrl:
      'https://www.bossierschools.org/documents/our-district/about-bossier-schools/financial-reports/16949666',
    allowedHosts: [
      'www.bossierschools.org',
      'files-backend.assets.thrillshare.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 6,
    firecrawl: 'never',
    listings: [],
    discover: publishedFiles(
      /^https:\/\/files-backend\.assets\.thrillshare\.com\/documents\/asset\/uploaded_file\/4565\/District\/[^ ]+\.pdf(?:\?disposition=inline)? /i,
      [
        {
          url:
            bossier +
            'c4486040-e329-48b9-aeb8-235bdb0cbb88/DRAFT-Consolidated-Budget-6-12-26.pdf?disposition=inline',
          title: 'Bossier schools draft consolidated 2026-27 budget',
        },
        {
          url:
            bossier +
            '44ab9c6e-7dc3-459c-b349-86508301a932/008-Bossier-Budget-Form-A.pdf?disposition=inline',
          title: 'Bossier schools general fund budget Form A',
        },
        {
          url:
            bossier +
            'eb68a62b-6c3a-4476-afbe-09e259b76137/BPSB-ACFR-6-30-2025-%281%29.pdf?disposition=inline',
          title: 'Bossier schools 2024-25 financial report',
        },
      ],
    ),
  },
]
