import type { FunctionReturnType } from 'convex/server'

import type { api } from '../../../convex/_generated/api'
import type {
  V3AnchorType,
  V3CheckedSource,
  V3Citation,
  V3CorrectionKind,
  V3DocKind,
  V3EventKind,
  V3MatterState,
  V3MoneyPhase,
  V3SourceBasis,
  V3VisualBlock,
} from '../../../convex/v3/validators'
import { formatCalendarDay, isCalendarDay } from '../../lib/chicago-day'
import { formatTimestamp } from '../../lib/format'

export type {
  V3AnchorType,
  V3CheckedSource,
  V3Citation,
  V3CorrectionKind,
  V3DocKind,
  V3EventKind,
  V3MatterState,
  V3MoneyPhase,
  V3SourceBasis,
  V3VisualBlock,
}

export type V3FeedItem = FunctionReturnType<
  typeof api.v3.public.listFeed
>[number]
export type V3MatterSummary = FunctionReturnType<
  typeof api.v3.public.listAwaitingResults
>[number]
export type V3MissingRecordsResult = FunctionReturnType<
  typeof api.v3.public.listMissingRecords
>
export type V3MatterDetail = NonNullable<
  FunctionReturnType<typeof api.v3.public.getMatterBySlug>
>
export type V3MatterEvent = V3MatterDetail['events'][number]
export type V3Correction = V3MatterDetail['corrections'][number]
export type V3BodySummary = NonNullable<V3MatterDetail['body']>
export type V3NewsroomStatus = FunctionReturnType<
  typeof api.v3.public.studioNewsroomStatus
>
export type V3CutoverConfig = FunctionReturnType<
  typeof api.v3.public.getCutoverConfig
>

export const MONEY_PHASE_LABELS: Record<V3MoneyPhase, string> = {
  budgeted: 'Budgeted',
  proposed: 'Proposed',
  awarded: 'Awarded',
  paid: 'Paid',
  tax_break: 'Tax break',
  estimated: 'Estimated',
}

export const DOC_KIND_LABELS: Record<V3DocKind, string> = {
  agenda: 'Official agenda',
  minutes: 'Official minutes',
  ordinance: 'Ordinance',
  resolution: 'Resolution',
  contract: 'Contract',
  payment: 'Payment record',
  audit: 'Audit report',
  order: 'Official order',
  notice: 'Public notice',
  video_transcript: 'Meeting video · minutes pending',
  other: 'Official record',
}

export const ANCHOR_TYPE_LABELS: Record<V3AnchorType, string> = {
  docket: 'Docket',
  ordinance: 'Ordinance',
  resolution: 'Resolution',
  legistar_id: 'Item',
  contract_id: 'Contract',
  parcel_case: 'Case',
  none: '',
}

export const EVENT_KIND_LABELS: Record<V3EventKind, string> = {
  notice: 'Public notice',
  hearing_scheduled: 'Hearing scheduled',
  referred: 'Sent to committee',
  voted: 'Vote recorded',
  adopted: 'Adopted',
  denied: 'Denied',
  deferred: 'Deferred',
  withdrawn: 'Withdrawn',
  contract_awarded: 'Contract awarded',
  payment_recorded: 'Payment recorded',
  audit_finding: 'Audit finding',
  correction: 'Correction',
  missing_record: 'Official record missing',
}

export const CORRECTION_KIND_LABELS: Record<V3CorrectionKind, string> = {
  video_to_minutes: 'Updated from official minutes',
  date_fix: 'Date correction',
  fact_fix: 'Fact correction',
  status_fix: 'Status correction',
}

const centralTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeStyle: 'short',
  timeZone: 'America/Chicago',
})

export function formatIsoDay(day: string | undefined): string | null {
  if (!day) return null
  return isCalendarDay(day) ? formatCalendarDay(day) : day
}

export function formatCentralTimestamp(timestamp: number): string {
  return `${formatTimestamp(timestamp)} at ${centralTimeFormatter.format(timestamp)} Central`
}

export function formatAnchor(
  anchorType: V3AnchorType,
  anchorValue?: string,
): string | null {
  if (anchorType === 'none' || !anchorValue?.trim()) return null
  const prefix = ANCHOR_TYPE_LABELS[anchorType]
  const clean = anchorValue.trim()
  if (!prefix) return clean
  return clean.toLowerCase().startsWith(prefix.toLowerCase())
    ? clean
    : `${prefix} ${clean}`
}

export function formatVideoTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0
    ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}`
    : `${pad(minutes)}:${pad(secs)}`
}

export function formatBodySlug(bodySlug: string): string {
  return bodySlug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => {
      const upper = word.toUpperCase()
      if (['LPSC', 'DOTD', 'LLA', 'LED', 'BESE', 'EBR', 'JPPSS'].includes(upper))
        return upper
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}
