import { literals, parse } from 'convex-helpers/validators'
import type { GenericValidator, Infer } from 'convex/values'
import { ConvexError, v } from 'convex/values'

import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { buildRequestBody, resolveWireModelId } from '../ai/chatCompletions'
import {
  configuredModels,
  pricedModelFor,
  routeForModel,
  servedModelAllowed,
} from '../ai/models'
import type { PricedModelId } from '../ai/models'
import { completeDecision, completeStructured } from '../ai/provider'
import {
  ModelConfigurationError,
  PermanentModelError,
  TransientModelError,
} from '../ai/types'
import type { StructuredRequest } from '../ai/types'
import { sha256HexOfText } from '../lib/hashing'
import {
  buildExtractionMessages,
  buildRepairMessage,
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_PROMPT_VERSION,
  EXTRACTION_SYSTEM_PROMPT,
  extractionResult,
} from '../receipts/extractionPrompt'
import type { FailedDraft } from '../receipts/extractionPrompt'
import {
  EXTRACTION_MAX_COMPLETION_TOKENS,
  EXTRACTION_REASONING_EFFORT,
  REVIEW_MAX_COMPLETION_TOKENS,
  REVIEW_REASONING_EFFORT,
} from '../receipts/pipeline'
import {
  buildReviewMessages,
  REVIEW_JSON_SCHEMA,
  REVIEW_PROMPT_VERSION,
  REVIEW_SYSTEM_PROMPT,
  reviewResult,
} from '../receipts/reviewPrompt'
import type { Statement } from '../receipts/statements'
import {
  classifyTriageAnswers,
  TRIAGE_QUESTIONS,
  validImpactScore,
} from '../receipts/triageGate'
import type { ModelRole } from '../validators'
import { bindingDigest, MODEL_TIMEOUT_MS } from './modelCharges'
import { hasPaymentDetails, PAYMENT_HOLD } from './segmentsSensitive'
import type { ModelInput, ModelIntent } from './modelSchema'

const CHECK_VERSION = 'item-review-1'
const FENCE_PLACEHOLDER = '0000000000000000'
export class ModelStop extends Error {
  constructor(
    readonly disposition: 'held' | 'blocked' | 'retry',
    reason: string,
    readonly retryAfterMs?: number,
  ) {
    super(reason)
  }
}

const comparisonRoles = {
  MODEL_DECISION: 'google/gemini-decision-1',
  MODEL_PRIMARY: 'google/gemini-4-neon',
  MODEL_STANDARD: 'google/gemini-4-hydrogen',
  MODEL_REVIEW: 'meta/muse-ember-1.1',
} as const

function resolve(role: ModelRole, id: PricedModelId | null) {
  if (!id)
    throw new ModelStop('blocked', 'Item triage needs the decision model.')
  if (id !== comparisonRoles[role])
    throw new ModelStop(
      'blocked',
      'The model configuration differs from the frozen comparison.',
    )
  const route = routeForModel(id)
  const wireModel = resolveWireModelId(route, id)
  if (
    !servedModelAllowed(role, route, wireModel) ||
    pricedModelFor(route, id, wireModel) !== id
  ) {
    throw new ModelStop(
      'blocked',
      'The configured provider model is outside its role.',
    )
  }
  return { role, id, route, wireModel }
}

const digest = (value: unknown) => sha256HexOfText(JSON.stringify(value))
const promptDigestCache = new Map<number, Promise<string>>()

function promptDigestFor(
  extractionLimit: 8_000 | typeof EXTRACTION_MAX_COMPLETION_TOKENS,
) {
  let cached = promptDigestCache.get(extractionLimit)
  if (!cached) {
    cached = digest([
      TRIAGE_QUESTIONS,
      EXTRACTION_PROMPT_VERSION,
      EXTRACTION_SYSTEM_PROMPT,
      EXTRACTION_JSON_SCHEMA,
      EXTRACTION_REASONING_EFFORT,
      extractionLimit,
      buildRepairMessage([], FENCE_PLACEHOLDER),
      REVIEW_PROMPT_VERSION,
      REVIEW_SYSTEM_PROMPT,
      REVIEW_JSON_SCHEMA,
      REVIEW_REASONING_EFFORT,
      REVIEW_MAX_COMPLETION_TOKENS,
    ])
    promptDigestCache.set(extractionLimit, cached)
  }
  return cached
}

// A metadata-only PDF rewrite may reuse a reply. Changes to its source,
// document details, context, locators, primary item, checks or model cannot.
export function modelIdentity(input: ModelInput) {
  return modelIdentityAtLimit(input, EXTRACTION_MAX_COMPLETION_TOKENS)
}

// Offline comparisons can reconstruct a fingerprint at their recorded bound.
// A caller cannot change the request or the budget through this helper.
export async function modelIdentityAtLimit(
  input: Omit<
    ModelInput,
    | 'generation'
    | 'jobId'
    | 'claimToken'
    | 'itemKey'
    | 'versionKey'
    | 'allowPaid'
  >,
  extractionLimit: 8_000 | typeof EXTRACTION_MAX_COMPLETION_TOKENS,
) {
  const models = configuredModels()
  const roles = {
    MODEL_PRIMARY: resolve('MODEL_PRIMARY', models.MODEL_PRIMARY),
    MODEL_STANDARD: resolve('MODEL_STANDARD', models.MODEL_STANDARD),
    MODEL_DECISION: resolve('MODEL_DECISION', models.MODEL_DECISION),
    MODEL_REVIEW: resolve('MODEL_REVIEW', models.MODEL_REVIEW),
  }
  const [promptDigest, packetKey, evidenceDigest] = await Promise.all([
    promptDigestFor(extractionLimit),
    digest([input.sourceSlug, input.url]),
    sha256HexOfText(input.text),
  ])
  const fingerprint = await digest([
    CHECK_VERSION,
    roles,
    promptDigest,
    packetKey,
    evidenceDigest,
    input.readerVersion,
    input.itemFingerprint ?? null,
    input.itemText ?? input.text,
    input.forceExtract === true,
    input.sourceName,
    input.jurisdictionSlug,
    input.sourceCategory,
    input.title,
    input.publishedDate ?? null,
    input.recordKind ?? null,
  ])
  return { roles, fingerprint, packetKey, evidenceDigest, promptDigest }
}

type Identity = Awaited<ReturnType<typeof modelIdentity>>
type Call = {
  role: ModelRole
  stage: ModelIntent['stage']
  canonical: unknown
  actual: unknown
  invoke: (intent: ModelIntent, signal: AbortSignal) => Promise<unknown>
}
type Session = { ctx: ActionCtx; input: ModelInput; identity: Identity }

function providerStop(error: unknown): ModelStop {
  if (error instanceof ConvexError && error.data?.code === 'MODEL_STOP') {
    return new ModelStop('blocked', String(error.data.reason))
  }
  if (
    error instanceof PermanentModelError &&
    error.errorClass === 'ai_spending_limit'
  ) {
    return new ModelStop(
      'blocked',
      'The source allowance is paused, exhausted or expired.',
    )
  }
  if (error instanceof ModelConfigurationError) {
    return new ModelStop(
      'blocked',
      'Check model roles and provider credentials.',
    )
  }
  return new ModelStop(
    'blocked',
    'No confirmed reservation or reply. Check the model ledger.',
  )
}

async function callProvider<T extends GenericValidator>(
  { ctx, input, identity }: Session,
  call: Call,
  validator: T,
): Promise<{ result: Infer<T>; modelId: string }> {
  const { roles, ...fixed } = identity
  const { id, route, wireModel } = roles[call.role]
  const callKey = await digest([
    fixed.fingerprint,
    call.stage,
    call.role,
    call.canonical,
  ])
  const intent: ModelIntent = {
    ...fixed,
    bindingDigest: await bindingDigest(input),
    generation: input.generation,
    jobId: input.jobId,
    claimToken: input.claimToken,
    itemKey: input.itemKey,
    versionKey: input.versionKey,
    sourceSlug: input.sourceSlug,
    jurisdictionSlug: input.jurisdictionSlug,
    readerVersion: input.readerVersion,
    callKey,
    stage: call.stage,
    wireModel,
    wireDigest: await digest(call.actual),
  }
  const lookup = () =>
    ctx.runQuery(internal.pipeline.modelLedger.latest, intent)

  let attempt = await lookup()
  const cached = attempt?.state === 'cached'
  let failure: unknown
  if (!attempt || attempt.state === 'retry' || attempt.state === 'released') {
    if (!input.allowPaid)
      throw new ModelStop(
        'blocked',
        'No matching cached ' + call.stage + ' reply. Paid processing is off.',
      )
    const previous = attempt?._id
    try {
      await call.invoke(intent, AbortSignal.timeout(MODEL_TIMEOUT_MS))
    } catch (error) {
      failure = error
    }
    // Only consume the output which settled atomically with the charge.
    // This also covers a lost acknowledgement after the commit.
    attempt = await lookup()
    if (!attempt || attempt._id === previous) throw providerStop(failure)
  }
  if (attempt.state === 'in_flight' || attempt.state === 'retry') {
    const delay =
      attempt.generation !== input.generation
        ? MODEL_TIMEOUT_MS + 30_000
        : failure instanceof TransientModelError
          ? failure.retryAfterMs
          : null
    throw new ModelStop('retry', attempt.detail, delay ?? 30_000)
  }
  if (attempt.state !== 'cached') {
    // A provider hold can be reopened after a ledger resolution. Editorial
    // holds (bad evidence or a flagged draft) take a separate review path.
    throw new ModelStop('blocked', attempt.detail)
  }
  const { responseJson, responseDigest, servedModel } = attempt
  if (
    !responseJson ||
    !responseDigest ||
    !servedModel ||
    attempt.route !== route ||
    attempt.requestedModel !== id ||
    attempt.wireModel !== wireModel ||
    !servedModelAllowed(call.role, route, servedModel) ||
    pricedModelFor(route, id, servedModel) !== id ||
    attempt.evidenceDigest !== fixed.evidenceDigest ||
    attempt.fingerprint !== fixed.fingerprint ||
    attempt.promptDigest !== fixed.promptDigest ||
    (await sha256HexOfText(responseJson)) !== responseDigest
  )
    throw new ModelStop(
      'held',
      'Cached model, evidence or response digest mismatch.',
    )
  let result: Infer<T>
  try {
    result = parse(validator, JSON.parse(responseJson))
  } catch {
    throw new ModelStop('held', 'Model reply failed its schema check.')
  }
  if (hasPaymentDetails(result)) throw new ModelStop('held', PAYMENT_HOLD)
  if (cached || attempt.generation !== input.generation) {
    const ok = await ctx.runMutation(
      internal.pipeline.modelLedger.recordReuse,
      { intent, attemptId: attempt._id, responseDigest },
    )
    if (!ok)
      throw new ModelStop(
        'blocked',
        'The worker lost its claim or the archived evidence changed.',
      )
  }
  return { result, modelId: servedModel }
}

const decisions = v.object({
  has_consequential_impact: v.object({ noul: v.number() }),
  is_routine_or_ceremonial_only: v.object({ noul: v.number() }),
  lane: v.object({ choice: literals('archive_only', 'standard', 'high_heat') }),
  resident_impact: v.optional(v.object({ score: v.number() })),
})

function acceptsAnswers(answers: unknown) {
  try {
    const result = parse(decisions, answers)
    const probsOk = [
      result.has_consequential_impact.noul,
      result.is_routine_or_ceremonial_only.noul,
    ].every((p) => Number.isFinite(p) && p >= 0 && p <= 1)
    if (!probsOk) return false
    if (result.resident_impact !== undefined) {
      const { score } = result.resident_impact
      if (!validImpactScore(score)) return false
    }
    return true
  } catch {
    return false
  }
}

export async function triageItem(session: Session) {
  const { ctx, input, identity } = session
  const request = {
    input: `Source: ${input.sourceName}\nTitle: ${input.title}\n\n${input.text}`,
    questions: TRIAGE_QUESTIONS,
  }
  const body = { model: identity.roles.MODEL_DECISION.wireModel, ...request }
  const { result } = await callProvider(
    session,
    {
      role: 'MODEL_DECISION',
      stage: 'triage',
      actual: body,
      canonical: body,
      invoke: (pipeline, signal) =>
        completeDecision({
          ctx,
          acceptsAnswers,
          signal,
          request,
          label: { scope: 'sources', purpose: 'document_triage', pipeline },
        }),
    },
    decisions,
  )
  return checkedItemRoute(result)
}

export function checkedItemRoute(answers: unknown) {
  if (!acceptsAnswers(answers)) {
    throw new ModelStop('held', 'Triage returned invalid probabilities.')
  }
  return classifyTriageAnswers(parse(decisions, answers))
}

function chat<T extends GenericValidator>(
  session: Session,
  stage: 'extraction' | 'repair' | 'review',
  build: (fence: string) => StructuredRequest,
  validator: T,
) {
  const request = build(crypto.randomUUID().replaceAll('-', '').slice(0, 16))
  const wireModel = session.identity.roles[request.role].wireModel
  return callProvider(
    session,
    {
      role: request.role,
      stage,
      actual: buildRequestBody(wireModel, request),
      canonical: buildRequestBody(wireModel, build(FENCE_PLACEHOLDER)),
      invoke: (pipeline, signal) =>
        completeStructured({
          ctx: session.ctx,
          signal,
          request,
          responseValidator: validator,
          label: {
            scope: 'sources',
            role: request.role,
            pipeline,
            purpose:
              stage === 'review' ? 'receipt_review' : 'receipt_extraction',
          },
        }),
    },
    validator,
  )
}

export function extractItem(
  session: Session,
  role: 'MODEL_PRIMARY' | 'MODEL_STANDARD',
  failed: FailedDraft[] = [],
) {
  const { input } = session
  return chat(
    session,
    failed.length ? 'repair' : 'extraction',
    (fence) => ({
      role,
      messages: [
        ...buildExtractionMessages(
          {
            ...input,
            publishedDate: input.publishedDate ?? null,
            textTruncated: false,
          },
          fence,
        ),
        ...(failed.length ? [buildRepairMessage(failed, fence)] : []),
      ],
      schemaName: 'receipt_extraction',
      jsonSchema: EXTRACTION_JSON_SCHEMA,
      reasoningEffort: EXTRACTION_REASONING_EFFORT,
      maxCompletionTokens: EXTRACTION_MAX_COMPLETION_TOKENS,
    }),
    extractionResult,
  )
}

export function reviewItem(session: Session, statements: Statement[]) {
  const { input } = session
  return chat(
    session,
    'review',
    (fence) => ({
      role: 'MODEL_REVIEW',
      messages: buildReviewMessages(input.text, statements, fence, input.title),
      schemaName: 'receipt_review',
      jsonSchema: REVIEW_JSON_SCHEMA,
      reasoningEffort: REVIEW_REASONING_EFFORT,
      maxCompletionTokens: REVIEW_MAX_COMPLETION_TOKENS,
    }),
    reviewResult,
  )
}
