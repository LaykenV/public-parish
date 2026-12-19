import {
  ANCHOR_TYPES,
  DOC_KINDS,
  EVENT_KINDS,
  MATTER_STATES,
  MONEY_PHASES,
  RECEIPT_CATEGORIES,
  ROLL_CALL_VOTES,
  SOURCE_BASES,
  VISUAL_BLOCK_KINDS,
  VOTE_OUTCOMES,
} from '../types.js'
import type {
  V3CandidatePayload,
  V3DecisionTimelineStepStatus,
} from '../types.js'

const TIMELINE_STEP_STATUSES: ReadonlyArray<V3DecisionTimelineStepStatus> = [
  'completed',
  'current',
  'upcoming',
  'missing',
]

const ISO_DAY_REGEX = /^\d{4}-\d{2}-\d{2}$/

const V3_CHECKED_SOURCE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'checkedAt'],
  properties: {
    name: { type: 'string', minLength: 1 },
    url: { type: 'string', minLength: 1 },
    checkedAt: { type: 'number' },
  },
}

const V3_PUBLIC_RECORDS_DRAFT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['recipientName', 'subject', 'bodyText'],
  properties: {
    recipientName: { type: 'string', minLength: 1 },
    subject: { type: 'string', minLength: 1 },
    bodyText: { type: 'string', minLength: 1 },
  },
}

export const V3_CITATION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'sourceDocumentId',
    'contentHash',
    'quote',
    'locator',
    'url',
    'docKind',
  ],
  properties: {
    id: { type: 'string', minLength: 1 },
    sourceDocumentId: { type: 'string', minLength: 1 },
    contentHash: { type: 'string', minLength: 1 },
    quote: { type: 'string', minLength: 1 },
    locator: { type: 'string', minLength: 1 },
    url: { type: 'string', minLength: 1 },
    docKind: { type: 'string', enum: [...DOC_KINDS] },
    timestampSec: { type: 'number', minimum: 0 },
  },
}

const MONEY_BREAKDOWN_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'title', 'items'],
  properties: {
    kind: { const: 'money_breakdown' },
    title: { type: 'string', minLength: 1 },
    items: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'amountUsd', 'amountDisplay', 'phase', 'citationId'],
        properties: {
          label: { type: 'string', minLength: 1 },
          amountUsd: { type: 'number' },
          amountDisplay: { type: 'string', minLength: 1 },
          phase: { type: 'string', enum: [...MONEY_PHASES] },
          citationId: { type: 'string', minLength: 1 },
        },
      },
    },
    note: { type: 'string' },
  },
}

const BEFORE_AFTER_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'kind',
    'title',
    'metricLabel',
    'beforeDisplay',
    'afterDisplay',
    'citationId',
  ],
  properties: {
    kind: { const: 'before_after' },
    title: { type: 'string', minLength: 1 },
    metricLabel: { type: 'string', minLength: 1 },
    beforeDisplay: { type: 'string', minLength: 1 },
    beforeValue: { type: 'number' },
    afterDisplay: { type: 'string', minLength: 1 },
    afterValue: { type: 'number' },
    deltaDisplay: { type: 'string' },
    unit: { type: 'string' },
    citationId: { type: 'string', minLength: 1 },
  },
}

const VOTE_BREAKDOWN_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'outcome', 'summary', 'citationId'],
  properties: {
    kind: { const: 'vote_breakdown' },
    outcome: { type: 'string', enum: [...VOTE_OUTCOMES] },
    yes: { type: 'number', minimum: 0 },
    no: { type: 'number', minimum: 0 },
    abstain: { type: 'number', minimum: 0 },
    absent: { type: 'number', minimum: 0 },
    summary: { type: 'string', minLength: 1 },
    rollCall: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['member', 'vote'],
        properties: {
          member: { type: 'string', minLength: 1 },
          vote: { type: 'string', enum: [...ROLL_CALL_VOTES] },
        },
      },
    },
    citationId: { type: 'string', minLength: 1 },
  },
}

const DECISION_TIMELINE_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'steps'],
  properties: {
    kind: { const: 'decision_timeline' },
    steps: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'status'],
        properties: {
          date: { type: 'string' },
          label: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: [...TIMELINE_STEP_STATUSES] },
          citationId: { type: 'string', minLength: 1 },
        },
      },
    },
  },
}

const ACTION_WINDOW_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'kind',
    'actionLabel',
    'deadlineDay',
    'howToParticipate',
    'citationId',
  ],
  properties: {
    kind: { const: 'action_window' },
    actionLabel: { type: 'string', minLength: 1 },
    deadlineDay: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    timeDisplay: { type: 'string' },
    location: { type: 'string' },
    howToParticipate: { type: 'string', minLength: 1 },
    citationId: { type: 'string', minLength: 1 },
  },
}

const IMPACT_MAP_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'title', 'areas', 'citationId'],
  properties: {
    kind: { const: 'impact_map' },
    title: { type: 'string', minLength: 1 },
    areas: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label'],
        properties: {
          label: { type: 'string', minLength: 1 },
          jurisdictionSlug: { type: 'string', minLength: 1 },
          detail: { type: 'string' },
        },
      },
    },
    citationId: { type: 'string', minLength: 1 },
  },
}

const MISSING_RECORD_BLOCK_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'expectedRecord', 'checkedSources'],
  properties: {
    kind: { const: 'missing_record' },
    expectedRecord: { type: 'string', minLength: 1 },
    checkedSources: {
      type: 'array',
      items: V3_CHECKED_SOURCE_JSON_SCHEMA,
    },
    nextCheckDay: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    publicRecordsDraftReady: { type: 'boolean' },
  },
}

export const V3_VISUAL_BLOCK_JSON_SCHEMA: Record<string, unknown> = {
  anyOf: [
    MONEY_BREAKDOWN_BLOCK_SCHEMA,
    BEFORE_AFTER_BLOCK_SCHEMA,
    VOTE_BREAKDOWN_BLOCK_SCHEMA,
    DECISION_TIMELINE_BLOCK_SCHEMA,
    ACTION_WINDOW_BLOCK_SCHEMA,
    IMPACT_MAP_BLOCK_SCHEMA,
    MISSING_RECORD_BLOCK_SCHEMA,
  ],
}

const CANDIDATE_DRAFT_PROPERTIES: Record<string, unknown> = {
  matterKey: { type: 'string', minLength: 1 },
  slug: { type: 'string', minLength: 1 },
  bodySlug: { type: 'string', minLength: 1 },
  jurisdictionSlug: { type: 'string', minLength: 1 },
  category: { type: 'string', enum: [...RECEIPT_CATEGORIES] },
  title: { type: 'string', minLength: 1 },
  plainSummary: { type: 'string', minLength: 1 },
  proposedState: { type: 'string', enum: [...MATTER_STATES] },
  eventKind: { type: 'string', enum: [...EVENT_KINDS] },
  eventDay: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
  scheduledDay: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
  anchorType: { type: 'string', enum: [...ANCHOR_TYPES] },
  anchorValue: { type: 'string' },
  sourceBasis: { type: 'string', enum: [...SOURCE_BASES] },
  citations: {
    type: 'array',
    items: V3_CITATION_JSON_SCHEMA,
  },
  visualBlocks: {
    type: 'array',
    items: V3_VISUAL_BLOCK_JSON_SCHEMA,
  },
  priorityScore: { type: 'number', minimum: 0, maximum: 100 },
  priorityRationale: { type: 'string', minLength: 1 },
  alertRecommended: { type: 'boolean' },
  trackerSlugs: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
  },
  legacyReceiptSlugs: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
  },
  checkedSources: {
    type: 'array',
    items: V3_CHECKED_SOURCE_JSON_SCHEMA,
  },
  missingRecordReason: { type: 'string' },
  publicRecordsDraft: V3_PUBLIC_RECORDS_DRAFT_JSON_SCHEMA,
}

const CANDIDATE_DRAFT_REQUIRED: ReadonlyArray<string> = [
  'matterKey',
  'slug',
  'bodySlug',
  'jurisdictionSlug',
  'category',
  'title',
  'plainSummary',
  'proposedState',
  'eventKind',
  'eventDay',
  'anchorType',
  'sourceBasis',
  'citations',
  'visualBlocks',
  'priorityScore',
  'priorityRationale',
  'alertRecommended',
  'trackerSlugs',
]

/**
 * Strict nested JSON Schema for LLM-extracted candidate drafts (before the
 * harness attaches writerModel, writerProvider, and harnessVersion).
 */
export const V3_CANDIDATE_DRAFT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [...CANDIDATE_DRAFT_REQUIRED],
  properties: CANDIDATE_DRAFT_PROPERTIES,
}

/**
 * Complete strict nested JSON Schema for `V3CandidatePayload`, including
 * citations and all 7 `visualBlocks` variants.
 */
export const V3_CANDIDATE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    ...CANDIDATE_DRAFT_REQUIRED,
    'writerModel',
    'writerProvider',
    'harnessVersion',
  ],
  properties: {
    ...CANDIDATE_DRAFT_PROPERTIES,
    writerModel: { type: 'string', minLength: 1 },
    writerProvider: { type: 'string', minLength: 1 },
    harnessVersion: { type: 'string', minLength: 1 },
  },
}

export interface ValidateCandidateShapeOptions {
  requireHarnessFields?: boolean
}

export type CandidateShapeValidationResult =
  | { valid: true; candidate: V3CandidatePayload }
  | { valid: false; errors: string[] }

const MATTER_STATE_SET = new Set<string>(MATTER_STATES)
const EVENT_KIND_SET = new Set<string>(EVENT_KINDS)
const DOC_KIND_SET = new Set<string>(DOC_KINDS)
const SOURCE_BASIS_SET = new Set<string>(SOURCE_BASES)
const ANCHOR_TYPE_SET = new Set<string>(ANCHOR_TYPES)
const RECEIPT_CATEGORY_SET = new Set<string>(RECEIPT_CATEGORIES)
const MONEY_PHASE_SET = new Set<string>(MONEY_PHASES)
const VOTE_OUTCOME_SET = new Set<string>(VOTE_OUTCOMES)
const ROLL_CALL_VOTE_SET = new Set<string>(ROLL_CALL_VOTES)
const TIMELINE_STATUS_SET = new Set<string>(TIMELINE_STEP_STATUSES)
const VISUAL_BLOCK_KIND_SET = new Set<string>(VISUAL_BLOCK_KINDS)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isValidIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DAY_REGEX.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function validateCheckedSource(
  raw: unknown,
  path: string,
  errors: string[],
): void {
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`)
    return
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push(`${path}.name must be a non-empty string`)
  }
  if (raw.url !== undefined && !isNonEmptyString(raw.url)) {
    errors.push(`${path}.url must be a non-empty string when provided`)
  }
  if (!isFiniteNumber(raw.checkedAt)) {
    errors.push(`${path}.checkedAt must be a finite number`)
  }
}

function validateCitationShape(
  raw: unknown,
  index: number,
  errors: string[],
): void {
  const path = `citations[${index}]`
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`)
    return
  }
  for (const field of [
    'id',
    'sourceDocumentId',
    'contentHash',
    'quote',
    'locator',
    'url',
  ] as const) {
    if (!isNonEmptyString(raw[field])) {
      errors.push(`${path}.${field} must be a non-empty string`)
    }
  }
  if (typeof raw.docKind !== 'string' || !DOC_KIND_SET.has(raw.docKind)) {
    errors.push(`${path}.docKind must be a valid DocKind`)
  }
  if (
    raw.timestampSec !== undefined &&
    (!isFiniteNumber(raw.timestampSec) || raw.timestampSec < 0)
  ) {
    errors.push(`${path}.timestampSec must be a non-negative finite number`)
  }
}

function validateVisualBlockShape(
  raw: unknown,
  index: number,
  errors: string[],
): void {
  const path = `visualBlocks[${index}]`
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`)
    return
  }
  const kind = raw.kind
  if (typeof kind !== 'string' || !VISUAL_BLOCK_KIND_SET.has(kind)) {
    errors.push(`${path}.kind must be one of: ${VISUAL_BLOCK_KINDS.join(', ')}`)
    return
  }

  switch (kind) {
    case 'money_breakdown': {
      if (!isNonEmptyString(raw.title)) {
        errors.push(`${path}.title must be a non-empty string`)
      }
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        errors.push(`${path}.items must be a non-empty array`)
      } else {
        for (const [i, item] of raw.items.entries()) {
          const itemPath = `${path}.items[${i}]`
          if (!isRecord(item)) {
            errors.push(`${itemPath} must be an object`)
            continue
          }
          if (!isNonEmptyString(item.label)) {
            errors.push(`${itemPath}.label must be a non-empty string`)
          }
          if (!isFiniteNumber(item.amountUsd)) {
            errors.push(`${itemPath}.amountUsd must be a finite number`)
          }
          if (!isNonEmptyString(item.amountDisplay)) {
            errors.push(`${itemPath}.amountDisplay must be a non-empty string`)
          }
          if (typeof item.phase !== 'string' || !MONEY_PHASE_SET.has(item.phase)) {
            errors.push(`${itemPath}.phase must be a valid V3MoneyPhase`)
          }
          if (!isNonEmptyString(item.citationId)) {
            errors.push(`${itemPath}.citationId must be a non-empty string`)
          }
        }
      }
      if (raw.note !== undefined && typeof raw.note !== 'string') {
        errors.push(`${path}.note must be a string`)
      }
      break
    }

    case 'before_after': {
      for (const field of [
        'title',
        'metricLabel',
        'beforeDisplay',
        'afterDisplay',
        'citationId',
      ] as const) {
        if (!isNonEmptyString(raw[field])) {
          errors.push(`${path}.${field} must be a non-empty string`)
        }
      }
      if (raw.beforeValue !== undefined && !isFiniteNumber(raw.beforeValue)) {
        errors.push(`${path}.beforeValue must be a finite number`)
      }
      if (raw.afterValue !== undefined && !isFiniteNumber(raw.afterValue)) {
        errors.push(`${path}.afterValue must be a finite number`)
      }
      if (raw.deltaDisplay !== undefined && typeof raw.deltaDisplay !== 'string') {
        errors.push(`${path}.deltaDisplay must be a string`)
      }
      if (raw.unit !== undefined && typeof raw.unit !== 'string') {
        errors.push(`${path}.unit must be a string`)
      }
      break
    }

    case 'vote_breakdown': {
      if (typeof raw.outcome !== 'string' || !VOTE_OUTCOME_SET.has(raw.outcome)) {
        errors.push(`${path}.outcome must be a valid V3VoteOutcome`)
      }
      if (!isNonEmptyString(raw.summary)) {
        errors.push(`${path}.summary must be a non-empty string`)
      }
      if (!isNonEmptyString(raw.citationId)) {
        errors.push(`${path}.citationId must be a non-empty string`)
      }
      for (const tally of ['yes', 'no', 'abstain', 'absent'] as const) {
        const count = raw[tally]
        if (count !== undefined && (!isFiniteNumber(count) || count < 0)) {
          errors.push(`${path}.${tally} must be a non-negative finite number`)
        }
      }
      if (raw.rollCall !== undefined) {
        if (!Array.isArray(raw.rollCall)) {
          errors.push(`${path}.rollCall must be an array`)
        } else {
          for (const [i, entry] of raw.rollCall.entries()) {
            const entryPath = `${path}.rollCall[${i}]`
            if (!isRecord(entry)) {
              errors.push(`${entryPath} must be an object`)
              continue
            }
            if (!isNonEmptyString(entry.member)) {
              errors.push(`${entryPath}.member must be a non-empty string`)
            }
            if (
              typeof entry.vote !== 'string' ||
              !ROLL_CALL_VOTE_SET.has(entry.vote)
            ) {
              errors.push(`${entryPath}.vote must be a valid V3RollCallVote`)
            }
          }
        }
      }
      break
    }

    case 'decision_timeline': {
      if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
        errors.push(`${path}.steps must be a non-empty array`)
      } else {
        for (const [i, step] of raw.steps.entries()) {
          const stepPath = `${path}.steps[${i}]`
          if (!isRecord(step)) {
            errors.push(`${stepPath} must be an object`)
            continue
          }
          if (!isNonEmptyString(step.label)) {
            errors.push(`${stepPath}.label must be a non-empty string`)
          }
          if (
            typeof step.status !== 'string' ||
            !TIMELINE_STATUS_SET.has(step.status)
          ) {
            errors.push(`${stepPath}.status must be a valid timeline step status`)
          }
          if (step.date !== undefined && typeof step.date !== 'string') {
            errors.push(`${stepPath}.date must be a string`)
          }
          if (step.citationId !== undefined && !isNonEmptyString(step.citationId)) {
            errors.push(`${stepPath}.citationId must be a non-empty string`)
          }
        }
      }
      break
    }

    case 'action_window': {
      for (const field of [
        'actionLabel',
        'howToParticipate',
        'citationId',
      ] as const) {
        if (!isNonEmptyString(raw[field])) {
          errors.push(`${path}.${field} must be a non-empty string`)
        }
      }
      if (!isValidIsoDay(raw.deadlineDay)) {
        errors.push(`${path}.deadlineDay must be a valid YYYY-MM-DD date`)
      }
      if (raw.timeDisplay !== undefined && typeof raw.timeDisplay !== 'string') {
        errors.push(`${path}.timeDisplay must be a string`)
      }
      if (raw.location !== undefined && typeof raw.location !== 'string') {
        errors.push(`${path}.location must be a string`)
      }
      break
    }

    case 'impact_map': {
      if (!isNonEmptyString(raw.title)) {
        errors.push(`${path}.title must be a non-empty string`)
      }
      if (!isNonEmptyString(raw.citationId)) {
        errors.push(`${path}.citationId must be a non-empty string`)
      }
      if (!Array.isArray(raw.areas) || raw.areas.length === 0) {
        errors.push(`${path}.areas must be a non-empty array`)
      } else {
        for (const [i, area] of raw.areas.entries()) {
          const areaPath = `${path}.areas[${i}]`
          if (!isRecord(area)) {
            errors.push(`${areaPath} must be an object`)
            continue
          }
          if (!isNonEmptyString(area.label)) {
            errors.push(`${areaPath}.label must be a non-empty string`)
          }
          if (
            area.jurisdictionSlug !== undefined &&
            !isNonEmptyString(area.jurisdictionSlug)
          ) {
            errors.push(`${areaPath}.jurisdictionSlug must be a non-empty string`)
          }
          if (area.detail !== undefined && typeof area.detail !== 'string') {
            errors.push(`${areaPath}.detail must be a string`)
          }
        }
      }
      break
    }

    case 'missing_record': {
      if (!isNonEmptyString(raw.expectedRecord)) {
        errors.push(`${path}.expectedRecord must be a non-empty string`)
      }
      if (!Array.isArray(raw.checkedSources)) {
        errors.push(`${path}.checkedSources must be an array`)
      } else {
        for (const [i, src] of raw.checkedSources.entries()) {
          validateCheckedSource(src, `${path}.checkedSources[${i}]`, errors)
        }
      }
      if (raw.nextCheckDay !== undefined && !isValidIsoDay(raw.nextCheckDay)) {
        errors.push(`${path}.nextCheckDay must be a valid YYYY-MM-DD date`)
      }
      if (
        raw.publicRecordsDraftReady !== undefined &&
        typeof raw.publicRecordsDraftReady !== 'boolean'
      ) {
        errors.push(`${path}.publicRecordsDraftReady must be a boolean`)
      }
      break
    }
  }
}

/**
 * Runtime pre-review shape validator rejecting malformed LLM JSON before it
 * ever reaches clean-room review or Convex.
 */
export function validateCandidateShape(
  raw: unknown,
  options: ValidateCandidateShapeOptions = {},
): CandidateShapeValidationResult {
  const requireHarnessFields = options.requireHarnessFields ?? true
  const errors: string[] = []

  if (!isRecord(raw)) {
    return { valid: false, errors: ['Candidate must be a JSON object'] }
  }

  for (const field of [
    'matterKey',
    'slug',
    'bodySlug',
    'jurisdictionSlug',
    'title',
    'plainSummary',
    'priorityRationale',
  ] as const) {
    if (!isNonEmptyString(raw[field])) {
      errors.push(`${field} must be a non-empty string`)
    }
  }

  if (requireHarnessFields) {
    for (const field of [
      'writerModel',
      'writerProvider',
      'harnessVersion',
    ] as const) {
      if (!isNonEmptyString(raw[field])) {
        errors.push(`${field} must be a non-empty string`)
      }
    }
  }

  if (typeof raw.category !== 'string' || !RECEIPT_CATEGORY_SET.has(raw.category)) {
    errors.push('category must be a valid ReceiptCategory')
  }
  if (
    typeof raw.proposedState !== 'string' ||
    !MATTER_STATE_SET.has(raw.proposedState)
  ) {
    errors.push('proposedState must be a valid MatterState')
  }
  if (typeof raw.eventKind !== 'string' || !EVENT_KIND_SET.has(raw.eventKind)) {
    errors.push('eventKind must be a valid EventKind')
  }
  if (!isValidIsoDay(raw.eventDay)) {
    errors.push('eventDay must be a valid YYYY-MM-DD date')
  }
  if (raw.scheduledDay !== undefined && !isValidIsoDay(raw.scheduledDay)) {
    errors.push('scheduledDay must be a valid YYYY-MM-DD date')
  }
  if (
    typeof raw.anchorType !== 'string' ||
    !ANCHOR_TYPE_SET.has(raw.anchorType)
  ) {
    errors.push('anchorType must be a valid AnchorType')
  }
  if (raw.anchorValue !== undefined && typeof raw.anchorValue !== 'string') {
    errors.push('anchorValue must be a string')
  }
  if (
    typeof raw.sourceBasis !== 'string' ||
    !SOURCE_BASIS_SET.has(raw.sourceBasis)
  ) {
    errors.push('sourceBasis must be a valid SourceBasis')
  }

  if (!Array.isArray(raw.citations)) {
    errors.push('citations must be an array')
  } else {
    for (const [i, citation] of raw.citations.entries()) {
      validateCitationShape(citation, i, errors)
    }
  }

  if (!Array.isArray(raw.visualBlocks)) {
    errors.push('visualBlocks must be an array')
  } else {
    for (const [i, block] of raw.visualBlocks.entries()) {
      validateVisualBlockShape(block, i, errors)
    }
  }

  if (
    !isFiniteNumber(raw.priorityScore) ||
    raw.priorityScore < 0 ||
    raw.priorityScore > 100
  ) {
    errors.push('priorityScore must be a finite number between 0 and 100')
  }
  if (typeof raw.alertRecommended !== 'boolean') {
    errors.push('alertRecommended must be a boolean')
  }

  if (!Array.isArray(raw.trackerSlugs)) {
    errors.push('trackerSlugs must be an array of strings')
  } else {
    for (const [i, slug] of raw.trackerSlugs.entries()) {
      if (!isNonEmptyString(slug)) {
        errors.push(`trackerSlugs[${i}] must be a non-empty string`)
      }
    }
  }

  if (raw.legacyReceiptSlugs !== undefined) {
    if (!Array.isArray(raw.legacyReceiptSlugs)) {
      errors.push('legacyReceiptSlugs must be an array of strings')
    } else {
      for (const [i, slug] of raw.legacyReceiptSlugs.entries()) {
        if (!isNonEmptyString(slug)) {
          errors.push(`legacyReceiptSlugs[${i}] must be a non-empty string`)
        }
      }
    }
  }

  if (raw.checkedSources !== undefined) {
    if (!Array.isArray(raw.checkedSources)) {
      errors.push('checkedSources must be an array')
    } else {
      for (const [i, src] of raw.checkedSources.entries()) {
        validateCheckedSource(src, `checkedSources[${i}]`, errors)
      }
    }
  }

  if (
    raw.missingRecordReason !== undefined &&
    typeof raw.missingRecordReason !== 'string'
  ) {
    errors.push('missingRecordReason must be a string')
  }

  if (raw.publicRecordsDraft !== undefined) {
    if (!isRecord(raw.publicRecordsDraft)) {
      errors.push('publicRecordsDraft must be an object')
    } else {
      for (const field of ['recipientName', 'subject', 'bodyText'] as const) {
        if (!isNonEmptyString(raw.publicRecordsDraft[field])) {
          errors.push(`publicRecordsDraft.${field} must be a non-empty string`)
        }
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  return { valid: true, candidate: raw as unknown as V3CandidatePayload }
}
