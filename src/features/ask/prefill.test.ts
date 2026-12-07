import { describe, expect, test } from 'vitest'

import { canAsk, parseQuestion } from './prefill'

describe('parseQuestion', () => {
  test('keeps a typed question and trims it', () => {
    expect(parseQuestion('  Why are bills going up?  ')).toBe(
      'Why are bills going up?',
    )
  })

  test('reads a question the router parsed as a number or a boolean', () => {
    expect(parseQuestion(2026)).toBe('2026')
    expect(parseQuestion(true)).toBe('true')
  })

  test('drops an empty or missing question', () => {
    expect(parseQuestion('   ')).toBeUndefined()
    expect(parseQuestion(undefined)).toBeUndefined()
    expect(parseQuestion(null)).toBeUndefined()
    expect(parseQuestion({ q: 'x' })).toBeUndefined()
  })

  test('cuts a question at 300 characters', () => {
    expect(parseQuestion('a'.repeat(400))).toHaveLength(300)
  })
})

describe('canAsk', () => {
  test.each([
    ['hi', false],
    ['  hi  ', false],
    ['why', true],
  ])('%j is %s', (question, expected) => {
    expect(canAsk(question)).toBe(expected)
  })
})
