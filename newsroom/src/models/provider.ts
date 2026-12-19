import type { ProviderFamily } from '../types.js'

export interface StructuredModelRequest {
  systemPrompt: string
  userPrompt: string
  schemaName: string
  jsonSchema: Record<string, unknown>
  temperature?: number
  timeoutMs?: number
}

export interface StructuredModelResult<T> {
  data: T
  model: string
  provider: string
  providerFamily: ProviderFamily
  rawText: string
}

export interface RuntimeReadinessResult {
  ready: boolean
  detail: string
}

export interface ModelRunner {
  readonly model: string
  readonly provider: string
  readonly providerFamily: ProviderFamily
  verifyRuntimeReady?: () => Promise<RuntimeReadinessResult>
  runStructured: <T>(
    request: StructuredModelRequest,
  ) => Promise<StructuredModelResult<T>>
}

/**
 * Normalizes a provider or model identifier into one of the five canonical
 * provider families so clean-room review can guarantee cross-family separation.
 */
export function normalizeProviderFamily(
  providerOrModel: string,
): ProviderFamily {
  const lower = providerOrModel.trim().toLowerCase()
  if (!lower) {
    throw new Error('Provider or model identifier must not be empty')
  }
  if (lower.includes('antigravity')) {
    throw new Error(
      'Antigravity is not permitted as a newsroom model provider',
    )
  }
  if (
    lower.includes('anthropic') ||
    lower.includes('claude')
  ) {
    return 'anthropic'
  }
  if (
    lower.includes('openai') ||
    lower.includes('codex') ||
    lower.startsWith('gpt-') ||
    lower.includes('/gpt-') ||
    /^o[134](-|$)/.test(lower) ||
    lower.includes('/o1') ||
    lower.includes('/o3') ||
    lower.includes('/o4')
  ) {
    return 'openai'
  }
  if (
    lower.includes('deepseek')
  ) {
    return 'deepseek'
  }
  if (
    lower.includes('meta') ||
    lower.includes('llama') ||
    lower.includes('muse')
  ) {
    return 'meta'
  }
  if (
    lower.includes('google') ||
    lower.includes('gemini')
  ) {
    return 'google'
  }
  throw new Error(
    `Unable to classify provider family for "${providerOrModel}"`,
  )
}

/**
 * Picks the first clean-room reviewer whose provider family is strictly
 * different from the writer's provider family.
 */
export function selectCleanRoomReviewer(
  writerProviderOrModel: string,
  reviewers: ReadonlyArray<ModelRunner>,
): ModelRunner {
  const writerFamily = normalizeProviderFamily(writerProviderOrModel)
  const selected = reviewers.find(
    (runner) => runner.providerFamily !== writerFamily,
  )
  if (!selected) {
    throw new Error(
      `No clean-room reviewer available outside writer provider family "${writerFamily}"`,
    )
  }
  return selected
}

/**
 * Parses a JSON object from model output, tolerating fenced ```json blocks or
 * surrounding explanatory text when a CLI wrapper adds preamble.
 */
export function parseJsonObjectFromText<T>(rawText: string): T {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new Error('Model returned empty output when JSON was expected')
  }

  try {
    return JSON.parse(trimmed) as T
  } catch {
    // Fall through to fence/brace extraction.
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T
    } catch {
      // Continue to brace scan.
    }
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = trimmed.slice(firstBrace, lastBrace + 1)
    return JSON.parse(candidate) as T
  }

  throw new Error(
    `Failed to parse structured JSON from model output: ${trimmed.slice(0, 200)}`,
  )
}
