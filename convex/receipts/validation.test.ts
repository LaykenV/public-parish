import { describe, expect, test } from 'vitest'

import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from './testDocument.fixture'
import {
  amountMatchesText,
  appearsVerbatim,
  checkDraft,
  checkReview,
  decideReviewState,
  dollarFiguresInCents,
  isValidSlug,
  slugify,
} from './validation'

describe('quotes', () => {
  test('match across line breaks and extra spaces, nothing looser', () => {
    expect(
      appearsVerbatim('in the amount  of $1,250,000', TEST_DOCUMENT_TEXT),
    ).toBe(true)
    expect(
      appearsVerbatim('in the amount of $1,250,001', TEST_DOCUMENT_TEXT),
    ).toBe(false)
    expect(
      appearsVerbatim('IN THE AMOUNT OF $1,250,000', TEST_DOCUMENT_TEXT),
    ).toBe(false)
    expect(appearsVerbatim('   ', TEST_DOCUMENT_TEXT)).toBe(false)
  })

  test('fold PDF ligatures', () => {
    expect(appearsVerbatim('the final ﬁgure', 'the final figure')).toBe(true)
  })
})

describe('dollar figures', () => {
  test.each([
    ['$1,250,000', 125_000_000],
    ['$1.25 million', 125_000_000],
    ['$450K', 45_000_000],
    ['$3.2 billion', 320_000_000_000],
    ['$6,299,776.14', 629_977_614],
    ['1,250,000 dollars', 125_000_000],
    ['$ 75', 7_500],
  ])('reads %s', (text, cents) => {
    expect(dollarFiguresInCents(text).has(cents)).toBe(true)
  })

  test('amountUsd must equal a figure the text states', () => {
    expect(amountMatchesText(1_250_000, TEST_DOCUMENT_TEXT)).toBe(true)
    expect(amountMatchesText(1_200_000, TEST_DOCUMENT_TEXT)).toBe(false)
    expect(amountMatchesText(2_027, TEST_DOCUMENT_TEXT)).toBe(false)
  })
})

describe('draft checks', () => {
  test('a clean draft has no problems', () => {
    expect(checkDraft(cleanDraft(), TEST_DOCUMENT_TEXT)).toEqual([])
  })

  test('catches a dollar amount the document never states', () => {
    const problems = checkDraft(
      cleanDraft({ moneyImpact: { amountUsd: 9_400_000, summary: 'Big.' } }),
      TEST_DOCUMENT_TEXT,
    )
    expect(problems).toEqual([
      'moneyImpact.amountUsd 9400000 does not match any dollar figure in the document.',
    ])
  })

  test('catches a made-up quote', () => {
    const draft = cleanDraft()
    draft.citations[1] = {
      quote: 'The hearing was cancelled by the council.',
      pageOrSection: 'p. 2',
    }
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'Citation 2 quote does not appear word for word in the document.',
    ])
  })

  test('enforces length caps, counts, dates, and beat pointers', () => {
    const draft = cleanDraft({
      headline: 'x'.repeat(101),
      tldrBullets: ['a', 'b', 'c', 'd'],
      nextDeadline: { date: '01/15/2027', action: null },
      citizenHeatScore: 101,
      heatSignals: [],
    })
    draft.videoBrief = {
      hook: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone',
      beats: [
        { text: 'a', citationIndex: 0 },
        { text: 'b', citationIndex: 5 },
      ],
      angle: 'ok',
    }
    const problems = checkDraft(draft, TEST_DOCUMENT_TEXT)
    expect(problems).toEqual(
      expect.arrayContaining([
        'Headline is 101 characters; the cap is 100.',
        'There are 4 bullets; allowed is 1 to 3.',
        'nextDeadline.date 01/15/2027 is not YYYY-MM-DD.',
        'citizenHeatScore 101 is not a whole number from 1 to 100.',
        'heatSignals must list 1 to 4 rubric signals.',
        'Video hook is over 20 words.',
        'There are 2 video beats; exactly 3 are required.',
        'Beat 2 points at citation 5, which does not exist.',
      ]),
    )
  })
})

describe('review checks', () => {
  test('a supported review with real quotes passes', () => {
    expect(checkReview(supportedReview(), TEST_DOCUMENT_TEXT)).toEqual([])
  })

  test('a supported check whose quote is not in the document fails', () => {
    const review = supportedReview()
    review.checks[0].supportingQuote = 'in the amount of $9,400,000'
    expect(checkReview(review, TEST_DOCUMENT_TEXT)).toEqual([
      `The reviewer's quote for "$1,250,000 contract" (moneyImpact) is not in the document.`,
    ])
  })

  test('a contradicted claim or a flagged verdict fails', () => {
    const review = supportedReview()
    review.checks[0] = {
      ...review.checks[0],
      status: 'contradicted',
      note: 'The record says $1,250,000',
    }
    review.verdict = 'flagged'
    review.discrepancyNote = 'Headline amount is wrong.'
    expect(checkReview(review, TEST_DOCUMENT_TEXT)).toEqual([
      'Contradicted (moneyImpact): $1,250,000 contract. The record says $1,250,000',
      'Reviewer verdict: flagged. Headline amount is wrong.',
    ])
  })

  test('a review with no checks fails', () => {
    expect(
      checkReview({ ...supportedReview(), checks: [] }, TEST_DOCUMENT_TEXT),
    ).toEqual(['The reviewer listed no claims to check.'])
  })
})

describe('review state', () => {
  const base = { draftProblems: [], documentText: TEST_DOCUMENT_TEXT }

  test('verified only with a clean draft and a clean review', () => {
    expect(
      decideReviewState({
        ...base,
        review: { kind: 'finished', result: supportedReview() },
      }).reviewState,
    ).toBe('verified')
  })

  test('draft problems flag the receipt even if a review exists', () => {
    expect(
      decideReviewState({
        ...base,
        draftProblems: ['Bad amount.'],
        review: { kind: 'finished', result: supportedReview() },
      }),
    ).toEqual({
      reviewState: 'flagged',
      reviewNotes: 'Failed checks before review: Bad amount.',
    })
  })

  test('a failed or skipped review leaves the receipt pending', () => {
    expect(
      decideReviewState({
        ...base,
        review: { kind: 'failed', detail: 'HTTP 500' },
      }),
    ).toEqual({
      reviewState: 'pending',
      reviewNotes: 'Review did not finish: HTTP 500',
    })
    expect(
      decideReviewState({ ...base, review: { kind: 'skipped' } }).reviewState,
    ).toBe('pending')
  })
})

describe('slugs', () => {
  test('are lowercase, dashed, and short', () => {
    expect(slugify('Parish pays $1.25 million to repave Main Street')).toBe(
      'parish-pays-1-25-million-to-repave-main-street',
    )
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu')
    expect(slugify('!!!')).toBe('receipt')
    const long = slugify('word '.repeat(60))
    expect(long.length).toBeLessThanOrEqual(88)
    expect(isValidSlug(long)).toBe(true)
    expect(isValidSlug('Bad Slug')).toBe(false)
  })
})
