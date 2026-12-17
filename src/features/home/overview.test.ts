import { describe, expect, test } from 'vitest'

import { coverageCounts, summarize } from './overview'
import type { Overview } from './overview'

const OVERVIEW: Overview = {
  cells: [
    {
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      receipts: 12,
      dollars: 265_000_000,
    },
    {
      jurisdictionSlug: 'lafayette-parish',
      category: 'utilities',
      receipts: 3,
      dollars: 3_982_500,
    },
    {
      jurisdictionSlug: 'lafayette-parish',
      category: 'coastal_infra',
      receipts: 2,
      dollars: 0,
    },
    {
      jurisdictionSlug: 'louisiana',
      category: 'contracts_spending',
      receipts: 2,
      dollars: 49_581_008,
    },
  ],
  places: [
    { jurisdictionSlug: 'louisiana', sources: 3 },
    { jurisdictionSlug: 'lafayette-parish', sources: 2 },
  ],
  sources: 5,
  trackers: [],
  capped: false,
}

describe('summarize', () => {
  test('adds every place together and puts the most dollars first', () => {
    const all = summarize(OVERVIEW, undefined)
    expect(all).toMatchObject({
      receipts: 19,
      dollars: 318_563_508,
      sources: 5,
    })
    expect(all.categories.map((total) => total.category)).toEqual([
      'utilities',
      'contracts_spending',
      'coastal_infra',
    ])
    expect(all.categories[0]).toMatchObject({ receipts: 15 })
  })

  test('narrows to one place', () => {
    const lafayette = summarize(OVERVIEW, 'lafayette-parish')
    expect(lafayette).toMatchObject({
      receipts: 5,
      dollars: 3_982_500,
      sources: 2,
    })
  })

  test('a place with nothing is all zeros', () => {
    expect(summarize(OVERVIEW, 'rapides-parish')).toMatchObject({
      receipts: 0,
      dollars: 0,
      sources: 0,
      categories: [],
    })
  })
})

describe('coverageCounts', () => {
  test('counts receipts per place and counts only covered parishes', () => {
    const counts = coverageCounts(OVERVIEW)
    expect(counts.total).toBe(19)
    expect(counts.coveredParishes).toBe(1)
    expect(counts.coveredPlaces.has('louisiana')).toBe(true)
    expect(counts.coveredPlaces.has('lafayette-parish')).toBe(true)
    expect(counts.coveredPlaces.has('rapides-parish')).toBe(false)
    expect(counts.byPlace.get('louisiana')).toBe(14)
    expect(counts.byPlace.get('lafayette-parish')).toBe(5)
    expect(counts.byPlace.get('rapides-parish')).toBeUndefined()
  })

  test('treats parishes present only in overview.places as covered when cells are capped', () => {
    const capped: Overview = {
      ...OVERVIEW,
      capped: true,
      places: [
        ...OVERVIEW.places,
        { jurisdictionSlug: 'vermilion-parish', sources: 1 },
      ],
    }
    const counts = coverageCounts(capped)
    expect(counts.coveredParishes).toBe(2)
    expect(counts.coveredPlaces.has('vermilion-parish')).toBe(true)
    expect(counts.byPlace.get('vermilion-parish')).toBeUndefined()
  })

  test('returns empty counts before overview loads', () => {
    const counts = coverageCounts(undefined)
    expect(counts.total).toBe(0)
    expect(counts.coveredParishes).toBe(0)
    expect(counts.coveredPlaces.size).toBe(0)
    expect(counts.byPlace.size).toBe(0)
  })
})
