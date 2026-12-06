import { describe, expect, test } from 'vitest'

import { summarize } from './overview'
import type { Overview } from './overview'

const OVERVIEW: Overview = {
  cells: [
    {
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      receipts: 12,
      routine: 3,
      dollars: 265_000_000,
    },
    {
      jurisdictionSlug: 'lafayette-parish',
      category: 'utilities',
      receipts: 3,
      routine: 1,
      dollars: 3_982_500,
    },
    {
      jurisdictionSlug: 'lafayette-parish',
      category: 'coastal_infra',
      receipts: 2,
      routine: 0,
      dollars: 0,
    },
    {
      jurisdictionSlug: 'louisiana',
      category: 'contracts_spending',
      receipts: 2,
      routine: 1,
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
      routine: 5,
      dollars: 318_563_508,
      sources: 5,
    })
    expect(all.categories.map((total) => total.category)).toEqual([
      'utilities',
      'contracts_spending',
      'coastal_infra',
    ])
    expect(all.categories[0]).toMatchObject({ receipts: 15, routine: 4 })
  })

  test('narrows to one place', () => {
    const lafayette = summarize(OVERVIEW, 'lafayette-parish')
    expect(lafayette).toMatchObject({
      receipts: 5,
      routine: 1,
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
