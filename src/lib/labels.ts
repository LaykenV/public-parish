import type {
  JurisdictionSlug,
  ReceiptCategory,
  ReceiptStatus,
} from '../../convex/validators'
import { formatAmountCompact, formatDay } from './format'

export const PLACE_LABELS: Record<JurisdictionSlug, string> = {
  louisiana: 'Statewide',
  'lafayette-parish': 'Lafayette Parish',
  'rapides-parish': 'Rapides Parish',
  'east-baton-rouge-parish': 'East Baton Rouge Parish',
}

export const PLACES = Object.keys(PLACE_LABELS) as Array<JurisdictionSlug>

// For pills, chips, and map pins, where "Parish" is noise.
export const PLACE_SHORT: Record<JurisdictionSlug, string> = {
  louisiana: 'Statewide',
  'lafayette-parish': 'Lafayette',
  'rapides-parish': 'Rapides',
  'east-baton-rouge-parish': 'East Baton Rouge',
}

// Reads a ?place= value. Anything that is not a known place is dropped.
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
