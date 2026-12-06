import { literals } from 'convex-helpers/validators'
import type { Infer } from 'convex/values'
import { v } from 'convex/values'

// One home for the closed sets and shapes that the schema, the model JSON
// Schemas, and the TypeScript types all read. Change a value here and all
// three move together.

export const JURISDICTION_SLUGS = [
  'louisiana',
  'lafayette-parish',
  'rapides-parish',
  'east-baton-rouge-parish',
] as const
export const jurisdictionSlug = literals(...JURISDICTION_SLUGS)
export type JurisdictionSlug = Infer<typeof jurisdictionSlug>

export const SOURCE_CATEGORIES = [
  'parish',
  'utility',
  'audit',
  'tax_breaks',
  'budget',
  'coastal',
] as const
export const sourceCategory = literals(...SOURCE_CATEGORIES)

export const sourceStatus = literals('active', 'paused', 'failing')

export const sourceDocumentStatus = literals(
  'fetched',
  'extracting',
  'extracted',
  'no_receipts',
  'failed',
)

export const ingestionRunStatus = literals('running', 'succeeded', 'failed')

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
export const receiptCategory = literals(...RECEIPT_CATEGORIES)
export type ReceiptCategory = Infer<typeof receiptCategory>

export const RECEIPT_STATUSES = [
  'proposed',
  'upcoming_vote',
  'approved',
  'audit_finding',
  'ongoing',
] as const
export const receiptStatus = literals(...RECEIPT_STATUSES)

export const filmedStatus = literals('unfilmed', 'queued', 'filmed', 'skipped')

export const reviewState = literals('pending', 'verified', 'flagged')
export type ReviewState = Infer<typeof reviewState>

// Rubric signals for citizenHeatScore. Each one sits in a band. The strongest
// signal on a receipt sets the band its score must fall inside.
export const HEAT_SIGNAL_BANDS = {
  utility_rate_hike: { min: 80, max: 100 },
  tax_break_over_1m: { min: 80, max: 100 },
  auditor_finding: { min: 80, max: 100 },
  tax_or_millage_increase: { min: 80, max: 100 },
  mega_industrial_deal: { min: 80, max: 100 },
  contract_over_100k: { min: 50, max: 79 },
  budget: { min: 50, max: 79 },
  controversial_rezoning: { min: 50, max: 79 },
  infrastructure_project: { min: 50, max: 79 },
  pay_raise: { min: 50, max: 79 },
  routine: { min: 1, max: 49 },
} as const
export type HeatSignal = keyof typeof HEAT_SIGNAL_BANDS
export const HEAT_SIGNALS = Object.keys(HEAT_SIGNAL_BANDS) as [
  HeatSignal,
  ...HeatSignal[],
]
export const heatSignal = literals(...HEAT_SIGNALS)

export const followTargetType = literals('jurisdiction', 'tracker')
export const followCadence = literals('instant', 'weekly')
export type FollowCadence = Infer<typeof followCadence>

export const emailSubscriberState = literals(
  'pending',
  'verified',
  'unsubscribed',
)

export const emailDeliveryKind = literals(
  'verification',
  'instant_alert',
  'weekly_roundup',
)
export const emailDeliveryStatus = literals('queued', 'sent', 'failed')

export const spendingScope = literals('sources', 'ask')
export type SpendingScope = Infer<typeof spendingScope>

export const modelRole = literals('MODEL_PRIMARY', 'MODEL_REVIEW')
export type ModelRole = Infer<typeof modelRole>

export const aiRoute = literals('ai_gateway', 'direct_openai')
export type AiRoute = Infer<typeof aiRoute>

export const aiPurpose = literals('receipt_extraction', 'receipt_review')
export type AiPurpose = Infer<typeof aiPurpose>

export const aiCallOutcome = literals(
  'reserved',
  'success',
  'refusal',
  'response_truncated',
  'content_filtered',
  'missing_content',
  'malformed_json',
  'schema_invalid',
  'gateway_unavailable',
  'http_transient',
  'http_permanent',
  'network_error',
)
export type AiCallOutcome = Infer<typeof aiCallOutcome>

export const sourceReportCategory = literals(
  'wrong_fact',
  'wrong_dollar_amount',
  'broken_citation',
  'newer_document',
  'other',
)

// The receipt draft the extraction model returns. Strict JSON Schema needs
// every key present, so values the document may not state are nullable here
// and become optional fields when stored.
export const citationDraft = v.object({
  quote: v.string(),
  pageOrSection: v.string(),
})

export const videoBeat = v.object({
  text: v.string(),
  citationIndex: v.number(),
})

export const receiptDraft = v.object({
  headline: v.string(),
  category: receiptCategory,
  tldrBullets: v.array(v.string()),
  moneyImpact: v.object({
    amountUsd: v.union(v.number(), v.null()),
    summary: v.string(),
  }),
  whoIsAffected: v.string(),
  status: receiptStatus,
  nextDeadline: v.object({
    date: v.union(v.string(), v.null()),
    action: v.union(v.string(), v.null()),
  }),
  citizenHeatScore: v.number(),
  heatSignals: v.array(heatSignal),
  heatReason: v.string(),
  citations: v.array(citationDraft),
  videoBrief: v.object({
    hook: v.string(),
    beats: v.array(videoBeat),
    angle: v.string(),
  }),
})
export type ReceiptDraft = Infer<typeof receiptDraft>

// Stored shapes. Optional instead of nullable, plus the citation URL, which
// code fills from the stored document instead of trusting the model.
export const storedCitation = v.object({
  quote: v.string(),
  pageOrSection: v.string(),
  url: v.string(),
})

export const storedMoneyImpact = v.object({
  amountUsd: v.optional(v.number()),
  summary: v.string(),
})

export const storedNextDeadline = v.object({
  date: v.optional(v.string()),
  action: v.optional(v.string()),
})

export const storedVideoBrief = v.object({
  hook: v.string(),
  beats: v.array(videoBeat),
  angle: v.string(),
})
