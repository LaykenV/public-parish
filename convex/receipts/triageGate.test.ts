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

  test('never archives a record when p(consequential impact) >= 0.30 (recall safety floor)', () => {
    expect(
      classifyTriageAnswers({
        has_consequential_impact: { noul: 0.35 },
        is_routine_or_ceremonial_only: { noul: 0.6 },
        lane: { choice: 'archive_only' },
      }).lane,
    ).toBe('standard')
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
