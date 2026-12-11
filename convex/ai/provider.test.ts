import { v } from 'convex/values'
import { describe, expect, test } from 'vitest'

import type { NormalizedCompletion } from './chatCompletions'
import { checkCompletion } from './provider'

describe('completion checks', () => {
  const validator = v.object({ ok: v.boolean() })
  const completion = (
    overrides: Partial<NormalizedCompletion>,
  ): NormalizedCompletion => ({
    requestId: 'req',
    modelId: 'gemini-4-neon',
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
