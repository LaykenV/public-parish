import { v } from 'convex/values'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { NormalizedCompletion } from './chatCompletions'
import { canFallBackToDirectOpenAi, checkCompletion } from './provider'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('direct OpenAI fallback', () => {
  test('is only for openai models, and only when switched on with a key', () => {
    expect(canFallBackToDirectOpenAi('openai/gpt-6.1-terra')).toBe(false)
    vi.stubEnv('DIRECT_OPENAI_FALLBACK_ENABLED', 'true')
    expect(canFallBackToDirectOpenAi('openai/gpt-6.1-terra')).toBe(false)
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')
    expect(canFallBackToDirectOpenAi('openai/gpt-6.1-terra')).toBe(true)
    expect(canFallBackToDirectOpenAi('google/gemini-4-neon')).toBe(false)
    expect(canFallBackToDirectOpenAi('~google/gemini-neon-latest')).toBe(false)
  })
})

describe('completion checks', () => {
  const validator = v.object({ ok: v.boolean() })
  const completion = (
    overrides: Partial<NormalizedCompletion>,
  ): NormalizedCompletion => ({
    requestId: 'req',
    modelId: 'google/gemini-4-neon',
    finishReason: 'stop',
    content: '{"ok":true}',
    refusal: null,
    usage: null,
    ...overrides,
  })

  test.each([
    [{}, 'success'],
    [{ refusal: 'No.' }, 'refusal'],
    [{ finishReason: 'length' }, 'response_truncated'],
    [{ finishReason: 'content_filter' }, 'content_filtered'],
    [{ content: null }, 'missing_content'],
    [{ content: '{"ok":' }, 'malformed_json'],
    [{ content: '{"ok":"yes"}' }, 'schema_invalid'],
  ] as const)('%o is %s', (overrides, kind) => {
    expect(checkCompletion(completion(overrides), validator).kind).toBe(kind)
  })

  test('drops keys the validator does not name', () => {
    const checked = checkCompletion(
      completion({ content: '{"ok":true,"extra":1}' }),
      validator,
    )
    expect(checked.kind === 'success' && checked.parsed).toEqual({ ok: true })
  })
})
