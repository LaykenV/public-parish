import { describe, expect, test } from 'vitest'

import { distinctBullets } from './distinct-bullets'

// Taken from live receipts.
const COUNCIL_SUMMARY =
  'The council plans to introduce a $4,432,150 billing contract for 2027 on November 24, 2026. The contract is with The Baton Rouge Water Company and Parish Water Company, Inc. They would bill and collect Sewer and Solid Waste User Fees for the City-Parish. A public hearing and meeting is scheduled for December 9, 2026.'

const LPSC_SUMMARY =
  'On August 12, 2026, the Louisiana Public Service Commission voted 3-1 to vacate a subpoena. The vote reversed a tribunal ruling after Meta Platforms, Inc. asked for an immediate review. The dispute is part of Entergy Louisiana, LLC’s application for generation and transmission resources. The minutes do not state a dollar amount for this vote.'

describe('distinctBullets', () => {
  test('shows every bullet when there is no summary', () => {
    const bullets = ['One fact.', 'Another fact.']
    expect(distinctBullets(undefined, bullets)).toEqual(bullets)
    expect(distinctBullets('   ', bullets)).toEqual(bullets)
  })

  test('drops every bullet the summary already says', () => {
    expect(
      distinctBullets(LPSC_SUMMARY, [
        'On August 12, 2026, the LPSC voted 3-1 to reverse a Tribunal ruling and vacate a subpoena.',
        'The vote came on Meta Platforms, Inc.’s motion in Entergy Louisiana, LLC’s generation and transmission case.',
      ]),
    ).toEqual([])
  })

  test('drops a bullet that repeats a sentence of the summary word for word', () => {
    expect(
      distinctBullets(COUNCIL_SUMMARY, [
        'A public hearing and meeting is scheduled for December 9, 2026.',
      ]),
    ).toEqual([])
  })

  test('keeps a bullet with mostly new words', () => {
    const fresh =
      'The agreement also authorizes cost adjustments for disconnect and reconnect services outside the base contract.'
    expect(
      distinctBullets(COUNCIL_SUMMARY, [
        'The Baton Rouge Water Company and Parish Water Company, Inc. would serve as billing and collection agents.',
        fresh,
        'The item is introduced November 24, 2026, with a public hearing set for December 9, 2026.',
      ]),
    ).toEqual([fresh])
  })

  test('keeps a bullet with a figure the summary does not have', () => {
    const fresh =
      'The five-year baseline lists total expenditures of $12,958,206,706 in FY 2026-2027.'
    expect(
      distinctBullets(
        'For FY 2026-2027, the baseline lists a $4,014,161 balance on $12,962,220,867 in total revenues.',
        [fresh],
      ),
    ).toEqual([fresh])
  })

  test('matches a figure with or without commas and a closing period', () => {
    expect(
      distinctBullets('The deal costs $4,432,150 in all.', [
        'All in, the deal costs $4432150.',
      ]),
    ).toEqual([])
  })

  test('keeps the bullets in their order', () => {
    const bullets = [
      'Vice Chairman Coussan and Commissioner Francis voted yes.',
      'Commissioner Lewis opposed the motion during the hearing.',
    ]
    expect(distinctBullets(LPSC_SUMMARY, bullets)).toEqual(bullets)
  })
})
