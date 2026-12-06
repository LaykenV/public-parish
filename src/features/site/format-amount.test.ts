import { describe, expect, test } from 'vitest'

import { formatAmount } from './format-amount'

describe('formatAmount (U4)', () => {
  test.each([
    [0.49, '$0.49'],
    [-0.49, '-$0.49'],
    [1_250_000, '$1,250,000'],
    [1_250_000.5, '$1,250,000.50'],
    [-5_000, '-$5,000'],
    [-5_000.25, '-$5,000.25'],
    [0, '$0'],
  ])('%d shows as %s', (amount, shown) => {
    expect(formatAmount(amount)).toBe(shown)
  })
})
