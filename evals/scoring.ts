import type { ChatMessage, ReasoningEffort } from '../convex/ai/types'
import { appearsInRecord } from '../convex/receipts/locators'
import { checkDraft } from '../convex/receipts/validation'
import type { ReceiptDraft } from '../convex/validators'
import type { GateLane, GoldenDocument } from './goldenSet'
import { TRIAGE_GATE_QUESTIONS } from './prompts'

export type EvalModelId =
  | 'gemini-decision-1'
  | 'subq-snap-1.3'
  | 'muse-ember-1.1'
  | 'subq-savant-1.4'
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'

export type EvalModelSpec = {
  id: EvalModelId
  provider: 'google' | 'meta' | 'subquadratic'
  kind: 'decision' | 'chat'
  // USD per 1M tokens (Dec 2026 standard rates)
  inputPer1M: number
  cachedInputPer1M: number
  outputPer1M: number
  supportsReasoningEffort: boolean
}

export const EVAL_MODELS: Record<EvalModelId, EvalModelSpec> = {
  'gemini-decision-1': {
    id: 'gemini-decision-1',
    provider: 'google',
    kind: 'decision',
    inputPer1M: 0.1,
    cachedInputPer1M: 0.1,
    outputPer1M: 0,
    supportsReasoningEffort: false,
  },
  'subq-snap-1.3': {
    id: 'subq-snap-1.3',
    provider: 'subquadratic',
    kind: 'decision',
    inputPer1M: 0.04,
    cachedInputPer1M: 0.04,
    outputPer1M: 0,
    supportsReasoningEffort: false,
  },
  'muse-ember-1.1': {
    id: 'muse-ember-1.1',
    provider: 'meta',
    kind: 'chat',
    inputPer1M: 0.07,
    cachedInputPer1M: 0.002,
    outputPer1M: 0.35,
    supportsReasoningEffort: true,
  },
  'subq-savant-1.4': {
    id: 'subq-savant-1.4',
    provider: 'subquadratic',
    kind: 'chat',
    inputPer1M: 0.1,
    cachedInputPer1M: 0.01,
    outputPer1M: 0.5,
    supportsReasoningEffort: true,
  },
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    provider: 'google',
    kind: 'chat',
    inputPer1M: 1.5,
    cachedInputPer1M: 0.15,
    outputPer1M: 7.5,
    supportsReasoningEffort: true,
  },
  'gemini-4-neon': {
    id: 'gemini-4-neon',
    provider: 'google',
    kind: 'chat',
    inputPer1M: 3.0,
    cachedInputPer1M: 0.15,
    outputPer1M: 15.0,
    supportsReasoningEffort: true,
  },
}

export type EvalUsage = {
  promptTokens: number
  cachedTokens: number
  completionTokens: number
}

export function computeCostUsd(modelId: EvalModelId, usage: EvalUsage): number {
  const spec = EVAL_MODELS[modelId]
  const cached = Math.min(usage.cachedTokens, usage.promptTokens)
  const uncached = usage.promptTokens - cached
  const cost =
    (uncached / 1_000_000) * spec.inputPer1M +
    (cached / 1_000_000) * spec.cachedInputPer1M +
    (usage.completionTokens / 1_000_000) * spec.outputPer1M
  return Math.round(cost * 1e8) / 1e8
}

export type ReceiptScore = {
  deterministicPass: boolean
  problems: Array<string>
  styleScore: number
  styleNotes: Array<string>
}

export function scoreReceipt(
  draft: ReceiptDraft,
  documentText: string,
): ReceiptScore {
  const problems = checkDraft(draft, documentText)
  const styleNotes: Array<string> = []
  let points = 0
  const maxPoints = 5

  // 1. No raw markdown asterisks anywhere visible to residents
  const allText = [
    draft.headline,
    draft.plainEnglishSummary,
    ...draft.tldrBullets,
    draft.moneyImpact.summary,
  ].join('\n')
  if (!allText.includes('**')) {
    points += 1
  } else {
    styleNotes.push('Contains raw markdown ** asterisks')
  }

  // 2. Phone-first labeled bullets ("The money: ...", "When & where: ...")
  const labeledBullets = draft.tldrBullets.filter((b) =>
    /^[A-Z][^:]{2,32}: .+/.test(b.trim()),
  ).length
  if (
    draft.tldrBullets.length > 0 &&
    labeledBullets === draft.tldrBullets.length
  ) {
    points += 1
  } else {
    styleNotes.push(
      `Only ${labeledBullets}/${draft.tldrBullets.length} bullets use crisp "Label: ..." format`,
    )
  }

  // 3. Phone-friendly summary length (<= 440 chars)
  if (draft.plainEnglishSummary.length <= 440) {
    points += 1
  } else {
    styleNotes.push(
      `Summary is ${draft.plainEnglishSummary.length} chars (target <= 440 for phones)`,
    )
  }

  // 4. Bullets avoid noisy penny-exact multi-million figures (e.g., $2,052,240.28)
  const pennyClutter = draft.tldrBullets.some((b) =>
    /\$\d{1,3}(?:,\d{3}){2,}\.\d{2}\b/.test(b),
  )
  if (!pennyClutter) {
    points += 1
  } else {
    styleNotes.push('Bullets include penny-exact million-dollar amounts')
  }

  // 5. Multiple verbatim citations backing the receipt
  if (draft.citations.length >= 2) {
    points += 1
  } else {
    styleNotes.push(`Only ${draft.citations.length} citation(s) (target >= 2)`)
  }

  return {
    deterministicPass: problems.length === 0,
    problems,
    styleScore: Math.round((points / maxPoints) * 100),
    styleNotes,
  }
}

export type AskScore = {
  quotesValid: boolean
  invalidQuotes: Array<string>
  wordCount: number
  styleScore: number
  styleNotes: Array<string>
}

export function scoreAsk(
  response: { answer: string; covered: boolean; quotes: Array<string> },
  documentText: string,
): AskScore {
  const invalidQuotes = response.quotes.filter(
    (quote) => !appearsInRecord(quote, documentText),
  )
  const words = response.answer.trim().split(/\s+/).filter(Boolean).length
  const firstSentence = response.answer.split(/(?<=[.!?])\s+/)[0] ?? ''
  const firstSentenceWords = firstSentence
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  const styleNotes: Array<string> = []
  let points = 0
  const maxPoints = 5

  if (response.covered) points += 1
  else styleNotes.push('Marked covered=false on an answerable record question')

  if (invalidQuotes.length === 0 && response.quotes.length >= 1) points += 1
  else
    styleNotes.push(
      invalidQuotes.length > 0
        ? `${invalidQuotes.length} quote(s) not verbatim in record`
        : 'Returned zero verbatim quotes',
    )

  if (!response.answer.includes('**')) points += 1
  else styleNotes.push('Contains raw markdown ** asterisks')

  if (firstSentenceWords > 0 && firstSentenceWords <= 28) points += 1
  else
    styleNotes.push(
      `Opening sentence is ${firstSentenceWords} words (target <= 28 for direct answer)`,
    )

  if (words >= 45 && words <= 190) points += 1
  else
    styleNotes.push(`Answer is ${words} words (target 45-190 for detailed Ask)`)

  return {
    quotesValid: invalidQuotes.length === 0 && response.quotes.length >= 1,
    invalidQuotes,
    wordCount: words,
    styleScore: Math.round((points / maxPoints) * 100),
    styleNotes,
  }
}

export type GateScore = {
  expectedLane: GateLane
  predictedLane: GateLane
  exactMatch: boolean
  falseNegative: boolean
  savedExtraction: boolean
}

export function scoreGate(
  predictedLane: GateLane,
  doc: GoldenDocument,
): GateScore {
  return {
    expectedLane: doc.expectedLane,
    predictedLane,
    exactMatch: predictedLane === doc.expectedLane,
    falseNegative:
      doc.expectedLane !== 'archive_only' && predictedLane === 'archive_only',
    savedExtraction:
      doc.expectedLane === 'archive_only' && predictedLane === 'archive_only',
  }
}

export type DecisionCallResult = {
  lane: GateLane
  hasConsequentialImpact: number | null
  isRoutineOnly: number | null
  residentImpactScore: number | null
  inputTokens: number
  latencyMs: number
  costUsd: number
}

// Direct Gemini Decisions API call (POST /v1beta/decisions).
// Applies conservative safety floor: never drop a document to archive_only
// unless has_consequential_impact < 0.30 AND lane === 'archive_only'.
export async function callGeminiDecision(
  apiKey: string,
  doc: Pick<GoldenDocument, 'sourceName' | 'title' | 'text'>,
): Promise<DecisionCallResult> {
  const startedAt = Date.now()
  const input = `Source: ${doc.sourceName}\nTitle: ${doc.title}\n\n${doc.text}`
  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/decisions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: 'gemini-decision-1',
        input,
        questions: TRIAGE_GATE_QUESTIONS,
      }),
    },
  )
  const latencyMs = Date.now() - startedAt
  if (!response.ok) {
    const errText = await response.text()
    throw new Error(
      `gemini-decision-1 HTTP ${response.status}: ${errText.slice(0, 400)}`,
    )
  }
  const body = (await response.json()) as {
    answers?: {
      has_consequential_impact?: { noul?: number }
      is_routine_or_ceremonial_only?: { noul?: number }
      lane?: { choice?: string; probabilities?: Record<string, number> }
      resident_impact?: { score?: number }
    }
    usage?: { total_input_tokens?: number; total_tokens?: number }
    usageMetadata?: { inputTokenCount?: number }
  }
  const hasImpact = body.answers?.has_consequential_impact?.noul ?? null
  const isRoutine = body.answers?.is_routine_or_ceremonial_only?.noul ?? null
  const rawChoice = body.answers?.lane?.choice
  const impactScore = body.answers?.resident_impact?.score ?? null

  let lane: GateLane =
    rawChoice === 'high_heat' ||
    rawChoice === 'standard' ||
    rawChoice === 'archive_only'
      ? rawChoice
      : 'standard'

  // Recall-first safety guard + high-confidence routine override:
  // - Never skip if p(consequential impact) >= 0.30.
  // - If p(consequential impact) < 0.25 AND p(routine/ceremonial only) > 0.85
  //   (e.g. a clean small-district audit with zero findings), route to archive_only.
  if (lane === 'archive_only' && hasImpact !== null && hasImpact >= 0.3) {
    lane = 'standard'
  } else if (
    hasImpact !== null &&
    isRoutine !== null &&
    hasImpact < 0.25 &&
    isRoutine > 0.85
  ) {
    lane = 'archive_only'
  }

  const inputTokens =
    body.usage?.total_input_tokens ?? body.usageMetadata?.inputTokenCount ?? 0
  return {
    lane,
    hasConsequentialImpact: hasImpact,
    isRoutineOnly: isRoutine,
    residentImpactScore: impactScore,
    inputTokens,
    latencyMs,
    costUsd: computeCostUsd('gemini-decision-1', {
      promptTokens: inputTokens,
      cachedTokens: 0,
      completionTokens: 0,
    }),
  }
}

export type ChatCallOptions = {
  endpointUrl: string
  apiKey: string
  modelId: EvalModelId
  wireModel: string
  messages: Array<ChatMessage>
  schemaName: string
  jsonSchema: Record<string, unknown>
  reasoningEffort?: ReasoningEffort
  maxCompletionTokens: number
}

export type ChatCallResult<T> = {
  parsed: T
  usage: EvalUsage
  latencyMs: number
  costUsd: number
}

export async function callOpenAiCompatChat<T>(
  options: ChatCallOptions,
): Promise<ChatCallResult<T>> {
  const startedAt = Date.now()
  const spec = EVAL_MODELS[options.modelId]
  const payload: Record<string, unknown> = {
    model: options.wireModel,
    messages: options.messages,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: options.schemaName,
        strict: true,
        schema: options.jsonSchema,
      },
    },
    max_completion_tokens: options.maxCompletionTokens,
  }
  if (spec.supportsReasoningEffort && options.reasoningEffort) {
    payload.reasoning_effort = options.reasoningEffort
  }

  const response = await fetch(options.endpointUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  const latencyMs = Date.now() - startedAt
  if (!response.ok) {
    const errText = await response.text()
    throw new Error(
      `${options.modelId} HTTP ${response.status}: ${errText.slice(0, 400)}`,
    )
  }
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number }
    }
  }
  const content = body.choices?.[0]?.message?.content
  if (typeof content !== 'string' || content.length === 0) {
    throw new Error(`${options.modelId} returned empty content`)
  }
  const usage: EvalUsage = {
    promptTokens: body.usage?.prompt_tokens ?? 0,
    cachedTokens: body.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    completionTokens: body.usage?.completion_tokens ?? 0,
  }
  return {
    parsed: JSON.parse(content) as T,
    usage,
    latencyMs,
    costUsd: computeCostUsd(options.modelId, usage),
  }
}
