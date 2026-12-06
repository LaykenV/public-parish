import { describe, expect, test } from 'vitest'

import { enforceHeatBand, strongestSignal } from './heat'

describe('heat bands', () => {
  test('the strongest signal sets the band', () => {
    expect(strongestSignal(['budget', 'auditor_finding'])).toBe(
      'auditor_finding',
    )
    expect(strongestSignal(['routine', 'pay_raise'])).toBe('pay_raise')
    expect(strongestSignal([])).toBe('routine')
  })

  test('a score inside the band stays as the model gave it', () => {
    expect(enforceHeatBand(85, ['utility_rate_hike'])).toMatchObject({
      score: 85,
      clamped: false,
      band: { min: 80, max: 100 },
    })
  })

  test('a score above the band is clamped down to its top', () => {
    expect(enforceHeatBand(95, ['contract_over_100k', 'budget'])).toMatchObject(
      {
        score: 79,
        modelScore: 95,
        strongest: 'contract_over_100k',
        clamped: true,
      },
    )
  })

  test('a score below the band is clamped up to its floor', () => {
    expect(enforceHeatBand(30, ['budget', 'tax_break_over_1m'])).toMatchObject({
      score: 80,
      clamped: true,
    })
  })

  test('routine items cannot run hot', () => {
    expect(enforceHeatBand(70, ['routine']).score).toBe(49)
    // No signal scores in the routine band, but routine is not stored as
    // a signal unless the draft listed it.
    expect(enforceHeatBand(70, [])).toMatchObject({ score: 49, signals: [] })
  })

  test('fractions round, and a bad number falls to the band floor', () => {
    expect(enforceHeatBand(62.4, ['budget'])).toMatchObject({
      score: 62,
      clamped: true,
    })
    expect(enforceHeatBand(Number.NaN, ['budget']).score).toBe(50)
  })

  test('duplicate signals are stored once', () => {
    expect(enforceHeatBand(60, ['budget', 'budget']).signals).toEqual([
      'budget',
    ])
  })
})
