import type { Id } from '../_generated/dataModel'
import type { ActionCtx } from '../_generated/server'
import { completeDecision } from '../ai/provider'
import type { DecisionAnswer, DecisionQuestion } from '../ai/types'
import { hasPaymentDetails, PAYMENT_HOLD } from '../pipeline/segmentsSensitive'

export type GateLane = 'archive_only' | 'standard' | 'high_heat'

export type TriageResult = {
  lane: GateLane
  gated: boolean
  reason: string
}

// Keep decision payload well inside gemini-decision-1's 262K token window.
const MAX_TRIAGE_CHARS = 120_000

export const TRIAGE_QUESTIONS: Record<string, DecisionQuestion> = {
  has_consequential_impact: {
    type: 'noul',
    instructions:
      'Does this Louisiana public record involve meaningful public money or resident impact — such as utility rates, a tax/millage/fee change, a tax break (ITEP), a contract or grant of $100,000 or more, a parish/city/state budget, an audit finding or lawsuit over public funds, major infrastructure, or a contested rezoning/industrial project?',
  },
  is_routine_or_ceremonial_only: {
    type: 'noul',
    instructions:
      'Is this record ONLY routine or ceremonial business — such as a proclamation, unpaid board appointment, meeting cancellation, clean small-district audit with zero findings and no litigation, uncontested minor subdivision plat, or routine purchase under $100,000?',
  },
  lane: {
    type: 'choice',
    instructions: 'Pick the processing lane for this Louisiana public record.',
    criteria: {
      archive_only:
        'Routine, ceremonial, or minor item with no audit findings, no rate/tax/fee change, no major lawsuit, and no contract/grant/budget at or above $100,000. Keep stored for Ask search, skip receipt generation.',
      standard:
        'Consequential local item worth a receipt: contract or grant >= $100,000, local budget amendment, drainage/road/grid infrastructure project, pay raise, or contested rezoning — but not a statewide rate hike, $1M+ tax break, tax/millage increase, audit finding/lawsuit, or mega industrial deal.',
      high_heat:
        'High-impact item (heat 80+ candidate): utility rate case or bill change, ITEP or tax break >= $1M, audit finding of waste/fraud/litigation over public funds, new or higher tax/millage, or major industrial/data-center deal.',
    },
  },
  resident_impact: {
    type: 'score',
    instructions:
      'Rate how consequential this record is to Louisiana residents wallets, bills, or local services.',
    criteria: [
      'Ceremonial or administrative noise',
      'Minor routine item or clean audit with zero findings',
      'Moderate local spending, grant, or infrastructure item ($100k+)',
      'Major local budget, large multi-million contract, or disputed policy',
      'High-heat statewide or parish-wide impact (rates, taxes, $1M+ tax breaks, audit findings/lawsuits)',
    ],
  },
}

// Gemini returns a fractional score on the zero-based criteria above.
// The last two levels cover major local decisions and statewide impact.
const MAJOR_IMPACT = 3
export function validImpactScore(score: number): boolean {
  return Number.isFinite(score) && score >= 0 && score <= 4
}

export function classifyTriageAnswers(
  answers: Partial<Record<string, DecisionAnswer>>,
  policy: 'packet' | 'legacy' = 'packet',
): TriageResult {
  const pImpact = answers.has_consequential_impact?.noul ?? null
  const pRoutine = answers.is_routine_or_ceremonial_only?.noul ?? null
  const impactScore = answers.resident_impact?.score ?? null
  const rawChoice = answers.lane?.choice

  let lane: GateLane =
    rawChoice === 'high_heat' ||
    rawChoice === 'standard' ||
    rawChoice === 'archive_only'
      ? rawChoice
      : 'standard'

  const scored = impactScore !== null && validImpactScore(impactScore)
  const major = policy === 'packet' && scored && impactScore >= MAJOR_IMPACT
  const recallFloor = policy === 'legacy' ? 0.3 : 0.45
  // A serious impact signal takes precedence over contradictory routine
  // answers. A score alone cannot upgrade an item to the expensive writer.
  if (
    lane === 'archive_only' &&
    (major || (pImpact !== null && pImpact >= recallFloor))
  ) {
    lane = 'standard'
  } else if (
    !major &&
    pImpact !== null &&
    pRoutine !== null &&
    pImpact < 0.25 &&
    pRoutine > 0.85
  ) {
    lane = 'archive_only'
  }

  if (policy === 'packet' && lane === 'high_heat' && scored && !major) {
    lane = 'standard'
  }

  const impactPct = pImpact === null ? 'n/a' : `${Math.round(pImpact * 100)}%`
  const routinePct =
    pRoutine === null ? 'n/a' : `${Math.round(pRoutine * 100)}%`
  return {
    lane,
    gated: true,
    reason: `Decision gate routed to ${lane} (impact ${impactPct}, routine ${routinePct}).`,
  }
}

export async function triageDocument(
  ctx: ActionCtx,
  document: {
    documentId: Id<'sourceDocuments'>
    sourceName: string
    title: string
    text: string
  },
): Promise<TriageResult> {
  // Check the entire stored record, including text beyond the triage slice.
  if (hasPaymentDetails(document)) throw new Error(PAYMENT_HOLD)
  const input = `Source: ${document.sourceName}\nTitle: ${document.title}\n\n${document.text.slice(0, MAX_TRIAGE_CHARS)}`
  const outcome = await completeDecision({
    ctx,
    label: {
      scope: 'sources',
      purpose: 'document_triage',
      documentId: document.documentId,
    },
    request: {
      input,
      questions: TRIAGE_QUESTIONS,
    },
  })
  if (outcome.outcome === 'disabled') {
    return {
      lane: 'high_heat',
      gated: false,
      reason: 'Decision gate disabled; using primary extraction model.',
    }
  }
  if (outcome.outcome === 'failed') {
    // Fail open to the standard tier so a transient decision outage never
    // silently drops public records.
    return {
      lane: 'standard',
      gated: false,
      reason: `Decision gate unavailable (${outcome.detail}); falling back to standard tier.`,
    }
  }
  return classifyTriageAnswers(outcome.result.answers, 'legacy')
}
