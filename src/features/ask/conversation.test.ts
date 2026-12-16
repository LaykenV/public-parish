import { expect, test } from 'vitest'
import { askTarget, scopeKey } from './conversation'

test('drafts for the same slug on different pages stay separate', () => {
  const keys = [
    {},
    { place: 'louisiana' },
    { place: 'bossier-parish' },
    { trackerSlug: 'coast' },
    { receiptSlug: 'coast' },
  ] as const
  expect(new Set(keys.map(scopeKey)).size).toBe(keys.length)
})

test('a cited receipt only overrides the tracker while attached', () => {
  const tracker = { trackerSlug: 'coast' }
  expect(askTarget(tracker, { slug: 'bayou', headline: 'Bayou' })).toEqual({
    receiptSlug: 'bayou',
  })
  expect(askTarget(tracker)).toEqual(tracker)
  expect(askTarget(tracker, { slug: '', headline: 'Archived' })).toEqual(
    tracker,
  )
})

test('general, parish and record questions use distinct scopes', () => {
  expect(askTarget({})).toEqual({})
  expect(askTarget({ place: 'bossier-parish' })).toEqual({
    jurisdictionSlug: 'bossier-parish',
  })
  expect(askTarget({ place: 'bossier-parish', receiptSlug: 'school' })).toEqual(
    { receiptSlug: 'school' },
  )
})
