import { expect, test } from 'vitest'
import { storyReviewNote } from './review-note'

test('a review date that has not passed reads as planned', () => {
  expect(storyReviewNote('2026-11-09', '2026-12-17', '2026-11-30')).toBe(
    'Reviewed through Nov 9, 2026. Next review planned Dec 17, 2026.',
  )
})

test('a review planned for today still reads as planned', () => {
  expect(storyReviewNote('2026-09-14', '2026-09-18', '2026-09-18')).toBe(
    'Reviewed through Sep 14, 2026. Next review planned Sep 18, 2026.',
  )
})

test('a review date that has passed is not presented as a plan', () => {
  expect(storyReviewNote('2026-09-14', '2026-09-18', '2026-11-30')).toBe(
    'Reviewed through Sep 14, 2026. The review planned for Sep 18, 2026 has not been published.',
  )
})

test('a date that is not a calendar day keeps the planned wording', () => {
  expect(storyReviewNote('2026-09-14', 'after the next meeting', '2026-11-30')).toBe(
    'Reviewed through Sep 14, 2026. Next review planned after the next meeting.',
  )
})
