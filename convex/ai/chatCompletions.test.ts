import { describe, expect, test } from 'vitest'

import { buildRequestBody } from './chatCompletions'
import type { StructuredRequest } from './types'

const request: StructuredRequest = {
  role: 'MODEL_PRIMARY',
  messages: [{ role: 'user', content: 'hi' }],
  schemaName: 'probe',
  jsonSchema: { type: 'object' },
  reasoningEffort: 'medium',
  maxCompletionTokens: 1_000,
}

describe('request body per provider', () => {
  test('Gemini gets strict JSON Schema and reasoning effort, never store', () => {
    const body = buildRequestBody('google/gemini-4-neon', request)
    expect(body).toEqual({
      model: 'google/gemini-4-neon',
      messages: request.messages,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'probe',
          strict: true,
          schema: { type: 'object' },
        },
      },
      reasoning_effort: 'medium',
      max_completion_tokens: 1_000,
    })
    expect(body).not.toHaveProperty('store')
  })

  test('OpenAI through the gateway or direct gets store false', () => {
    expect(buildRequestBody('openai/gpt-6.1-terra', request).store).toBe(false)
    expect(buildRequestBody('gpt-6.1-terra', request).store).toBe(false)
  })
})
