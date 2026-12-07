import { describe, expect, test } from 'vitest'

import {
  PARISHES,
  parishSlug,
  pickerRows,
  splitMatch,
  trackedParishes,
} from './parishes'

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

  test('every launch parish is on the list under the slug Convex uses', () => {
    const slugs = PARISHES.map(parishSlug)
    for (const slug of LAUNCH) expect(slugs).toContain(slug)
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
    expect(rows.soon).not.toContain('Rapides')
  })

  test.each(['st tammany', 'St. Tammany', 'sttammany', 'St Tammany Parish'])(
    '%j finds St. Tammany as coming soon',
    (query) => {
      const rows = pickerRows(query, [...LAUNCH])
      expect(rows.soon).toEqual(['St. Tammany'])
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
