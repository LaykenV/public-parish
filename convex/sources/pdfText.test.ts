import { expect, test } from 'vitest'

import { renderPageItems } from './pdfText'

function run(str: string, x: number, width: number, y = 100) {
  return { str, width, height: 10, dir: 'ltr', transform: [10, 0, 0, 10, x, y] }
}

test('Lafayette budget fragments join inside words, amounts and punctuation', () => {
  expect(
    renderPageItems([
      run('appro', 0, 25),
      run('x', 25.01, 5),
      run('imately', 30.1, 35),
      run(' ', 65.1, 2),
      run('$8', 67.1, 10),
      run('45', 77.098, 10),
      run('million', 89, 35),
      run('.', 124, 2),
      run('$70', 0, 15, 85),
      run('.2', 15, 7, 85),
      run(' million', 22, 35, 85),
    ]),
  ).toBe('approximately $845 million.\n$70.2 million')
})

test('keeps separate columns, explicit spaces, line breaks and uncertain runs apart', () => {
  expect(
    renderPageItems([
      run('1', 0, 5),
      run('2', 7, 5),
      run('3', 45, 5),
      run(' 4', 50, 10),
      { ...run('5', 63, 5), hasEOL: true },
      run('6', 68, 5),
      { str: '7' },
      run('8', 73, 5),
      { ...run('9', 78, 5), dir: 'rtl' },
    ]),
  ).toBe('1 2 3 4 5\n6 7 8 9')
})
