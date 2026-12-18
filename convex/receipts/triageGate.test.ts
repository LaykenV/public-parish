import { describe, expect, test } from 'vitest'

import { classifyTriageAnswers } from './triageGate'

describe('triage gate classification', () => {
  test('routes high-heat and standard records accurately', () => {
    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.98 },
        is_routine_or_ceremonial_only: { noul: 0.01 },
        lane: { choice: 'high_heat' },
      }).lane,
    ).toBe('high_heat')

    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.96 },
        is_routine_or_ceremonial_only: { noul: 0.02 },
        lane: { choice: 'standard' },
      }).lane,
    ).toBe('standard')
  })

  test('promotes an archive choice when p(consequential impact) reaches 0.45', () => {
    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.35 },
        is_routine_or_ceremonial_only: { noul: 0.6 },
        lane: { choice: 'archive_only' },
      }).lane,
    ).toBe('archive_only')

    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.45 },
        is_routine_or_ceremonial_only: { noul: 0.5 },
        lane: { choice: 'archive_only' },
      }).lane,
    ).toBe('standard')
  })

  test('keeps high_heat at major impact and above on the zero-based scale', () => {
    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.85 },
        is_routine_or_ceremonial_only: { noul: 0.05 },
        lane: { choice: 'high_heat' },
        resident_impact: { score: 2.99 },
      }).lane,
    ).toBe('standard')

    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.95 },
        is_routine_or_ceremonial_only: { noul: 0.02 },
        lane: { choice: 'high_heat' },
        resident_impact: { score: 3.45 },
      }).lane,
    ).toBe('high_heat')
  })

  test('keeps major local decisions in review when the other answers conflict', () => {
    const contradictory = {
      has_consequential_impact: { noul: 0.2 },
      is_routine_or_ceremonial_only: { noul: 0.95 },
      resident_impact: { score: 3 },
    }
    for (const choice of ['archive_only', 'standard', 'high_heat']) {
      const { lane } = classifyTriageAnswers({
        ...contradictory,
        lane: { choice },
      })
      expect(lane).toBe(choice === 'archive_only' ? 'standard' : choice)
    }
  })

  test('archives high-confidence routine records like clean zero-finding audits even if lane choice says standard', () => {
    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.13 },
        is_routine_or_ceremonial_only: { noul: 0.98 },
        lane: { choice: 'standard' },
      }).lane,
    ).toBe('archive_only')
  })
})

test('legacy whole documents keep their existing cost and recall decisions during the parallel run', () => {
  const middle = {
    has_consequential_impact: { noul: 0.35 },
    lane: { choice: 'archive_only' },
  }
  expect(classifyTriageAnswers(middle, 'legacy').lane).toBe('standard')
  expect(classifyTriageAnswers(middle).lane).toBe('archive_only')
  const hot = { resident_impact: { score: 2.5 }, lane: { choice: 'high_heat' } }
  expect(classifyTriageAnswers(hot, 'legacy').lane).toBe('high_heat')
  expect(classifyTriageAnswers(hot).lane).toBe('standard')
})
