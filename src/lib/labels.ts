import type {
  ALL_JURISDICTIONS_KEY as ConvexAllJurisdictionsKey,
  JurisdictionSlug,
  ReceiptCategory,
  ReceiptStatus,
} from '../../convex/validators'
import { formatAmountCompact, formatDay } from './format'

// Matches ALL_JURISDICTIONS_KEY in convex/validators.ts without pulling
// Convex's runtime schema validator helpers into the browser bundle.
export const ALL_JURISDICTIONS_KEY: typeof ConvexAllJurisdictionsKey = 'all'

// For pills, chips, and map pins, where "Parish" is noise.
export const PLACE_SHORT: Record<JurisdictionSlug, string> = {
  louisiana: 'Statewide',
  'acadia-parish': 'Acadia',
  'allen-parish': 'Allen',
  'ascension-parish': 'Ascension',
  'assumption-parish': 'Assumption',
  'avoyelles-parish': 'Avoyelles',
  'beauregard-parish': 'Beauregard',
  'bienville-parish': 'Bienville',
  'bossier-parish': 'Bossier',
  'caddo-parish': 'Caddo',
  'calcasieu-parish': 'Calcasieu',
  'caldwell-parish': 'Caldwell',
  'cameron-parish': 'Cameron',
  'catahoula-parish': 'Catahoula',
  'claiborne-parish': 'Claiborne',
  'concordia-parish': 'Concordia',
  'de-soto-parish': 'De Soto',
  'east-baton-rouge-parish': 'East Baton Rouge',
  'east-carroll-parish': 'East Carroll',
  'east-feliciana-parish': 'East Feliciana',
  'evangeline-parish': 'Evangeline',
  'franklin-parish': 'Franklin',
  'grant-parish': 'Grant',
  'iberia-parish': 'Iberia',
  'iberville-parish': 'Iberville',
  'jackson-parish': 'Jackson',
  'jefferson-parish': 'Jefferson',
  'jefferson-davis-parish': 'Jefferson Davis',
  'lafayette-parish': 'Lafayette',
  'lafourche-parish': 'Lafourche',
  'lasalle-parish': 'LaSalle',
  'lincoln-parish': 'Lincoln',
  'livingston-parish': 'Livingston',
  'madison-parish': 'Madison',
  'morehouse-parish': 'Morehouse',
  'natchitoches-parish': 'Natchitoches',
  'orleans-parish': 'Orleans',
  'ouachita-parish': 'Ouachita',
  'plaquemines-parish': 'Plaquemines',
  'pointe-coupee-parish': 'Pointe Coupee',
  'rapides-parish': 'Rapides',
  'red-river-parish': 'Red River',
  'richland-parish': 'Richland',
  'sabine-parish': 'Sabine',
  'st-bernard-parish': 'St. Bernard',
  'st-charles-parish': 'St. Charles',
  'st-helena-parish': 'St. Helena',
  'st-james-parish': 'St. James',
  'st-john-the-baptist-parish': 'St. John the Baptist',
  'st-landry-parish': 'St. Landry',
  'st-martin-parish': 'St. Martin',
  'st-mary-parish': 'St. Mary',
  'st-tammany-parish': 'St. Tammany',
  'tangipahoa-parish': 'Tangipahoa',
  'tensas-parish': 'Tensas',
  'terrebonne-parish': 'Terrebonne',
  'union-parish': 'Union',
  'vermilion-parish': 'Vermilion',
  'vernon-parish': 'Vernon',
  'washington-parish': 'Washington',
  'webster-parish': 'Webster',
  'west-baton-rouge-parish': 'West Baton Rouge',
  'west-carroll-parish': 'West Carroll',
  'west-feliciana-parish': 'West Feliciana',
  'winn-parish': 'Winn',
}

// Statewide and all 64 parishes, whether or not a source covers them yet.
export const PLACES = Object.keys(PLACE_SHORT) as Array<JurisdictionSlug>

export const PLACE_LABELS = Object.fromEntries(
  PLACES.map((slug) => [
    slug,
    slug === 'louisiana' ? PLACE_SHORT[slug] : `${PLACE_SHORT[slug]} Parish`,
  ]),
) as Record<JurisdictionSlug, string>

// Human-readable name for any jurisdiction follow targetKey, including the
// first-class 'all' key for All Louisiana alerts.
export function followPlaceLabel(targetKey: string): string {
  if (targetKey === 'all') return 'All Louisiana (statewide & every parish)'
  const place = PLACES.find((slug) => slug === targetKey)
  return place ? PLACE_LABELS[place] : targetKey
}

// Reads a ?place= value. Anything that is not Statewide or a parish is
// dropped.
export function parsePlace(value: unknown): JurisdictionSlug | undefined {
  return (PLACES as Array<unknown>).includes(value)
    ? (value as JurisdictionSlug)
    : undefined
}

export const CATEGORY_LABELS: Record<ReceiptCategory, string> = {
  taxes_fees: 'Taxes and fees',
  utilities: 'Utility bills',
  contracts_spending: 'Contracts and spending',
  tax_breaks: 'Tax breaks',
  audit_waste: 'Audits and waste',
  industry_land: 'Industry and land',
  coastal_infra: 'Coast, roads and drainage',
  other: 'Other',
}

// The order the topic bar draws categories in. Each keeps one color (the
// --color-cat-* tokens in styles.css) under every filter.
export const CATEGORY_ORDER: Array<ReceiptCategory> = [
  'utilities',
  'tax_breaks',
  'taxes_fees',
  'contracts_spending',
  'audit_waste',
  'industry_land',
  'coastal_infra',
  'other',
]

export const CATEGORY_COLORS: Record<ReceiptCategory, string> = {
  utilities: 'var(--color-cat-utilities)',
  tax_breaks: 'var(--color-cat-tax-breaks)',
  taxes_fees: 'var(--color-cat-taxes-fees)',
  contracts_spending: 'var(--color-cat-contracts-spending)',
  audit_waste: 'var(--color-cat-audit-waste)',
  industry_land: 'var(--color-cat-industry-land)',
  coastal_infra: 'var(--color-cat-coastal-infra)',
  other: 'var(--color-cat-other)',
}

const CATEGORIES = Object.keys(CATEGORY_LABELS) as Array<ReceiptCategory>

// Reads a ?topic= value. Anything that is not a known category is dropped.
export function parseCategory(value: unknown): ReceiptCategory | undefined {
  return (CATEGORIES as Array<unknown>).includes(value)
    ? (value as ReceiptCategory)
    : undefined
}

export const STATUS_LABELS: Record<ReceiptStatus, string> = {
  proposed: 'Proposed',
  upcoming_vote: 'Vote coming',
  approved: 'Approved',
  denied: 'Denied',
  completed: 'Completed',
  audit_finding: 'Audit finding',
  ongoing: 'Ongoing',
}

// Where a receipt sits on the path to a decision. Audit findings and
// ongoing items are not on that path and return null.
export const DECISION_STEPS = ['Proposed', 'Vote coming', 'Decided'] as const

export function decisionStep(status: ReceiptStatus): 0 | 1 | 2 | null {
  if (status === 'proposed') return 0
  if (status === 'upcoming_vote') return 1
  if (status === 'approved' || status === 'denied') return 2
  return null
}

// "$57M tracked · 2 receipts", "6 receipts", or null when nothing is linked
// yet. Dollars come from the overview query, which counts a repeated figure
// once.
export function describeTracked(
  stats: { receipts: number; dollars: number } | undefined,
): string | null {
  if (!stats || stats.receipts === 0) return null
  const count = `${stats.receipts} ${stats.receipts === 1 ? 'receipt' : 'receipts'}`
  return stats.dollars > 0
    ? `${formatAmountCompact(stats.dollars)} tracked · ${count}`
    : count
}

export type HeatTag = { label: string; tone: 'alert' | 'muted' } | null

// Heat 80 and up: utility hikes, big tax breaks, audit findings, new taxes.
export const MAJOR_HEAT = 80

export function isMajor(score: number): boolean {
  return score >= MAJOR_HEAT
}

// The raw score shows only in the studio. Readers see a tag at the ends.
export function heatTag(score: number): HeatTag {
  if (isMajor(score)) return { label: 'Major', tone: 'alert' }
  if (score < 50) return { label: 'Routine', tone: 'muted' }
  return null
}

export type Deadline =
  { kind: 'upcoming'; text: string } | { kind: 'past'; text: string } | null

// Parses YYYY-MM-DD by its parts, so no time zone shifts the day.
function parseDay(value: string | undefined) {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!match) return null
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ]
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

// `today` is the reader's local date as YYYY-MM-DD.
export function describeDeadline(
  deadline: { date?: string; action?: string },
  today: string,
): Deadline {
  const action = deadline.action?.trim() ?? ''
  const day = parseDay(deadline.date)
  if (!day) return action ? { kind: 'upcoming', text: action } : null
  const when = formatDay(day.year, day.month - 1, day.day)
  const text = action ? `${when}: ${action}` : when
  return (deadline.date ?? '') >= today
    ? { kind: 'upcoming', text }
    : { kind: 'past', text: `Was set for ${text}` }
}

export function localToday(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

// The public inbox for questions, deletion requests, and error reports.
export const CONTACT_EMAIL = 'public-parish-reports@agentmail.to'
