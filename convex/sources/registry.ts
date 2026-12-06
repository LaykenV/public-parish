import type { Infer } from 'convex/values'

import type { JurisdictionSlug, sourceCategory } from '../validators'

// The sources Public Parish watches. This array is the source of truth;
// sources/store:seed copies it into the `sources` table, keyed by slug.
// Every listing was scouted by hand on 2026-12-06. See the notes on each.

type SourceCategory = Infer<typeof sourceCategory>

// One place to look for new documents.
// - html: a plain web page. Links whose "URL + link text" matches `match`
//   are documents. `{year}` in the URL becomes the current year.
// - lafayette_onbase: the JSON API behind apps.lafayettela.gov/obcouncil.
// - lla_json: the Legislative Auditor's "new reports" JSON feed.
export type Listing =
  | { kind: 'html'; label: string; url: string; match: RegExp }
  | { kind: 'lafayette_onbase'; label: string; match: RegExp }
  | { kind: 'lla_json'; label: string }

export type SourceConfig = {
  slug: string
  name: string
  jurisdictionSlug: JurisdictionSlug
  category: SourceCategory
  rootUrl: string
  allowedHosts: string[]
  cadenceHours: number
  // New documents fetched per run, across all listings.
  maxDocsPerRun: number
  listings: Listing[]
}

export const SOURCES: SourceConfig[] = [
  {
    // events.lafayettela.gov returns 403. The council's document portal has
    // a JSON API that lists every item for a meeting date, and the budget
    // page links PDFs on the govstack CDN.
    slug: 'lafayette-parish',
    name: 'Lafayette City-Parish Council',
    jurisdictionSlug: 'lafayette-parish',
    category: 'parish',
    rootUrl: 'https://www.lafayettela.gov',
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
    // Pineville's item pages redirect to Municode, which needs a browser.
    // The listing itself is plain HTML. Documents go through Firecrawl.
    slug: 'rapides-parish',
    name: 'Rapides Parish governments',
    jurisdictionSlug: 'rapides-parish',
    category: 'parish',
    rootUrl: 'https://rppj.com',
    allowedHosts: [
      'www.cityofalexandriala.com',
      'rppj.com',
      'www.pineville.net',
      'library.municode.com',
    ],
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
      {
        kind: 'html',
        label: 'Pineville public notices',
        url: 'https://www.pineville.net/egov/apps/document/center.egov?id=99&view=detail',
        match: /view=item&id=\d+ .*Public Notice/i,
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
]

export function sourceConfig(slug: string): SourceConfig | null {
  return SOURCES.find((source) => source.slug === slug) ?? null
}
