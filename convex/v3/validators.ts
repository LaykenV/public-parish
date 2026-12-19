import { literals } from 'convex-helpers/validators'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

import { jurisdictionSlug, receiptCategory } from '../validators'

export const MIN_FEED_PRIORITY_SCORE = 65
export const MIN_WEEKLY_ALERT_PRIORITY_SCORE = 65
export const MIN_INSTANT_ALERT_PRIORITY_SCORE = 80

export const V3_MATTER_STATES = [
  'upcoming',
  'awaiting_record',
  'outcome_verified',
  'deferred',
  'withdrawn',
  'in_committee',
  'record_missing',
] as const
export const v3MatterState = literals(...V3_MATTER_STATES)
export type V3MatterState = Infer<typeof v3MatterState>

export const V3_EVENT_KINDS = [
  'notice',
  'hearing_scheduled',
  'referred',
  'voted',
  'adopted',
  'denied',
  'deferred',
  'withdrawn',
  'contract_awarded',
  'payment_recorded',
  'audit_finding',
  'correction',
  'missing_record',
] as const
export const v3EventKind = literals(...V3_EVENT_KINDS)
export type V3EventKind = Infer<typeof v3EventKind>

export const V3_DOC_KINDS = [
  'agenda',
  'minutes',
  'ordinance',
  'resolution',
  'contract',
  'payment',
  'audit',
  'order',
  'notice',
  'video_transcript',
  'other',
] as const
export const v3DocKind = literals(...V3_DOC_KINDS)
export type V3DocKind = Infer<typeof v3DocKind>

export const V3_DOC_PROVENANCES = [
  'server_verified',
  'server_verified_ocr',
  'worker_supplied',
] as const
export const v3DocProvenance = literals(...V3_DOC_PROVENANCES)
export type V3DocProvenance = Infer<typeof v3DocProvenance>

export const V3_SOURCE_BASIS = ['official_record', 'meeting_video'] as const
export const v3SourceBasis = literals(...V3_SOURCE_BASIS)
export type V3SourceBasis = Infer<typeof v3SourceBasis>

export const V3_ANCHOR_TYPES = [
  'docket',
  'ordinance',
  'resolution',
  'legistar_id',
  'contract_id',
  'parcel_case',
  'none',
] as const
export const v3AnchorType = literals(...V3_ANCHOR_TYPES)
export type V3AnchorType = Infer<typeof v3AnchorType>

export const V3_JOB_TYPES = [
  'ingest_doc',
  'ocr_pdf',
  'hunt_outcome',
  'reconcile_video',
  'repair_source',
  'scout_body',
] as const
export const v3JobType = literals(...V3_JOB_TYPES)
export type V3JobType = Infer<typeof v3JobType>

export const V3_QUEUE_STATUSES = [
  'queued',
  'delayed',
  'leased',
  'completed',
  'failed',
  'dead',
] as const
export const v3QueueStatus = literals(...V3_QUEUE_STATUSES)
export type V3QueueStatus = Infer<typeof v3QueueStatus>

export const V3_REVIEW_VERDICTS = ['approved', 'rejected'] as const
export const v3ReviewVerdict = literals(...V3_REVIEW_VERDICTS)
export type V3ReviewVerdict = Infer<typeof v3ReviewVerdict>

export const V3_CORRECTION_KINDS = [
  'video_to_minutes',
  'date_fix',
  'fact_fix',
  'status_fix',
] as const
export const v3CorrectionKind = literals(...V3_CORRECTION_KINDS)
export type V3CorrectionKind = Infer<typeof v3CorrectionKind>

export const V3_PRR_STATUSES = [
  'draft',
  'sent',
  'fulfilled',
  'dismissed',
] as const
export const v3PrrStatus = literals(...V3_PRR_STATUSES)
export type V3PrrStatus = Infer<typeof v3PrrStatus>

export const V3_GATE_OUTCOMES = ['accepted', 'rejected'] as const
export const v3GateOutcome = literals(...V3_GATE_OUTCOMES)
export type V3GateOutcome = Infer<typeof v3GateOutcome>

export const V3_READER_MODES = ['v2', 'v3'] as const
export const v3ReaderMode = literals(...V3_READER_MODES)
export type V3ReaderMode = Infer<typeof v3ReaderMode>

export const V3_PENDING_REVIEW_STATUSES = [
  'pending',
  'claimed',
  'attested',
  'rejected',
] as const
export const v3PendingReviewStatus = literals(...V3_PENDING_REVIEW_STATUSES)
export type V3PendingReviewStatus = Infer<typeof v3PendingReviewStatus>

export const v3AnyDocumentId = v.union(
  v.id('sourceDocuments'),
  v.id('v3WorkerDocuments'),
)
export type V3AnyDocumentId = Infer<typeof v3AnyDocumentId>

export const V3_ALERTS_MODES = ['paused', 'v3_live'] as const
export const v3AlertsMode = literals(...V3_ALERTS_MODES)
export type V3AlertsMode = Infer<typeof v3AlertsMode>

export const v3CheckedSource = v.object({
  name: v.string(),
  url: v.optional(v.string()),
  checkedAt: v.number(),
})
export type V3CheckedSource = Infer<typeof v3CheckedSource>

export const v3OutcomeSource = v.object({
  label: v.string(),
  url: v.string(),
  kind: v.string(),
})
export type V3OutcomeSource = Infer<typeof v3OutcomeSource>

export const v3PublicRecordsDraftInput = v.object({
  recipientName: v.string(),
  subject: v.string(),
  bodyText: v.string(),
})
export type V3PublicRecordsDraftInput = Infer<typeof v3PublicRecordsDraftInput>

export const v3Citation = v.object({
  id: v.string(),
  sourceDocumentId: v3AnyDocumentId,
  contentHash: v.string(),
  quote: v.string(),
  locator: v.string(),
  url: v.string(),
  docKind: v3DocKind,
  timestampSec: v.optional(v.number()),
})
export type V3Citation = Infer<typeof v3Citation>

export const v3MoneyPhase = literals(
  'budgeted',
  'proposed',
  'awarded',
  'paid',
  'tax_break',
  'estimated',
)
export type V3MoneyPhase = Infer<typeof v3MoneyPhase>

export const v3MoneyBreakdownBlock = v.object({
  kind: v.literal('money_breakdown'),
  title: v.string(),
  items: v.array(
    v.object({
      label: v.string(),
      amountUsd: v.number(),
      amountDisplay: v.string(),
      phase: v3MoneyPhase,
      citationId: v.string(),
    }),
  ),
  note: v.optional(v.string()),
})

export const v3BeforeAfterBlock = v.object({
  kind: v.literal('before_after'),
  title: v.string(),
  metricLabel: v.string(),
  beforeDisplay: v.string(),
  beforeValue: v.optional(v.number()),
  afterDisplay: v.string(),
  afterValue: v.optional(v.number()),
  deltaDisplay: v.optional(v.string()),
  unit: v.optional(v.string()),
  citationId: v.string(),
})

export const v3VoteOutcome = literals(
  'passed',
  'failed',
  'deferred',
  'withdrawn',
  'no_action',
)
export const v3RollCallVote = literals('yes', 'no', 'abstain', 'absent')

export const v3VoteBreakdownBlock = v.object({
  kind: v.literal('vote_breakdown'),
  outcome: v3VoteOutcome,
  yes: v.optional(v.number()),
  no: v.optional(v.number()),
  abstain: v.optional(v.number()),
  absent: v.optional(v.number()),
  summary: v.string(),
  rollCall: v.optional(
    v.array(
      v.object({
        member: v.string(),
        vote: v3RollCallVote,
      }),
    ),
  ),
  citationId: v.string(),
})

export const v3DecisionTimelineStepStatus = literals(
  'completed',
  'current',
  'upcoming',
  'missing',
)

export const v3DecisionTimelineBlock = v.object({
  kind: v.literal('decision_timeline'),
  steps: v.array(
    v.object({
      date: v.optional(v.string()),
      label: v.string(),
      status: v3DecisionTimelineStepStatus,
      citationId: v.optional(v.string()),
    }),
  ),
})

export const v3ActionWindowBlock = v.object({
  kind: v.literal('action_window'),
  actionLabel: v.string(),
  deadlineDay: v.string(),
  timeDisplay: v.optional(v.string()),
  location: v.optional(v.string()),
  howToParticipate: v.string(),
  citationId: v.string(),
})

export const v3ImpactMapBlock = v.object({
  kind: v.literal('impact_map'),
  title: v.string(),
  areas: v.array(
    v.object({
      label: v.string(),
      jurisdictionSlug: v.optional(jurisdictionSlug),
      detail: v.optional(v.string()),
    }),
  ),
  citationId: v.string(),
})

export const v3MissingRecordBlock = v.object({
  kind: v.literal('missing_record'),
  expectedRecord: v.string(),
  checkedSources: v.array(v3CheckedSource),
  nextCheckDay: v.optional(v.string()),
  publicRecordsDraftReady: v.optional(v.boolean()),
})

export const v3VisualBlock = v.union(
  v3MoneyBreakdownBlock,
  v3BeforeAfterBlock,
  v3VoteBreakdownBlock,
  v3DecisionTimelineBlock,
  v3ActionWindowBlock,
  v3ImpactMapBlock,
  v3MissingRecordBlock,
)
export type V3VisualBlock = Infer<typeof v3VisualBlock>

export const v3CandidatePayload = v.object({
  matterKey: v.string(),
  slug: v.string(),
  bodySlug: v.string(),
  jurisdictionSlug,
  category: receiptCategory,
  title: v.string(),
  plainSummary: v.string(),
  proposedState: v3MatterState,
  eventKind: v3EventKind,
  eventDay: v.string(),
  scheduledDay: v.optional(v.string()),
  anchorType: v3AnchorType,
  anchorValue: v.optional(v.string()),
  sourceBasis: v3SourceBasis,
  citations: v.array(v3Citation),
  visualBlocks: v.array(v3VisualBlock),
  priorityScore: v.number(),
  priorityRationale: v.string(),
  alertRecommended: v.boolean(),
  trackerSlugs: v.array(v.string()),
  legacyReceiptSlugs: v.optional(v.array(v.string())),
  checkedSources: v.optional(v.array(v3CheckedSource)),
  missingRecordReason: v.optional(v.string()),
  publicRecordsDraft: v.optional(v3PublicRecordsDraftInput),
  writerModel: v.string(),
  writerProvider: v.string(),
  harnessVersion: v.string(),
})
export type V3CandidatePayload = Infer<typeof v3CandidatePayload>
