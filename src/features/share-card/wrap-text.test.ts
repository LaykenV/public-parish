import { describe, expect, test } from 'vitest'

import { clampLines, fitText, wrapText } from './wrap-text'

// Every character is 10 units wide.
const measure = (text: string) => text.length * 10

describe('wrapText', () => {
  test('breaks between words at the width', () => {
    expect(
      wrapText('LPSC approves $265 million in credits', 140, measure),
    ).toEqual(['LPSC approves', '$265 million', 'in credits'])
  })

  test('collapses extra spaces', () => {
    expect(wrapText('  one   two  ', 1000, measure)).toEqual(['one two'])
  })

  test('breaks a word wider than a line by characters', () => {
    expect(wrapText('abcdefghij', 40, measure)).toEqual(['abcd', 'efgh', 'ij'])
  })

  test('returns no lines for empty text', () => {
    expect(wrapText('   ', 100, measure)).toEqual([])
  })
})

describe('clampLines', () => {
  test('keeps lines that fit', () => {
    expect(clampLines(['a', 'b'], 3, 100, measure)).toEqual(['a', 'b'])
  })

  test('cuts extra lines and ends with an ellipsis that fits', () => {
    expect(clampLines(['abcde', 'fghij', 'klm'], 2, 50, measure)).toEqual([
      'abcde',
      'fghi…',
    ])
  })
})

describe('fitText', () => {
  const measureAt = (size: number) => (text: string) => text.length * size

  test('picks the largest size that fits the box', () => {
    const fit = fitText({
      text: 'one two three four',
      maxWidth: 200,
      maxHeight: 60,
      sizes: [20, 10],
      lineHeight: 1,
      measureAt,
    })
    expect(fit.size).toBe(20)
    expect(fit.lines).toEqual(['one two', 'three four'])
  })

  test('steps down when the larger size overflows', () => {
    const fit = fitText({
      text: 'one two three four',
      maxWidth: 200,
      maxHeight: 25,
      sizes: [20, 10],
      lineHeight: 1,
      measureAt,
    })
    expect(fit).toEqual({ size: 10, lines: ['one two three four'] })
  })

  test('clamps at the smallest size when nothing fits', () => {
    const fit = fitText({
      text: 'one two three four five six',
      maxWidth: 80,
      maxHeight: 20,
      sizes: [10],
      lineHeight: 1,
      measureAt,
    })
    expect(fit.lines).toEqual(['one two', 'three…'])
  })
})
