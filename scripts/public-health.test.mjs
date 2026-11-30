import { describe, expect, it } from 'vitest'
import { assessPublicHealth, healthSummary } from './public-health.mjs'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const baseline = {
  recorded: '2026-11-30',
  maxAgeDays: 21,
  bodies: {
    current: { state: 'Supported' },
    'known-degraded': { state: 'Degraded' },
    'known-stale': { state: 'Supported', stale: true },
  },
}
const body = (id, state, lastSuccessfulCheck) => ({ id, state, ...(lastSuccessfulCheck ? { lastSuccessfulCheck } : {}) })
const regions = (...bodies) => [{ name: 'Test Parish', bodies }]
const healthy = () => [
  body('current', 'Supported', '2026-11-25T00:00:00Z'),
  body('known-degraded', 'Degraded', '2026-11-28T00:00:00Z'),
  body('known-stale', 'Supported', '2026-09-06T00:00:00Z'),
]

describe('weekly public health check', () => {
  it('passes when no body is worse than the baseline', () => {
    const report = assessPublicHealth(regions(...healthy()), baseline, NOW)
    expect(report.problems).toEqual([])
    expect(report.rows.map(row => row.ageDays)).toEqual([5, 2, 85])
  })

  it('fails when a body turns worse than its recorded state', () => {
    const bodies = healthy()
    bodies[0] = body('current', 'Degraded', '2026-11-25T00:00:00Z')
    expect(assessPublicHealth(regions(...bodies), baseline, NOW).problems).toEqual([
      'current is Degraded. The baseline records Supported.',
    ])
  })

  it('does not fail when a body recovers, and asks for a tighter baseline', () => {
    const bodies = healthy()
    bodies[1] = body('known-degraded', 'Supported', '2026-11-28T00:00:00Z')
    bodies[2] = body('known-stale', 'Supported', '2026-11-27T00:00:00Z')
    const report = assessPublicHealth(regions(...bodies), baseline, NOW)
    expect(report.problems).toEqual([])
    expect(report.improved).toEqual([
      'known-degraded is Supported. The baseline still records Degraded.',
      'known-stale was checked 3 days ago. The baseline still marks it stale.',
    ])
    expect(healthSummary(report)).toContain('Better than the baseline. Tighten these entries so a relapse fails:')
  })

  it('says in every summary what the baseline already records', () => {
    const summary = healthSummary(assessPublicHealth(regions(...healthy()), baseline, NOW))
    expect(summary).toContain('No body is worse than the baseline.')
    expect(summary).toContain('On that day 1 of 3 bodies were not Supported and 1 were marked stale')
    expect(summary).toContain('A pass does not mean coverage is healthy.')
  })

  it('fails when the baseline has lost its age limit', () => {
    const { maxAgeDays: _dropped, ...noLimit } = baseline
    expect(assessPublicHealth(regions(...healthy()), noLimit, NOW).problems).toEqual([
      'The baseline has no usable maxAgeDays. Fix the baseline.',
    ])
  })

  it('fails on a baseline state it does not know', () => {
    const typo = { ...baseline, bodies: { ...baseline.bodies, current: { state: 'Suported' } } }
    expect(assessPublicHealth(regions(...healthy()), typo, NOW).problems).toContain(
      'current has an unknown baseline state "Suported". Fix the baseline.',
    )
  })

  it('fails when checks stop for a body that was current', () => {
    const bodies = healthy()
    bodies[1] = body('known-degraded', 'Degraded', '2026-11-08T00:00:00Z')
    expect(assessPublicHealth(regions(...bodies), baseline, NOW).problems).toEqual([
      'known-degraded was last checked 22 days ago. The limit is 21.',
    ])
  })

  it('fails when a body has no successful check, is missing, or is new', () => {
    const report = assessPublicHealth(
      regions(body('current', 'Supported'), body('known-stale', 'Supported', '2026-09-06T00:00:00Z'), body('new-body', 'Supported', '2026-11-29T00:00:00Z')),
      baseline,
      NOW,
    )
    expect(report.problems).toEqual([
      'current has no successful check.',
      'known-degraded is missing from the public coverage query.',
      'new-body is public but not in the baseline. Add it.',
    ])
  })

  it('writes a table that names every body and each problem', () => {
    const bodies = healthy()
    bodies[0] = body('current', 'Paused', '2026-11-25T00:00:00Z')
    const summary = healthSummary(assessPublicHealth(regions(...bodies), baseline, NOW))
    expect(summary).toContain('- current is Paused. The baseline records Supported.')
    expect(summary).toContain('| known-stale | Supported | 2026-09-06 | 85 |')
  })
})
