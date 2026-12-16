import type { AiRoute, ModelRole } from '../validators'

export type ChatMessage = {
  role: 'system' | 'user'
  content: string
}

export type ReasoningEffort = 'low' | 'medium' | 'high'

export type StructuredRequest = {
  role: Exclude<ModelRole, 'MODEL_DECISION' | 'MODEL_ILLUSTRATION'>
  messages: ChatMessage[]
  schemaName: string
  jsonSchema: Record<string, unknown>
  reasoningEffort: ReasoningEffort
  maxCompletionTokens: number
}

export type DecisionQuestion =
  | { type: 'noul'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] }

export type DecisionAnswer = {
  type?: 'noul' | 'choice' | 'score'
  noul?: number
  choice?: string
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
}

export type DecisionRequest = {
  input: string
  questions: Record<string, DecisionQuestion>
}

export type DecisionSuccess = {
  kind: 'success'
  route: AiRoute
  modelId: string
  answers: Record<string, DecisionAnswer>
  usage: ModelUsage
  latencyMs: number
}

export type DecisionOutcome =
  | { outcome: 'disabled' }
  | { outcome: 'success'; result: DecisionSuccess }
  | { outcome: 'failed'; detail: string }

export type ModelUsage = {
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  cachedTokens: number | null
  // Prompt tokens written to the provider cache.
  cacheWriteTokens: number | null
  reasoningTokens: number | null
  // Provider-reported cost in USD when present (e.g., OpenRouter).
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

// Thrown before any spend when the env names a model the code cannot price,
// misses an API key, or pairs the reviewer with an extraction provider.
export class ModelConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelConfigurationError'
  }
}
