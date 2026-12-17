const whole = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})
const withCents = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const upToTwoPlaces = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
})

// A reviewed amount shows exactly as verified: cents whenever it has a
// fractional part, for any sign. -0.49 is "-$0.49", never "-$0".
export function formatAmount(amountUsd: number): string {
  return Number.isInteger(amountUsd)
    ? whole.format(amountUsd)
    : withCents.format(amountUsd)
}

const UNITS = [
  { size: 1_000_000_000, word: 'billion' },
  { size: 1_000_000, word: 'million' },
] as const

// "$265 million" or "$49.3 million" only when that loses nothing at two
// decimal places. Anything else shows the exact amount.
export function formatAmountShort(amountUsd: number): string {
  const size = Math.abs(amountUsd)
  const unit = UNITS.find((candidate) => size >= candidate.size)
  if (unit && Number.isInteger(size) && size % (unit.size / 100) === 0) {
    const sign = amountUsd < 0 ? '-' : ''
    return `${sign}$${upToTwoPlaces.format(size / unit.size)} ${unit.word}`
  }
  return formatAmount(amountUsd)
}

const COMPACT_UNITS = [
  { size: 1_000_000_000, letter: 'B' },
  { size: 1_000_000, letter: 'M' },
  { size: 1_000, letter: 'K' },
] as const

// "$388.7M", "$1.2B", "$320K". For totals across receipts, where a rounded
// figure is the honest one. A single receipt's amount uses formatAmountShort.
export function formatAmountCompact(amountUsd: number): string {
  const size = Math.abs(amountUsd)
  const unit = COMPACT_UNITS.find((candidate) => size >= candidate.size)
  // Under $1,000 the exact amount shows, so a $10.50 toll never reads $11.
  if (!unit) return formatAmount(amountUsd)
  // Round down, so a total never reads higher than it is.
  const scaled = Math.floor((size / unit.size) * 10) / 10
  const sign = amountUsd < 0 ? '-' : ''
  return `${sign}$${scaled.toFixed(1).replace(/\.0$/, '')}${unit.letter}`
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

export function formatDay(year: number, monthIndex: number, day: number) {
  return `${MONTHS[monthIndex]} ${day}, ${year}`
}

// "Dec 4, 2026" in the reader's own time zone.
export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  return formatDay(date.getFullYear(), date.getMonth(), date.getDate())
}

// "3 hours ago" or "2 days ago". Studio only.
export function formatRelative(timestamp: number, now: number): string {
  const minutes = Math.round((now - timestamp) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return `${Math.round(hours / 24)} days ago`
}

// Odd parts contain the figures highlighted in receipt and email headlines.
export function splitHeadline(text: string) {
  return text.split(
    /(\$[\d,]+(?:\.\d+)?(?: (?:billion|million|thousand)|[BMK])?|[\d.]+(?:-mill\b|%))/gi,
  )
}
