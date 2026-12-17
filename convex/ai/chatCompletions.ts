import { env } from '../_generated/server'
import type { PricedModelId } from './models'
import type {
  DecisionAnswer,
  DecisionQuestion,
  ModelUsage,
  StructuredRequest,
} from './types'
import {
  ModelConfigurationError,
  PermanentModelError,
  TransientModelError,
} from './types'

export const GEMINI_CHAT_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
export const GEMINI_DECISIONS_URL =
  'https://generativelanguage.googleapis.com/v1beta/decisions'
export const OPENROUTER_CHAT_URL =
  'https://openrouter.ai/api/v1/chat/completions'

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504])

type ProviderErrorBody = {
  error?: { message?: unknown; type?: unknown; code?: unknown }
}

type CompletionResponseBody = {
  id?: unknown
  model?: unknown
  choices?: Array<{
    finish_reason?: unknown
    message?: { content?: unknown; refusal?: unknown }
  }>
  usage?: {
    cost?: unknown
    prompt_tokens?: unknown
    completion_tokens?: unknown
    total_tokens?: unknown
    prompt_tokens_details?: {
      cached_tokens?: unknown
      cache_write_tokens?: unknown
    }
    completion_tokens_details?: { reasoning_tokens?: unknown }
  }
}

type DecisionResponseBody = {
  answers?: Record<string, DecisionAnswer>
  usage?: {
    total_input_tokens?: unknown
    total_tokens?: unknown
  }
}

export type NormalizedCompletion = {
  requestId: string | null
  modelId: string | null
  finishReason: string | null
  content: string | null
  refusal: string | null
  usage: ModelUsage | null
}

export type NormalizedDecision = {
  modelId: string
  answers: Record<string, DecisionAnswer>
  usage: ModelUsage
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 5 * 60 * 1000)
  }
  const atTime = Date.parse(headerValue)
  if (Number.isFinite(atTime)) {
    return Math.min(Math.max(atTime - Date.now(), 0), 5 * 60 * 1000)
  }
  return null
}

function errorDetail(body: ProviderErrorBody, status: number): string {
  const message = body.error?.message
  if (typeof message === 'string' && message.length > 0) {
    return message.slice(0, 500)
  }
  return `HTTP ${status}`
}

async function readErrorBody(response: Response): Promise<ProviderErrorBody> {
  try {
    const parsed: unknown = await response.json()
    // Gemini OpenAI-compat sometimes wraps errors in an array: [{ error: {...} }].
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first: unknown = parsed[0]
      return typeof first === 'object' && first !== null ? first : {}
    }
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

export function resolveWireModelId(
  route: 'direct_gemini' | 'openrouter',
  modelId: PricedModelId,
): string {
  if (route === 'direct_gemini') {
    return modelId.startsWith('google/')
      ? modelId.slice('google/'.length)
      : modelId
  }
  if (
    modelId === 'meta/muse-ember-1.1' &&
    typeof env.MUSE_OPENROUTER_MODEL === 'string' &&
    env.MUSE_OPENROUTER_MODEL.trim().length > 0
  ) {
    return env.MUSE_OPENROUTER_MODEL.trim()
  }
  return modelId
}

export function buildRequestBody(
  wireModelId: string,
  request: StructuredRequest,
): Record<string, unknown> {
  return {
    model: wireModelId,
    messages: request.messages,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: request.schemaName,
        strict: true,
        schema: request.jsonSchema,
      },
    },
    reasoning_effort: request.reasoningEffort,
    max_completion_tokens: request.maxCompletionTokens,
  }
}

function requireApiKey(route: 'direct_gemini' | 'openrouter'): string {
  if (route === 'direct_gemini') {
    const key = env.GEMINI_API_KEY?.trim()
    if (!key) {
      throw new ModelConfigurationError(
        'Set GEMINI_API_KEY before calling direct Gemini models.',
      )
    }
    return key
  }
  const key = env.OPENROUTER_API_KEY?.trim()
  if (!key) {
    throw new ModelConfigurationError(
      'Set OPENROUTER_API_KEY before calling OpenRouter models.',
    )
  }
  return key
}

export function normalizeUsage(
  raw: CompletionResponseBody['usage'],
): ModelUsage | null {
  if (raw == null) return null
  const promptTokens = optionalNumber(raw.prompt_tokens)
  const rawCompletion = optionalNumber(raw.completion_tokens)
  const totalTokens = optionalNumber(raw.total_tokens)
  const explicitReasoning = optionalNumber(
    raw.completion_tokens_details?.reasoning_tokens,
  )
  // Direct Gemini's OpenAI-compatible endpoint excludes thinking tokens from
  // completion_tokens while including them in total_tokens (and bills them at
  // the output rate). Fold any gap into completionTokens so spending stays
  // accurate without double-counting providers that already include them.
  const extraThinking =
    promptTokens !== null &&
    rawCompletion !== null &&
    totalTokens !== null &&
    totalTokens > promptTokens + rawCompletion
      ? totalTokens - promptTokens - rawCompletion
      : 0
  return {
    promptTokens,
    completionTokens:
      rawCompletion !== null ? rawCompletion + extraThinking : null,
    totalTokens,
    cachedTokens: optionalNumber(raw.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: optionalNumber(
      raw.prompt_tokens_details?.cache_write_tokens,
    ),
    reasoningTokens:
      explicitReasoning ?? (extraThinking > 0 ? extraThinking : null),
    reportedCostUsd: optionalNumber(raw.cost),
  }
}

export async function fetchChatCompletion(
  route: 'direct_gemini' | 'openrouter',
  wireModelId: string,
  request: StructuredRequest,
  signal?: AbortSignal,
): Promise<{ ok: true; response: NormalizedCompletion }> {
  const apiKey = requireApiKey(route)
  const endpointUrl =
    route === 'direct_gemini' ? GEMINI_CHAT_URL : OPENROUTER_CHAT_URL
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  }
  if (route === 'openrouter') {
    headers['HTTP-Referer'] =
      env.PUBLIC_SITE_URL?.trim() || 'https://www.publicparish.com'
    headers['X-Title'] = 'Public Parish'
  }

  let response: Response
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      ...(signal ? { signal } : {}),
      headers,
      body: JSON.stringify(buildRequestBody(wireModelId, request)),
    })
  } catch (error) {
    throw new TransientModelError(
      'network_error',
      `${route} request failed: ${
        error instanceof Error ? error.message : String(error)
      }`.slice(0, 500),
      null,
      null,
    )
  }

  if (!response.ok) {
    const body = await readErrorBody(response)
    const detail = errorDetail(body, response.status)
    const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'))
    if (TRANSIENT_HTTP_STATUSES.has(response.status)) {
      throw new TransientModelError(
        'model_http_transient',
        detail,
        response.status,
        retryAfterMs,
      )
    }
    throw new PermanentModelError('model_rejected', detail, response.status)
  }

  let parsed: unknown
  try {
    parsed = await response.json()
  } catch (error) {
    throw new PermanentModelError(
      'invalid_response_shape',
      `Response was not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`.slice(0, 500),
      response.status,
    )
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new PermanentModelError(
      'invalid_response_shape',
      'Response was not an object',
      response.status,
    )
  }
  const body = parsed as CompletionResponseBody
  const choice = Array.isArray(body.choices) ? body.choices[0] : undefined
  return {
    ok: true,
    response: {
      requestId: optionalString(body.id),
      modelId: optionalString(body.model),
      finishReason: optionalString(choice?.finish_reason),
      content:
        typeof choice?.message?.content === 'string' &&
        choice.message.content.length > 0
          ? choice.message.content
          : null,
      refusal: optionalString(choice?.message?.refusal),
      usage: normalizeUsage(body.usage),
    },
  }
}

export async function fetchDecision(
  wireModelId: string,
  input: string,
  questions: Record<string, DecisionQuestion>,
  signal?: AbortSignal,
): Promise<NormalizedDecision> {
  const apiKey = requireApiKey('direct_gemini')
  let response: Response
  try {
    response = await fetch(GEMINI_DECISIONS_URL, {
      method: 'POST',
      ...(signal ? { signal } : {}),
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: wireModelId,
        input,
        questions,
      }),
    })
  } catch (error) {
    throw new TransientModelError(
      'network_error',
      `Gemini decision request failed: ${
        error instanceof Error ? error.message : String(error)
      }`.slice(0, 500),
      null,
      null,
    )
  }

  if (!response.ok) {
    const body = await readErrorBody(response)
    const detail = errorDetail(body, response.status)
    const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'))
    if (TRANSIENT_HTTP_STATUSES.has(response.status)) {
      throw new TransientModelError(
        'model_http_transient',
        detail,
        response.status,
        retryAfterMs,
      )
    }
    throw new PermanentModelError('model_rejected', detail, response.status)
  }

  let parsed: unknown
  try {
    parsed = await response.json()
  } catch (error) {
    throw new PermanentModelError(
      'invalid_response_shape',
      `Decision response was not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`.slice(0, 500),
      response.status,
    )
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new PermanentModelError(
      'invalid_response_shape',
      'Decision response was not an object',
      response.status,
    )
  }
  const body = parsed as DecisionResponseBody
  const inputTokens =
    optionalNumber(body.usage?.total_input_tokens) ??
    optionalNumber(body.usage?.total_tokens) ??
    0
  return {
    modelId: wireModelId,
    answers: body.answers ?? {},
    usage: {
      promptTokens: inputTokens,
      completionTokens: 0,
      totalTokens: inputTokens,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      reportedCostUsd: null,
    },
  }
}
