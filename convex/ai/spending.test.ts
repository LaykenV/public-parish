import { describe, expect, test } from 'vitest'

import type { Settlement } from './spending'
import { chargeFor, reservationMicros } from './spending'

const settlement = (overrides: Partial<Settlement>): Settlement => ({
  outcome: 'success',
  route: 'direct_gemini',
  requestedModel: 'google/gemini-4-neon',
  servedModel: 'gemini-4-neon',
  usage: {
    promptTokens: 1_000,
    completionTokens: 500,
    totalTokens: 1_500,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 200,
    reportedCostUsd: null,
  },
  latencyMs: 900,
  requestId: 'req_1',
  httpStatus: 200,
  errorDetail: null,
  noInference: false,
  ...overrides,
})

describe('reservations', () => {
  test('cover the prompt bytes plus overhead and the full output bound', () => {
    // (4 bytes + 4,096 overhead) x $3 + 1,000 x $15, per million tokens.
    expect(reservationMicros('google/gemini-4-neon', 'abcd', 1_000)).toBe(
      Math.ceil(4_100 * 3 + 1_000 * 15),
    )
  })

  test('allows zero maxCompletionTokens for zero-output decision models', () => {
    // (4 bytes + 4,096 overhead) x $0.10 per million tokens = 410 micros.
    expect(reservationMicros('google/gemini-decision-1', 'abcd', 0)).toBe(
      Math.ceil(4_100 * 0.1),
    )
    expect(() => reservationMicros('google/gemini-4-neon', 'abcd', 0)).toThrow(
      'Invalid model output bound.',
    )
  })

  test('refuse an output bound above the cap', () => {
    expect(() =>
      reservationMicros('google/gemini-4-neon', 'a', 32_001),
    ).toThrow('Invalid model output bound.')
  })
})

describe('charges', () => {
  test('price by served model usage', () => {
    // 1,000 x $3 + 500 x $15 per million = $0.0105.
    expect(chargeFor(settlement({}))).toEqual({
      chargedMicros: 10_500,
      pricedModel: 'google/gemini-4-neon',
      estimatedUsd: 0.0105,
      note: null,
    })
  })

  test('take the gateway cost when it is higher than ours', () => {
    const higher = settlement({})
    higher.usage = { ...higher.usage!, reportedCostUsd: 0.02 }
    expect(chargeFor(higher).chargedMicros).toBe(20_000)
  })

  test('round a fraction of a micro-dollar up', () => {
    const half = settlement({})
    half.usage = { ...half.usage!, reportedCostUsd: 0.0105005 }
    expect(chargeFor(half).chargedMicros).toBe(10_501)
  })

  test('keep the full reservation when the served model has no rate', () => {
    expect(
      chargeFor(settlement({ servedModel: 'google/gemini-9-ultra' })),
    ).toMatchObject({ chargedMicros: null, pricedModel: null })
  })

  test('charge nothing when the provider refused before inference', () => {
    expect(
      chargeFor(settlement({ usage: null, noInference: true })).chargedMicros,
    ).toBe(0)
  })

  test('keep the full reservation when no usage came back', () => {
    expect(chargeFor(settlement({ usage: null })).chargedMicros).toBeNull()
  })

  test('charge the reported cost when the served model has no rate row', () => {
    const unknown = settlement({ servedModel: 'google/gemini-9-ultra' })
    unknown.usage = { ...unknown.usage!, reportedCostUsd: 0.0123 }
    expect(chargeFor(unknown)).toMatchObject({
      chargedMicros: 12_300,
      pricedModel: null,
      estimatedUsd: null,
    })
  })

  test('charge the reported cost when token counts are missing', () => {
    const partial = settlement({})
    partial.usage = {
      ...partial.usage!,
      promptTokens: null,
      reportedCostUsd: 0.004,
    }
    expect(chargeFor(partial).chargedMicros).toBe(4_000)
  })

  test('ignore a reported cost that is not a valid number', () => {
    const bad = settlement({ servedModel: 'google/gemini-9-ultra' })
    bad.usage = { ...bad.usage!, reportedCostUsd: -1 }
    expect(chargeFor(bad).chargedMicros).toBeNull()
  })
})
