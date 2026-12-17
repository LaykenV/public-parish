import { expect, test } from 'vitest'

import { parseTopics } from './topics'

test('single topic links still work', () => {
  expect(parseTopics('utilities')).toEqual(['utilities'])
})
test('a shared filter keeps known topics once and in menu order', () => {
  expect(parseTopics('taxes_fees,utilities,bad,utilities')).toEqual([
    'utilities',
    'taxes_fees',
  ])
  expect(parseTopics(undefined)).toEqual([])
  expect(parseTopics('bad')).toEqual([])
})
