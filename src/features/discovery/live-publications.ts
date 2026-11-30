import { useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'

import { api } from '../../../convex/_generated/api'
import type {
  AreaSlug,
  IssueCardData,
  LifecycleState,
  ResultRowData,
} from './contracts'

export type PublishedDecision = FunctionReturnType<
  typeof api.resident.discovery.listPublishedDecisions
>[number]

export type PublishedIssue = FunctionReturnType<
  typeof api.resident.evidence.listPublishedIssues
>[number]

export function usePublishedDecisions(
  enabled: boolean,
  areas?: AreaSlug[],
  body?: string,
  city?: string,
  bodies?: string[],
) {
  return useQuery(
    api.resident.discovery.listPublishedDecisions,
    enabled ? { areas, body, city, bodies } : 'skip',
  )
}

export function usePublishedIssues(
  enabled: boolean,
  areas?: AreaSlug[],
  body?: string,
  city?: string,
  bodies?: string[],
) {
  return useQuery(
    api.resident.evidence.listPublishedIssues,
    enabled ? { areas, body, city, bodies, today: localDay() } : 'skip',
  )
}

/** Calendar day passed by discovery clients, retained for API compatibility. */
export function localDay(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

/**
 * The calendar day a date names, as `YYYY-MM-DD`. Reads an ISO date, or a
 * date a source printed in full, such as "August 26, 2026" or "September 29,
 * 2026, at Noon". Issue next-action dates are stored as the source printed
 * them. Anything else, such as "at Noon" or an abbreviated month, has no day
 * it can read.
 */
export function calendarDay(
  date: string | null | undefined,
): string | undefined {
  const iso = date?.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
  if (iso) return iso
  const printed = date?.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})(?!\d)/)
  if (!printed) return undefined
  const month = MONTH_NAMES.indexOf(printed[1].toLowerCase()) + 1
  const day = Number(printed[2])
  if (month === 0 || day < 1 || day > 31) return undefined
  return `${printed[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** True when a date's calendar day, as the source printed it, is before today. */
export function isPastDay(
  date: string | null | undefined,
  today: string,
): boolean {
  const day = calendarDay(date)
  return day !== undefined && day < today
}

/**
 * A "Scheduled" label is only true until its date. After that, Public Parish
 * knows only that the date passed and it has published no later record.
 */
export function stateOnDay<TState extends string>(
  state: TState,
  date: string | null | undefined,
  today: string,
): TState | 'Date passed' {
  return state === 'Scheduled' && isPastDay(date, today) ? 'Date passed' : state
}

/**
 * The date a scheduled decision is scheduled for, when the record can tell.
 * An agenda schedules its items for its own meeting. Minutes can schedule a
 * later hearing, and no field carries that later date. So only an agenda
 * record gets its meeting date here. Any other source, or an unknown one,
 * gets no date and keeps "Scheduled".
 */
export function agendaMeetingDate(
  sourceKind: string | null | undefined,
  meetingAt: string | null | undefined,
): string | undefined {
  return sourceKind === 'agenda' ? (meetingAt ?? undefined) : undefined
}

export function issueEvidenceNote(issue: {
  decisionCount: number
  coverageStatus: string
  sourceChecksPaused?: boolean
}): string {
  const records = `Built from ${issue.decisionCount} linked official decision ${issue.decisionCount === 1 ? 'record' : 'records'}.`
  if (issue.sourceChecksPaused || issue.coverageStatus === 'paused') {
    return `${records} Source checks for this body are paused.`
  }
  if (issue.coverageStatus === 'degraded') {
    return `${records} Some source checks for this body are incomplete.`
  }
  return records
}

export function toIssueCard(
  issue: PublishedIssue,
  today: string = localDay(),
): IssueCardData | null {
  const placeSlug = issue.placeSlug === 'louisiana' ? 'louisiana' : toAreaSlug(issue.placeSlug)
  if (!placeSlug) return null
  const nextAt = issue.nextKnownAction?.at ?? undefined
  const nextPassed = isPastDay(nextAt, today)

  return {
    body: issue.bodyName,
    evidence: {
      checked: new Date(issue.evidenceCheckedAt).toISOString(),
      note: issueEvidenceNote(issue),
      status:
        issue.mode === 'full' ? 'Evidence available' : 'Limited information',
    },
    href: `/issues/${encodeURIComponent(issue.slug)}`,
    latestOutcome:
      nextAt && nextPassed
        ? { date: nextAt, label: 'Date passed' }
        : !nextAt && issue.latestMeetingAt
          ? { date: issue.latestMeetingAt, label: 'Latest record' }
          : undefined,
    nextDate:
      nextAt && !nextPassed
        ? { date: nextAt, label: 'Next known action' }
        : undefined,
    place: issue.placeName,
    placeSlug,
    slug: issue.slug,
    state: stateOnDay(toIssueLifecycleState(issue.lifecycleState), nextAt, today),
    title: issue.title,
    topics: issue.topics,
    // The strongest cited consequence; the cited summary stands in when no
    // consequence factor is supported.
    whyMatter: issue.whyItMatters?.text ?? issue.summary,
  }
}

export function toDecisionCard(
  decision: PublishedDecision,
  today: string = localDay(),
): IssueCardData | null {
  const placeSlug = decision.placeSlug === 'louisiana' ? 'louisiana' : toAreaSlug(decision.placeSlug)
  if (!placeSlug) return null

  return {
    body: decision.bodyName,
    evidence: {
      checked: new Date(decision.source.retrievedAt).toISOString(),
      note:
        decision.mode === 'limited'
          ? 'The accepted source supports the title, government body, and official source. Other details remain unpublished.'
          : undefined,
      status:
        decision.mode === 'full' ? 'Evidence available' : 'Limited information',
    },
    href: `/decisions/${encodeURIComponent(decision.recordKey)}`,
    latestOutcome: outcomeDate(decision),
    nextDate: nextDate(decision),
    place: decision.placeName,
    placeSlug,
    primaryActionLabel: 'View decision',
    showSecondaryActions: false,
    slug: decision.recordKey,
    state: stateOnDay(
      toLifecycleState(decision.lifecycleState),
      agendaMeetingDate(decision.source.sourceKind, decision.meetingAt),
      today,
    ),
    title: decision.title,
    topics: [],
    whyMatter: decision.summary ?? undefined,
  }
}

export function toDecisionRow(
  decision: PublishedDecision,
  today: string = localDay(),
): ResultRowData {
  return {
    body: decision.bodyName,
    date: decision.meetingAt ?? undefined,
    href: `/decisions/${encodeURIComponent(decision.recordKey)}`,
    id: decision.sourceRecordId,
    kind: 'Decision record',
    place: decision.placeName,
    sourceStatus:
      decision.mode === 'full' ? 'Evidence available' : 'Limited information',
    state: stateOnDay(
      toLifecycleState(decision.lifecycleState),
      agendaMeetingDate(decision.source.sourceKind, decision.meetingAt),
      today,
    ),
    title: decision.title,
  }
}

export function toLifecycleState(
  state: PublishedDecision['lifecycleState'],
): LifecycleState {
  switch (state) {
    case 'proposed':
      return 'Developing'
    case 'scheduled':
      return 'Scheduled'
    case 'amended':
    case 'implementing':
      return 'In progress'
    case 'postponed':
      return 'Postponed'
    case 'decided':
      return 'Decided'
    case 'completed':
      return 'Completed'
    case 'canceled':
      return 'Canceled'
    case 'discovered':
    case 'unknown':
    case null:
      return 'Status not stated'
  }
}

export function toIssueLifecycleState(
  state: PublishedIssue['lifecycleState'],
): LifecycleState {
  switch (state) {
    case 'developing':
      return 'Developing'
    case 'scheduled':
      return 'Scheduled'
    case 'active':
      return 'In progress'
    case 'postponed':
      return 'Postponed'
    case 'decided':
      return 'Decided'
    case 'complete':
      return 'Completed'
    case 'canceled':
      return 'Canceled'
    case 'unknown':
    case null:
      return 'Status not stated'
    default:
      return 'Status not stated'
  }
}

function nextDate(
  decision: PublishedDecision,
): IssueCardData['nextDate'] | undefined {
  if (!decision.meetingAt) return undefined
  if (
    decision.lifecycleState === 'decided' ||
    decision.lifecycleState === 'completed' ||
    decision.lifecycleState === 'canceled' ||
    decision.lifecycleState === 'postponed'
  ) {
    return undefined
  }
  return { date: decision.meetingAt, label: 'Meeting' }
}

function outcomeDate(
  decision: PublishedDecision,
): IssueCardData['latestOutcome'] | undefined {
  if (!decision.meetingAt) return undefined
  if (
    decision.lifecycleState !== 'decided' &&
    decision.lifecycleState !== 'completed' &&
    decision.lifecycleState !== 'canceled' &&
    decision.lifecycleState !== 'postponed'
  ) {
    return undefined
  }
  return { date: decision.meetingAt, label: 'Meeting record' }
}

function toAreaSlug(slug: string): AreaSlug | null {
  if (
    slug === 'lafayette-parish' ||
    slug === 'east-baton-rouge-parish' ||
    slug === 'rapides-parish'
  ) {
    return slug
  }
  return null
}
