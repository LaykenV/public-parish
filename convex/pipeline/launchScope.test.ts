import { expect, test } from 'vitest'
import {
  candidateSources,
  configuration,
  launchParishes,
  listingInfo,
} from './catalog'
import { localScope, stateScope, selectLaunchSources } from './launchScope'
import { SOURCES } from '../sources/registry'

test('a full backfill covers the 13 priority lists, preserved sources and named statewide agencies', () => {
  expect(Object.keys(localScope).sort()).toEqual([...launchParishes].sort())
  const ids = new Set(candidateSources.map((s) => s.slug))
  for (const { slug } of SOURCES) expect(ids.has(slug), slug).toBe(true)
  for (const [place, groups] of Object.entries(localScope)) {
    for (const group of Object.values(groups)) {
      expect(group.length).toBeGreaterThan(0)
      for (const id of group) {
        const source = configuration(id)
        expect(source.jurisdictionSlug).toBe(place)
        expect(listingInfo(source).length).toBeGreaterThan(0)
      }
    }
    expect(
      groups.schools.some(
        (slug) => configuration(slug).category === 'school_board',
      ),
      place,
    ).toBe(true)
  }
  for (const slug of stateScope)
    expect(configuration(slug).jurisdictionSlug).toBe('louisiana')
  expect(() => configuration('visit-br-personnel')).toThrow(
    /Unknown pipeline source/,
  )
  expect(() => selectLaunchSources(candidateSources.slice(1))).toThrow(
    /launch source/,
  )
})
test('adding a new adapter cannot silently enlarge the launch or change a jurisdiction', () => {
  const copy = { ...candidateSources[0], slug: 'library-committee' }
  expect(selectLaunchSources([...candidateSources, copy])).toEqual(
    candidateSources,
  )
  expect(() =>
    selectLaunchSources([
      { ...candidateSources[0], jurisdictionSlug: 'louisiana' },
      ...candidateSources.slice(1),
    ]),
  ).toThrow(/misplaced/)
})
