import { literals } from 'convex-helpers/validators'
import type { Infer, PropertyValidators } from 'convex/values'
import { v } from 'convex/values'

// One home for the closed sets and shapes that the schema, the model JSON
// Schemas, and the TypeScript types all read. Change a value here and all
// three move together.

// All 64 parishes, A to Z by name. A slug here means residents can follow
// the parish. It does not mean a source covers it: see sources/registry.ts.
export const PARISH_SLUGS = [
  'acadia-parish',
  'allen-parish',
  'ascension-parish',
  'assumption-parish',
  'avoyelles-parish',
  'beauregard-parish',
  'bienville-parish',
  'bossier-parish',
  'caddo-parish',
  'calcasieu-parish',
  'caldwell-parish',
  'cameron-parish',
  'catahoula-parish',
  'claiborne-parish',
  'concordia-parish',
  'de-soto-parish',
  'east-baton-rouge-parish',
  'east-carroll-parish',
  'east-feliciana-parish',
  'evangeline-parish',
  'franklin-parish',
  'grant-parish',
  'iberia-parish',
  'iberville-parish',
  'jackson-parish',
  'jefferson-parish',
  'jefferson-davis-parish',
  'lafayette-parish',
  'lafourche-parish',
  'lasalle-parish',
  'lincoln-parish',
  'livingston-parish',
  'madison-parish',
  'morehouse-parish',
  'natchitoches-parish',
  'orleans-parish',
  'ouachita-parish',
  'plaquemines-parish',
  'pointe-coupee-parish',
  'rapides-parish',
  'red-river-parish',
  'richland-parish',
  'sabine-parish',
  'st-bernard-parish',
  'st-charles-parish',
  'st-helena-parish',
  'st-james-parish',
  'st-john-the-baptist-parish',
  'st-landry-parish',
  'st-martin-parish',
  'st-mary-parish',
  'st-tammany-parish',
  'tangipahoa-parish',
  'tensas-parish',
  'terrebonne-parish',
  'union-parish',
  'vermilion-parish',
  'vernon-parish',
  'washington-parish',
  'webster-parish',
  'west-baton-rouge-parish',
  'west-carroll-parish',
  'west-feliciana-parish',
  'winn-parish',
] as const

// `louisiana` is the statewide bucket, not a parish.
export const JURISDICTION_SLUGS = ['louisiana', ...PARISH_SLUGS] as const
export const jurisdictionSlug = literals(...JURISDICTION_SLUGS)
export type JurisdictionSlug = Infer<typeof jurisdictionSlug>

// Special follow targetKey meaning "every jurisdiction: statewide + all 64
// parishes", so "All Louisiana" stays one follow row as more parishes launch.
export const ALL_JURISDICTIONS_KEY = 'all' as const

export const documentFetchMethod = literals('direct_pdf', 'firecrawl')
export type DocumentFetchMethod = Infer<typeof documentFetchMethod>

export const SOURCE_CATEGORIES = [
  'parish',
  'school_board',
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
  'denied',
  'completed',
  'audit_finding',
  'ongoing',
] as const
export const receiptStatus = literals(...RECEIPT_STATUSES)
export type ReceiptStatus = Infer<typeof receiptStatus>

// What each status means. Residents see the status, so the extraction model
// and the reviewer both read these same words. A status describes the one
// decision or finding the receipt is about. "approved" is only a yes; a no
// lands on "denied".
export const RECEIPT_STATUS_DEFINITIONS: Record<ReceiptStatus, string> = {
  proposed:
    'not decided yet, with no vote scheduled, including an item set only for a public hearing',
  upcoming_vote:
    'a vote or final action is scheduled or possible on an upcoming agenda and has not happened yet',
  approved:
    'adopted or authorized: a body voted yes, an official signed it, or an agency or court granted it',
  denied:
    'turned down: a body voted no, or an official, agency, or court refused or denied it',
  completed:
    'already finished or carried out, such as a completed project or past-period report',
  audit_finding: "an auditor's finding or report",
  ongoing:
    'under way and not finished, such as construction, an announced multi-year project, an open investigation, or a running contract',
}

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

// What each signal means. The extraction model picks signals from these and
// the reviewer checks each one against the same words.
export const HEAT_SIGNAL_DEFINITIONS: Record<HeatSignal, string> = {
  utility_rate_hike: 'a utility rate or bill increase',
  tax_break_over_1m: 'ITEP or another tax break worth $1 million or more',
  auditor_finding: 'a state auditor finding of fraud, waste, or mismanagement',
  tax_or_millage_increase: 'a new or higher tax or millage',
  mega_industrial_deal: 'a huge industrial or data-center deal',
  contract_over_100k: 'a contract worth $100,000 or more',
  budget: 'a government budget or a change to one',
  controversial_rezoning: 'a rezoning the record shows people dispute',
  infrastructure_project: 'drainage, roads, bridges, or coastal work',
  pay_raise: 'a pay raise for officials or public workers',
  routine:
    'routine business, such as plat approvals, proclamations, minor permits, or appointments',
}

// Signals with a dollar threshold. Code keeps one only when the receipt
// states an amount at or over it.
export const HEAT_SIGNAL_MINIMUM_USD: Partial<Record<HeatSignal, number>> = {
  tax_break_over_1m: 1_000_000,
  contract_over_100k: 100_000,
}

// A receipt joins a tracker when one of its rules matches: every part the
// rule names holds. See trackerLinks.matchTrackers.
export const trackerRule = v.object({
  source: v.optional(v.string()),
  category: v.optional(receiptCategory),
  phrases: v.optional(v.array(v.string())),
})
export type TrackerRule = Infer<typeof trackerRule>

// 'both' gets instant alerts and the Monday roundup.
export const followCadence = literals('instant', 'weekly', 'both')
export type FollowCadence = Infer<typeof followCadence>

export const MATTER_CHANGES = ['date', 'outcome', 'correction'] as const
export const matterChanges = v.array(literals(...MATTER_CHANGES))
export type MatterChange = (typeof MATTER_CHANGES)[number]

const placeOrTracker = v.object({
  targetType: literals('jurisdiction', 'tracker'),
  targetKey: v.string(),
})
const matter = v.object({
  targetType: v.literal('matter'),
  targetKey: v.string(),
  changes: matterChanges,
})
export const followTargetType = v.union(
  placeOrTracker.fields.targetType,
  matter.fields.targetType,
)

// Keep the original shape for every parish, tracker and outstanding code.
// Only a question can carry change preferences. Its label comes from the
// approved public read, never from the signup form.
export function followTargetWith<T extends PropertyValidators>(fields: T) {
  return v.union(placeOrTracker.extend(fields), matter.extend(fields))
}
export function storedFollowWith<T extends PropertyValidators>(fields: T) {
  return v.union(
    placeOrTracker.extend(fields),
    matter.extend({ question: v.string() }).extend(fields),
  )
}

export const emailSubscriberState = literals(
  'pending',
  'verified',
  'unsubscribed',
)

export const emailDeliveryKind = literals(
  'verification',
  'instant_alert',
  'weekly_roundup',
  'ask_reply',
  'unsubscribe_confirmation',
)
export const emailDeliveryStatus = literals('queued', 'sent', 'failed')

// What happened to a reply that reached the alerts inbox.
export const inboundEmailOutcome = literals(
  'ignored',
  'rate_limited',
  'queued',
  'replied',
  'unsubscribed',
  'failed',
)

export const spendingScope = literals('sources', 'ask')
export type SpendingScope = Infer<typeof spendingScope>

export const modelRole = literals(
  'MODEL_PRIMARY',
  'MODEL_STANDARD',
  'MODEL_REVIEW',
  'MODEL_DECISION',
)
export type ModelRole = Infer<typeof modelRole>

// Keep legacy ai_gateway / direct_openai values in the validator so stored
// historical aiUsageLogs rows continue to pass schema checks.
export const aiRoute = literals(
  'direct_gemini',
  'openrouter',
  'ai_gateway',
  'direct_openai',
)
export type AiRoute = Infer<typeof aiRoute>

export const aiPurpose = literals(
  'document_triage',
  'receipt_extraction',
  'receipt_review',
  'ask_answer',
  'tracker_maintenance',
)
export type AiPurpose = Infer<typeof aiPurpose>

export const aiCallOutcome = literals(
  'reserved',
  'success',
  // The provider says a model this role may not run served the call.
  'unexpected_model',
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
// The model returns only the quote. Code finds its page or section in the
// record (see receipts/locators.ts) and adds the URL.
export const citationDraft = v.object({
  quote: v.string(),
})

export const videoBeat = v.object({
  text: v.string(),
  citationIndex: v.number(),
})

// Keep the source wording, including any cap or estimate. These rows are
// examples of spending in the record and need not add up to a total.
const spendingItem = v.object({
  amount: v.string(),
  label: v.string(),
  citationIndex: v.number(),
})

export const receiptDraft = v.object({
  headline: v.string(),
  category: receiptCategory,
  // Two to four sentences on what is happening, who is involved, and what
  // the dollars mean, all from the record. The reviewer checks it like a
  // bullet.
  plainEnglishSummary: v.string(),
  tldrBullets: v.array(v.string()),
  moneyImpact: v.object({
    items: v.array(spendingItem),
    amountUsd: v.union(v.number(), v.null()),
    summary: v.string(),
  }),
  // null when the record names no affected group.
  whoIsAffected: v.union(v.string(), v.null()),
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
    // null when the record states no consequence to build an angle on.
    angle: v.union(v.string(), v.null()),
  }),
})
export type ReceiptDraft = Infer<typeof receiptDraft>

// Stored shapes. Optional instead of nullable, plus the citation's page or
// section and URL, which code fills from the stored document instead of
// trusting the model.
export const storedCitation = v.object({
  quote: v.string(),
  pageOrSection: v.string(),
  url: v.string(),
})

export const storedMoneyImpact = v.object({
  items: v.optional(v.array(spendingItem)),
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
  angle: v.optional(v.string()),
})
