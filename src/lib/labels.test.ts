import { describe, expect, test } from 'vitest'

import { ALL_JURISDICTIONS_KEY as CONVEX_ALL_JURISDICTIONS_KEY } from '../../convex/validators'
import {
  ALL_JURISDICTIONS_KEY,
  decisionStep,
  describeDeadline,
  describeTracked,
  followPlaceLabel,
  heatTag,
  localToday,
  parseCategory,
} from './labels'

describe('describeDeadline', () => {
  const today = '2026-12-06'

  test('a future date reads as what happens next', () => {
    expect(
      describeDeadline({ date: '2026-12-08', action: 'Council vote' }, today),
    ).toEqual({ kind: 'upcoming', text: 'Dec 8, 2026: Council vote' })
  })

  test('today still counts as upcoming', () => {
    expect(describeDeadline({ date: today }, today)).toEqual({
      kind: 'upcoming',
      text: 'Dec 6, 2026',
    })
  })

  test('a past date says it was set for that day', () => {
    expect(
      describeDeadline({ date: '2026-11-18', action: 'PSC vote' }, today),
    ).toEqual({ kind: 'past', text: 'Was set for Nov 18, 2026: PSC vote' })
  })

  test('nothing to show returns null', () => {
    expect(describeDeadline({}, today)).toBeNull()
    expect(describeDeadline({ date: 'soon' }, today)).toBeNull()
  })

  test('an action with no date shows the action alone', () => {
    expect(describeDeadline({ action: 'Public hearing' }, today)).toEqual({
      kind: 'upcoming',
      text: 'Public hearing',
    })
  })
})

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

test('localToday pads month and day', () => {
  expect(localToday(new Date(2026, 0, 5))).toBe('2026-01-05')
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

describe('describeTracked', () => {
  test('leads with dollars when there are any', () => {
    expect(describeTracked({ receipts: 2, dollars: 57_037_500 })).toBe(
      '$57M tracked · 2 receipts',
    )
  })

  test('counts receipts alone when no dollar figure is linked', () => {
    expect(describeTracked({ receipts: 1, dollars: 0 })).toBe('1 receipt')
    expect(describeTracked({ receipts: 6, dollars: 0 })).toBe('6 receipts')
  })

  test('says nothing when no receipt is linked', () => {
    expect(describeTracked(undefined)).toBeNull()
    expect(describeTracked({ receipts: 0, dollars: 0 })).toBeNull()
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
    expect(followPlaceLabel('all')).toBe(
      'All Louisiana (statewide & every parish)',
    )
    expect(followPlaceLabel('louisiana')).toBe('Statewide')
    expect(followPlaceLabel('orleans-parish')).toBe('Orleans Parish')
  })
})

test('ALL_JURISDICTIONS_KEY matches convex/validators', () => {
  expect(ALL_JURISDICTIONS_KEY).toBe(CONVEX_ALL_JURISDICTIONS_KEY)
})
