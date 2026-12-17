import { expect, test } from 'vitest'
import { evidenceQuote, missingAmount } from './receipt-amount'

test('the excerpt matches the whole headline amount, including its scale', () => {
  const citations = ['$10 million', '$1 billion', '$1,000,000'].map(
    (quote) => ({ quote, url: 'https://example.org', pageOrSection: '1' }),
  )
  expect(
    evidenceQuote({
      headline: 'Council approves $1 million',
      citations,
      moneyImpact: { summary: '' },
    }),
  ).toBe(citations[2])
})

test('show a verified figure only when the visible text leaves it out or rounds it', () => {
  expect(missingAmount(3982500, 'A $3.98 million grant')).toBe('$3,982,500')
  expect(
    missingAmount(
      3982500,
      'A $3.98 million grant',
      'The city received $3,982,500.',
    ),
  ).toBeUndefined()
  expect(
    missingAmount(100000000000, 'SpaceX announces $100 billion'),
  ).toBeUndefined()
  expect(missingAmount(1.05, 'A fee of $1.50')).toBe('$1.05')
  expect(missingAmount(undefined, 'No amount')).toBeUndefined()
})
