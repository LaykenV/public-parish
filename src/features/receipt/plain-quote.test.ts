import { describe, expect, test } from 'vitest'

import { plainQuote } from './plain-quote'

describe('plainQuote', () => {
  test('leaves a prose quote alone apart from its whitespace', () => {
    const prose =
      'The Commission voted 3-1 to approve the settlement, with Commissioner Lewis opposed.'
    expect(plainQuote(prose)).toBe(prose)
    expect(plainQuote('  The fee is\n  $105.00   per property. ')).toBe(
      'The fee is $105.00 per property.',
    )
  })

  test('drops the asterisks that mark bold type', () => {
    expect(plainQuote('The **total** cost is **$473,824.50**.')).toBe(
      'The total cost is $473,824.50.',
    )
  })

  test('keeps a stray pipe inside a sentence', () => {
    expect(plainQuote('Rate A | Rate B are both listed in the order.')).toBe(
      'Rate A | Rate B are both listed in the order.',
    )
  })

  test('joins the cells of a table row with middle dots', () => {
    expect(
      plainQuote(
        '| 20260133-ITE | Entergy Louisiana, LLC | St. Charles | $3,750,000,000 | $57,037,500 | $14,259,375 | DA | 221112 |',
      ),
    ).toBe(
      '20260133-ITE · Entergy Louisiana, LLC · St. Charles · $3,750,000,000 · $57,037,500 · $14,259,375 · DA · 221112',
    )
  })

  test('skips empty cells', () => {
    expect(
      plainQuote('| FEDERAL | $13,704,119 |  | $281,008 |  | $13,985,127 |'),
    ).toBe('FEDERAL · $13,704,119 · $281,008 · $13,985,127')
  })

  test('decodes HTML entities the scraper left in', () => {
    expect(
      plainQuote(
        '| 20240247-QJ | The Procter &amp; Gamble Manufacturing Company | Rapides |',
      ),
    ).toBe('20240247-QJ · The Procter & Gamble Manufacturing Company · Rapides')
    expect(plainQuote('Smith &#38; Sons said &quot;yes&quot;.')).toBe(
      'Smith & Sons said "yes".',
    )
  })

  test('drops divider rows and separates rows with a slash', () => {
    const table = [
      '| Program | Amount | Source |',
      '| --- | :---: | ---: |',
      '| Pasture Mealybug Response | $150,000 | USDA |',
      '| Invasive Pest Outreach | $21,908 | USDA |',
    ].join('\n')
    expect(plainQuote(table)).toBe(
      'Program · Amount · Source / Pasture Mealybug Response · $150,000 · USDA / Invasive Pest Outreach · $21,908 · USDA',
    )
  })

  test('keeps prose lines next to a table', () => {
    const quote = [
      'Revenue for the year:',
      '| Toll fees | $7,546,244 | $7,344,181 |',
    ].join('\n')
    expect(plainQuote(quote)).toBe(
      'Revenue for the year: / Toll fees · $7,546,244 · $7,344,181',
    )
  })

  test('reads a row with a pipe at one end only', () => {
    expect(plainQuote('Toll fees | $7,546,244 | $7,344,181 |')).toBe(
      'Toll fees · $7,546,244 · $7,344,181',
    )
  })
})
