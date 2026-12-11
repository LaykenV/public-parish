import type { Infer } from 'convex/values'

import type { JurisdictionSlug, sourceCategory } from '../validators'

// The sources Public Parish watches. This array is the source of truth;
// sources/store:seed copies it into the `sources` table, keyed by slug.
// Every listing was scouted live over HTTP. See the notes on each.

type SourceCategory = Infer<typeof sourceCategory>

// One place to look for new documents.
// - html: a plain web page. Links whose "URL + link text" matches `match`
//   are documents. `{year}` in the URL becomes the current year. Set
//   `order: 'desc'` when the page lists oldest links first.
// - lafayette_onbase: the JSON API behind apps.lafayettela.gov/obcouncil.
// - lla_json: the Legislative Auditor's "new reports" JSON feed.
// - legistar_json: Granicus/Legistar public Events JSON API.
// - civicclerk_json: CivicClerk public Events OData JSON API.
// - diligent_json: Diligent Community (formerly BoardDocs) public Meetings JSON API.
export type Listing =
  | {
      kind: 'html'
      label: string
      url: string
      match: RegExp
      order?: 'asc' | 'desc'
    }
  | { kind: 'lafayette_onbase'; label: string; match: RegExp }
  | { kind: 'lla_json'; label: string }
  | {
      kind: 'legistar_json'
      label: string
      client: string
      bodyFilter?: RegExp
      includeMinutes?: boolean
      lookbackDays?: number
    }
  | {
      kind: 'civicclerk_json'
      label: string
      tenant: string
      eventFilter?: RegExp
      fileTypeFilter?: RegExp
    }
  | {
      kind: 'diligent_json'
      label: string
      tenant: string
      meetingFilter?: RegExp
      documentFilter?: RegExp
      lookbackDays?: number
    }

export type FirecrawlPolicy = 'auto' | 'never' | 'always'

export type SourceConfig = {
  slug: string
  name: string
  jurisdictionSlug: JurisdictionSlug
  category: SourceCategory
  rootUrl: string
  // Exact hostnames or explicit "*.domain.tld" strict-subdomain wildcards.
  allowedHosts: string[]
  cadenceHours: number
  // New documents fetched per run, across all listings.
  maxDocsPerRun: number
  // 'auto' (default): try direct PDF extraction first (0 Firecrawl credits)
  // and fall back to Firecrawl only on scanned PDFs, non-PDF HTML, or blocks.
  // 'never': direct PDF only (never spends Firecrawl credits).
  // 'always': always use Firecrawl (for JS-only or HTML-only sources).
  firecrawl?: FirecrawlPolicy
  listings: Listing[]
}

export const SOURCES: SourceConfig[] = [
  {
    // The council document portal and budget page run on different hosts.
    // Keep checking both even if one is temporarily unavailable.
    slug: 'lafayette-parish',
    name: 'Lafayette City-Parish Council',
    jurisdictionSlug: 'lafayette-parish',
    category: 'parish',
    rootUrl: 'https://www.lafayettela.gov/your-government/city-and-parish-councils/',
    allowedHosts: [
      'www.lafayettela.gov',
      'apps.lafayettela.gov',
      'media-002-us.cdn.govstack.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'lafayette_onbase',
        label: 'Council meeting items',
        // Ordinances and resolutions carry the money. Skip presentations.
        match: /\b(?:CO|PO|JO|CR|PR|JR)-\d{3}-\d{4}\b/,
      },
      {
        kind: 'html',
        label: 'Budget page',
        url: 'https://www.lafayettela.gov/your-government/finance-management/budget/',
        match: /(?:budget|sales-tax)[^ ]*\.pdf/i,
      },
    ],
  },
  {
    slug: 'lafayette-school-board',
    name: 'Lafayette Parish School Board',
    jurisdictionSlug: 'lafayette-parish',
    category: 'school_board',
    rootUrl: 'https://lpss-online.community.diligentoneplatform.com/Portal/',
    allowedHosts: ['lpss-online.community.diligentoneplatform.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'diligent_json',
        label: 'School Board agendas and minutes',
        tenant: 'lpss-online',
        meetingFilter: /Board Meeting|Special|Budget|Finance/i,
        documentFilter: /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
      },
    ],
  },
  {
    // Pineville City Council is a known gap. Its notice list is plain HTML
    // (pineville.net document center, id=99), but every notice redirects to
    // library.municode.com, which answered "Access blocked" (403) on
    // 2026-12-06 to plain fetch and to Firecrawl's basic and stealth
    // proxies.
    slug: 'rapides-parish',
    name: 'Rapides Parish governments',
    jurisdictionSlug: 'rapides-parish',
    category: 'parish',
    rootUrl: 'https://rppj.com',
    allowedHosts: ['www.cityofalexandriala.com', 'rppj.com'],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'html',
        label: 'Alexandria City Council agendas',
        url: 'https://www.cityofalexandriala.com/government/city-council/council-agenda/',
        match: /\/wp-content\/uploads\/.+\.pdf .*Meeting Agenda/i,
      },
      {
        kind: 'html',
        label: 'Rapides Parish Police Jury',
        url: 'https://rppj.com/{year}-police-jury-meetings/',
        match: /\/wp-content\/uploads\/.+\.pdf .*(?:Jury Agenda|Minutes)/i,
      },
    ],
  },
  {
    slug: 'east-baton-rouge-parish',
    name: 'East Baton Rouge Metro Council and Planning Commission',
    jurisdictionSlug: 'east-baton-rouge-parish',
    category: 'parish',
    rootUrl: 'https://www.brla.gov',
    allowedHosts: ['www.brla.gov'],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'html',
        label: 'Metro Council agendas',
        url: 'https://www.brla.gov/AgendaCenter/Metropolitan-Council-3',
        match: /\/ViewFile\/Agenda\/.* Metropolitan Council .*Agenda/i,
      },
      {
        kind: 'html',
        label: 'Planning Commission agendas',
        url: 'https://www.brla.gov/AgendaCenter/Planning-Commission-12',
        match: /\/ViewFile\/Agenda\/.* Planning Commission Agenda/i,
      },
    ],
  },
  {
    // EBR School Board agenda packets exceed 60 MiB; watch the compact
    // (~100 KiB) official Minutes PDFs recording every final vote and contract.
    slug: 'ebr-school-board',
    name: 'East Baton Rouge Parish School Board',
    jurisdictionSlug: 'east-baton-rouge-parish',
    category: 'school_board',
    rootUrl: 'https://ebr-schools.community.diligentoneplatform.com/Portal/',
    allowedHosts: ['ebr-schools.community.diligentoneplatform.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'diligent_json',
        label: 'School Board and Committee of the Whole minutes',
        tenant: 'ebr-schools',
        meetingFilter: /Regular Meeting|Committee of the Whole|Special Meeting|Budget/i,
        documentFilter: /Minutes\s*-\s*Pdf$/i,
      },
    ],
  },
  {
    // New Orleans City Council also regulates Entergy New Orleans electric and
    // gas rates (outside LPSC jurisdiction). Legistar publishes born-digital
    // agenda and minutes PDFs directly on cityofno.legistar1.com.
    slug: 'orleans-parish',
    name: 'New Orleans City Council',
    jurisdictionSlug: 'orleans-parish',
    category: 'parish',
    rootUrl: 'https://council.nola.gov',
    allowedHosts: [
      'webapi.legistar.com',
      'cityofno.legistar1.com',
      'cityofno.legistar.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'legistar_json',
        label: 'City Council, Utility, and Budget meetings',
        client: 'cityofno',
        bodyFilter:
          /City Council|Utility|Budget|Governmental Affairs|Public Works/i,
        includeMinutes: true,
        lookbackDays: 60,
      },
    ],
  },
  {
    // Sewerage & Water Board of New Orleans manages water/sewerage rates,
    // drainage pumps, and major capital contracts for Orleans Parish.
    slug: 'orleans-swbno',
    name: 'Sewerage & Water Board of New Orleans',
    jurisdictionSlug: 'orleans-parish',
    category: 'utility',
    rootUrl: 'https://www.swbno.org/BoardMeetings',
    allowedHosts: [
      'www.swbno.org',
      'webwstprodstussc1.blob.core.windows.net',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Board, Finance, Audit, and Infrastructure agendas',
        url: 'https://www.swbno.org/BoardMeetings/Past',
        match:
          /\/swbno-documents\/.*(?:Board(?:%20|\s)+of(?:%20|\s)+Directors|Finance(?:%20|\s)+and(?:%20|\s)+Administration|Audit(?:%20|\s)+Committee|Infrastructure(?:%20|\s)+Advisory(?:%20|\s)+Board).*_Agenda_.*\.pdf/i,
      },
    ],
  },
  {
    // Ascension Parish uses CivicClerk with a public OData Events API and
    // direct born-digital PDF file streams keyed by fileId (so amended agendas
    // receive a new fileId and URL).
    slug: 'ascension-parish',
    name: 'Ascension Parish Council',
    jurisdictionSlug: 'ascension-parish',
    category: 'parish',
    rootUrl: 'https://ascensionparishla.portal.civicclerk.com',
    allowedHosts: [
      'ascensionparishla.api.civicclerk.com',
      'ascensionparishla.portal.civicclerk.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'civicclerk_json',
        label: 'Parish Council, Finance, and Planning agendas',
        tenant: 'ascensionparishla',
        eventFilter: /Council|Finance|Planning|Strategic|Utilities|Drainage/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
    ],
  },
  {
    slug: 'ascension-gonzales',
    name: 'City of Gonzales Council',
    jurisdictionSlug: 'ascension-parish',
    category: 'parish',
    rootUrl: 'https://gonzalesla.com/about/city-council/',
    allowedHosts: ['gonzalesla.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'City Council public hearings and meeting agendas',
        url: 'https://gonzalesla.com/about/city-council/',
        match: /\/wp-content\/uploads\/20\d{2}\/\d{2}\/20\d{2}-\d{2}-\d{2}-.*\.pdf/i,
      },
    ],
  },
  {
    slug: 'livingston-parish',
    name: 'Livingston Parish Council',
    jurisdictionSlug: 'livingston-parish',
    category: 'parish',
    rootUrl: 'https://www.livingstonparishcouncil.com',
    allowedHosts: ['www.livingstonparishcouncil.com'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Parish Council agendas and minutes',
        url: 'https://www.livingstonparishcouncil.com/AgendaCenter',
        match: /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+(?:\s|$)/i,
      },
    ],
  },
  {
    // Vermilion Parish Police Jury posts chronological PDFs on vppj.org,
    // including local council agendas and SpaceX public notices.
    slug: 'vermilion-parish',
    name: 'Vermilion Parish Police Jury',
    jurisdictionSlug: 'vermilion-parish',
    category: 'parish',
    rootUrl: 'https://www.vppj.org',
    allowedHosts: ['www.vppj.org', 'vppj.org'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Police Jury agendas and notices',
        url: 'https://www.vppj.org/',
        match:
          /\/PDFforms\/(?:Agendas\/.*(?:Agenda|Minutes)|Notices\/.*(?:SpaceX|Meeting|Hearing|Tax|Millage|Budget)).*\.pdf/i,
        order: 'desc',
      },
    ],
  },
  {
    // City of Lake Charles Council (Calcasieu Parish, SW Louisiana LNG and
    // industrial corridor). CivicClerk publishes direct born-digital PDFs.
    slug: 'calcasieu-lake-charles',
    name: 'City of Lake Charles Council',
    jurisdictionSlug: 'calcasieu-parish',
    category: 'parish',
    rootUrl: 'https://lakecharlesla.portal.civicclerk.com',
    allowedHosts: [
      'lakecharlesla.api.civicclerk.com',
      'lakecharlesla.portal.civicclerk.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'civicclerk_json',
        label: 'City Council and Planning agendas and minutes',
        tenant: 'lakecharlesla',
        eventFilter: /City Council|Planning & Zoning/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
    ],
  },
  {
    // Granicus AgendaViewer redirects directly to compact (~200 KiB)
    // born-digital Police Jury agenda PDFs on S3 (skipping 35-60 MiB packets).
    slug: 'calcasieu-police-jury',
    name: 'Calcasieu Parish Police Jury',
    jurisdictionSlug: 'calcasieu-parish',
    category: 'parish',
    rootUrl: 'https://www.calcasieu.gov/government/pj-minutes-and-agendas',
    allowedHosts: [
      'calcasieuparishla.granicus.com',
      'granicus_production_attachments.s3.amazonaws.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Police Jury meeting agendas',
        url: 'https://calcasieuparishla.granicus.com/ViewPublisher.php?view_id=3',
        match: /AgendaViewer\.php\?view_id=3&clip_id=\d+/i,
      },
    ],
  },
  {
    slug: 'calcasieu-sulphur',
    name: 'City of Sulphur Council',
    jurisdictionSlug: 'calcasieu-parish',
    category: 'parish',
    rootUrl: 'https://www.sulphurla.gov/agendacenter',
    allowedHosts: ['www.sulphurla.gov'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'City Council agendas and minutes',
        url: 'https://www.sulphurla.gov/agendacenter',
        match:
          /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ (?!.*Resolutions and Ordinances).*Council.*(?:Agenda|Minutes)/i,
      },
    ],
  },
  {
    slug: 'tangipahoa-parish',
    name: 'Tangipahoa Parish Council',
    jurisdictionSlug: 'tangipahoa-parish',
    category: 'parish',
    rootUrl: 'https://tangipahoaparishla.portal.civicclerk.com',
    allowedHosts: [
      'tangipahoaparishla.api.civicclerk.com',
      'tangipahoaparishla.portal.civicclerk.com',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'civicclerk_json',
        label: 'Parish Council and district agendas',
        tenant: 'tangipahoaparishla',
        eventFilter: /Council|Fire Protection|Finance|Planning/i,
        fileTypeFilter: /^(?:Agenda|Minutes)$/i,
      },
    ],
  },
  {
    slug: 'tangipahoa-school-board',
    name: 'Tangipahoa Parish School Board',
    jurisdictionSlug: 'tangipahoa-parish',
    category: 'school_board',
    rootUrl: 'https://tangischools.community.diligentoneplatform.com/Portal/',
    allowedHosts: ['tangischools.community.diligentoneplatform.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'diligent_json',
        label: 'School Board agendas and minutes',
        tenant: 'tangischools',
        meetingFilter: /School Board|Finance|Committee|Budget/i,
        documentFilter: /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
      },
    ],
  },
  {
    // City Council agenda packets are often 9-100+ pages, so watch the compact
    // (~150-200 KiB) born-digital Minutes PDFs on City-Council-7 that record
    // actual votes. Administrative-Council-11 is a separate administrative body.
    slug: 'bossier-city',
    name: 'Bossier City Council',
    jurisdictionSlug: 'bossier-parish',
    category: 'parish',
    rootUrl: 'https://www.bossiercity.org/AgendaCenter/City-Council-7',
    allowedHosts: ['www.bossiercity.org'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Bossier City Council minutes',
        url: 'https://www.bossiercity.org/AgendaCenter/City-Council-7',
        match: /\/AgendaCenter\/ViewFile\/Minutes\/_\d{8}-\d+(?:\s|$)/i,
      },
    ],
  },
  {
    slug: 'bossier-police-jury',
    name: 'Bossier Parish Police Jury',
    jurisdictionSlug: 'bossier-parish',
    category: 'parish',
    rootUrl: 'https://www.bossierparishla.gov/police-jury/meetings-and-agendas',
    allowedHosts: ['www.bossierparishla.gov'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Police Jury and Finance Committee agendas',
        url: 'https://www.bossierparishla.gov/police-jury/meetings-and-agendas/upcoming-meeting-agenda',
        match:
          /\/docs\/default-source\/police-jury\/meeting-documents\/meeting-agendas\/.*(?:regular-agenda|finance-committee|waterworks).*\.pdf/i,
      },
      {
        kind: 'html',
        label: 'Police Jury official minutes',
        url: 'https://www.bossierparishla.gov/police-jury/meetings-and-agendas/meeting-minutes',
        match:
          /\/docs\/default-source\/police-jury\/meeting-documents\/meeting-minutes\/.*(?:regular-minutes|cwsd-1-minutes|finance).*\.pdf/i,
      },
    ],
  },
  {
    slug: 'bossier-school-board',
    name: 'Bossier Parish School Board',
    jurisdictionSlug: 'bossier-parish',
    category: 'school_board',
    rootUrl: 'https://bossierschools.community.diligentoneplatform.com/Portal/',
    allowedHosts: ['bossierschools.community.diligentoneplatform.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'diligent_json',
        label: 'School Board agendas and minutes',
        tenant: 'bossierschools',
        meetingFilter: /School Board|Finance|Building|Budget/i,
        documentFilter: /(?:Agenda|Minutes)\s*-\s*Pdf$/i,
      },
    ],
  },
  {
    slug: 'st-bernard-parish',
    name: 'St. Bernard Parish Council',
    jurisdictionSlug: 'st-bernard-parish',
    category: 'parish',
    rootUrl: 'https://www.sbpg.net',
    allowedHosts: ['www.sbpg.net'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Parish Council agendas and minutes',
        url: 'https://www.sbpg.net/AgendaCenter',
        match:
          /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ .*Council meeting/i,
      },
    ],
  },
  {
    slug: 'plaquemines-parish',
    name: 'Plaquemines Parish Council',
    jurisdictionSlug: 'plaquemines-parish',
    category: 'parish',
    rootUrl: 'https://www.plaqueminesparish.gov',
    allowedHosts: ['www.plaqueminesparish.gov'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Parish Council agendas',
        url: 'https://www.plaqueminesparish.gov/AgendaCenter',
        match:
          /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ (?!.*CANCELED).*Council Meeting/i,
      },
    ],
  },
  {
    slug: 'ouachita-west-monroe',
    name: 'City of West Monroe Board of Aldermen',
    jurisdictionSlug: 'ouachita-parish',
    category: 'parish',
    rootUrl: 'https://www.cityofwestmonroe.com',
    allowedHosts: ['www.cityofwestmonroe.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Board of Aldermen agendas and minutes',
        url: 'https://www.cityofwestmonroe.com/AgendaCenter',
        match:
          /\/AgendaCenter\/ViewFile\/(?:Agenda|Minutes)\/_\d{8}-\d+ .*Board of Aldermen/i,
      },
    ],
  },
  {
    slug: 'ouachita-police-jury',
    name: 'Ouachita Parish Police Jury',
    jurisdictionSlug: 'ouachita-parish',
    category: 'parish',
    rootUrl:
      'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php',
    allowedHosts: ['www.oppj.org', 'cms4files.revize.com'],
    cadenceHours: 24,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Police Jury agendas, budget agendas, and minutes',
        url: 'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php',
        match:
          /\/\d{1,2}\.\d{1,2}\.20\d{2}(?:%20|\s)+(?:budget(?:%20|\s)+)?(?:agenda|minutes)\.pdf/i,
      },
    ],
  },
  {
    // Rate cases and data-center dockets show up on the open session agenda
    // and in the minutes. The docket portal needs a browser, so it is left
    // for later.
    slug: 'lpsc',
    name: 'Louisiana Public Service Commission',
    jurisdictionSlug: 'louisiana',
    category: 'utility',
    rootUrl: 'https://lpsc.louisiana.gov',
    allowedHosts: ['lpsc.louisiana.gov'],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [
      {
        kind: 'html',
        label: 'Open session agendas and minutes',
        url: 'https://lpsc.louisiana.gov/Agenda',
        match: /\/docs\/(?:agenda|minutes)\/.+\.pdf/i,
      },
    ],
  },
  {
    // The report list on lla.la.gov is drawn by JavaScript from this feed.
    slug: 'lla',
    name: 'Louisiana Legislative Auditor',
    jurisdictionSlug: 'louisiana',
    category: 'audit',
    rootUrl: 'https://www.lla.la.gov',
    allowedHosts: [
      'lla.la.gov',
      'www.lla.la.gov',
      'app.lla.la.gov',
      'app.lla.state.la.us',
    ],
    cadenceHours: 24,
    maxDocsPerRun: 3,
    listings: [{ kind: 'lla_json', label: 'New audit reports' }],
  },
  {
    slug: 'led-bci',
    name: 'Louisiana Board of Commerce and Industry',
    jurisdictionSlug: 'louisiana',
    category: 'tax_breaks',
    rootUrl: 'https://www.opportunitylouisiana.gov',
    allowedHosts: [
      'www.opportunitylouisiana.gov',
      'admin.opportunitylouisiana.gov',
    ],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Board agendas and minutes',
        url: 'https://www.opportunitylouisiana.gov/about-led/advisory-boards/louisiana-board-of-commerce-and-industry',
        match: /\.pdf .*Board of Commerce and Industry (?:Agenda|Minutes)/i,
      },
    ],
  },
  {
    slug: 'cpra',
    name: 'Coastal Protection and Restoration Authority',
    jurisdictionSlug: 'louisiana',
    category: 'coastal',
    rootUrl: 'https://coastal.la.gov',
    allowedHosts: ['coastal.la.gov'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Board agendas, minutes, and monthly updates',
        url: 'https://coastal.la.gov/calendar/?y={year}',
        match:
          /\/wp-content\/uploads\/.*(?:CPRA-Agenda|CPRA-Minutes|CPRA-Draft-Mins|Implementation-Update).*\.pdf/i,
      },
    ],
  },
  {
    // Meeting files are long. The page cap keeps the cost down.
    slug: 'jlcb',
    name: 'Joint Legislative Committee on the Budget',
    jurisdictionSlug: 'louisiana',
    category: 'budget',
    rootUrl: 'https://jlcb.legis.la.gov',
    allowedHosts: ['jlcb.legis.la.gov'],
    cadenceHours: 48,
    maxDocsPerRun: 1,
    listings: [
      {
        kind: 'html',
        label: 'Meeting files',
        url: 'https://jlcb.legis.la.gov/default_Archives{year}.aspx',
        match: /\/Docs\/\d{4}\/.+\.pdf .*Meeting File/i,
      },
    ],
  },
  {
    // Approves parish, city, school-board, and state bond issues and local
    // tax/millage elections statewide. Wix hosts the born-digital agenda
    // packets on per-bucket *.usrfiles.com subdomains.
    slug: 'state-bond-commission',
    name: 'Louisiana State Bond Commission',
    jurisdictionSlug: 'louisiana',
    category: 'budget',
    rootUrl: 'https://www.treasury.la.gov/download-agenda',
    allowedHosts: ['www.treasury.la.gov', '*.usrfiles.com'],
    cadenceHours: 48,
    maxDocsPerRun: 2,
    listings: [
      {
        kind: 'html',
        label: 'Commission agendas and packets',
        url: 'https://www.treasury.la.gov/download-agenda',
        match: /\.pdf\b/i,
      },
    ],
  },
]

export function sourceConfig(slug: string): SourceConfig | null {
  return SOURCES.find((source) => source.slug === slug) ?? null
}

const BOSSIER_ADMIN_COUNCIL_RE =
  /\b(?:PROCEEDINGS\s+OF\s+THE\s+)?ADMINISTRATIVE\s+COUNCIL\s+OF\s+(?:THE\s+CITY\s+OF\s+)?BOSSIER\s+CITY\b|\/AgendaCenter\/Administrative-Council-11\b/i

// Earlier runs of `bossier-city` fetched minutes from Administrative-Council-11
// before switching to City-Council-7. Identify those stored records so neither
// receipts nor Ask ever present Administrative Council minutes as City Council.
export function isBossierAdminDocument(
  doc:
    { url?: string; title?: string; extractedText?: string } | null | undefined,
): boolean {
  if (!doc) return false
  const header = doc.extractedText ? doc.extractedText.slice(0, 600) : ''
  return BOSSIER_ADMIN_COUNCIL_RE.test(
    `${doc.url ?? ''}\n${doc.title ?? ''}\n${header}`,
  )
}

export function sourceNameForDocument(
  source: { slug?: string; name: string } | null | undefined,
  doc:
    { url?: string; title?: string; extractedText?: string } | null | undefined,
): string {
  if (!source) return ''
  if (source.slug === 'bossier-city' && isBossierAdminDocument(doc)) {
    return 'Bossier City Administrative Council'
  }
  return source.name
}
