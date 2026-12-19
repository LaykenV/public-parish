import { expect, test } from 'vitest'
import { centsOf } from '../receipts/money'
import { citedDollarValues } from './quoteMoney'

test('a verified decrease supports a signed change only in a reduction chart', () => {
  const text =
    'Amend the budget to decrease\nBeginning Fund Balance by $639,148.'
  expect(citedDollarValues(text).map(centsOf)).toEqual([63914800])
  expect(citedDollarValues(text, true).map(centsOf)).toEqual([
    63914800, -63914800,
  ])
  for (const phrase of [
    'increase',
    'did not decrease',
    'reduce expenses from',
    'increase or decrease',
    'reject a reduction',
  ]) {
    expect(
      citedDollarValues(phrase + ' by $639,148.', true).map(centsOf),
    ).toEqual([63914800])
  }
})

test('preserve comma groups and cents without guessing what bare numbers mean', () => {
  expect(citedDollarValues('Paid $1, 250 ,000.90.').map(centsOf)).toEqual([
    125000090,
  ])
  expect(
    citedDollarValues('Rentals cost $34, 140, pending review.').map(centsOf),
  ).toEqual([3414000])
  expect(citedDollarValues('Paid $1, 25.').map(centsOf)).toEqual([])
  expect(citedDollarValues('Cost (3,000,000.00)').map(centsOf)).toEqual([])
  expect(
    citedDollarValues('Motion to reduce by $4, 500, 000.00.', true).map(
      centsOf,
    ),
  ).toEqual([450000000, -450000000])
})

test('a recurring trailing currency column is distinct from a stray sign or bare counts', () => {
  expect(
    citedDollarValues(
      'Net Expenditure Increases 150,000 $\nREVISED EXPENDITURES & CONTINGENCY 388,790,960 $',
    ).map(centsOf),
  ).toEqual([15000000, 38879096000])
  expect(citedDollarValues('Students 150,000 $').map(centsOf)).toEqual([])
  expect(
    citedDollarValues('Students 150,000\nFaculty 10,000').map(centsOf),
  ).toEqual([])
})

test('preserve the magnitude of abbreviated dollar amounts in verified records', () => {
  expect(
    citedDollarValues('Awarded $8 M to the program.').map(centsOf),
  ).toEqual([800000000])
  expect(citedDollarValues('Funded $2.5 B and $120 K.').map(centsOf)).toEqual([
    250000000000, 12000000,
  ])
  for (const text of [
    'Distance 8 M',
    'Paid $8 mill',
    'Paid $8 m',
    'Cost $8 Millionth',
  ]) {
    expect(citedDollarValues(text).map(centsOf)).not.toContain(800000000)
  }
})

test('lettered labels after a price must not multiply it', () => {
  for (const text of [
    'Budget $1,250,000 M&O',
    'Budget $1,250,000 M & O',
    'Fee $500 K-12',
    'Rate $500 B/day',
  ]) {
    expect(citedDollarValues(text)).toEqual([])
  }
})
