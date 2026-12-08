import { describe, expect, test } from 'vitest'

import { PARISH_SLUGS } from '../../../convex/validators'
import { PLACE_LABELS } from '../../lib/labels'
import {
  PARISHES,
  pickerRows,
  placeView,
  splitMatch,
  trackedParishes,
} from './parishes'

// "St. Tammany" becomes "st-tammany-parish", the slug Convex stores.
const parishSlug = (name: string) =>
  `${name.toLowerCase().replace(/\./g, '').replace(/\s+/g, '-')}-parish`

const LAUNCH = [
  'lafayette-parish',
  'rapides-parish',
  'east-baton-rouge-parish',
] as const

describe('PARISHES', () => {
  test('lists all 64 parishes once, A to Z', () => {
    expect(PARISHES).toHaveLength(64)
    expect(new Set(PARISHES).size).toBe(64)
    expect([...PARISHES].sort((a, b) => a.localeCompare(b))).toEqual(PARISHES)
  })

  test('every parish name makes the slug Convex stores, in the same order', () => {
    expect(PARISHES.map(parishSlug)).toEqual(PARISH_SLUGS)
    expect(PLACE_LABELS['st-tammany-parish']).toBe('St. Tammany Parish')
    expect(PLACE_LABELS.louisiana).toBe('Statewide')
    expect(parishSlug('St. Tammany')).toBe('st-tammany-parish')
    expect(parishSlug('St. John the Baptist')).toBe(
      'st-john-the-baptist-parish',
    )
  })
})

describe('trackedParishes', () => {
  test('shows the launch parishes until the overview loads', () => {
    expect(trackedParishes(undefined)).toEqual(LAUNCH)
    expect(trackedParishes([])).toEqual(LAUNCH)
    expect(trackedParishes(['louisiana'])).toEqual(LAUNCH)
  })

  test('keeps launch order and leaves the statewide bucket out', () => {
    expect(
      trackedParishes([
        'east-baton-rouge-parish',
        'louisiana',
        'lafayette-parish',
      ]),
    ).toEqual(['lafayette-parish', 'east-baton-rouge-parish'])
  })
})

describe('placeView', () => {
  test('all Louisiana, statewide, and a tracked parish show receipts', () => {
    expect(placeView(undefined, undefined, false)).toBe('feed')
    expect(placeView('louisiana', [], false)).toBe('feed')
    expect(placeView('rapides-parish', undefined, false)).toBe('feed')
    expect(placeView('winn-parish', ['winn-parish'], false)).toBe('feed')
  })

  test('a parish with no receipts shows the signup once the overview says so', () => {
    const live = ['louisiana', 'rapides-parish'] as const
    expect(placeView('winn-parish', undefined, false)).toBe('waiting')
    expect(placeView('winn-parish', [...live], false)).toBe('soon')
    // A capped overview may have missed its receipts.
    expect(placeView('winn-parish', [...live], true)).toBe('feed')
  })
})

describe('pickerRows', () => {
  test('with no search, lists the open places and 61 parishes to come', () => {
    const rows = pickerRows('', [...LAUNCH])
    expect(rows.tracked.map((row) => row.name)).toEqual([
      'All Louisiana',
      'Statewide',
      'Lafayette',
      'Rapides',
      'East Baton Rouge',
    ])
    expect(rows.tracked[0].place).toBeUndefined()
    expect(rows.soon).toHaveLength(61)
    expect(rows.soon.map((row) => row.name)).not.toContain('Rapides')
  })

  test.each(['st tammany', 'St. Tammany', 'sttammany', 'St Tammany Parish'])(
    '%j finds St. Tammany as coming soon',
    (query) => {
      const rows = pickerRows(query, [...LAUNCH])
      expect(rows.soon).toEqual([
        { place: 'st-tammany-parish', name: 'St. Tammany' },
      ])
      expect(rows.tracked).toEqual([])
    },
  )

  test('a tracked parish matches as a place a reader can open', () => {
    const rows = pickerRows('rap', [...LAUNCH])
    expect(rows.tracked).toEqual([{ place: 'rapides-parish', name: 'Rapides' }])
    expect(rows.soon).toEqual([])
  })

  test('nothing matches a place outside Louisiana', () => {
    expect(pickerRows('Harris County', [...LAUNCH])).toEqual({
      tracked: [],
      soon: [],
    })
  })
})

describe('splitMatch', () => {
  test('splits a name around the typed text, ignoring case', () => {
    expect(splitMatch('East Baton Rouge', 'baton')).toEqual([
      'East ',
      'Baton',
      ' Rouge',
    ])
  })

  test('leaves the name whole when the text is not in it as typed', () => {
    expect(splitMatch('St. Tammany', 'st tammany')).toEqual([
      'St. Tammany',
      '',
      '',
    ])
    expect(splitMatch('Acadia', '  ')).toEqual(['Acadia', '', ''])
  })
})
