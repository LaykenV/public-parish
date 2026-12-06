import type { AiRoute, ModelRole } from '../validators'

export type ChatMessage = {
  role: 'system' | 'user'
  content: string
}

export type ReasoningEffort = 'low' | 'medium' | 'high'

export type StructuredRequest = {
  role: ModelRole
  messages: ChatMessage[]
  schemaName: string
  jsonSchema: Record<string, unknown>
  reasoningEffort: ReasoningEffort
  maxCompletionTokens: number
}

export type ModelUsage = {
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  cachedTokens: number | null
  // Prompt tokens written to the provider cache. GPT-6.x bills these above
  // the plain input rate.
  cacheWriteTokens: number | null
  reasoningTokens: number | null
  // The gateway reports what it charged in USD. Direct OpenAI does not.
  reportedCostUsd: number | null
}

export type StructuredSuccess = {
  kind: 'success'
  route: AiRoute
  modelId: string
  requestId: string | null
  finishReason: string | null
  content: string
  parsed: unknown
  usage: ModelUsage
  latencyMs: number
}

export type ContentFailureKind =
  | 'refusal'
  | 'response_truncated'
  | 'content_filtered'
  | 'missing_content'
  | 'malformed_json'
  | 'schema_invalid'
  | 'unexpected_model'

export type StructuredFailure = {
  kind: ContentFailureKind
  route: AiRoute
  modelId: string | null
  requestId: string | null
  finishReason: string | null
  content: string | null
  detail: string
  usage: ModelUsage | null
  latencyMs: number
}

export type StructuredOutcome =
  | { outcome: 'success'; result: StructuredSuccess }
  | { outcome: 'failed'; failure: StructuredFailure }

export class TransientModelError extends Error {
  readonly errorClass: string
  readonly httpStatus: number | null
  readonly retryAfterMs: number | null

  constructor(
    errorClass: string,
    message: string,
    httpStatus: number | null,
    retryAfterMs: number | null,
  ) {
    super(message)
    this.name = 'TransientModelError'
    this.errorClass = errorClass
    this.httpStatus = httpStatus
    this.retryAfterMs = retryAfterMs
  }
}

export class PermanentModelError extends Error {
  readonly errorClass: string
  readonly httpStatus: number | null

  constructor(
    errorClass: string,
    message: string,
    httpStatus: number | null = null,
  ) {
    super(message)
    this.name = 'PermanentModelError'
    this.errorClass = errorClass
    this.httpStatus = httpStatus
  }
}

export class GatewayUnavailableError extends Error {
  readonly errorClass: string
  readonly httpStatus: number | null
  readonly retryAfterMs: number | null

  constructor(
    errorClass: string,
    message: string,
    httpStatus: number | null,
    retryAfterMs: number | null,
  ) {
    super(message)
    this.name = 'GatewayUnavailableError'
    this.errorClass = errorClass
    this.httpStatus = httpStatus
    this.retryAfterMs = retryAfterMs
  }
}

// Thrown before any spend when the env names a model the code cannot price
// or pairs the reviewer with the extraction model.
export class ModelConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelConfigurationError'
  }
}
