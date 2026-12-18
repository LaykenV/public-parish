import { describe, expect, test } from 'vitest'

import {
  checkModelConfig,
  costUsd,
  hasIndependentReview,
  MODEL_COST_USD_PER_1M_TOKENS,
  pricedModelFor,
  providerOf,
  ratesFor,
  routeForModel,
  servedModelAllowed,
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

  test('accepts tiered Gemini Neon/Hydrogen extraction, Muse Ember review, and Gemini Decision', () => {
    expect(
      checkModelConfig({
        primary: 'google/gemini-4-neon',
        standard: 'google/gemini-4-hydrogen',
        review: 'meta/muse-ember-1.1',
      }),
    ).toEqual({
      MODEL_PRIMARY: 'google/gemini-4-neon',
      MODEL_STANDARD: 'google/gemini-4-hydrogen',
      MODEL_REVIEW: 'meta/muse-ember-1.1',
      MODEL_DECISION: 'google/gemini-decision-1',
    })
  })

  test('falls back MODEL_STANDARD to MODEL_PRIMARY when unset and allows disabling decision gate', () => {
    expect(
      checkModelConfig({
        primary: 'google/gemini-4-neon',
        review: 'meta/muse-ember-1.1',
        decision: 'off',
      }),
    ).toEqual({
      MODEL_PRIMARY: 'google/gemini-4-neon',
      MODEL_STANDARD: 'google/gemini-4-neon',
      MODEL_REVIEW: 'meta/muse-ember-1.1',
      MODEL_DECISION: null,
    })
  })

  test.each([
    [
      { primary: undefined, review: 'meta/muse-ember-1.1' },
      /Set MODEL_PRIMARY_ID/,
    ],
    [{ primary: 'google/gemini-4-neon', review: '' }, /Set MODEL_PRIMARY_ID/],
    [
      { primary: 'google/gemini-4-neon', review: 'openai/gpt-6.1-terra' },
      /no rate row/,
    ],
    [
      { primary: '~google/gemini-neon-latest', review: 'meta/muse-ember-1.1' },
      /no rate row/,
    ],
    [
      { primary: 'meta/muse-ember-1.1', review: 'meta/muse-ember-1.1' },
      /cannot run/,
    ],
    [
      { primary: 'google/gemini-4-neon', review: 'google/gemini-4-hydrogen' },
      /cannot run/,
    ],
  ])('fails closed on %o', (raw, message) => {
    expect(() => checkModelConfig(raw)).toThrow(ModelConfigurationError)
    expect(() => checkModelConfig(raw)).toThrow(message)
  })

  test('reads the provider and route from the canonical model ID', () => {
    expect(providerOf('google/gemini-4-neon')).toBe('google')
    expect(providerOf('~google/gemini-neon-latest')).toBe('google')
    expect(providerOf('meta/muse-ember-1.1')).toBe('meta')
    expect(routeForModel('google/gemini-4-neon')).toBe('direct_gemini')
    expect(routeForModel('google/gemini-4-hydrogen')).toBe('direct_gemini')
    expect(routeForModel('google/gemini-decision-1')).toBe('direct_gemini')
    expect(routeForModel('meta/muse-ember-1.1')).toBe('openrouter')
  })
})

describe('rates', () => {
  test('Gemini Neon, Hydrogen, Decision, and Muse Ember have flat rates', () => {
    expect(ratesFor('google/gemini-4-neon', 900_000)).toEqual({
      input: 3,
      cachedInput: 0.15,
      cacheWrite: 3,
      output: 15,
    })
    expect(ratesFor('google/gemini-4-hydrogen', 10)).toEqual({
      input: 1.5,
      cachedInput: 0.15,
      cacheWrite: 1.5,
      output: 7.5,
    })
    expect(ratesFor('google/gemini-decision-1', 10)).toEqual({
      input: 0.1,
      cachedInput: 0.1,
      cacheWrite: 0.1,
      output: 0,
    })
    expect(ratesFor('meta/muse-ember-1.1', 10)).toEqual({
      input: 0.07,
      cachedInput: 0.002,
      cacheWrite: 0.07,
      output: 0.35,
    })
  })

  test('cost matches hand math, cached tokens included', () => {
    expect(costUsd('google/gemini-4-neon', usage(301, 1_059))).toBe(0.016788)
    expect(
      costUsd('google/gemini-4-hydrogen', usage(10_000, 2_000, 4_000)),
    ).toBe(0.0246)
    expect(costUsd('google/gemini-decision-1', usage(10_000, 0))).toBe(0.001)
    expect(costUsd('meta/muse-ember-1.1', usage(10_000, 2_000, 4_000))).toBe(
      0.001128,
    )
  })

  test('prices by the model that served the call', () => {
    expect(
      pricedModelFor('direct_gemini', 'google/gemini-4-neon', 'gemini-4-neon'),
    ).toBe('google/gemini-4-neon')
    expect(
      pricedModelFor(
        'direct_gemini',
        'google/gemini-4-hydrogen',
        'models/gemini-4-hydrogen',
      ),
    ).toBe('google/gemini-4-hydrogen')
    expect(
      pricedModelFor('direct_gemini', 'google/gemini-4-neon', 'gemini-9-ultra'),
    ).toBeNull()
    expect(
      pricedModelFor(
        'openrouter',
        'meta/muse-ember-1.1',
        'meta/muse-ember-1.1:free',
      ),
    ).toBe('meta/muse-ember-1.1')
    expect(
      pricedModelFor(
        'openrouter',
        'meta/muse-ember-1.1',
        'meta/muse-ember-1.1-20261208:free',
      ),
    ).toBe('meta/muse-ember-1.1')
    expect(
      pricedModelFor(
        'openrouter',
        'meta/muse-ember-1.1',
        'meta/muse-ember-1.1-mini',
      ),
    ).toBeNull()
    expect(pricedModelFor('direct_gemini', 'google/gemini-4-neon', null)).toBe(
      'google/gemini-4-neon',
    )
  })

  test('accepts only a served model the role may run', () => {
    expect(
      servedModelAllowed('MODEL_PRIMARY', 'direct_gemini', 'gemini-4-neon'),
    ).toBe(true)
    expect(
      servedModelAllowed(
        'MODEL_STANDARD',
        'direct_gemini',
        'models/gemini-4-hydrogen',
      ),
    ).toBe(true)
    expect(
      servedModelAllowed('MODEL_REVIEW', 'direct_gemini', 'gemini-4-neon'),
    ).toBe(false)
    expect(
      servedModelAllowed(
        'MODEL_REVIEW',
        'openrouter',
        'meta/muse-ember-1.1:free',
      ),
    ).toBe(true)
    expect(
      servedModelAllowed(
        'MODEL_REVIEW',
        'openrouter',
        'meta/muse-ember-1.1-20261208:free',
      ),
    ).toBe(true)
    expect(
      servedModelAllowed('MODEL_REVIEW', 'openrouter', 'openai/gpt-6.1-terra'),
    ).toBe(false)
    expect(servedModelAllowed('MODEL_REVIEW', 'openrouter', null)).toBe(false)
  })
})

describe('stored receipt review identity', () => {
  const muse = 'meta/muse-ember-1.1'
  test.each(['gemini-4-neon', 'gemini-4-hydrogen'])(
    'recognizes the exact direct and canonical writer names for %s',
    (writer) => {
      for (const name of [writer, 'models/' + writer, 'google/' + writer]) {
        expect(hasIndependentReview(name, muse)).toBe(true)
        expect(hasIndependentReview(name, muse + ':free')).toBe(true)
      }
      expect(providerOf(writer)).toBe('')
    },
  )
  test.each([
    ['', muse],
    ['gemini-4-neon', undefined],
    ['gemini-4-neon', ''],
    ['gemini-decision-1', muse],
    ['google/gemini-decision-1', muse],
    ['gemini-4-neon-20261217', muse],
    ['gemini-4-neon-extra', muse],
    ['models/google/gemini-4-neon', muse],
    ['other/gemini-4-hydrogen', muse],
    ['gemini-4-neon', 'google/gemini-4-hydrogen'],
    ['gemini-4-neon', 'other/review'],
    ['unknown/provider', muse],
    ['gemini-4-neon', muse + ':other'],
    ['gemini-4-neon', muse + ':free:extra'],
    ['gemini-4-neon', muse + '-20261217'],
    [muse, 'google/gemini-4-neon'],
    [muse, muse],
  ] as const)(
    'rejects unknown or misplaced models %s and %s',
    (writer, reviewer) => {
      expect(hasIndependentReview(writer, reviewer)).toBe(false)
    },
  )
})
