import { expect, test } from 'vitest'

import { hostnameOf, safeHttpUrl } from './safe-url'

test.each([
  ['https://lpsc.louisiana.gov/a.pdf', 'https://lpsc.louisiana.gov/a.pdf'],
  ['http://example.gov/b', 'http://example.gov/b'],
  ['javascript:alert(1)', null],
  ['data:text/html,hi', null],
  ['/relative', null],
  ['', null],
  [undefined, null],
])('safeHttpUrl(%s) is %s', (value, expected) => {
  expect(safeHttpUrl(value)).toBe(expected)
})

test('hostnameOf drops www and refuses unsafe links', () => {
  expect(hostnameOf('https://www.lpsc.louisiana.gov/x')).toBe(
    'lpsc.louisiana.gov',
  )
  expect(hostnameOf('javascript:alert(1)')).toBe('')
})
