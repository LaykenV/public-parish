import { expect, test } from 'vitest'

import { TRACKERS } from '../../../convex/trackerLinks'
import { SEEDED_FEATURED } from './featured-trackers'

test('the loading cards match the seeded featured trackers', () => {
  const seeded = [...TRACKERS]
    .sort((left, right) => left.featuredRank - right.featuredRank)
    .map(({ slug, title, category }) => ({ slug, title, category }))
  expect(SEEDED_FEATURED).toEqual(seeded)
})
