import { expect, test } from 'vitest'

import { restoreQuote } from './budgetRepair'

test('takes spacing from the re-read page, including decimals and qualifiers', () => {
  const page =
    'Budget. LCG is advancing approximately $70.2\nmillion in infrastructure investments. Next.'
  expect(
    restoreQuote(
      'LCG i s ad v ancing appro x imately $70 .2 million in infra s tr u ct u re in v e s tment s .',
      page,
    ),
  ).toBe(
    'LCG is advancing approximately $70.2 million in infrastructure investments.',
  )
})

test('rejects an ambiguous passage, a changed digit or missing punctuation', () => {
  const quote = 'appro x imately $ 2 9 million.'
  const page = 'approximately $29 million.'
  expect(() => restoreQuote(quote, page + ' ' + page)).toThrow()
  expect(() => restoreQuote(quote, 'approximately $28 million.')).toThrow()
  expect(() => restoreQuote(quote, 'approximately $29 million')).toThrow()
})
