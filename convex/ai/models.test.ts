import { describe, expect, test } from 'vitest'

import {
  checkModelConfig,
  costUsd,
  MODEL_COST_USD_PER_1M_TOKENS,
  pricedModelFor,
  servedModelAllowed,
  providerOf,
  ratesFor,
  SUPPORTED_MODEL_IDS,
} from './models'
import { ModelConfigurationError } from './types'

const usage = (
  prompt: number,
  completion: number,
  cached = 0,
  written = 0,
) => ({
  promptTokens: prompt,
  completionTokens: completion,
  totalTokens: prompt + completion,
  cachedTokens: cached,
  cacheWriteTokens: written,
  reasoningTokens: null,
  reportedCostUsd: null,
})

describe('model configuration', () => {
  test('every model a role can run has a rate row', () => {
    for (const ids of Object.values(SUPPORTED_MODEL_IDS)) {
      for (const id of ids) {
        expect(MODEL_COST_USD_PER_1M_TOKENS).toHaveProperty([id])
      }
    }
  })

  test('the rate table has no rows for models nothing can run', () => {
    const runnable = new Set(Object.values(SUPPORTED_MODEL_IDS).flat())
    expect(Object.keys(MODEL_COST_USD_PER_1M_TOKENS).sort()).toEqual(
      [...runnable].sort(),
    )
  })

  test('accepts Gemini Neon for extraction and Terra for review', () => {
    expect(
      checkModelConfig({
        primary: 'google/gemini-4-neon',
        review: 'openai/gpt-6.1-terra',
      }),
    ).toEqual({
      MODEL_PRIMARY: 'google/gemini-4-neon',
      MODEL_REVIEW: 'openai/gpt-6.1-terra',
    })
  })

  test.each([
    [
      { primary: undefined, review: 'openai/gpt-6.1-terra' },
      /Set MODEL_PRIMARY_ID/,
    ],
    [{ primary: 'google/gemini-4-neon', review: '' }, /Set MODEL_PRIMARY_ID/],
    [
      { primary: '~google/gemini-neon-latest', review: 'openai/gpt-6.1-terra' },
      /no rate row/,
    ],
    [
      { primary: 'openai/gpt-6.1-terra', review: 'openai/gpt-6.1-terra' },
      /cannot run/,
    ],
    [
      { primary: 'google/gemini-4-neon', review: 'google/gemini-4-neon' },
      /cannot run/,
    ],
  ])('fails closed on %o', (raw, message) => {
    expect(() => checkModelConfig(raw)).toThrow(ModelConfigurationError)
    expect(() => checkModelConfig(raw)).toThrow(message)
  })

  test('reads the provider from the gateway ID, alias marker included', () => {
    expect(providerOf('google/gemini-4-neon')).toBe('google')
    expect(providerOf('~google/gemini-neon-latest')).toBe('google')
    expect(providerOf('openai/gpt-6.1-terra')).toBe('openai')
  })
})

describe('rates', () => {
  test('Gemini Neon has one rate at every prompt size', () => {
    expect(ratesFor('google/gemini-4-neon', 10)).toEqual({
      input: 3,
      cachedInput: 0.15,
      cacheWrite: 3,
      output: 15,
    })
    expect(ratesFor('google/gemini-4-neon', 900_000)).toEqual(
      ratesFor('google/gemini-4-neon', 10),
    )
  })

  test('Terra switches to long-context rates past 272K prompt tokens', () => {
    expect(ratesFor('openai/gpt-6.1-terra', 272_000).input).toBe(1)
    expect(ratesFor('openai/gpt-6.1-terra', 272_001).input).toBe(2)
  })

  test('cost matches hand math, cached tokens included', () => {
    // 301 x $3 + 1,059 x $15, per million tokens.
    expect(costUsd('google/gemini-4-neon', usage(301, 1_059))).toBe(0.016788)
    // 10,000 prompt with 4,000 cached and 2,000 output on Terra.
    expect(costUsd('openai/gpt-6.1-terra', usage(10_000, 2_000, 4_000))).toBe(
      0.0162,
    )
  })

  test('Terra cache writes and reads match what the gateway billed live', () => {
    // Two identical calls on dev, 2026-12-06. The first wrote 1,862 prompt
    // tokens to the cache, the second read them back. usage.cost was
    // $0.0026355 and $0.0001411.
    expect(costUsd('openai/gpt-6.1-terra', usage(1_865, 61, 0, 1_862))).toBe(
      0.0026355,
    )
    expect(costUsd('openai/gpt-6.1-terra', usage(1_865, 9, 1_862, 0))).toBe(
      0.0001411,
    )
  })

  test('prices by the model that served the call', () => {
    expect(
      pricedModelFor(
        'ai_gateway',
        'google/gemini-4-neon',
        'google/gemini-4-neon',
      ),
    ).toBe('google/gemini-4-neon')
    expect(
      pricedModelFor('ai_gateway', 'google/gemini-4-neon', 'google/gemini-9'),
    ).toBeNull()
    expect(
      pricedModelFor('direct_openai', 'openai/gpt-6.1-terra', 'gpt-6.1-terra'),
    ).toBe('openai/gpt-6.1-terra')
    expect(
      pricedModelFor(
        'direct_openai',
        'openai/gpt-6.1-terra',
        'gpt-6.1-terra-2026-11-01',
      ),
    ).toBe('openai/gpt-6.1-terra')
    expect(pricedModelFor('ai_gateway', 'google/gemini-4-neon', null)).toBe(
      'google/gemini-4-neon',
    )
    // A different model that only shares a prefix is not the same model.
    expect(
      pricedModelFor(
        'direct_openai',
        'openai/gpt-6.1-terra',
        'gpt-6.1-terra-mini',
      ),
    ).toBeNull()
  })

  test('accepts only a served model the role may run', () => {
    expect(
      servedModelAllowed('MODEL_REVIEW', 'ai_gateway', 'openai/gpt-6.1-terra'),
    ).toBe(true)
    expect(
      servedModelAllowed('MODEL_REVIEW', 'ai_gateway', 'google/gemini-4-neon'),
    ).toBe(false)
    expect(
      servedModelAllowed('MODEL_PRIMARY', 'ai_gateway', 'google/gemini-4-neon'),
    ).toBe(true)
    expect(
      servedModelAllowed(
        'MODEL_PRIMARY',
        'ai_gateway',
        '~google/gemini-neon-latest',
      ),
    ).toBe(false)
    expect(servedModelAllowed('MODEL_REVIEW', 'ai_gateway', null)).toBe(false)
    // Direct OpenAI: the bare ID or a dated snapshot of it.
    expect(
      servedModelAllowed('MODEL_REVIEW', 'direct_openai', 'gpt-6.1-terra'),
    ).toBe(true)
    expect(
      servedModelAllowed(
        'MODEL_REVIEW',
        'direct_openai',
        'gpt-6.1-terra-2026-11-01',
      ),
    ).toBe(true)
    expect(
      servedModelAllowed('MODEL_REVIEW', 'direct_openai', 'gpt-6.1-terra-mini'),
    ).toBe(false)
    expect(
      servedModelAllowed('MODEL_PRIMARY', 'direct_openai', 'gpt-6.1-terra'),
    ).toBe(false)
  })
})
