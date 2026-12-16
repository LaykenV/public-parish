import { parse, ValidationError } from 'convex-helpers/validators'
import type { GenericValidator } from 'convex/values'

import type { ActionCtx } from '../_generated/server'
import type { AiCallOutcome, AiRoute } from '../validators'
import {
  fetchChatCompletion,
  fetchDecision,
  resolveWireModelId,
} from './chatCompletions'
import type { NormalizedCompletion } from './chatCompletions'
import { fetchImage } from './images'
import type { PricedModelId } from './models'
import {
  configuredModels,
  ILLUSTRATION_MODEL,
  IMAGE_OUTPUT_LIMIT,
  routeForModel,
  servedModelAllowed,
} from './models'
import type { CallLabel, Settlement } from './spending'
import { reserveModelCall, settleModelCall } from './spending'
import type {
  ContentFailureKind,
  DecisionOutcome,
  DecisionRequest,
  StructuredFailure,
  StructuredOutcome,
  StructuredRequest,
  StructuredSuccess,
} from './types'
import {
  ModelConfigurationError,
  PermanentModelError,
  TransientModelError,
} from './types'

// Statuses where the provider refused before running the model. 408 is not
// here: a timeout can arrive after inference started, so it keeps the
// reservation charged.
const NO_INFERENCE_STATUSES = new Set([400, 401, 403, 404, 413, 422, 425, 429])

export type CompleteStructuredOptions = {
  ctx: ActionCtx
  label: CallLabel & { role: StructuredRequest['role'] }
  request: Omit<StructuredRequest, 'role'>
  responseValidator: GenericValidator
}

// Every structured chat model call goes through here. The env model config is
// checked before any spend, each call reserves its worst-case cost first and
// settles to the priced usage after, routing Google models directly to Gemini
// API and Meta review models to OpenRouter.
export async function completeStructured(
  options: CompleteStructuredOptions,
): Promise<StructuredOutcome> {
  const models = configuredModels()
  const modelId = models[options.label.role]
  const route = routeForModel(modelId)
  const request: StructuredRequest = {
    ...options.request,
    role: options.label.role,
  }
  return await runRoute(options, route, modelId, request)
}

export type CompleteDecisionOptions = {
  ctx: ActionCtx
  label: Omit<CallLabel, 'role'>
  request: DecisionRequest
}

// Every System 1 decision model call goes through here with the same spending
// guard and usage logging as generative calls.
export async function completeDecision(
  options: CompleteDecisionOptions,
): Promise<DecisionOutcome> {
  const models = configuredModels()
  const modelId = models.MODEL_DECISION
  if (modelId === null) {
    return { outcome: 'disabled' }
  }
  const route = routeForModel(modelId)
  const wireModelId = resolveWireModelId(route, modelId)
  const label: CallLabel = { ...options.label, role: 'MODEL_DECISION' }
  const logId = await reserveModelCall(
    options.ctx,
    label,
    route,
    modelId,
    JSON.stringify(options.request),
    0,
  )
  const startedAt = Date.now()
  try {
    const decision = await fetchDecision(
      wireModelId,
      options.request.input,
      options.request.questions,
    )
    const latencyMs = Date.now() - startedAt
    await settleModelCall(options.ctx, logId, {
      outcome: 'success',
      route,
      requestedModel: modelId,
      servedModel: decision.modelId,
      usage: decision.usage,
      latencyMs,
      requestId: null,
      httpStatus: 200,
      errorDetail: null,
      noInference: false,
    })
    return {
      outcome: 'success',
      result: {
        kind: 'success',
        route,
        modelId: decision.modelId,
        answers: decision.answers,
        usage: decision.usage,
        latencyMs,
      },
    }
  } catch (error) {
    await settleModelCall(
      options.ctx,
      logId,
      thrownSettlement(error, route, modelId, Date.now() - startedAt),
    )
    if (error instanceof ModelConfigurationError) {
      throw error
    }
    return {
      outcome: 'failed',
      detail: (error instanceof Error ? error.message : String(error)).slice(
        0,
        500,
      ),
    }
  }
}

export async function generateIllustration(
  ctx: ActionCtx,
  prompt: string,
): Promise<Blob> {
  const route = 'direct_gemini'
  const role = 'MODEL_ILLUSTRATION'
  const logId = await reserveModelCall(
    ctx,
    { scope: 'sources', role, purpose: 'receipt_illustration' },
    route,
    ILLUSTRATION_MODEL,
    prompt,
    IMAGE_OUTPUT_LIMIT,
  )
  const startedAt = Date.now()
  let result
  try {
    result = await fetchImage(
      resolveWireModelId(route, ILLUSTRATION_MODEL),
      prompt,
    )
  } catch (error) {
    await settleModelCall(
      ctx,
      logId,
      thrownSettlement(
        error,
        route,
        ILLUSTRATION_MODEL,
        Date.now() - startedAt,
      ),
    )
    throw error
  }
  const allowed = servedModelAllowed(role, route, result.modelId)
  const outcome = !allowed
    ? 'unexpected_model'
    : result.image
      ? 'success'
      : 'missing_content'
  await settleModelCall(ctx, logId, {
    outcome,
    route,
    requestedModel: ILLUSTRATION_MODEL,
    servedModel: result.modelId,
    usage: result.usage,
    latencyMs: Date.now() - startedAt,
    requestId: result.requestId,
    httpStatus: 200,
    errorDetail: null,
    noInference: false,
  })
  if (!allowed) throw new Error('Unexpected illustration model.')
  if (!result.image)
    throw new Error('Expected one complete JPEG or PNG illustration.')
  return result.image
}

async function runRoute(
  options: CompleteStructuredOptions,
  route: 'direct_gemini' | 'openrouter',
  modelId: PricedModelId,
  request: StructuredRequest,
): Promise<StructuredOutcome> {
  const wireModelId = resolveWireModelId(route, modelId)
  const logId = await reserveModelCall(
    options.ctx,
    options.label,
    route,
    modelId,
    JSON.stringify({ messages: request.messages, schema: request.jsonSchema }),
    request.maxCompletionTokens,
  )
  const startedAt = Date.now()
  let completion: NormalizedCompletion
  try {
    completion = (await fetchChatCompletion(route, wireModelId, request))
      .response
  } catch (error) {
    await settleModelCall(
      options.ctx,
      logId,
      thrownSettlement(error, route, modelId, Date.now() - startedAt),
    )
    throw error
  }
  const latencyMs = Date.now() - startedAt
  const contentCheck = checkCompletion(completion, options.responseValidator)
  // Settle what the call cost first, then reject a call that a model this
  // role may not run answered.
  const checked: Checked = servedModelAllowed(
    options.label.role,
    route,
    completion.modelId,
  )
    ? contentCheck
    : {
        kind: 'unexpected_model',
        detail: `The provider reports that ${completion.modelId ?? 'an unnamed model'} served the call, which ${options.label.role} may not run.`,
      }
  const settlement: Settlement = {
    outcome: checked.kind === 'success' ? 'success' : checked.kind,
    route,
    requestedModel: modelId,
    servedModel: completion.modelId,
    usage: completion.usage,
    latencyMs,
    requestId: completion.requestId,
    httpStatus: 200,
    errorDetail: checked.kind === 'success' ? null : checked.detail,
    noInference: false,
  }
  await settleModelCall(options.ctx, logId, settlement)

  const servedModel = completion.modelId ?? wireModelId
  if (checked.kind === 'success') {
    const result: StructuredSuccess = {
      kind: 'success',
      route,
      modelId: servedModel,
      requestId: completion.requestId,
      finishReason: completion.finishReason,
      content: checked.content,
      parsed: checked.parsed,
      usage: completion.usage ?? {
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        cachedTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
        reportedCostUsd: null,
      },
      latencyMs,
    }
    return { outcome: 'success', result }
  }
  const failure: StructuredFailure = {
    kind: checked.kind,
    route,
    modelId: servedModel,
    requestId: completion.requestId,
    finishReason: completion.finishReason,
    content: completion.content,
    detail: checked.detail,
    usage: completion.usage,
    latencyMs,
  }
  return { outcome: 'failed', failure }
}

type Checked =
  | { kind: 'success'; content: string; parsed: unknown }
  | { kind: ContentFailureKind; detail: string }

export function checkCompletion(
  completion: NormalizedCompletion,
  validator: GenericValidator,
): Checked {
  if (completion.refusal !== null) {
    return { kind: 'refusal', detail: completion.refusal.slice(0, 500) }
  }
  if (completion.finishReason === 'length') {
    return {
      kind: 'response_truncated',
      detail: 'The model stopped at the completion token limit.',
    }
  }
  if (completion.finishReason === 'content_filter') {
    return {
      kind: 'content_filtered',
      detail: 'A content filter stopped the response.',
    }
  }
  if (completion.content === null) {
    return { kind: 'missing_content', detail: 'The model returned no content.' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(completion.content)
  } catch (error) {
    return {
      kind: 'malformed_json',
      detail: `Response was not valid JSON: ${String(error)}`.slice(0, 500),
    }
  }
  try {
    // parse drops keys the validator does not name, so stray model output
    // never reaches the database.
    parsed = parse(validator, parsed)
  } catch (error) {
    return {
      kind: 'schema_invalid',
      detail: `Response did not match the schema: ${
        error instanceof ValidationError ? error.message : String(error)
      }`.slice(0, 500),
    }
  }
  return { kind: 'success', content: completion.content, parsed }
}

function thrownSettlement(
  error: unknown,
  route: AiRoute,
  modelId: PricedModelId,
  latencyMs: number,
): Settlement {
  let outcome: Exclude<AiCallOutcome, 'reserved'> = 'network_error'
  let httpStatus: number | null = null
  let noInference = false
  if (error instanceof ModelConfigurationError) {
    outcome = 'http_permanent'
    noInference = true
  } else if (error instanceof TransientModelError) {
    outcome =
      error.errorClass === 'network_error' ? 'network_error' : 'http_transient'
    httpStatus = error.httpStatus
    noInference = httpStatus !== null && NO_INFERENCE_STATUSES.has(httpStatus)
  } else if (error instanceof PermanentModelError) {
    outcome = 'http_permanent'
    httpStatus = error.httpStatus
    noInference = httpStatus !== null && NO_INFERENCE_STATUSES.has(httpStatus)
  }
  return {
    outcome,
    route,
    requestedModel: modelId,
    servedModel: null,
    usage: null,
    latencyMs,
    requestId: null,
    httpStatus,
    errorDetail: (error instanceof Error ? error.message : String(error)).slice(
      0,
      500,
    ),
    noInference,
  }
}
