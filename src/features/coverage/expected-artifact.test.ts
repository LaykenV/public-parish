import { expect, test } from 'vitest'

import { expectedArtifactNote } from './contracts'

const sentence =
  'agenda expected by 2026-10-29, based on observed cadence. This is an estimate.'
const body = {
  nextExpectedArtifact: sentence,
  nextExpected: { sourceKind: 'agenda', by: '2026-10-29' },
}

test('an estimate that has not passed keeps the server sentence', () => {
  expect(expectedArtifactNote(body, '2026-10-20')).toBe(sentence)
})

test('an estimate for today has not passed yet', () => {
  expect(expectedArtifactNote(body, '2026-10-29')).toBe(sentence)
})

test('an estimate that has passed says no newer artifact is recorded, not that the body is late', () => {
  expect(expectedArtifactNote(body, '2026-11-30')).toBe(
    'agenda was estimated by 2026-10-29, based on observed cadence. Public Parish has not recorded a newer agenda since.',
  )
})

test('a body with no dated estimate keeps its sentence', () => {
  const undated = {
    nextExpectedArtifact:
      'The official sources have not established the next artifact date.',
  }
  expect(expectedArtifactNote(undated, '2026-11-30')).toBe(
    undated.nextExpectedArtifact,
  )
})

test('a body with nothing recorded reads as not known', () => {
  expect(expectedArtifactNote({}, '2026-11-30')).toBe('Not known')
})
