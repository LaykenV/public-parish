import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import type { ActionCtx } from '../_generated/server'
import { env } from '../_generated/server'
import type { ModelIntent } from '../pipeline/modelSchema'
import type {
  AiCallOutcome,
  AiPurpose,
  AiRoute,
  ModelRole,
  SpendingScope,
} from '../validators'
import type { PricedModelId } from './models'
import { costUsd, pricedModelFor, ratesFor } from './models'
import type { ModelUsage } from './types'
import { PermanentModelError } from './types'

export const MICROS_PER_DOLLAR = 1_000_000
export const MAX_COMPLETION_TOKENS = 32_000
// Framing the provider adds around messages and the JSON Schema.
const PROMPT_OVERHEAD_TOKENS = 4_096

// Worst case for one call. UTF-8 bytes overcount tokens for ordinary text,
// the long-context rate applies whenever the estimate could cross the
// threshold, no cache hit is assumed, and every prompt token may be billed
// as a cache write.
export function reservationMicros(
  modelId: PricedModelId,
  input: string,
  maxCompletionTokens: number,
): number {
  if (
    !Number.isSafeInteger(maxCompletionTokens) ||
    maxCompletionTokens < 0 ||
    maxCompletionTokens > MAX_COMPLETION_TOKENS
  ) {
    throw new Error('Invalid model output bound.')
  }
  const promptTokens =
    new TextEncoder().encode(input).byteLength + PROMPT_OVERHEAD_TOKENS
  const rates = ratesFor(modelId, promptTokens)
  if (maxCompletionTokens === 0 && rates.output > 0) {
    throw new Error('Invalid model output bound.')
  }
  const cost =
    (promptTokens / 1_000_000) * Math.max(rates.input, rates.cacheWrite) +
    (maxCompletionTokens / 1_000_000) * rates.output
  return Math.max(1, toMicros(cost))
}

export type CallLabel = {
  scope: SpendingScope
  role: ModelRole
  purpose: AiPurpose
  documentId?: Id<'sourceDocuments'>
  pipeline?: ModelIntent
}

export async function reserveModelCall(
  ctx: ActionCtx,
  label: CallLabel,
  route: AiRoute,
  requestedModel: PricedModelId,
  input: string,
  maxCompletionTokens: number,
): Promise<Id<'aiUsageLogs'>> {
  if (env.AI_SPENDING_GUARD_ENABLED !== 'true') {
    throw new PermanentModelError(
      'ai_spending_limit',
      'Paid AI processing is paused because its spending guard is off.',
    )
  }
  const logId = await ctx.runMutation(internal.ai.spendingLedger.reserve, {
    ...label,
    route,
    requestedModel,
    micros: reservationMicros(requestedModel, input, maxCompletionTokens),
  })
  if (logId === null) {
    throw new PermanentModelError(
      'ai_spending_limit',
      'Paid AI processing is paused because its allowance is used up, expired, or off.',
    )
  }
  return logId
}

export type Settlement = {
  outcome: Exclude<AiCallOutcome, 'reserved'>
  route: AiRoute
  requestedModel: PricedModelId
  servedModel: string | null
  usage: ModelUsage | null
  latencyMs: number
  requestId: string | null
  httpStatus: number | null
  errorDetail: string | null
  // True when the provider refused the request before any inference ran,
  // such as an auth failure or a rejected parameter.
  noInference: boolean
}

export type Charge = {
  chargedMicros: number | null
  pricedModel: PricedModelId | null
  estimatedUsd: number | null
  note: string | null
}

function toMicros(usd: number): number {
  // Round up to a whole micro-dollar, after dropping float noise such as
  // 10500.000000000002.
  return Math.ceil(Number((usd * MICROS_PER_DOLLAR).toFixed(4)))
}

function validReportedCost(usage: ModelUsage | null): number | null {
  const reported = usage?.reportedCostUsd
  return typeof reported === 'number' &&
    Number.isFinite(reported) &&
    reported >= 0
    ? reported
    : null
}

// null chargedMicros means "keep the full reservation".
export function chargeFor(settlement: Settlement): Charge {
  const { usage } = settlement
  const reported = validReportedCost(usage)
  const priced =
    usage === null
      ? null
      : pricedModelFor(
          settlement.route,
          settlement.requestedModel,
          settlement.servedModel,
        )
  if (
    usage !== null &&
    usage.promptTokens !== null &&
    usage.completionTokens !== null &&
    priced !== null
  ) {
    const estimatedUsd = costUsd(priced, usage)
    // Charge whichever is higher, our estimate or what the gateway reports.
    return {
      chargedMicros: toMicros(Math.max(estimatedUsd, reported ?? 0)),
      pricedModel: priced,
      estimatedUsd,
      note: null,
    }
  }
  if (reported !== null) {
    return {
      chargedMicros: toMicros(reported),
      pricedModel: priced,
      estimatedUsd: null,
      note: 'Token counts or a rate row were missing, so the gateway-reported cost was charged.',
    }
  }
  if (usage !== null && priced === null && settlement.servedModel !== null) {
    return {
      chargedMicros: null,
      pricedModel: null,
      estimatedUsd: null,
      note: `Served model ${settlement.servedModel} has no rate row, so the full reservation stays charged.`,
    }
  }
  if (settlement.noInference) {
    return {
      chargedMicros: 0,
      pricedModel: null,
      estimatedUsd: null,
      note: null,
    }
  }
  return {
    chargedMicros: null,
    pricedModel: null,
    estimatedUsd: null,
    note: 'No usage came back, so the full reservation stays charged.',
  }
}

export async function settleModelCall(
  ctx: ActionCtx,
  logId: Id<'aiUsageLogs'>,
  settlement: Settlement,
  journal?: { reply: unknown },
): Promise<void> {
  const usage = settlement.usage
  // Missing token counts on the decisions endpoint historically read as
  // zero. An item run must hold the reservation until the cost is known.
  const missingUsage =
    journal &&
    !settlement.noInference &&
    (!usage?.promptTokens ||
      usage.promptTokens < 0 ||
      (usage.completionTokens ?? 0) < 0) &&
    validReportedCost(usage) === null
  const charge = chargeFor(
    missingUsage ? { ...settlement, usage: null } : settlement,
  )
  // A provider error can echo the request. Keep private attempt logs free
  // of arbitrary response text and cap the cached parsed reply separately.
  const detail = [journal ? null : settlement.errorDetail, charge.note]
    .filter((part): part is string => part !== null)
    .join(' ')
  const reply = journal?.reply == null ? null : JSON.stringify(journal.reply)
  await ctx.runMutation(internal.ai.spendingLedger.settle, {
    logId,
    ...(journal
      ? {
          pipelineReply:
            reply && new TextEncoder().encode(reply).byteLength <= 192_000
              ? reply
              : null,
        }
      : {}),
    chargedMicros: charge.chargedMicros,
    outcome: settlement.outcome,
    ...(settlement.servedModel === null
      ? {}
      : { servedModel: settlement.servedModel }),
    ...(charge.pricedModel === null ? {} : { pricedModel: charge.pricedModel }),
    ...(charge.estimatedUsd === null
      ? {}
      : { estimatedUsd: charge.estimatedUsd }),
    ...(usage?.reportedCostUsd == null
      ? {}
      : { gatewayReportedUsd: usage.reportedCostUsd }),
    ...(usage?.promptTokens == null
      ? {}
      : { promptTokens: usage.promptTokens }),
    ...(usage?.cachedTokens == null
      ? {}
      : { cachedPromptTokens: usage.cachedTokens }),
    ...(usage?.cacheWriteTokens == null
      ? {}
      : { cacheWritePromptTokens: usage.cacheWriteTokens }),
    ...(usage?.completionTokens == null
      ? {}
      : { completionTokens: usage.completionTokens }),
    ...(usage?.reasoningTokens == null
      ? {}
      : { reasoningTokens: usage.reasoningTokens }),
    latencyMs: settlement.latencyMs,
    ...(settlement.requestId === null
      ? {}
      : { requestId: settlement.requestId }),
    ...(settlement.httpStatus === null
      ? {}
      : { httpStatus: settlement.httpStatus }),
    ...(detail.length === 0 ? {} : { errorDetail: detail.slice(0, 500) }),
  })
}
