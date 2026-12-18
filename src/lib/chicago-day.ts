// Louisiana calendar days, independent of the reader's or server's time zone.
const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function chicagoDay(now: number = Date.now()): string {
  const parts = calendar.formatToParts(now)
  const value = (type: string) =>
    parts.find((part) => part.type === type)!.value
  return [value('year'), value('month'), value('day')].join('-')
}

// Date.parse rolls Feb. 30 into March. An invalid day is an unknown date.
export function isCalendarDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return (
    Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
  )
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

export function formatCalendarDay(date: string): string {
  const [year, month, day] = date.split('-')
  return `${MONTHS[Number(month) - 1]} ${Number(day)}, ${year}`
}
