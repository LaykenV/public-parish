import { env } from '../_generated/server'
import type { ModelRole } from '../validators'
import type { ModelUsage } from './types'
import { ModelConfigurationError } from './types'

export type ModelRates = {
  input: number
  cachedInput: number
  // Prompt tokens written to the provider cache. Equal to input when the
  // provider charges nothing extra for writes.
  cacheWrite: number
  output: number
}

export type ModelPricing = {
  standard: ModelRates
  // Rates for the whole request once the prompt passes the threshold. null
  // when the provider charges one rate at every prompt size.
  longContext: { thresholdTokens: number; rates: ModelRates } | null
}

// USD per 1M tokens, standard (not batch or flex) tier. Keyed by gateway
// model ID. Checked 2026-12-06 against:
// - google/gemini-4-neon: https://ai.google.dev/gemini-api/docs/pricing
//   ($3.00 input, $0.15 cached input, $15.00 output including thinking
//   tokens; one rate for the whole 1M context, no long-context tier;
//   implicit caching only, with no charge for cache writes).
// - openai/gpt-6.1-terra: https://developers.openai.com/api/docs/pricing
//   (short context: $1.00 input, $0.05 cached input, $1.25 for a 30-minute
//   cache write, $5.00 output; long context over 272K prompt tokens: $2.00,
//   $0.10, $2.50, $7.50). We never ask for 12-hour cache retention, so the
//   30-minute write rate applies.
// Live gateway calls on dev reported usage.cost equal to these rates, cache
// writes included.
export const MODEL_COST_USD_PER_1M_TOKENS = {
  'google/gemini-4-neon': {
    standard: { input: 3.0, cachedInput: 0.15, cacheWrite: 3.0, output: 15.0 },
    longContext: null,
  },
  'openai/gpt-6.1-terra': {
    standard: { input: 1.0, cachedInput: 0.05, cacheWrite: 1.25, output: 5.0 },
    longContext: {
      thresholdTokens: 272_000,
      rates: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, output: 7.5 },
    },
  },
} as const satisfies Record<string, ModelPricing>

export type PricedModelId = keyof typeof MODEL_COST_USD_PER_1M_TOKENS

// The models each role may run. Extraction stays on Gemini and review on
// OpenAI so the reviewer never shares a provider with the extractor.
export const SUPPORTED_MODEL_IDS: Record<ModelRole, readonly PricedModelId[]> =
  {
    MODEL_PRIMARY: ['google/gemini-4-neon'],
    MODEL_REVIEW: ['openai/gpt-6.1-terra'],
  }

export function isPricedModelId(modelId: string): modelId is PricedModelId {
  return Object.prototype.hasOwnProperty.call(
    MODEL_COST_USD_PER_1M_TOKENS,
    modelId,
  )
}

export function providerOf(modelId: string): string {
  const slash = modelId.indexOf('/')
  const prefix = slash === -1 ? '' : modelId.slice(0, slash)
  // The gateway marks floating aliases with "~", as in "~google/...".
  return prefix.replace(/^~/, '')
}

export type ModelConfig = Record<ModelRole, PricedModelId>

export function checkModelConfig(raw: {
  primary: string | undefined
  review: string | undefined
}): ModelConfig {
  const primary = raw.primary?.trim() ?? ''
  const review = raw.review?.trim() ?? ''
  if (!primary || !review) {
    throw new ModelConfigurationError(
      'Set MODEL_PRIMARY_ID and MODEL_REVIEW_ID before any model call.',
    )
  }
  for (const [role, modelId] of [
    ['MODEL_PRIMARY', primary],
    ['MODEL_REVIEW', review],
  ] as const) {
    if (!isPricedModelId(modelId)) {
      throw new ModelConfigurationError(
        `${role} is set to ${modelId}, which has no rate row. Add its official rates first.`,
      )
    }
    if (!SUPPORTED_MODEL_IDS[role].includes(modelId)) {
      throw new ModelConfigurationError(
        `${role} cannot run ${modelId}. Allowed: ${SUPPORTED_MODEL_IDS[role].join(', ')}.`,
      )
    }
  }
  if (primary === review) {
    throw new ModelConfigurationError(
      'MODEL_REVIEW must be a different model from MODEL_PRIMARY.',
    )
  }
  if (providerOf(primary) === providerOf(review)) {
    throw new ModelConfigurationError(
      'MODEL_REVIEW must come from a different provider than MODEL_PRIMARY.',
    )
  }
  return {
    MODEL_PRIMARY: primary as PricedModelId,
    MODEL_REVIEW: review as PricedModelId,
  }
}

export function configuredModels(): ModelConfig {
  return checkModelConfig({
    primary: env.MODEL_PRIMARY_ID,
    review: env.MODEL_REVIEW_ID,
  })
}

export function ratesFor(modelId: PricedModelId, promptTokens: number) {
  const pricing: ModelPricing = MODEL_COST_USD_PER_1M_TOKENS[modelId]
  if (
    pricing.longContext !== null &&
    promptTokens > pricing.longContext.thresholdTokens
  ) {
    return pricing.longContext.rates
  }
  return pricing.standard
}

export function costUsd(modelId: PricedModelId, usage: ModelUsage): number {
  const prompt = usage.promptTokens ?? 0
  const completion = usage.completionTokens ?? 0
  const cached = Math.min(usage.cachedTokens ?? 0, prompt)
  const written = Math.min(usage.cacheWriteTokens ?? 0, prompt - cached)
  const rates = ratesFor(modelId, prompt)
  const cost =
    ((prompt - cached - written) / 1_000_000) * rates.input +
    (cached / 1_000_000) * rates.cachedInput +
    (written / 1_000_000) * rates.cacheWrite +
    (completion / 1_000_000) * rates.output
  // The gateway reports cost to a fraction of a micro-dollar. Keep 8 places
  // so the two can be compared, and drop float noise past that.
  return Math.round(cost * 1e8) / 1e8
}

// Direct OpenAI echoes the bare model ID, sometimes as a dated snapshot
// such as "gpt-6.1-terra-2026-11-01".
const SNAPSHOT_SUFFIX = /^-\d{4}-\d{2}-\d{2}$/

function directOpenAiMatches(gatewayId: PricedModelId, served: string) {
  if (providerOf(gatewayId) !== 'openai') return false
  const bare = gatewayId.slice('openai/'.length)
  return (
    served === bare ||
    (served.startsWith(bare) && SNAPSHOT_SUFFIX.test(served.slice(bare.length)))
  )
}

// The model the provider says served the call must be one this role may
// run. A call that another model answered is not accepted.
export function servedModelAllowed(
  role: ModelRole,
  route: 'ai_gateway' | 'direct_openai',
  served: string | null,
): boolean {
  if (served === null) return false
  const allowed = SUPPORTED_MODEL_IDS[role]
  if (route === 'ai_gateway') {
    return (allowed as readonly string[]).includes(served)
  }
  return allowed.some((modelId) => directOpenAiMatches(modelId, served))
}

// Price a call by the model that served it. The gateway echoes the gateway
// ID. Direct OpenAI echoes the bare (sometimes dated) OpenAI ID.
export function pricedModelFor(
  route: 'ai_gateway' | 'direct_openai',
  requested: PricedModelId,
  served: string | null,
): PricedModelId | null {
  if (served === null) return requested
  if (route === 'ai_gateway') {
    return isPricedModelId(served) ? served : null
  }
  const gatewayForm = `openai/${served}`
  if (isPricedModelId(gatewayForm)) return gatewayForm
  return directOpenAiMatches(requested, served) ? requested : null
}
