import { describe, expect, test } from 'vitest'

import { parseQuestion } from '../../../convex/askQuery'
import { STARTERS } from './starters'

describe('Ask starters', () => {
  test('each starter names a topic or a place retrieval can read', () => {
    expect(STARTERS.map((starter) => parseQuestion(starter))).toEqual([
      expect.objectContaining({ categories: ['tax_breaks'] }),
      expect.objectContaining({ categories: ['utilities'] }),
      expect.objectContaining({ categories: ['contracts_spending'] }),
      expect.objectContaining({
        categories: [],
        jurisdictionSlug: 'lafayette-parish',
      }),
    ])
  })
})
