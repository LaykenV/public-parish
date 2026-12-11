import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  buildRequestBody,
  normalizeUsage,
  resolveWireModelId,
} from './chatCompletions'
import type { StructuredRequest } from './types'

const request: StructuredRequest = {
  role: 'MODEL_PRIMARY',
  messages: [{ role: 'user', content: 'hi' }],
  schemaName: 'probe',
  jsonSchema: { type: 'object' },
  reasoningEffort: 'low',
  maxCompletionTokens: 1_000,
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('request body and wire model resolution', () => {
  test('builds strict JSON Schema request with reasoning_effort and no OpenAI store flag', () => {
    const body = buildRequestBody('gemini-4-neon', request)
    expect(body).toEqual({
      model: 'gemini-4-neon',
      messages: request.messages,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'probe',
          strict: true,
          schema: { type: 'object' },
        },
      },
      reasoning_effort: 'low',
      max_completion_tokens: 1_000,
    })
    expect(body).not.toHaveProperty('store')
  })

  test('strips google/ prefix for direct Gemini and honors MUSE_OPENROUTER_MODEL override', () => {
    expect(resolveWireModelId('direct_gemini', 'google/gemini-4-neon')).toBe(
      'gemini-4-neon',
    )
    expect(
      resolveWireModelId('direct_gemini', 'google/gemini-decision-1'),
    ).toBe('gemini-decision-1')
    expect(resolveWireModelId('openrouter', 'meta/muse-ember-1.1')).toBe(
      'meta/muse-ember-1.1',
    )
    vi.stubEnv('MUSE_OPENROUTER_MODEL', 'meta/muse-ember-1.1:free')
    expect(resolveWireModelId('openrouter', 'meta/muse-ember-1.1')).toBe(
      'meta/muse-ember-1.1:free',
    )
  })
})

describe('usage normalization', () => {
  test('folds unlisted Gemini thinking tokens into billed completionTokens without double-counting OpenRouter', () => {
    // Direct Gemini OpenAI-compat excludes thinking tokens from completion_tokens.
    expect(
      normalizeUsage({
        prompt_tokens: 36,
        completion_tokens: 2,
        total_tokens: 57,
      }),
    ).toEqual({
      promptTokens: 36,
      completionTokens: 21,
      totalTokens: 57,
      cachedTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: 19,
      reportedCostUsd: null,
    })

    // OpenRouter already includes reasoning_tokens inside completion_tokens.
    expect(
      normalizeUsage({
        prompt_tokens: 15,
        completion_tokens: 154,
        total_tokens: 169,
        cost: 0,
        completion_tokens_details: { reasoning_tokens: 140 },
      }),
    ).toEqual({
      promptTokens: 15,
      completionTokens: 154,
      totalTokens: 169,
      cachedTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: 140,
      reportedCostUsd: 0,
    })
  })
})
