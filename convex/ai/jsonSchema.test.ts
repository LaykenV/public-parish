import { v } from 'convex/values'
import { describe, expect, test } from 'vitest'

import { EXTRACTION_JSON_SCHEMA } from '../receipts/extractionPrompt'
import { REVIEW_JSON_SCHEMA } from '../receipts/reviewPrompt'
import { toStrictJsonSchema } from './jsonSchema'

function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysIn(item, found))
  else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      found.add(key)
      keysIn(child, found)
    }
  }
  return found
}

describe('strict JSON Schema from Convex validators', () => {
  const shape = v.object({
    kind: v.literal('only'),
    tags: v.array(v.string()),
    amount: v.union(v.number(), v.null()),
    score: v.number(),
  })

  test('uses enum instead of const, and anyOf for nullable values', () => {
    const schema = toStrictJsonSchema(shape, {
      provider: 'google',
      arrays: { tags: { minItems: 3, maxItems: 3 } },
      integers: { score: { minimum: 1, maximum: 100 } },
    })
    expect(schema).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'tags', 'amount', 'score'],
      properties: {
        kind: { type: 'string', enum: ['only'] },
        tags: {
          type: 'array',
          items: { type: 'string' },
          minItems: 3,
          maxItems: 3,
        },
        amount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        score: { type: 'integer', minimum: 1, maximum: 100 },
      },
    })
  })

  test('drops minItems for OpenAI and keeps maxItems', () => {
    const schema = toStrictJsonSchema(shape, {
      provider: 'openai',
      arrays: { tags: { minItems: 3, maxItems: 3 } },
    }) as { properties: { tags: Record<string, unknown> } }
    expect(schema.properties.tags).toEqual({
      type: 'array',
      items: { type: 'string' },
      maxItems: 3,
    })
  })

  test('refuses optional fields, which strict mode cannot express', () => {
    expect(() =>
      toStrictJsonSchema(v.object({ a: v.optional(v.string()) }), {
        provider: 'google',
      }),
    ).toThrow(/nullable instead of optional/)
  })

  test('the shipped schemas avoid keywords the models mishandle', () => {
    for (const schema of [EXTRACTION_JSON_SCHEMA, REVIEW_JSON_SCHEMA]) {
      const keys = keysIn(schema)
      expect(keys.has('const')).toBe(false)
      expect(keys.has('minLength')).toBe(false)
      expect(keys.has('maxLength')).toBe(false)
    }
    expect(keysIn(REVIEW_JSON_SCHEMA).has('minItems')).toBe(false)
    // Gemini gets array floors. Beats run 1 to 3.
    expect(JSON.stringify(EXTRACTION_JSON_SCHEMA)).toContain(
      '"minItems":1,"maxItems":3},"angle"',
    )
  })
})
