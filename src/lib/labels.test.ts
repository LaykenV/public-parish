import { describe, expect, test } from 'vitest'

import { ALL_JURISDICTIONS_KEY as CONVEX_ALL_JURISDICTIONS_KEY } from '../../convex/validators'
import {
  ALL_JURISDICTIONS_KEY,
  decisionStep,
  followPlaceLabel,
  heatTag,
  parseCategory,
} from './labels'

describe('heatTag', () => {
  test.each([
    [95, 'Major'],
    [80, 'Major'],
    [79, null],
    [50, null],
    [49, 'Routine'],
  ])('%d shows %s', (score, label) => {
    expect(heatTag(score)?.label ?? null).toBe(label)
  })
})

describe('decisionStep', () => {
  test('places a receipt on the path to a decision', () => {
    expect(decisionStep('proposed')).toBe(0)
    expect(decisionStep('upcoming_vote')).toBe(1)
    expect(decisionStep('approved')).toBe(2)
    expect(decisionStep('denied')).toBe(2)
  })

  test('completed, audit findings, and ongoing items are not on that path', () => {
    expect(decisionStep('completed')).toBeNull()
    expect(decisionStep('audit_finding')).toBeNull()
    expect(decisionStep('ongoing')).toBeNull()
  })
})

describe('parseCategory', () => {
  test('keeps a known category and drops anything else', () => {
    expect(parseCategory('utilities')).toBe('utilities')
    expect(parseCategory('nonsense')).toBeUndefined()
    expect(parseCategory(undefined)).toBeUndefined()
  })
})

describe('followPlaceLabel', () => {
  test('labels all, statewide, and parish keys cleanly', () => {
    expect(followPlaceLabel('all')).toBe('All receipts')
    expect(followPlaceLabel('louisiana')).toBe('State government')
    expect(followPlaceLabel('orleans-parish')).toBe('Orleans Parish')
  })
})

test('ALL_JURISDICTIONS_KEY matches convex/validators', () => {
  expect(ALL_JURISDICTIONS_KEY).toBe(CONVEX_ALL_JURISDICTIONS_KEY)
})
