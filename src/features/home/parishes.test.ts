import { expect, test } from 'vitest'
import { groupPlacesByCoverage, matchingPlaces } from './parishes'
import boundaries from './boundaries.json'

test('the map and the picker cover the same 64 parishes', () => {
  const parishes = matchingPlaces('').filter((p) => p && p !== 'louisiana')
  expect(parishes).toHaveLength(64)
  expect(Object.keys(boundaries).sort()).toEqual(parishes.sort())
})

test.each(['saint tammany', 'St. Tammany Parish', 'sttammany', ' Tammany '])(
  'search for %s',
  (query) => {
    expect(matchingPlaces(query)).toEqual(['st-tammany-parish'])
  },
)

test('the full feed and state records are separate choices', () => {
  expect(matchingPlaces('All receipts')).toEqual([undefined])
  expect(matchingPlaces('State government')).toEqual(['louisiana'])
  expect(matchingPlaces('Statewide')).toEqual(['louisiana'])
  expect(matchingPlaces('zzz')).toEqual([])
})

test('groups covered parishes ahead of alert-only parishes without dropping any', () => {
  const grouped = groupPlacesByCoverage(
    new Set([
      'louisiana',
      'lafayette-parish',
      'rapides-parish',
      'vermilion-parish',
    ]),
  )
  expect(grouped.top).toEqual([undefined, 'louisiana'])
  expect(grouped.covered).toEqual([
    'lafayette-parish',
    'rapides-parish',
    'vermilion-parish',
  ])
  expect(grouped.uncovered).toHaveLength(61)
  expect(grouped.uncovered).not.toContain('louisiana')
  expect(grouped.uncovered).not.toContain('lafayette-parish')
  expect(grouped.uncovered).not.toContain('vermilion-parish')
})
