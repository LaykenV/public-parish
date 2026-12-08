import { describe, expect, test } from 'vitest'

import {
  formatAmount,
  formatAmountCompact,
  formatAmountShort,
  formatRelative,
} from './format'

describe('formatAmount', () => {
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

describe('formatAmountShort', () => {
  test.each([
    [265_000_000, '$265 million'],
    [49_300_000, '$49.3 million'],
    [3_982_500, '$3,982,500'],
    [63_532_285, '$63,532,285'],
    [320_000, '$320,000'],
    [1_200_000_000, '$1.2 billion'],
    [1_250_000_000, '$1.25 billion'],
    [1_255_000_000, '$1,255,000,000'],
    [-49_300_000, '-$49.3 million'],
    [0.49, '$0.49'],
  ])('%d shows as %s', (amount, shown) => {
    expect(formatAmountShort(amount)).toBe(shown)
  })
})

describe('formatRelative', () => {
  const now = 1_000_000_000
  test.each([
    [now - 20_000, 'just now'],
    [now - 5 * 60_000, '5 min ago'],
    [now - 60 * 60_000, '1 hour ago'],
    [now - 3 * 24 * 3_600_000, '3 days ago'],
  ])('%d shows as %s', (timestamp, shown) => {
    expect(formatRelative(timestamp, now)).toBe(shown)
  })
})

describe('formatAmountCompact', () => {
  test.each([
    [388_734_793, '$388.7M'],
    [265_000_000, '$265M'],
    [1_260_000_000, '$1.2B'],
    [320_000, '$320K'],
    [999_999, '$999.9K'],
    [950, '$950'],
    [10.5, '$10.50'],
    [0, '$0'],
  ])('%d shows as %s', (amount, shown) => {
    expect(formatAmountCompact(amount)).toBe(shown)
  })
})
