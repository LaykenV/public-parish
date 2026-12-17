import { onBaseMeeting, extractPublishedDate } from '../sources/adapters'
import { isCalendarDay } from '../../src/lib/chicago-day'
import type { Infer } from 'convex/values'
import type { FoundDocument } from '../sources/adapters'
import { hostAllowed } from '../sources/http'
import { isBossierAdminDocument } from '../sources/registry'
import type { SourceConfig } from '../sources/registry'
import type { discovered, documentKind, selection } from './tables'

export type Discovery = Infer<typeof discovered>
// HTTP validators describe the attachment bytes. A clerk can correct the
// notice or the meeting date on the listing without replacing those bytes.
export function sameListingContext(
  previous: Discovery & { inferredMeetingDay?: boolean },
  current: Discovery,
) {
  return (
    previous.title === current.title &&
    previous.url === current.url &&
    previous.publishedDate === current.publishedDate &&
    previous.officialId === current.officialId &&
    (previous.inferredMeetingDay ? undefined : previous.meetingDay) ===
      current.meetingDay &&
    previous.postedDay === current.postedDay &&
    previous.revisedDay === current.revisedDay &&
    previous.recordKind === current.recordKind
  )
}

const DAY_MS = 86_400_000

export const validDay = isCalendarDay
export function daysFrom(day: string, offset: number): string {
  if (!validDay(day)) throw new Error('Invalid reference day.')
  return new Date(Date.parse(day) + offset * DAY_MS).toISOString().slice(0, 10)
}

// Day 1 of the public window is 29 local calendar days before the switch.
// Imported dates with no provenance can drive discovery but never latency.
export function selectForBackfill(
  doc: Discovery,
  asOfDay: string,
  unresolved = false,
): Infer<typeof selection> {
  const start = daysFrom(asOfDay, -29)
  const previousCycle = daysFrom(start, -35)
  const dates = [
    doc.postedDay,
    doc.revisedDay,
    doc.meetingDay,
    doc.publishedDate,
  ].filter(validDay)
  if (dates.some((day) => day > asOfDay)) return 'upcoming'
  if (dates.some((day) => day >= start)) return 'current'
  if (unresolved) return 'unresolved'
  if (!dates.length) return 'undated'
  return dates.some((day) => day >= previousCycle) ? 'context' : 'outside'
}

export function classifyDocument(doc: Discovery): Infer<typeof documentKind> {
  if (doc.recordKind) return doc.recordKind
  const location = new URL(doc.url).pathname
  const name = location.split('/').pop() ?? ''
  const label = (name + ' ' + doc.title).replace(/(?:%20|_|\+)+/g, ' ')
  if (
    /\/ViewFile\/Minutes\//i.test(location) ||
    /\b(?:minutes|proceedings|official actions)\b/i.test(label)
  )
    return 'minutes'
  if (
    /\/ViewFile\/Agenda\//i.test(location) ||
    /\b(?:agenda|notice|hearing packet)\b/i.test(label)
  )
    return 'agenda'
  if (/\b(?:signed|issued|final) order\b/i.test(label)) return 'order'
  return 'other'
}

function hasValidLocation(url: string, source: SourceConfig) {
  if (url.length > 4096 || !hostAllowed(url, source.allowedHosts)) return false
  const location = new URL(url)
  return !location.username && !location.password && !location.port
}

// Strip fragments only. A query parameter can be the official document ID.
export function toDiscovery(
  source: SourceConfig,
  doc: FoundDocument & Partial<Discovery>,
): Discovery | null {
  if (!hasValidLocation(doc.url, source) || !doc.title.trim()) return null
  const url = new URL(doc.url)
  url.hash = ''
  const recordKind = classifyDocument(doc)
  const inferred = extractPublishedDate(doc.url, doc.title)
  const meetingDay =
    doc.meetingDay ??
    ((source.slug === 'lpsc' &&
      /\/docs\/(?:agenda|minutes)\//i.test(doc.url)) ||
    /\/AgendaCenter\/ViewFile\//i.test(doc.url) ||
    /\b(?:scheduled for|meeting of)\b/i.test(doc.title)
      ? inferred
      : undefined)
  // 'publishedDate' was historically also used for meeting and file dates.
  // Keep that hint separate from a known posting date.
  const hint = doc.publishedDate ?? inferred
  return {
    url: url.href,
    title: doc.title.trim().slice(0, 1024),
    recordKind,
    ...(validDay(hint) && { publishedDate: hint }),
    ...(validDay(meetingDay) && { meetingDay }),
    ...(validDay(doc.postedDay) && { postedDay: doc.postedDay }),
    ...(validDay(doc.revisedDay) && { revisedDay: doc.revisedDay }),
    ...(doc.officialId && { officialId: doc.officialId.slice(0, 300) }),
  }
}

export function authority(
  sourceSlug: string,
  listingKey: string,
  doc: Discovery,
): string {
  if (
    sourceSlug.startsWith('plaquemines-') &&
    (/\bport(?:,? harbor| district| meeting| authority|,? harbour)\b/i.test(
      doc.title,
    ) ||
      sourceSlug.includes('port'))
  )
    return 'plaquemines-port'
  if (sourceSlug === 'plaquemines-hearings') return 'plaquemines-parish'
  if (sourceSlug === 'state-bond-commission-outcomes')
    return 'state-bond-commission'
  if (sourceSlug === 'rapides-school-calendar') return 'rapides-school-board'
  if (sourceSlug === 'monroe-city-school-schedule')
    return 'monroe-city-school-board'
  if (sourceSlug === 'rapides-parish')
    return listingKey.endsWith(':0') ? 'alexandria-city' : 'rapides-police-jury'
  if (sourceSlug === 'east-baton-rouge-parish')
    return listingKey.endsWith(':0') ? 'ebr-metro' : 'ebr-planning'
  if (sourceSlug === 'bossier-city' && isBossierAdminDocument(doc))
    return 'bossier-administrative'
  if (sourceSlug === 'bossier-police-jury') {
    if (/\b(?:waterworks|cwsd)\b/i.test(doc.title + ' ' + doc.url))
      return 'bossier-water'
    if (/finance/i.test(doc.title + ' ' + doc.url)) return 'bossier-finance'
  }
  if (sourceSlug === 'lafayette-parish') {
    const meeting = onBaseMeeting(doc.title)
    if (meeting) return meeting.body
    if (/\bC[OR]-\d/i.test(doc.title)) return 'lafayette-city'
    if (/\bP[OR]-\d/i.test(doc.title)) return 'lafayette-parish-council'
    if (/\bJ[OR]-\d/i.test(doc.title)) return 'lafayette-joint'
  }
  if (
    sourceSlug === 'orleans-parish' &&
    !/^city council\s+(?:agenda|minutes)/i.test(doc.title)
  ) {
    return (
      'orleans-' +
      doc.title
        .split(/ (?:agenda|minutes)\b/i)[0]
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 100)
    )
  }
  if (/^lpsc(?:-|$)/.test(sourceSlug)) return 'lpsc'
  return sourceSlug
}

export function officialKey(doc: Discovery, body: string): string {
  const url = new URL(doc.url)
  const civic =
    /\/AgendaCenter\/ViewFile\/(Agenda|Minutes)\/_(\d{8})-(\d+)\/?$/i.exec(
      url.pathname,
    )
  const id =
    doc.officialId ?? (civic && !url.search ? 'civic:' + civic[3] : undefined)
  const kind = classifyDocument(doc)
  const supplement = /\b(?:supplement(?:al)?|addendum)\b/i.test(
    doc.title + ' ' + url.pathname.replaceAll('_', ' '),
  )
  // Without an item identifier, do not collapse supplements or multiple
  // undifferentiated records from the same meeting into the main file.
  return JSON.stringify([
    body,
    kind,
    id && kind !== 'other' && !supplement ? id : doc.url,
  ])
}
export function forceReview(text: string): boolean {
  return /\b(?:hearing|vot(?:e|ed|ing)|adopted|approved|denied|motion carried|motion passed|withdrawn|withdrawal|cancel(?:led|ed|lation)|defer(?:red|ral)|amend(?:ed|ment)|rescheduled|correction|deadline|public comment)\b/i.test(
    text,
  )
}
