import type {
  JurisdictionSlug,
  ReceiptCategory,
  ReceiptStatus,
} from '../../convex/validators'
import { formatDay } from './format'

export const PLACE_LABELS: Record<JurisdictionSlug, string> = {
  louisiana: 'Statewide',
  'lafayette-parish': 'Lafayette Parish',
  'rapides-parish': 'Rapides Parish',
  'east-baton-rouge-parish': 'East Baton Rouge Parish',
}

export const PLACES = Object.keys(PLACE_LABELS) as Array<JurisdictionSlug>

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

export const STATUS_LABELS: Record<ReceiptStatus, string> = {
  proposed: 'Proposed',
  upcoming_vote: 'Vote coming',
  approved: 'Approved',
  denied: 'Denied',
  audit_finding: 'Audit finding',
  ongoing: 'Ongoing',
}

export type HeatTag = { label: string; tone: 'alert' | 'muted' } | null

// The raw score shows only in the studio. Readers see a tag at the ends.
export function heatTag(score: number): HeatTag {
  if (score >= 80) return { label: 'Major', tone: 'alert' }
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
