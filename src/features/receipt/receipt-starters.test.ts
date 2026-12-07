import { describe, expect, test } from 'vitest'

import { RECEIPT_CATEGORIES } from '../../../convex/validators'
import { receiptStartersFor } from './receipt-starters'

describe('receiptStartersFor', () => {
  test('a tax break asks for the dollar numbers, not who pays', () => {
    const starters = receiptStartersFor({ category: 'tax_breaks' })
    expect(starters).toEqual([
      'What are the exact dollar numbers?',
      'What happens next?',
      'What else is in this record?',
    ])
    expect(starters).not.toContain('Who pays for this?')
  })

  test('each kind of record gets questions it can answer', () => {
    expect(receiptStartersFor({ category: 'utilities' })[0]).toBe(
      'How does this affect customers?',
    )
    expect(receiptStartersFor({ category: 'contracts_spending' })[0]).toBe(
      'What is this money for?',
    )
    expect(receiptStartersFor({ category: 'coastal_infra' })[0]).toBe(
      'What is this money for?',
    )
    expect(receiptStartersFor({ category: 'audit_waste' })).toEqual([
      'What did auditors find?',
      'Who is involved?',
      'What else is in this record?',
    ])
    for (const category of ['industry_land', 'taxes_fees', 'other'] as const) {
      expect(receiptStartersFor({ category })).toEqual([
        'Who is involved?',
        'What happens next?',
        'What else is in this record?',
      ])
    }
  })

  test('every category gets three distinct starters', () => {
    for (const category of RECEIPT_CATEGORIES) {
      const starters = receiptStartersFor({ category })
      expect(starters).toHaveLength(3)
      expect(new Set(starters).size).toBe(3)
    }
  })
})
