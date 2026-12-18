// These are the sources a backfill, shadow and release must agree on.
// A working adapter for another town is not an instruction to monitor it.
// Retain each existing source so the archive can still resolve older links.
import type { launchParishes } from '../../src/lib/launch-parishes'
import type { ExtraSource } from './coverage/types'

type Parish = (typeof launchParishes)[number]
type Local = {
  government: readonly string[]
  schools: readonly string[]
  utilities: readonly string[]
}
export const localScope = {
  'ascension-parish': {
    government: [
      'ascension-parish',
      'ascension-council-packets',
      'ascension-planning-packets',
      'ascension-zoning',
      'ascension-budget',
      'ascension-gonzales',
      'gonzales-planning',
      'gonzales-budget',
    ],
    schools: ['ascension-school-board', 'ascension-school-budget'],
    utilities: ['ascension-utilities', 'east-ascension-drainage-packets'],
  },
  'bossier-parish': {
    government: [
      'bossier-police-jury',
      'bossier-jury-updates',
      'bossier-city',
      'bossier-city-agendas',
      'bossier-city-finance',
      'bossier-city-planning',
    ],
    schools: [
      'bossier-school-board',
      'bossier-school-documents',
      'bossier-school-finances',
    ],
    utilities: [
      'bossier-city-utilities',
      'bossier-port',
      'bossier-port-minutes',
    ],
  },
  'calcasieu-parish': {
    government: [
      'calcasieu-police-jury',
      'calcasieu-jury-packets',
      'calcasieu-planning',
      'calcasieu-budget',
      'calcasieu-lake-charles',
      'calcasieu-lake-charles-supplement',
      'calcasieu-sulphur',
      'calcasieu-sulphur-minutes',
    ],
    schools: [
      'calcasieu-school-board',
      'calcasieu-school-budget-books',
      'calcasieu-school-news',
    ],
    utilities: [
      'calcasieu-lake-charles-port',
      'calcasieu-west-port',
      'calcasieu-water-1',
    ],
  },
  'east-baton-rouge-parish': {
    government: [
      'east-baton-rouge-parish',
      'ebr-metro',
      'ebr-planning',
      'ebr-budget',
      'st-george-council',
      'baker-council',
      'central-council',
      'zachary-council',
    ],
    schools: [
      'ebr-school-board',
      'ebr-school-agendas',
      'ebr-school-documents',
      'ebr-school-finances',
      'zachary-school-board',
      'central-community-school-board',
      'baker-school-board',
      'central-school-budget',
      'zachary-school-finances',
      'baker-school-finances',
    ],
    utilities: ['ebr-sewer-fees', 'greater-baton-rouge-port', 'cats-board'],
  },
  'lafayette-parish': {
    government: [
      'lafayette-parish',
      'lafayette-upcoming',
      'lafayette-city-planning',
      'lafayette-parish-planning',
      'lafayette-city-zoning',
      'lafayette-broussard',
      'lafayette-youngsville',
    ],
    schools: ['lafayette-school-board', 'lafayette-school-documents'],
    utilities: [
      'lafayette-lus-rates',
      'lafayette-lepa',
      'lafayette-water-north',
      'lafayette-water-south',
    ],
  },
  'livingston-parish': {
    government: [
      'livingston-parish',
      'livingston-planning-zoning',
      'livingston-planning',
      'livingston-zoning',
      'denham-springs-council',
      'denham-springs-planning',
      'walker-council',
    ],
    schools: [
      'livingston-school-board',
      'livingston-school-finances',
      'livingston-school-news',
    ],
    utilities: ['denham-springs-sewer', 'livingston-ward-two-water'],
  },
  'orleans-parish': {
    government: [
      'orleans-parish',
      'orleans-council-attachments',
      'orleans-council-committees',
      'orleans-contracts',
      'orleans-budget',
      'orleans-budget-hearings',
      'orleans-planning',
      'orleans-zoning',
      'orleans-planning-files',
      'orleans-zoning-files',
      'orleans-public-notices',
    ],
    schools: [
      'orleans-school-board',
      'orleans-school-calendar',
      'orleans-school-actions',
    ],
    utilities: [
      'orleans-swbno',
      'orleans-swbno-records',
      'orleans-swbno-rates',
      'orleans-utilities',
      'orleans-port',
      'orleans-rta',
    ],
  },
  'ouachita-parish': {
    government: [
      'ouachita-police-jury',
      'ouachita-jury-additional',
      'ouachita-jury-finances',
      'ouachita-monroe',
      'ouachita-west-monroe',
      'ouachita-west-monroe-civicclerk',
      'ouachita-west-monroe-planning',
    ],
    schools: [
      'ouachita-school-board',
      'ouachita-school-minutes',
      'ouachita-school-finance',
      'monroe-city-school-board',
      'monroe-city-school-finances',
      'monroe-city-school-schedule',
    ],
    utilities: ['ouachita-water', 'ouachita-port'],
  },
  'plaquemines-parish': {
    government: [
      'plaquemines-parish',
      'plaquemines-hearings',
      'plaquemines-budget',
      'plaquemines-itep',
    ],
    schools: ['plaquemines-school-board', 'plaquemines-school-meetings'],
    utilities: [
      'plaquemines-port',
      'plaquemines-port-budget',
      'plaquemines-water',
    ],
  },
  'rapides-parish': {
    government: [
      'rapides-parish',
      'rapides-jury-committees',
      'alexandria-city',
      'rapides-pineville',
    ],
    schools: ['rapides-school-board', 'rapides-school-calendar'],
    utilities: [
      'alexandria-utilities',
      'rapides-port',
      'rapides-port-minutes',
      'rapides-port-budget',
    ],
  },
  'st-bernard-parish': {
    government: [
      'st-bernard-parish',
      'st-bernard-budget',
      'st-bernard-ordinances',
      'st-bernard-resolutions',
      'st-bernard-planning',
      'st-bernard-zoning',
      'st-bernard-public-notices',
    ],
    schools: [
      'st-bernard-school-board',
      'st-bernard-school-finance',
      'st-bernard-school-charters',
    ],
    utilities: ['st-bernard-port', 'st-bernard-water'],
  },
  'tangipahoa-parish': {
    government: [
      'tangipahoa-parish',
      'tangipahoa-council-packets',
      'tangipahoa-finance-packets',
      'hammond-council',
      'hammond-budget',
      'hammond-planning',
      'hammond-ordinances',
      'ponchatoula-agendas',
      'ponchatoula-minutes',
    ],
    schools: ['tangipahoa-school-board', 'tangipahoa-school-documents'],
    utilities: [
      'tangipahoa-water',
      'tangipahoa-water-agendas',
      'tangipahoa-sewer-1',
      'port-manchac',
      'port-manchac-notices',
    ],
  },
  'vermilion-parish': {
    government: [
      'vermilion-parish',
      'vermilion-police-jury-minutes',
      'vermilion-abbeville',
      'vermilion-jury-permits',
      'vermilion-abbeville-permits',
    ],
    schools: [
      'vermilion-school-board',
      'vermilion-school-documents',
      'vermilion-school-committees',
    ],
    utilities: [
      'vermilion-abbeville-port',
      'vermilion-abbeville-port-notices',
      'vermilion-twin-parish-port',
      'vermilion-freshwater',
      'vermilion-freshwater-minutes',
    ],
  },
} as const satisfies Record<Parish, Local>
export const stateScope = [
  'lpsc',
  'lpsc-u-37882',
  'lpsc-u-37425',
  'lla',
  'led-bci',
  'cpra',
  'jlcb',
  'state-bond-commission',
  'state-bond-commission-outcomes',
] as const

// Documented known gaps kept in the scope roster so archive lookups never
// break, but parked from default active runs until reliable access exists.
export const knownGapSources: Record<string, string> = {
  'livingston-planning-zoning':
    'Expiring signed storage URLs on recent agendas and minutes',
  'livingston-planning':
    'Expiring signed storage URLs on recent agendas and minutes',
  'livingston-zoning':
    'Expiring signed storage URLs on recent agendas and minutes',
  'ascension-school-board': 'District agenda portal returns HTTP 403',
  'bossier-school-finances': 'District finance page returns a browser challenge',
  'ouachita-school-board': 'District agenda index returns HTTP 403',
  'ouachita-school-minutes': 'District minutes page exceeds redirect limit',
  'ouachita-school-finance':
    'District finance resource redirect returns HTTP 403',
  'rapides-school-board':
    'District finance/board index blocks automated checks',
  'rapides-school-calendar': 'District calendar redirect returns HTTP 403',
  'plaquemines-school-meetings':
    'District meeting detail pages return HTTP 403',
  'st-bernard-school-charters':
    'District charter operations page returns HTTP 403',
  'st-bernard-school-finance':
    'District annual budget page blocks automated checks',
  'ouachita-west-monroe':
    'Legacy Agenda Center ended Sept. 2026; covered by ouachita-west-monroe-civicclerk',
}

export const KNOWN_GAP_SLUGS: ReadonlySet<string> = new Set(
  Object.keys(knownGapSources),
)

export function selectLaunchSources(library: ExtraSource[]) {
  const available = new Map(library.map((s) => [s.slug, s]))
  const selected = new Map<string, ExtraSource>()
  function add(place: string, slugs: readonly string[]) {
    for (const slug of slugs) {
      const source = available.get(slug)
      if (!source || selected.has(slug) || source.jurisdictionSlug !== place)
        throw new Error('Missing, duplicate or misplaced launch source ' + slug)
      selected.set(slug, source)
    }
  }
  for (const [place, group] of Object.entries(localScope))
    for (const slugs of Object.values(group)) add(place, slugs)
  add('louisiana', stateScope)
  return [...selected.values()]
}
