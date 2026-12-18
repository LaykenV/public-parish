import { expect, test } from 'vitest'
import {
  candidateSources,
  configuration,
  launchParishes,
  listingInfo,
} from './catalog'
import {
  KNOWN_GAP_SLUGS,
  knownGapSources,
  localScope,
  stateScope,
  selectLaunchSources,
} from './launchScope'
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

test('known gap sources are valid configured slugs and stay excluded only from active sets', () => {
  const candidateSlugs = new Set(candidateSources.map((s) => s.slug))
  const gapEntries = Object.entries(knownGapSources)
  expect(gapEntries).toHaveLength(14)
  expect(KNOWN_GAP_SLUGS.size).toBe(gapEntries.length)
  for (const [slug, reason] of gapEntries) {
    expect(candidateSlugs.has(slug), slug).toBe(true)
    expect(KNOWN_GAP_SLUGS.has(slug), slug).toBe(true)
    expect(reason.trim().length, slug).toBeGreaterThan(0)
  }
  const activeSources = candidateSources.filter(
    (s) => !KNOWN_GAP_SLUGS.has(s.slug),
  )
  expect(candidateSources).toHaveLength(188)
  expect(activeSources).toHaveLength(174)
  for (const slug of [
    'ouachita-port',
    'orleans-planning',
    'st-bernard-resolutions',
    'led-bci',
    'port-manchac-notices',
    'vermilion-abbeville-port-notices',
    'vermilion-freshwater-minutes',
  ]) {
    expect(candidateSlugs.has(slug), slug).toBe(true)
    expect(KNOWN_GAP_SLUGS.has(slug), slug).toBe(false)
  }
})

test('excluding known gaps preserves active local coverage in every launch parish and statewide', () => {
  const parkedAllSchoolParishes = new Set(['rapides-parish'])
  const parkedPartialSchoolParishes = new Set([
    'ascension-parish',
    'bossier-parish',
    'ouachita-parish',
    'plaquemines-parish',
    'st-bernard-parish',
  ])
  for (const [place, groups] of Object.entries(localScope)) {
    const activeGov = groups.government.filter((s) => !KNOWN_GAP_SLUGS.has(s))
    const activeUtil = groups.utilities.filter((s) => !KNOWN_GAP_SLUGS.has(s))
    const activeSchools = groups.schools.filter((s) => !KNOWN_GAP_SLUGS.has(s))
    const parkedSchools = groups.schools.filter((s) => KNOWN_GAP_SLUGS.has(s))
    expect(activeGov.length, `${place} government`).toBeGreaterThan(0)
    expect(activeUtil.length, `${place} utilities`).toBeGreaterThan(0)
    if (parkedAllSchoolParishes.has(place)) {
      expect(activeSchools, `${place} schools`).toEqual([])
      expect(parkedSchools.length, `${place} parked schools`).toBeGreaterThan(0)
    } else {
      expect(activeSchools.length, `${place} schools`).toBeGreaterThan(0)
      if (parkedPartialSchoolParishes.has(place)) {
        expect(parkedSchools.length, `${place} parked schools`).toBeGreaterThan(
          0,
        )
      } else {
        expect(parkedSchools, `${place} parked schools`).toEqual([])
      }
    }
  }
  for (const slug of stateScope) {
    expect(KNOWN_GAP_SLUGS.has(slug), slug).toBe(false)
  }
})
