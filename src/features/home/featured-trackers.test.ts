import { describe, expect, test } from 'vitest'

import { TRACKERS } from '../../../convex/trackerLinks'
import { artSources } from '../../components/tracker-art'
import { SEEDED_FEATURED } from './featured-trackers'

test('the loading cards match the seeded featured trackers', () => {
  const seeded = [...TRACKERS]
    .sort((left, right) => left.featuredRank - right.featuredRank)
    .map(({ slug, title, category }) => ({ slug, title, category }))
  expect(SEEDED_FEATURED).toEqual(seeded)
})

describe('artSources', () => {
  const artMap = {
    'utility-hikes': [160, 400],
    'full-only': [],
  }

  test('orders coverUrl first, then responsive widths, then the full-size original', () => {
    expect(
      artSources('utility-hikes', 'https://example.com/cover.webp', artMap),
    ).toEqual([
      {
        key: 'cover:https://example.com/cover.webp',
        src: 'https://example.com/cover.webp',
      },
      {
        key: 'responsive:utility-hikes',
        src: '/trackers/utility-hikes.webp',
        srcSet:
          '/trackers/w160/utility-hikes.webp 160w, /trackers/w400/utility-hikes.webp 400w, /trackers/utility-hikes.webp 1200w',
      },
      {
        key: 'full:utility-hikes',
        src: '/trackers/utility-hikes.webp',
      },
    ])
  })

  test('uses only the full-size image when no responsive widths exist', () => {
    expect(artSources('full-only', undefined, artMap)).toEqual([
      { key: 'full:full-only', src: '/trackers/full-only.webp' },
    ])
  })

  test('returns empty for unknown slugs so TrackerArt renders the drawn cover', () => {
    expect(artSources('missing-tracker', undefined, artMap)).toEqual([])
    expect(artSources('toString', undefined, artMap)).toEqual([])
  })
})
