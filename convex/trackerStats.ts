import type { ReceiptStatus } from './validators'

// Small formatters for tracker labels. The site has its own copies in
// src/lib; these run inside Convex.

export const STATUS_WORDS: Record<ReceiptStatus, string> = {
  proposed: 'Proposed',
  upcoming_vote: 'Vote coming',
  approved: 'Approved',
  denied: 'Denied',
  completed: 'Completed',
  audit_finding: 'Audit finding',
  ongoing: 'Ongoing',
}

const COMPACT_UNITS = [
  { size: 1_000_000_000, letter: 'B' },
  { size: 1_000_000, letter: 'M' },
  { size: 1_000, letter: 'K' },
] as const

// "$57M", "$1.2B", "$320K", "$900". Rounds down, so a total never reads
// higher than it is.
export function compactUsd(amountUsd: number): string {
  const size = Math.abs(amountUsd)
  const unit = COMPACT_UNITS.find((candidate) => size >= candidate.size)
  if (!unit) return `$${Math.floor(size).toLocaleString('en-US')}`
  const scaled = Math.floor((size / unit.size) * 10) / 10
  return `$${scaled.toFixed(1).replace(/\.0$/, '')}${unit.letter}`
}

const MONTHS = [
  'Jan.',
  'Feb.',
  'March',
  'April',
  'May',
  'June',
  'July',
  'Aug.',
  'Sept.',
  'Oct.',
  'Nov.',
  'Dec.',
]

// "March 3, 2027" from "2027-03-03". Anything else comes back as it was.
export function formatDeadlineDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return date
  const month = MONTHS[Number(match[2]) - 1] as string | undefined
  return month === undefined
    ? date
    : `${month} ${Number(match[3])}, ${match[1]}`
}
