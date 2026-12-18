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
export const DEFAULT_BACKFILL_WINDOW_DAYS = 30
export const DEFAULT_CONTEXT_WINDOW_DAYS = 35
export const MIN_BACKFILL_WINDOW_DAYS = 1
export const MAX_BACKFILL_WINDOW_DAYS = 90

export type BackfillPolicy = {
  windowDays?: number
  contextDays?: number
  includeUndated?: boolean
  includeContext?: boolean
  paidUpcomingOnly?: boolean
  paidSinceDay?: string
}

export const validDay = isCalendarDay
export function daysFrom(day: string, offset: number): string {
  if (!validDay(day)) throw new Error('Invalid reference day.')
  return new Date(Date.parse(day) + offset * DAY_MS).toISOString().slice(0, 10)
}

export function normalizeBackfillWindowDays(windowDays?: number): number {
  if (windowDays === undefined) return DEFAULT_BACKFILL_WINDOW_DAYS
  if (
    !Number.isInteger(windowDays) ||
    windowDays < MIN_BACKFILL_WINDOW_DAYS ||
    windowDays > MAX_BACKFILL_WINDOW_DAYS
  )
    throw new Error(
      `Backfill window must be an integer between ${MIN_BACKFILL_WINDOW_DAYS} and ${MAX_BACKFILL_WINDOW_DAYS} days.`,
    )
  return windowDays
}

// Day 1 of the public window is (windowDays - 1) local calendar days before the switch.
// Imported dates with no provenance can drive discovery but never latency.
export function selectForBackfill(
  doc: Discovery,
  asOfDay: string,
  unresolved = false,
  options?: Pick<BackfillPolicy, 'windowDays' | 'contextDays'> & {
    today?: string
  },
): Infer<typeof selection> {
  const windowDays = normalizeBackfillWindowDays(options?.windowDays)
  const contextDays = options?.contextDays ?? DEFAULT_CONTEXT_WINDOW_DAYS
  const start = daysFrom(asOfDay, -(windowDays - 1))
  const previousCycle = daysFrom(start, -contextDays)
  const rawDates = [
    doc.postedDay,
    doc.revisedDay,
    doc.meetingDay,
    doc.publishedDate,
  ].filter(validDay)
  // Meeting minutes document past sessions and must never become 'upcoming'
  // due to a future-dated listing typo. On a backfill running past midnight,
  // minutes dated through the real current day still count as 'current'.
  const isMinutes = doc.recordKind === 'minutes'
  const minutesMaxDay =
    options?.today && validDay(options.today) && options.today > asOfDay
      ? options.today
      : asOfDay
  const dates = isMinutes
    ? rawDates.filter((day) => day <= minutesMaxDay)
    : rawDates
  if (!isMinutes && dates.some((day) => day > asOfDay)) return 'upcoming'
  if (dates.some((day) => day >= start)) return 'current'
  if (unresolved) return 'unresolved'
  if (!dates.length) return 'undated'
  return dates.some((day) => day >= previousCycle) ? 'context' : 'outside'
}

// By default, paid model triage/extraction runs only on recent, upcoming, and
// unresolved records. Undated and older context archives stay inspect-only
// (archive_only) unless explicitly opted in.
export function isPaidExtractionSelection(
  sel: Infer<typeof selection>,
  policy?: Pick<BackfillPolicy, 'includeUndated' | 'includeContext'>,
): boolean {
  if (sel === 'upcoming' || sel === 'current' || sel === 'unresolved')
    return true
  if (sel === 'undated') return Boolean(policy?.includeUndated)
  if (sel === 'context') return Boolean(policy?.includeContext)
  return false
}

export function archiveOnlyReason(
  sel: Infer<typeof selection>,
  policy?: Pick<BackfillPolicy, 'includeUndated' | 'includeContext'>,
): string | null {
  if (isPaidExtractionSelection(sel, policy)) return null
  if (sel === 'undated') return 'undated_archive_only'
  if (sel === 'context') return 'context_archive_only'
  return 'outside_archive_only'
}

export function paidEligibilityHold(
  version: Pick<
    Discovery,
    'publishedDate' | 'meetingDay' | 'postedDay' | 'revisedDay' | 'recordKind'
  > & { selection: Infer<typeof selection> },
  policy?: Pick<
    BackfillPolicy,
    'includeUndated' | 'includeContext' | 'paidUpcomingOnly' | 'paidSinceDay'
  >,
  options?: {
    unresolved?: boolean
    isFollowup?: boolean
    asOfDay?: string
  },
): string | null {
  const isMinutes = version.recordKind === 'minutes'
  const referenceDay =
    options?.asOfDay && validDay(options.asOfDay) ? options.asOfDay : undefined
  // Meeting minutes can never qualify as 'upcoming'. If an existing version was
  // stored with selection='upcoming' from a future typo date, treat it as
  // undated unless it carries a verified non-future date >= paidSinceDay.
  const effectiveSelection =
    isMinutes && version.selection === 'upcoming'
      ? 'undated'
      : version.selection
  if (policy?.paidUpcomingOnly) {
    return effectiveSelection === 'upcoming' ? null : 'upcoming_only_archive'
  }
  if (policy?.paidSinceDay && validDay(policy.paidSinceDay)) {
    if (effectiveSelection === 'upcoming') return null
    if (isMinutes && version.selection === 'upcoming' && !referenceDay) {
      return policy.includeUndated ? null : 'undated_archive_only'
    }
    const rawDates = [
      version.postedDay,
      version.revisedDay,
      version.meetingDay,
      version.publishedDate,
    ].filter(validDay)
    const dates =
      isMinutes && referenceDay
        ? rawDates.filter((day) => day <= referenceDay)
        : rawDates
    if (!dates.length) {
      return policy.includeUndated ? null : 'undated_archive_only'
    }
    if (!dates.some((day) => day >= policy.paidSinceDay!)) {
      return 'pre_cutover_archive_only'
    }
    if (
      effectiveSelection === 'current' ||
      effectiveSelection === 'unresolved' ||
      options?.unresolved ||
      options?.isFollowup
    ) {
      return null
    }
    return archiveOnlyReason(effectiveSelection, policy)
  }
  if (options?.unresolved || options?.isFollowup) return null
  return archiveOnlyReason(effectiveSelection, policy)
}

export function archiveOnlyForVersion(
  version: Pick<
    Discovery,
    'publishedDate' | 'meetingDay' | 'postedDay' | 'revisedDay' | 'recordKind'
  > & { selection: Infer<typeof selection> },
  policy?: Pick<
    BackfillPolicy,
    'includeUndated' | 'includeContext' | 'paidUpcomingOnly' | 'paidSinceDay'
  >,
  options?: { asOfDay?: string },
): string | null {
  return paidEligibilityHold(version, policy, options)
}

const HIGH_PRIORITY_TOPIC_RE =
  /\b(?:tax(?:es|ation)?|millage|mills?|assessment|fee|rate|utility|utilities|water|sewer|electric|gas|power|lpsc|budget|bond|million|capital outlay|contract|bid|zoning|variance|rezon(?:e|ing)|public hearing|hearing|deadline|ordinance|settlement)\b/i

export function isHighPriorityTopic(title: string, text?: string): boolean {
  return (
    HIGH_PRIORITY_TOPIC_RE.test(title) ||
    (text !== undefined && HIGH_PRIORITY_TOPIC_RE.test(text.slice(0, 1200)))
  )
}

export const ARCHIVE_ONLY_SKIP_REASONS = new Set([
  'undated_archive_only',
  'context_archive_only',
  'outside_archive_only',
  'upcoming_only_archive',
  'pre_cutover_archive_only',
])

export function shouldForceExtract(
  versionSelection: Infer<typeof selection>,
  targetUnresolved?: boolean,
  isFollowup?: boolean,
  policy?: Pick<BackfillPolicy, 'paidUpcomingOnly' | 'paidSinceDay'>,
): boolean {
  if (policy?.paidUpcomingOnly || policy?.paidSinceDay) {
    return versionSelection === 'unresolved' || Boolean(targetUnresolved)
  }
  return (
    versionSelection === 'unresolved' ||
    Boolean(targetUnresolved) ||
    Boolean(isFollowup)
  )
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
  options?: { inferDates?: boolean },
): Discovery | null {
  if (!hasValidLocation(doc.url, source) || !doc.title.trim()) return null
  const url = new URL(doc.url)
  url.hash = ''
  const recordKind = classifyDocument(doc)
  const inferDates = options?.inferDates ?? true
  const inferred = inferDates
    ? extractPublishedDate(doc.url, doc.title)
    : undefined
  const meetingDay =
    doc.meetingDay ??
    (inferDates &&
    ((source.slug === 'lpsc' &&
      /\/docs\/(?:agenda|minutes)\//i.test(doc.url)) ||
      /\/AgendaCenter\/ViewFile\//i.test(doc.url) ||
      /\b(?:scheduled for|meeting of)\b/i.test(doc.title))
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
const PROCEDURAL_LINE_NOISE =
  /^\s*(?:\[\[[^\]]+\]\]|page\s+\d+(?:\s+of\s+\d+)?)\s*$/gim

const PROCEDURAL_PREFIX = '(?:(?:\\d+[a-z]?|[ivxlcdm]+|[a-z])[.):\\-]+\\s+)?'
const PROCEDURAL_MOTION_SUFFIX =
  '(?:\\s*[—–\\-:]\\s*(?:(?:motion\\s+to\\s+(?:approve|adopt)\\s+(?:the\\s+)?(?:prior\\s+|previous\\s+)?(?:minutes|agenda)|motion\\s+to\\s+adjourn|(?:meeting\\s+)?adjourned(?:\\s+at\\s+\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?)?)?|all\\s+(?:members\\s+)?present|quorum\\s+present|none)(?:\\s*[.,;]?\\s*(?:motion\\s+(?:carried|passed|approved)|approved|carried|passed|unanimous(?:ly)?)(?:\\s+\\d+\\s*[\\-–]\\s*\\d+)?)?)\\.?|\\.?)?'

// Strict full-string allowlist of pure meeting housekeeping items.
// Matches the ENTIRE cleaned text so any extra substantive clause goes to triage.
const PROCEDURAL_EXACT = new RegExp(
  `^${PROCEDURAL_PREFIX}(?:call\\s+to\\s+order|invocation|opening\\s+prayer|prayer|moment\\s+of\\s+silence|pledge\\s+of\\s+allegiance|invocation\\s+and\\s+pledge(?:\\s+of\\s+allegiance)?|roll\\s+call(?:\\s+and\\s+quorum)?|attendance|establishment\\s+of\\s+quorum|quorum|adoption\\s+of\\s+(?:the\\s+)?agenda|approv(?:al|e)\\s+of\\s+(?:the\\s+)?agenda|approv(?:al|e)\\s+of\\s+(?:the\\s+)?(?:prior\\s+|previous\\s+)?minutes|reading\\s+and\\s+approval\\s+of\\s+(?:the\\s+)?minutes|adjourn(?:ment)?|motion\\s+to\\s+adjourn)${PROCEDURAL_MOTION_SUFFIX}$`,
  'i',
)

// $0 pre-filter for short, strictly procedural housekeeping items so routine
// opening/closing lines never hit triage or extraction. Any additional
// substantive clause or non-allowlisted phrasing goes to triage.
export function isProceduralBoilerplate(text: string): boolean {
  const cleaned = text
    .replace(PROCEDURAL_LINE_NOISE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length > 260) return false
  return PROCEDURAL_EXACT.test(cleaned)
}

const FORCED_REVIEW_PATTERN =
  /\b(?:notice\s+of\s+(?:a\s+)?(?:public\s+|zoning\s+|budget\s+)?hearing|(?:public|zoning|budget|rate|millage)\s+hearings?|hearing\s+(?:on|for|at|is\s+|was\s+|has\s+been\s+|will\s+be\s+|set|scheduled|rescheduled|cancel(?:led|ed)|postponed|deferred|continued|notice)|(?:public\s+)?(?:hearing|meeting)\s+(?:(?:is|was|has\s+been|will\s+be)\s+(?:(?:hereby|officially|temporarily|now)\s+)?)?(?:cancel(?:led|ed|lation)|reschedul(?:ed|ing)|postpon(?:ed|ement)|defer(?:red|ral)|continued)|(?:public\s+comment|written\s+comment|comment|filing|protest|objection|application)\s+deadlines?|deadlines?\s+(?:to\s+(?:comment|file|submit|apply|protest)|for\s+(?:written\s+|public\s+)?(?:comments?|filings?|protests?|objections?|applications?))|(?:public|written)\s+comment\s+period|(?:cancel(?:led|ed|lation)|reschedul(?:ed|ing)|postpon(?:ed|ement))\s+(?:of\s+)?(?:the\s+)?(?:public\s+)?(?:hearing|meeting))\b/i

// A formal decision can change local policy without a dollar figure. Require
// both the instrument and an outcome cue so a routine motion or the mere
// mention of an ordinance doesn't override the archive recommendation.
const FORMAL_ACTION =
  /\b(?:ordinance|resolution|rezoning|rate\s+case|school\s+closure)\b/i
const RESULT_CUE =
  /\b(?:adopted|approved|passed|denied|rejected|failed|deferred|withdrawn|voted)\b|\b(?:yeas?|ayes?|nays?)\s*:/i

const SCHOOL_CLOSURE =
  /\b(?:clos(?:e|ing)|shut(?:ting)? down|consolidat(?:e|ing))\s+(?:[\w.-]+\s+){0,6}(?:elementary|school|academy|campus)\b/i
const PUBLIC_SPENDING =
  /\b(?:contract|construction|purchase|appropriation|grant|budget|bond|tax|millage|rate increase)\b/i
const CEREMONIAL =
  /\bresolution\s+(?:of\s+(?:recognition|appreciation)|(?:honoring|recognizing|commending|congratulating|celebrating))\b/i

export function forceReview(text: string): boolean {
  if (RESULT_CUE.test(text)) {
    if (
      SCHOOL_CLOSURE.test(text) ||
      (PUBLIC_SPENDING.test(text) && /\$\s*\d/.test(text))
    )
      return true
    if (
      CEREMONIAL.test(text) &&
      !PUBLIC_SPENDING.test(text) &&
      !/\$|\b(?:ordinance|rezoning|rate case|school closure)\b/i.test(text)
    )
      return FORCED_REVIEW_PATTERN.test(text)
  }
  return (
    FORCED_REVIEW_PATTERN.test(text) ||
    (FORMAL_ACTION.test(text) && RESULT_CUE.test(text))
  )
}
