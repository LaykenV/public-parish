const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const CHICAGO_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const CHICAGO_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function chicagoTodayFromMs(now: number): string {
  return CHICAGO_DAY_FORMATTER.format(new Date(now))
}

export function isValidIsoDay(day: string): boolean {
  if (!ISO_DAY_PATTERN.test(day)) return false
  const parsed = Date.parse(`${day}T00:00:00Z`)
  if (!Number.isFinite(parsed)) return false
  return new Date(parsed).toISOString().slice(0, 10) === day
}

export function addDaysIso(day: string, days: number): string {
  const base = Date.parse(`${day}T00:00:00Z`)
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10)
}

// Computes the exact UTC epoch ms corresponding to 12:00:00 America/Chicago
// on the given YYYY-MM-DD calendar day (18:00 UTC during CST, 17:00 UTC during CDT).
export function chicagoNoonMs(isoDay: string): number {
  const guessMs = Date.parse(`${isoDay}T18:00:00Z`)
  const parts = CHICAGO_PARTS_FORMATTER.formatToParts(new Date(guessMs))
  const readPart = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0')
  const localAtGuessAsUtc = Date.UTC(
    readPart('year'),
    readPart('month') - 1,
    readPart('day'),
    readPart('hour'),
    readPart('minute'),
    readPart('second'),
  )
  const desiredLocalAsUtc = Date.parse(`${isoDay}T12:00:00Z`)
  return guessMs + (desiredLocalAsUtc - localAtGuessAsUtc)
}

export function computeNextOutcomeCheckAt(
  scheduledDay: string,
  now: number,
): number {
  const baseDay = isValidIsoDay(scheduledDay)
    ? scheduledDay
    : chicagoTodayFromMs(now)
  const day0 = chicagoNoonMs(baseDay)
  const day3 = chicagoNoonMs(addDaysIso(baseDay, 3))
  const day7 = chicagoNoonMs(addDaysIso(baseDay, 7))
  for (const milestone of [day0, day3, day7]) {
    if (milestone > now) return milestone
  }
  const weeksElapsed = Math.floor((now - day7) / (7 * DAY_MS)) + 1
  const nextDay = addDaysIso(baseDay, 7 + weeksElapsed * 7)
  const nextMilestone = chicagoNoonMs(nextDay)
  if (nextMilestone > now) return nextMilestone
  return chicagoNoonMs(addDaysIso(nextDay, 7))
}
