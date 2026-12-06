import { describe, expect, test } from 'vitest'

import { describeDeadline, heatTag, localToday } from './labels'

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
    [95, 'High heat'],
    [80, 'High heat'],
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
