import type { ProviderFamily } from '../types.js'
import { normalizeProviderFamily, parseJsonObjectFromText } from './provider.js'
import type {
  ModelRunner,
  RuntimeReadinessResult,
  StructuredModelRequest,
  StructuredModelResult,
} from './provider.js'

export interface BulkTierRunnerOptions {
  apiKey: string
  model?: string
  baseUrl?: string
  provider?: string
  fetchFn?: typeof globalThis.fetch
  defaultTimeoutMs?: number
  siteReferer?: string
  siteTitle?: string
  onUsage?: (usage: Record<string, unknown>) => void
}

interface OpenAiCompatibleResponse {
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
  model?: string
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>
    }
  }>
}

function extractMessageText(response: OpenAiCompatibleResponse): string {
  const content = response.choices?.[0]?.message?.content
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('\n')
  }
  return ''
}

/**
 * Bulk-tier OpenRouter / OpenAI-compatible model runner for high-volume packet
 * splitting, anchor scanning, and routine extraction (e.g. google/gemini-helium
 * or meta/muse-ember-1.1).
 */
export class BulkTierRunner implements ModelRunner {
  readonly model: string
  readonly provider: string
  readonly providerFamily: ProviderFamily
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchFn: typeof globalThis.fetch
  private readonly defaultTimeoutMs: number
  private readonly siteReferer: string
  private readonly siteTitle: string
  private readonly onUsage?: BulkTierRunnerOptions['onUsage']

  constructor(options: BulkTierRunnerOptions) {
    if (!options.apiKey) {
      throw new Error('OPENROUTER_API_KEY is required for BulkTierRunner')
    }
    this.apiKey = options.apiKey
    this.onUsage = options.onUsage
    this.model = options.model ?? 'google/gemini-helium'
    this.providerFamily = normalizeProviderFamily(
      options.provider ?? this.model,
    )
    // Emit canonical gate-accepted provider family name (e.g. "deepseek", "meta").
    this.provider = this.providerFamily
    this.baseUrl = (options.baseUrl ?? 'https://openrouter.ai/api/v1').replace(
      /\/+$/,
      '',
    )
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 90_000
    this.siteReferer = options.siteReferer ?? 'https://www.publicparish.com'
    this.siteTitle = options.siteTitle ?? 'Public Parish Newsroom V3'
  }

  async verifyRuntimeReady(): Promise<RuntimeReadinessResult> {
    if (!this.apiKey.trim()) {
      return {
        ready: false,
        detail: `BulkTierRunner (${this.model}) is missing OPENROUTER_API_KEY`,
      }
    }
    return {
      ready: true,
      detail: `BulkTierRunner (${this.provider}:${this.model}) configured via ${this.baseUrl}`,
    }
  }

  async runStructured<T>(
    request: StructuredModelRequest,
  ): Promise<StructuredModelResult<T>> {
    const controller = new AbortController()
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const schemaInstruction = `\n\nReturn ONLY one valid JSON object matching schema "${request.schemaName}" (no markdown fences, no commentary):\n${JSON.stringify(request.jsonSchema)}`
      const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          'http-referer': this.siteReferer,
          'x-title': this.siteTitle,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: request.temperature ?? 0,
          reasoning: { effort: 'high' },
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${request.systemPrompt}${schemaInstruction}` },
            { role: 'user', content: request.userPrompt },
          ],
        }),
        signal: controller.signal,
      })

      clearTimeout(timer)

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(
          `BulkTierRunner HTTP ${response.status} for ${this.model}: ${body.slice(0, 300)}`,
        )
      }

      const payload = (await response.json()) as OpenAiCompatibleResponse & {
        choices?: Array<{
          finish_reason?: string
          message?: {
            content?: string | Array<{ type?: string; text?: string }>
            reasoning?: string
          }
        }>
      }
      this.onUsage?.({
        model: payload.model ?? this.model,
        effort: 'high',
        task: request.schemaName,
        inputTokens: payload.usage?.prompt_tokens,
        outputTokens: payload.usage?.completion_tokens,
        costUsd: payload.usage?.cost,
      })
      const rawText = extractMessageText(payload)
      if (!rawText.trim()) {
        const finish = payload.choices?.[0]?.finish_reason ?? 'unknown'
        const reasoningLen = payload.choices?.[0]?.message?.reasoning?.length ?? 0
        throw new Error(
          `Model ${this.model} returned empty content (finish_reason=${finish}, reasoning_chars=${reasoningLen})`,
        )
      }
      const data = parseJsonObjectFromText<T>(rawText)

      return {
        data,
        model: payload.model ?? this.model,
        provider: this.provider,
        providerFamily: this.providerFamily,
        rawText,
      }
    } catch (err) {
      clearTimeout(timer)
      throw err
    }
  }
}
