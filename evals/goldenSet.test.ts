import { describe, expect, it } from 'vitest'

import { checkDraft } from '../convex/receipts/validation'
import { GOLDEN_SET } from './goldenSet'
import { computeCostUsd, scoreAsk, scoreGate, scoreReceipt } from './scoring'

describe('golden set deterministic validation', () => {
  it('covers all three triage lanes (high_heat, standard, archive_only)', () => {
    const lanes = new Set(GOLDEN_SET.map((doc) => doc.expectedLane))
    expect(lanes).toEqual(new Set(['high_heat', 'standard', 'archive_only']))
  })

  for (const doc of GOLDEN_SET) {
    if (!doc.referenceReceipt) continue
    const receipt = doc.referenceReceipt

    it(`golden receipt for ${doc.id} passes checkDraft() and scores 100% on phone-first rubric`, () => {
      expect(checkDraft(receipt, doc.text)).toEqual([])
      const scored = scoreReceipt(receipt, doc.text)
      expect(scored.deterministicPass).toBe(true)
      expect(scored.styleScore).toBe(100)
    })

    for (const askCase of doc.askCases ?? []) {
      it(`golden ask answer ${askCase.id} passes quote and detail rubric`, () => {
        const scored = scoreAsk(
          {
            answer: askCase.referenceAnswer,
            covered: true,
            quotes: receipt.citations.slice(0, 2).map((c) => c.quote),
          },
          doc.text,
        )
        expect(scored.quotesValid).toBe(true)
        expect(scored.styleScore).toBe(100)
      })
    }
  }

  it('scores gate false negatives and archive savings accurately', () => {
    const highHeatDoc = GOLDEN_SET.find((d) => d.expectedLane === 'high_heat')!
    const archiveDoc = GOLDEN_SET.find(
      (d) => d.expectedLane === 'archive_only',
    )!
    expect(scoreGate('archive_only', highHeatDoc).falseNegative).toBe(true)
    expect(scoreGate('high_heat', highHeatDoc).exactMatch).toBe(true)
    expect(scoreGate('archive_only', archiveDoc).savedExtraction).toBe(true)
  })

  it('prices decision models with zero output cost and chat models accurately', () => {
    expect(
      computeCostUsd('gemini-decision-1', {
        promptTokens: 10_000,
        cachedTokens: 0,
        completionTokens: 0,
      }),
    ).toBe(0.001)
    expect(
      computeCostUsd('muse-ember-1.1', {
        promptTokens: 10_000,
        cachedTokens: 0,
        completionTokens: 2_000,
      }),
    ).toBe(0.0014)
    expect(
      computeCostUsd('subq-savant-1.4', {
        promptTokens: 10_000,
        cachedTokens: 0,
        completionTokens: 2_000,
      }),
    ).toBe(0.002)
  })
})
