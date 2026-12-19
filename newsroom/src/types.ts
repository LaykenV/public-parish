export const MATTER_STATES = [
  'upcoming',
  'awaiting_record',
  'outcome_verified',
  'deferred',
  'withdrawn',
  'in_committee',
  'record_missing',
] as const

export type MatterState = (typeof MATTER_STATES)[number]

export const EVENT_KINDS = [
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

export type EventKind = (typeof EVENT_KINDS)[number]

export const DOC_KINDS = [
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

export type DocKind = (typeof DOC_KINDS)[number]

export const SOURCE_BASES = ['official_record', 'meeting_video'] as const

export type SourceBasis = (typeof SOURCE_BASES)[number]

export const ANCHOR_TYPES = [
  'docket',
  'ordinance',
  'resolution',
  'legistar_id',
  'contract_id',
  'parcel_case',
  'none',
] as const

export type AnchorType = (typeof ANCHOR_TYPES)[number]

export const JOB_TYPES = [
  'ingest_doc',
  'ocr_pdf',
  'hunt_outcome',
  'reconcile_video',
  'repair_source',
  'scout_body',
] as const

export type JobType = (typeof JOB_TYPES)[number]
export type V3JobType = JobType

export const QUEUE_STATUSES = [
  'queued',
  'delayed',
  'leased',
  'completed',
  'failed',
  'dead',
] as const

export type QueueStatus = (typeof QUEUE_STATUSES)[number]

export const REVIEW_VERDICTS = ['approved', 'rejected'] as const

export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number]

export const RECEIPT_CATEGORIES = [
  'taxes_fees',
  'utilities',
  'contracts_spending',
  'tax_breaks',
  'audit_waste',
  'industry_land',
  'coastal_infra',
  'other',
] as const

export type ReceiptCategory = (typeof RECEIPT_CATEGORIES)[number]

export const SOURCE_CATEGORIES = [
  'parish',
  'school_board',
  'utility',
  'audit',
  'tax_breaks',
  'budget',
  'coastal',
] as const

export type SourceCategory = (typeof SOURCE_CATEGORIES)[number]

export const SOURCE_STATUSES = ['active', 'paused', 'failing'] as const

export type SourceStatus = (typeof SOURCE_STATUSES)[number]

export const PROVIDER_FAMILIES = [
  'anthropic',
  'openai',
  'meta',
  'deepseek',
  'google',
] as const

export type ProviderFamily = (typeof PROVIDER_FAMILIES)[number]

export interface V3CheckedSource {
  name: string
  url?: string
  checkedAt: number
}

export interface V3OutcomeSource {
  label: string
  url: string
  kind: string
}

export interface V3PublicRecordsDraftInput {
  recipientName: string
  subject: string
  bodyText: string
}

export interface V3Citation {
  id: string
  sourceDocumentId: string
  contentHash: string
  quote: string
  locator: string
  url: string
  docKind: DocKind
  timestampSec?: number
}

export const MONEY_PHASES = [
  'budgeted',
  'proposed',
  'awarded',
  'paid',
  'tax_break',
  'estimated',
] as const

export type V3MoneyPhase = (typeof MONEY_PHASES)[number]

export interface MoneyBreakdownBlock {
  kind: 'money_breakdown'
  title: string
  items: Array<{
    label: string
    amountUsd: number
    amountDisplay: string
    phase: V3MoneyPhase
    citationId: string
  }>
  note?: string
}

export interface BeforeAfterBlock {
  kind: 'before_after'
  title: string
  metricLabel: string
  beforeDisplay: string
  beforeValue?: number
  afterDisplay: string
  afterValue?: number
  deltaDisplay?: string
  unit?: string
  citationId: string
}

export const VOTE_OUTCOMES = [
  'passed',
  'failed',
  'deferred',
  'withdrawn',
  'no_action',
] as const

export type V3VoteOutcome = (typeof VOTE_OUTCOMES)[number]

export const ROLL_CALL_VOTES = ['yes', 'no', 'abstain', 'absent'] as const

export type V3RollCallVote = (typeof ROLL_CALL_VOTES)[number]

export interface VoteBreakdownBlock {
  kind: 'vote_breakdown'
  outcome: V3VoteOutcome
  yes?: number
  no?: number
  abstain?: number
  absent?: number
  summary: string
  rollCall?: Array<{
    member: string
    vote: V3RollCallVote
  }>
  citationId: string
}

export type V3DecisionTimelineStepStatus =
  | 'completed'
  | 'current'
  | 'upcoming'
  | 'missing'

export interface DecisionTimelineBlock {
  kind: 'decision_timeline'
  steps: Array<{
    date?: string
    label: string
    status: V3DecisionTimelineStepStatus
    citationId?: string
  }>
}

export interface ActionWindowBlock {
  kind: 'action_window'
  actionLabel: string
  deadlineDay: string
  timeDisplay?: string
  location?: string
  howToParticipate: string
  citationId: string
}

export interface ImpactMapBlock {
  kind: 'impact_map'
  title: string
  areas: Array<{
    label: string
    jurisdictionSlug?: string
    detail?: string
  }>
  citationId: string
}

export interface MissingRecordBlock {
  kind: 'missing_record'
  expectedRecord: string
  checkedSources: V3CheckedSource[]
  nextCheckDay?: string
  publicRecordsDraftReady?: boolean
}

export type V3VisualBlock =
  | MoneyBreakdownBlock
  | BeforeAfterBlock
  | VoteBreakdownBlock
  | DecisionTimelineBlock
  | ActionWindowBlock
  | ImpactMapBlock
  | MissingRecordBlock

export const VISUAL_BLOCK_KINDS = [
  'money_breakdown',
  'before_after',
  'vote_breakdown',
  'decision_timeline',
  'action_window',
  'impact_map',
  'missing_record',
] as const

export type VisualBlockKind = V3VisualBlock['kind']

export interface V3CandidatePayload {
  matterKey: string
  slug: string
  bodySlug: string
  jurisdictionSlug: string
  category: ReceiptCategory
  title: string
  plainSummary: string
  proposedState: MatterState
  eventKind: EventKind
  eventDay: string
  scheduledDay?: string
  anchorType: AnchorType
  anchorValue?: string
  sourceBasis: SourceBasis
  citations: V3Citation[]
  visualBlocks: V3VisualBlock[]
  priorityScore: number
  priorityRationale: string
  alertRecommended: boolean
  trackerSlugs: string[]
  legacyReceiptSlugs?: string[]
  checkedSources?: V3CheckedSource[]
  missingRecordReason?: string
  publicRecordsDraft?: V3PublicRecordsDraftInput
  writerModel: string
  writerProvider: string
  harnessVersion: string
}

export interface ArchivedSourceDocument {
  sourceDocumentId: string
  bodySlug?: string
  jurisdictionSlug?: string
  docKind?: DocKind
  sourceBasis?: SourceBasis
  title: string
  url: string
  publishedDate?: string
  fetchedAt: number
  contentHash: string
  extractedText: string
  reparsedText?: string
  needsOcr?: boolean
  pdfUrl?: string
  pdfSha256?: string
  metadata?: Record<string, unknown>
}

export type NewsroomDocument = ArchivedSourceDocument

export interface ExistingMatter {
  _id?: string
  matterId: string
  matterKey: string
  slug: string
  bodySlug: string
  jurisdictionSlug: string
  category: ReceiptCategory
  title: string
  plainSummary: string
  state: MatterState
  anchorType: AnchorType
  anchorValue?: string
  scheduledDay?: string
  expectedOutcomeByDay?: string
  latestEventDay: string
  sourceBasis: SourceBasis
  priorityScore: number
  checkedSources: V3CheckedSource[]
  trackerSlugs: string[]
  expectedMinutesLagDays?: number
  graceDays?: number
  outcomeSources?: V3OutcomeSource[]
  allowedHosts?: string[]
  allowedVideoHosts?: string[]
  videoSources?: V3OutcomeSource[]
  bodyName?: string
  custodianName?: string
}

export type NewsroomMatter = ExistingMatter

export interface ReviewIssue {
  code:
    | 'unverified_quote'
    | 'figure_mismatch'
    | 'status_mismatch'
    | 'matter_link_mismatch'
    | 'visual_block_invalid'
    | 'missing_citation'
    | 'editorial_bias'
    | 'other'
  severity: 'error' | 'warning'
  message: string
  field?: string
}

export interface CleanRoomAttestationRequest {
  payloadHash: string
  evidenceHash: string
  verdict: ReviewVerdict
  reviewerProvider: string
  reviewerModel: string
  matterLinkConfirmed: boolean
  notes: string
  harnessVersion: string
}

export interface NewsroomJob {
  jobId: string
  dedupeKey?: string
  jobType: JobType
  bodySlug: string
  meetingDay?: string
  matterKey?: string
  sourceDocumentId?: string
  priority?: number
  leaseToken: string
  leaseExpiresAt: number
  attempts: number
  maxAttempts?: number
  harnessVersion?: string
  payloadJson?: string
  payload?: Record<string, unknown>
}

export interface ArchiveDocRequest {
  bodySlug: string
  url: string
  title: string
  extractedText: string
  docKind: DocKind
  publishedDate?: string
  meetingDay?: string
  matterKey?: string
  harnessVersion?: string
  priority?: number
}

export type ArchiveDocStatus = 'new' | 'amended' | 'unchanged'

export interface ArchiveDocResponse {
  sourceDocumentId: string
  contentHash: string
  status?: ArchiveDocStatus
  jobId?: string | null
  changed?: boolean
}

export interface FetchOfficialUrlResponse extends ArchiveDocResponse {
  archived?: boolean
  needsOcr?: boolean
  pdfSha256?: string
  provenance?: 'server_verified'
  finalUrl?: string
  isPdf?: boolean
  bytesLength?: number
  extractedChars?: number
}

export interface ClaimJobsRequest {
  leaseOwner: string
  limit?: number
  leaseMs?: number
}

export interface ClaimJobsResponse {
  jobs: NewsroomJob[]
}

export interface HeartbeatRequest {
  jobId: string
  leaseToken: string
  leaseMs?: number
}

export interface CompleteJobRequest {
  jobId: string
  leaseToken: string
}

export interface FailJobRequest {
  jobId: string
  leaseToken: string
  error: string
  baseBackoffMs?: number
}

export interface ListMattersRequest {
  matterKey?: string
  bodySlug?: string
  state?: MatterState
  limit?: number
}

export interface ListMattersResponse {
  matters: ExistingMatter[]
  events?: Array<Record<string, unknown>>
}

export interface GetDocRequest {
  sourceDocumentId: string
}

export interface GetDocResponse {
  document: ArchivedSourceDocument | null
}

export interface AttestResponse {
  attestationId: string
}

export interface StageReviewRequest {
  payloadHash: string
  evidenceHash: string
  candidate: V3CandidatePayload
  jobId: string
  bodySlug: string
}

export interface StageReviewResponse {
  reviewId?: string
  staged?: boolean
  status?: 'pending' | 'claimed' | 'approved' | 'rejected'
  payloadHash?: string
  evidenceHash?: string
}

export interface ReviewStatusRequest {
  payloadHash: string
  evidenceHash: string
}

export interface ReviewStatusResponse {
  status: 'pending' | 'claimed' | 'approved' | 'rejected' | 'not_found'
  verdict?: ReviewVerdict
  attestationId?: string
  reviewerProvider?: string
  reviewerModel?: string
  matterLinkConfirmed?: boolean
  notes?: string
}

export interface ClaimReviewsRequest {
  reviewerId: string
  limit?: number
  leaseMs?: number
}

export interface StagedReviewItem {
  reviewId: string
  payloadHash: string
  evidenceHash: string
  candidate: V3CandidatePayload
  jobId?: string
  bodySlug: string
  stagedAt?: number
  leaseToken?: string
}

export interface ClaimReviewsResponse {
  reviews: StagedReviewItem[]
}

export interface FetchOfficialUrlRequest {
  bodySlug: string
  url: string
  docKind: DocKind
  title?: string
  publishedDate?: string
  meetingDay?: string
  matterKey?: string
  harnessVersion?: string
  priority?: number
}

export interface CompleteOcrRequest {
  jobId: string
  leaseToken: string
  docId: string
  bodySlug: string
  expectedPdfSha256: string
  extractedText: string
  ocrEngine: string
  pageCount?: number
  harnessVersion?: string
}

export interface CompleteOcrResponse {
  ok: true
  docId: string
  enqueuedJobId?: string
  contentHash: string
}

export type WorkflowOutcome =
  | 'published'
  | 'no_actionable_items'
  | 'staged_pending_review'
  | 'rejected'

export interface WorkflowDisposition {
  outcome: WorkflowOutcome
  reasons?: string[]
  submittedCount: number
  rejectedCount: number
}

export interface SubmitCandidateRequest {
  candidate: V3CandidatePayload
  jobId: string
  leaseToken: string
}

export interface SubmitCandidateResponse {
  outcome: 'accepted' | 'rejected'
  accepted?: boolean
  matterId?: string
  eventId?: string
  correctionId?: string
  payloadHash?: string
  evidenceHash?: string
  reasons: string[]
}

export interface V3BodyContractPatch {
  slug: string
  name: string
  jurisdictionSlug: string
  category: SourceCategory
  urls: string[]
  outcomeSources: V3OutcomeSource[]
  checkIntervalHours: number
  expectedMinutesLagDays: number
  graceDays: number
  status: SourceStatus
  detectedPlatform:
    | 'legistar'
    | 'civicclerk'
    | 'boarddocs'
    | 'granicus'
    | 'pdf_directory'
    | 'youtube_channel'
    | 'rss'
    | 'html_index'
  notes: string[]
  requiresPrReview: true
}
