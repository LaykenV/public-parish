import { env } from '../_generated/server'
import type { AiRoute, ModelRole } from '../validators'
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

// USD per 1M tokens, standard (not batch) tier. Checked 2026-12-10 against:
// - google/gemini-4-neon: $3.00 input, $0.15 cached input, $15.00 output
//   (including thinking tokens; flat across the 1M context window).
// - google/gemini-4-hydrogen: $1.50 input, $0.15 cached input, $7.50 output
//   (including thinking tokens; flat across the 1M context window).
// - google/gemini-decision-1: $0.10 input, $0.00 output (System 1 decision
//   model — returns calibrated probabilities in a single pass).
// - meta/muse-ember-1.1: $0.07 input, $0.002 cached input, $0.35 output
//   (flat across the 1M context window; $0 during launch promo on OpenRouter,
//   priced at standard post-promo rates here so budgets stay conservative).
export const MODEL_COST_USD_PER_1M_TOKENS = {
  'google/gemini-4-neon': {
    standard: { input: 3.0, cachedInput: 0.15, cacheWrite: 3.0, output: 15.0 },
    longContext: null,
  },
  'google/gemini-4-hydrogen': {
    standard: { input: 1.5, cachedInput: 0.15, cacheWrite: 1.5, output: 7.5 },
    longContext: null,
  },
  'google/gemini-decision-1': {
    standard: { input: 0.1, cachedInput: 0.1, cacheWrite: 0.1, output: 0 },
    longContext: null,
  },
  'meta/muse-ember-1.1': {
    standard: {
      input: 0.07,
      cachedInput: 0.002,
      cacheWrite: 0.07,
      output: 0.35,
    },
    longContext: null,
  },
} as const satisfies Record<string, ModelPricing>

export type PricedModelId = keyof typeof MODEL_COST_USD_PER_1M_TOKENS

// Allowed non-GPT models per role. Extraction/Ask run on direct Gemini
// (burning monthly Google Cloud credits), routing runs on Gemini Decision,
// and fact-check review runs on Meta Muse Ember 1.1 via OpenRouter so the
// reviewer never shares a provider with any extraction model.
export const SUPPORTED_MODEL_IDS: Record<ModelRole, readonly PricedModelId[]> =
  {
    MODEL_PRIMARY: ['google/gemini-4-neon', 'google/gemini-4-hydrogen'],
    MODEL_STANDARD: ['google/gemini-4-hydrogen', 'google/gemini-4-neon'],
    MODEL_REVIEW: ['meta/muse-ember-1.1'],
    MODEL_DECISION: ['google/gemini-decision-1'],
  }

export const DEFAULT_DECISION_MODEL_ID: PricedModelId =
  'google/gemini-decision-1'

export function isPricedModelId(modelId: string): modelId is PricedModelId {
  return Object.prototype.hasOwnProperty.call(
    MODEL_COST_USD_PER_1M_TOKENS,
    modelId,
  )
}

export function providerOf(modelId: string): string {
  const slash = modelId.indexOf('/')
  const prefix = slash === -1 ? '' : modelId.slice(0, slash)
  return prefix.replace(/^~/, '')
}

// Stored receipts carry the name returned by the provider. Accept only the
// exact canonical names and known wire forms, including the Muse free tier.
// An unknown prefix or suffix cannot establish an independent review.
export function hasIndependentReview(
  extraction: string,
  review: string | undefined,
): boolean {
  const writer = [
    ...SUPPORTED_MODEL_IDS.MODEL_PRIMARY,
    ...SUPPORTED_MODEL_IDS.MODEL_STANDARD,
  ].find((id) => {
    if (extraction === id) return true
    if (providerOf(id) !== 'google') return false
    const bare = id.slice('google/'.length)
    return extraction === bare || extraction === 'models/' + bare
  })
  const reviewer = SUPPORTED_MODEL_IDS.MODEL_REVIEW.find(
    (id) => review === id || review === id + ':free',
  )
  return !!writer && !!reviewer && providerOf(writer) !== providerOf(reviewer)
}

export function routeForModel(
  modelId: PricedModelId,
): 'direct_gemini' | 'openrouter' {
  return providerOf(modelId) === 'google' ? 'direct_gemini' : 'openrouter'
}

export type ModelConfig = {
  MODEL_PRIMARY: PricedModelId
  MODEL_STANDARD: PricedModelId
  MODEL_REVIEW: PricedModelId
  // null only when MODEL_DECISION_ID is explicitly set to "off".
  MODEL_DECISION: PricedModelId | null
}

export function checkModelConfig(raw: {
  primary: string | undefined
  standard?: string | undefined
  review: string | undefined
  decision?: string | undefined
}): ModelConfig {
  const primary = raw.primary?.trim() ?? ''
  const review = raw.review?.trim() ?? ''
  if (!primary || !review) {
    throw new ModelConfigurationError(
      'Set MODEL_PRIMARY_ID and MODEL_REVIEW_ID before any model call.',
    )
  }
  const standard = raw.standard?.trim() || primary
  const rawDecision = raw.decision?.trim()
  const decision =
    rawDecision === 'off'
      ? null
      : rawDecision && rawDecision.length > 0
        ? rawDecision
        : DEFAULT_DECISION_MODEL_ID

  const checks: Array<[ModelRole, string]> = [
    ['MODEL_PRIMARY', primary],
    ['MODEL_STANDARD', standard],
    ['MODEL_REVIEW', review],
  ]
  if (decision !== null) checks.push(['MODEL_DECISION', decision])

  for (const [role, modelId] of checks) {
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
  for (const writerId of [primary, standard]) {
    if (writerId === review) {
      throw new ModelConfigurationError(
        'MODEL_REVIEW must be a different model from MODEL_PRIMARY and MODEL_STANDARD.',
      )
    }
    if (providerOf(writerId) === providerOf(review)) {
      throw new ModelConfigurationError(
        'MODEL_REVIEW must come from a different provider than MODEL_PRIMARY and MODEL_STANDARD.',
      )
    }
  }
  return {
    MODEL_PRIMARY: primary as PricedModelId,
    MODEL_STANDARD: standard as PricedModelId,
    MODEL_REVIEW: review as PricedModelId,
    MODEL_DECISION: decision as PricedModelId | null,
  }
}

export function configuredModels(): ModelConfig {
  return checkModelConfig({
    primary: env.MODEL_PRIMARY_ID,
    standard: env.MODEL_STANDARD_ID,
    review: env.MODEL_REVIEW_ID,
    decision: env.MODEL_DECISION_ID,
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
  return Math.round(cost * 1e8) / 1e8
}

// Direct Gemini echoes "gemini-4-neon" or "models/gemini-4-neon".
// OpenRouter echoes "meta/muse-ember-1.1", "meta/muse-ember-1.1:free", or a
// dated variant like "meta/muse-ember-1.1-20261208:free".
const SNAPSHOT_SUFFIX = /^(?:-\d{8}|-\d{4}-\d{2}-\d{2})$/

function stripOpenRouterVariant(served: string): string {
  const colon = served.indexOf(':')
  return colon === -1 ? served : served.slice(0, colon)
}

function directGeminiMatches(modelId: PricedModelId, served: string): boolean {
  if (providerOf(modelId) !== 'google') return false
  const bare = modelId.slice('google/'.length)
  const clean = served.replace(/^models\//, '')
  return (
    clean === bare ||
    clean === modelId ||
    (clean.startsWith(bare) && SNAPSHOT_SUFFIX.test(clean.slice(bare.length)))
  )
}

function openRouterMatches(modelId: PricedModelId, served: string): boolean {
  const base = stripOpenRouterVariant(served)
  return (
    base === modelId ||
    (base.startsWith(modelId) &&
      SNAPSHOT_SUFFIX.test(base.slice(modelId.length)))
  )
}

// The model the provider says served the call must be one this role may
// run. A call that another model answered is not accepted.
export function servedModelAllowed(
  role: ModelRole,
  route: AiRoute,
  served: string | null,
): boolean {
  if (served === null) return false
  const allowed = SUPPORTED_MODEL_IDS[role]
  if (route === 'direct_gemini') {
    return allowed.some((modelId) => directGeminiMatches(modelId, served))
  }
  if (route === 'openrouter') {
    return allowed.some((modelId) => openRouterMatches(modelId, served))
  }
  return (allowed as readonly string[]).includes(served)
}

// Price a call by the model that served it.
export function pricedModelFor(
  route: AiRoute,
  requested: PricedModelId,
  served: string | null,
): PricedModelId | null {
  if (served === null) return requested
  if (route === 'direct_gemini') {
    const clean = served.replace(/^models\//, '')
    const canonical = clean.includes('/') ? clean : `google/${clean}`
    if (isPricedModelId(canonical)) return canonical
    return directGeminiMatches(requested, served) ? requested : null
  }
  if (route === 'openrouter') {
    const base = stripOpenRouterVariant(served)
    if (isPricedModelId(base)) return base
    return openRouterMatches(requested, served) ? requested : null
  }
  return isPricedModelId(served) ? served : null
}
