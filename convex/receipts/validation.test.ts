import { describe, expect, test } from 'vitest'

import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from './testDocument.fixture'
import { SMOKE_FIXTURES } from './smokeFixture'
import { RECEIPT_STATUS_DEFINITIONS } from '../validators'
import { EXTRACTION_SYSTEM_PROMPT } from './extractionPrompt'
import {
  containsMarker,
  deriveCitations,
  locateQuote,
  markerLine,
  neutralizeMarkers,
} from './locators'
import { foldForMatch } from './quotes'
import {
  buildReviewMessages,
  REVIEW_JSON_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
} from './reviewPrompt'
import { draftStatements } from './statements'
import {
  amountMatchesText as amountMatchesTextRaw,
  applySignalMinimums as applySignalMinimumsRaw,
  appearsVerbatim,
  checkDraft as checkDraftRaw,
  checkReview,
  decideReviewState as decideReviewStateRaw,
  dollarFigures,
  dollarFiguresInCents,
  isCalendarDate,
  isValidSlug,
  largestStatedUsd as largestStatedUsdRaw,
  normalizeDraft,
  slugify,
  spanCoverage,
  unmatchedDollarFigures as unmatchedDollarFiguresRaw,
  unreadableMoney,
} from './validation'
import type { HeatSignal, ReceiptDraft } from '../validators'
import type { ScreenCase } from './screens.fixture'
import { amountCase, screenViolations } from './screens.fixture'

// Round 7. Every case these tests run also lands in CASES, and the last
// test in this file checks that screens only subtract over all of them.
const CASES: ScreenCase[] = []
const amountMatchesText = (amount: number, text: string) => {
  CASES.push(amountCase(text, amount))
  return amountMatchesTextRaw(amount, text)
}
const checkDraft = (draft: ReceiptDraft, text: string) => {
  CASES.push({ record: text, draft })
  return checkDraftRaw(draft, text)
}
const unmatchedDollarFigures = (draft: ReceiptDraft, text: string) => {
  CASES.push({ record: text, draft })
  return unmatchedDollarFiguresRaw(draft, text)
}
const largestStatedUsd = (draft: ReceiptDraft, text: string) => {
  CASES.push({ record: text, draft })
  return largestStatedUsdRaw(draft, text)
}
const applySignalMinimums = (
  signals: readonly HeatSignal[],
  draft: ReceiptDraft,
  text: string,
) => {
  CASES.push({ record: text, draft })
  return applySignalMinimumsRaw(signals, draft, text)
}
const decideReviewState = (
  input: Parameters<typeof decideReviewStateRaw>[0],
) => {
  CASES.push({ record: input.documentText, draft: input.draft })
  return decideReviewStateRaw(input)
}

const LLA_TEXT = SMOKE_FIXTURES.lla_ebr_tax.text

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

  test('fold curly and straight apostrophes both ways', () => {
    // The LLA fixture writes "BREC’s" with a curly apostrophe.
    expect(
      appearsVerbatim(
        "the Sheriff was notified by the 19th Judicial District Court that BREC's judgment and injunction were denied",
        LLA_TEXT,
      ),
    ).toBe(true)
    expect(appearsVerbatim('BREC’s settlement', "BREC's settlement")).toBe(true)
    expect(appearsVerbatim('“the plan”', '"the plan"')).toBe(true)
  })

  test('fold dashes, soft hyphens, and non-breaking spaces', () => {
    expect(appearsVerbatim('pages 4-6', 'pages 4–6')).toBe(true)
    expect(appearsVerbatim('escrow-overpaid', 'escrow\u2011overpaid')).toBe(
      true,
    )
    expect(
      appearsVerbatim('registry of court', 'regis\u00ADtry of\u00A0court'),
    ).toBe(true)
  })

  test('reject a match inside a word or a number', () => {
    expect(appearsVerbatim('299,776', LLA_TEXT)).toBe(false)
    expect(appearsVerbatim('$6,299', LLA_TEXT)).toBe(false)
    expect(appearsVerbatim('totaled $6,299,776', LLA_TEXT)).toBe(true)
    expect(appearsVerbatim('Sheriff deduct', LLA_TEXT)).toBe(false)
    expect(appearsVerbatim('ount of $1,250,000', TEST_DOCUMENT_TEXT)).toBe(
      false,
    )
  })

  test('never fold superscripts or fraction glyphs into plain digits', () => {
    expect(appearsVerbatim('area of 102 feet', 'area of 10² feet')).toBe(false)
    expect(appearsVerbatim('1/2 mile', '½ mile')).toBe(false)
    expect(appearsVerbatim('12 mile', '1½ mile')).toBe(false)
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

  test('amountUsd matches an unprefixed row in a dollar table', () => {
    // "Cash held in escrow-overpaid taxes 343,996" carries no dollar sign,
    // but the rows around it do.
    expect(amountMatchesText(343_996, LLA_TEXT)).toBe(true)
    expect(amountMatchesText(4_039_203, LLA_TEXT)).toBe(true)
    // A comma-grouped number outside any dollar table does not count.
    expect(amountMatchesText(84_926_286.69, LLA_TEXT)).toBe(false)
    expect(
      amountMatchesText(343_996, 'Parcels reviewed\nTotal parcels 343,996'),
    ).toBe(false)
  })
})

describe('dates', () => {
  test.each([
    ['2027-01-15', true],
    ['2028-02-29', true],
    ['2026-02-31', false],
    ['2027-02-29', false],
    ['2026-13-01', false],
    ['01/15/2027', false],
  ])('%s is a real date: %s', (value, real) => {
    expect(isCalendarDate(value)).toBe(real)
  })
})

describe('money backstop', () => {
  test('a plain rounding of a record figure passes', () => {
    const draft = cleanDraft({
      headline: '$6.3 million in tax money sits in a court account',
      tldrBullets: [
        'The court held $6,299,776 as of June 30, 2026.',
        'The Sheriff held back $2,052,240 from BREC and about $2.1 million later.',
      ],
      moneyImpact: {
        amountUsd: null,
        summary: 'About $6.3 million sat there.',
      },
    })
    draft.videoBrief.hook = 'A court account held $6.30 million in tax money.'
    draft.videoBrief.angle = null
    expect(unmatchedDollarFigures(draft, LLA_TEXT)).toEqual([])
  })

  test('a figure that is not in the record, or not a plain rounding, fails', () => {
    const draft = cleanDraft({
      headline: '$9.4 million in tax money sits in a court account',
      tldrBullets: [
        'The court held $6,300,000.',
        'Two deductions came to $4.1 million.',
      ],
      moneyImpact: { amountUsd: null, summary: 'About $6 million sat there.' },
    })
    draft.videoBrief.hook = 'Tax money sat in a court account.'
    draft.videoBrief.angle = 'That is $6.29 million of tax money.'
    expect(unmatchedDollarFigures(draft, LLA_TEXT)).toEqual([
      'Dollar figure "$9.4 million" in the headline does not match any dollar figure in the record.',
      'Dollar figure "$6,300,000" in the bullet 1 does not match any dollar figure in the record.',
      'Dollar figure "$4.1 million" in the bullet 2 does not match any dollar figure in the record.',
      'Dollar figure "$6 million" in the money summary does not match any dollar figure in the record.',
      'Dollar figure "$6.29 million" in the video angle does not match any dollar figure in the record.',
    ])
  })

  test('checkDraft flags a wrong headline figure even when amountUsd is right', () => {
    const problems = checkDraft(
      cleanDraft({
        headline: 'Parish pays $9.4 million to repave Main Street',
      }),
      TEST_DOCUMENT_TEXT,
    )
    expect(problems).toEqual([
      'Dollar figure "$9.4 million" in the headline does not match any dollar figure in the record.',
    ])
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
    }
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'Citation 2 quote does not appear word for word in the document.',
    ])
  })

  test('enforces length caps, counts, dates, and beat pointers', () => {
    const draft = cleanDraft({
      headline: 'x'.repeat(101),
      tldrBullets: ['a', 'b', 'c', 'd', 'e'],
      nextDeadline: { date: '01/15/2027', action: null },
      citizenHeatScore: 101,
      heatSignals: [],
    })
    draft.videoBrief = {
      hook: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone',
      beats: [],
      angle: 'ok',
    }
    const problems = checkDraft(draft, TEST_DOCUMENT_TEXT)
    const pointer = cleanDraft()
    pointer.videoBrief.beats = [{ text: 'b', citationIndex: 5 }]
    problems.push(...checkDraft(pointer, TEST_DOCUMENT_TEXT))
    expect(problems).toEqual(
      expect.arrayContaining([
        'Headline is 101 characters; the cap is 100.',
        'There are 5 bullets; allowed is 1 to 4.',
        'nextDeadline.date 01/15/2027 is not a real YYYY-MM-DD date.',
        'citizenHeatScore 101 is not a whole number from 1 to 100.',
        'heatSignals must list 1 to 4 rubric signals.',
        'Video hook is over 20 words.',
        'There are 0 video beats; allowed is 1 to 3.',
        'Beat 1 points at citation 5, which does not exist.',
      ]),
    )
  })
})

describe('draft omissions', () => {
  test('one beat, no angle, and no affected group pass', () => {
    const draft = cleanDraft({ whoIsAffected: null })
    draft.videoBrief = {
      hook: draft.videoBrief.hook,
      beats: [draft.videoBrief.beats[0]],
      angle: null,
    }
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([])
    expect(draftStatements(draft).map((s) => s.id)).toEqual([
      'headline',
      'plain_summary',
      'bullet_1',
      'bullet_2',
      'money_amount',
      'money_summary',
      'deadline',
      'status',
      'video_hook',
      'beat_1',
      'signal_contract_over_100k',
      'signal_infrastructure_project',
    ])
  })

  test('blank optional text becomes null', () => {
    const draft = normalizeDraft(cleanDraft({ whoIsAffected: '  ' }))
    expect(draft.whoIsAffected).toBeNull()
  })
})

describe('statements', () => {
  test('cover every reader-facing part, with the cited passage on each beat', () => {
    const statements = draftStatements(cleanDraft())
    expect(statements.map((s) => s.id)).toEqual([
      'headline',
      'plain_summary',
      'bullet_1',
      'bullet_2',
      'money_amount',
      'money_summary',
      'who_affected',
      'deadline',
      'status',
      'video_hook',
      'beat_1',
      'beat_2',
      'beat_3',
      'video_angle',
      'signal_contract_over_100k',
      'signal_infrastructure_project',
    ])
    const byId = Object.fromEntries(statements.map((s) => [s.id, s]))
    expect(byId.status.text).toBe(
      'approved: adopted or authorized: a body voted yes, an official signed it, or an agency or court granted it',
    )
    expect(byId.beat_3.citedPassage).toBe(
      'A public hearing on the second phase is set for January 15, 2027',
    )
    expect(byId.signal_contract_over_100k.text).toBe(
      'contract_over_100k: a contract worth $100,000 or more',
    )
  })
})

describe('review checks', () => {
  const statements = draftStatements(cleanDraft())

  test('a review that supports every statement with real passages passes', () => {
    expect(
      checkReview(supportedReview(), statements, TEST_DOCUMENT_TEXT),
    ).toMatchObject({
      problems: [],
      signals: ['contract_over_100k', 'infrastructure_project'],
      signalNotes: [],
    })
  })

  test('a statement the reviewer skipped fails', () => {
    const review = supportedReview()
    review.results = review.results.filter((r) => r.id !== 'headline')
    expect(
      checkReview(review, statements, TEST_DOCUMENT_TEXT).problems,
    ).toEqual(['The reviewer did not check headline.'])
  })

  test('a result with no claims counts as skipped', () => {
    const review = supportedReview()
    review.results.find((r) => r.id === 'status')!.claims = []
    expect(
      checkReview(review, statements, TEST_DOCUMENT_TEXT).problems,
    ).toEqual(['The reviewer did not check status.'])
  })

  test('a supported claim whose passage is not in the document fails', () => {
    const review = supportedReview()
    review.results[0].claims[0].supportingPassage =
      'in the amount of $9,400,000'
    expect(
      checkReview(review, statements, TEST_DOCUMENT_TEXT).problems,
    ).toEqual([
      `The reviewer's passage for "Parish pays $1.25 million to repave Main Street" (headline) is not in the document.`,
    ])
  })

  test('one bad sub-claim under an ID fails that ID', () => {
    const review = supportedReview()
    review.results[0].claims.push({
      span: 'Parish pays',
      status: 'unsupported',
      supportingPassage: null,
      note: 'The record does not say who pays.',
    })
    expect(
      checkReview(review, statements, TEST_DOCUMENT_TEXT).problems,
    ).toEqual([
      'Unsupported (headline): Parish pays. The record does not say who pays.',
    ])
  })

  test('a wrong heat signal is dropped, not blocking', () => {
    const review = supportedReview()
    const signal = review.results.find(
      (r) => r.id === 'signal_infrastructure_project',
    )!
    signal.claims[0] = {
      span: 'infrastructure_project: drainage, roads, bridges, or coastal work',
      status: 'unsupported',
      supportingPassage: null,
      note: 'Not drainage or coastal work.',
    }
    expect(checkReview(review, statements, TEST_DOCUMENT_TEXT)).toMatchObject({
      problems: [],
      signals: ['contract_over_100k'],
      signalNotes: [
        'Dropped heat signal infrastructure_project: Unsupported (signal_infrastructure_project): infrastructure_project: drainage, roads, bridges, or coastal work. Not drainage or coastal work.',
      ],
    })
  })
})

describe('review state', () => {
  const draft = cleanDraft()
  const base = {
    draft,
    draftProblems: [],
    statements: draftStatements(draft),
    documentText: TEST_DOCUMENT_TEXT,
  }

  test('verified only with a clean draft and a full review', () => {
    expect(
      decideReviewState({
        ...base,
        review: { kind: 'finished', result: supportedReview() },
      }),
    ).toMatchObject({
      reviewState: 'verified',
      reviewNotes: 'All 16 statements matched the document.',
    })
  })

  // The regression the first review round found: a reviewer that checks a
  // few easy claims, skips the wrong headline, and says verified.
  test('a lazy reviewer that skips the wrong headline does not verify it', () => {
    const wrong = cleanDraft({
      headline: 'Parish pays 1.5 million to repave all of Main Street',
    })
    const review = supportedReview(wrong)
    review.results = review.results.filter((r) => r.id !== 'headline')
    const decision = decideReviewState({
      ...base,
      draft: wrong,
      statements: draftStatements(wrong),
      review: { kind: 'finished', result: review },
    })
    expect(decision.reviewState).toBe('flagged')
    expect(decision.reviewNotes).toContain(
      'The reviewer did not check headline.',
    )
  })

  test('a dropped signal moves the score into the new band', () => {
    const review = supportedReview()
    for (const result of review.results) {
      if (result.id.startsWith('signal_')) {
        result.claims[0].status = 'unsupported'
        result.claims[0].supportingPassage = null
      }
    }
    const decision = decideReviewState({
      ...base,
      review: { kind: 'finished', result: review },
    })
    expect(decision.reviewState).toBe('verified')
    expect(decision.heat).toMatchObject({
      score: 49,
      modelScore: 65,
      signals: [],
    })
    expect(decision.reviewNotes).toContain(
      'Heat score 65 was clamped to 49 to fit the routine band.',
    )
  })

  test('draft problems flag the receipt even if a review exists', () => {
    expect(
      decideReviewState({
        ...base,
        draftProblems: ['Bad amount.'],
        review: { kind: 'finished', result: supportedReview() },
      }),
    ).toMatchObject({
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
    ).toMatchObject({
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

// Review round 2. Each case is one the second review used to pass the gate.
describe('round 2: dollar parsing (R3)', () => {
  test.each([
    ['USD 999', 99_900],
    ['$-999', -99_900],
    ['-$1,250,000', -125_000_000],
    // Round 7 (G2): unknown sign in prose, so it is read at its size.
    ['($1,250,000)', 125_000_000],
    ['$1.25mn', 125_000_000],
    ['$1.25 mm', 125_000_000],
    ['$2bn', 200_000_000_000],
    ['USD 1.2 million', 120_000_000],
    ['1,250,000 USD', 125_000_000],
  ])('reads %s as one signed figure', (text, cents) => {
    expect([...dollarFiguresInCents(text)]).toEqual([cents])
  })

  test('a figure with the wrong sign does not match', () => {
    const draft = cleanDraft({
      headline: 'Parish books -$1,250,000 for Main Street paving',
    })
    expect(unmatchedDollarFigures(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'Dollar figure "-$1,250,000" in the headline does not match any dollar figure in the record.',
    ])
  })

  test('USD and a signed dollar sign are scanned too', () => {
    const draft = cleanDraft({
      tldrBullets: ['The parish pays USD 999.', 'It also pays $-999.'],
    })
    expect(unmatchedDollarFigures(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'Dollar figure "USD 999" in the bullet 1 does not match any dollar figure in the record.',
      'Dollar figure "$-999" in the bullet 2 does not match any dollar figure in the record.',
    ])
  })

  test('money the parser cannot read flags the draft', () => {
    const draft = cleanDraft({
      tldrBullets: ['The parish pays $ for the work.', 'It costs USD.'],
    })
    expect(unmatchedDollarFigures(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'The bullet 1 has money the checker cannot read near "$ for the work.".',
      'The bullet 2 has money the checker cannot read near "USD.".',
    ])
  })

  test('a rounding must be nonzero, keep two significant digits, and keep the sign', () => {
    // Round 7 (G2): parentheses are negative in a table row, so the loss is
    // a row here.
    const record = 'The grant is $499,999.\nNet loss ($6,299,776)'
    const figures = (text: string) =>
      unmatchedDollarFigures(
        cleanDraft({
          headline: text,
          tldrBullets: ['No figure here.'],
          moneyImpact: { amountUsd: null, summary: 'No figure here.' },
          videoBrief: {
            hook: 'No figure here.',
            beats: [{ text: 'No figure here.', citationIndex: 0 }],
            angle: null,
          },
        }),
        record,
      )
    expect(figures('A $0 million grant')).toHaveLength(1)
    expect(figures('A $0.5 million grant')).toHaveLength(1)
    expect(figures('A $0.50 million grant')).toEqual([])
    expect(figures('A $500,000 grant')).toHaveLength(1)
    // The record writes the loss in accounting parentheses. Prose may keep the
    // negative sign or use an explicit loss word, never a neutral positive.
    expect(figures('A $6.3 million balance')).toHaveLength(1)
    expect(figures('A $6.3 million loss')).toEqual([])
    expect(figures('A -$6.3 million loss')).toEqual([])
  })

  test('$1.25mn is $1.25 million, not $1.25', () => {
    const draft = cleanDraft({ headline: 'Parish pays $1.25mn for paving' })
    expect(unmatchedDollarFigures(draft, TEST_DOCUMENT_TEXT)).toEqual([])
    expect(
      unmatchedDollarFigures(draft, 'The fee is $1.25 per page.'),
    ).toContain(
      'Dollar figure "$1.25mn" in the headline does not match any dollar figure in the record.',
    )
  })

  test('the table rule needs a clearly financial table', () => {
    const nextToDollars = [
      'Grant award $ 3,982,500',
      'Residents served 48,000',
      'Ordinance number 2,026',
    ].join('\n')
    expect(amountMatchesText(3_982_500, nextToDollars)).toBe(true)
    expect(amountMatchesText(48_000, nextToDollars)).toBe(false)
    expect(amountMatchesText(2_026, nextToDollars)).toBe(false)
    // A negative row in accounting parentheses is not a positive amount.
    const withLoss = [
      'Revenue $ 1,000,000',
      'Write-off (343,996)',
      'Total $ 656,004',
    ].join('\n')
    expect(amountMatchesText(656_004, withLoss)).toBe(true)
    expect(amountMatchesText(343_996, withLoss)).toBe(false)
  })
})

describe('round 2: every word of every statement (R1)', () => {
  const PAVING =
    'approved a contract with Gulf Paving LLC in the amount of $1,250,000'

  test('a supported claim cannot hide an unsupported tail', () => {
    const draft = cleanDraft({
      headline:
        'Parish pays $1.25 million to repave Main Street. Every homeowner gets a free driveway.',
    })
    const review = supportedReview(draft)
    const headline = review.results.find((r) => r.id === 'headline')!
    headline.claims = [
      {
        span: 'Parish pays $1.25 million to repave Main Street',
        status: 'supported',
        supportingPassage: PAVING,
        note: null,
      },
    ]
    headline.verdict = 'unsupported'
    headline.verdictNote = 'The record says nothing about free driveways.'
    expect(
      checkReview(review, draftStatements(draft), TEST_DOCUMENT_TEXT).problems,
    ).toEqual([
      'The reviewer\'s spans for headline leave out "Every homeowner gets a free driveway".',
      'Unsupported (headline): the statement as written. The record says nothing about free driveways.',
    ])
  })

  test('an empty claim with "." as evidence fails', () => {
    const review = supportedReview()
    review.results.find((r) => r.id === 'headline')!.claims = [
      { span: '', status: 'supported', supportingPassage: '.', note: null },
    ]
    expect(
      checkReview(review, draftStatements(cleanDraft()), TEST_DOCUMENT_TEXT)
        .problems,
    ).toEqual([
      'The reviewer\'s span "" for headline is not in the statement.',
      'The reviewer\'s spans for headline leave out "Parish pays $1.25 million to repave Main Street".',
      'The reviewer\'s passage for "" (headline) is too short to support anything.',
    ])
  })

  test('a punctuation-only passage fails even when it is in the record', () => {
    const review = supportedReview()
    review.results.find(
      (r) => r.id === 'bullet_1',
    )!.claims[0].supportingPassage = '$1,250,000'
    expect(
      checkReview(review, draftStatements(cleanDraft()), TEST_DOCUMENT_TEXT)
        .problems,
    ).toEqual([])
    review.results.find(
      (r) => r.id === 'bullet_1',
    )!.claims[0].supportingPassage = ', .'
    expect(
      checkReview(review, draftStatements(cleanDraft()), TEST_DOCUMENT_TEXT)
        .problems,
    ).toEqual([
      'The reviewer\'s passage for "The Parish Council hired Gulf Paving LLC for $1,250,000." (bullet_1) is too short to support anything.',
    ])
  })

  test('a duplicate answer or an answer for an ID that was not sent fails', () => {
    const statements = draftStatements(cleanDraft())
    const review = supportedReview()
    review.results.push({ ...review.results[0] })
    review.results.push({ ...review.results[1], id: 'bullet_3' })
    expect(
      checkReview(review, statements, TEST_DOCUMENT_TEXT).problems,
    ).toEqual([
      'The reviewer answered headline more than once.',
      'The reviewer answered bullet_3, which was not sent.',
    ])
  })

  test('money is split into the amount and the summary', () => {
    const byId = Object.fromEntries(
      draftStatements(cleanDraft()).map((s) => [s.id, s.text]),
    )
    expect(byId.money_amount).toBe('Amount: $1,250,000.')
    expect(byId.money_summary).toBe(
      'The parish will pay $1,250,000 for the repaving.',
    )
    expect(byId).not.toHaveProperty('money')
  })
})

describe('round 2: beats and locators (R2)', () => {
  test("a beat passage must sit inside the beat's own cited passage", () => {
    const review = supportedReview()
    review.results.find((r) => r.id === 'beat_1')!.claims[0].supportingPassage =
      'A public hearing on the second phase is set for January 15, 2027'
    expect(
      checkReview(review, draftStatements(cleanDraft()), TEST_DOCUMENT_TEXT)
        .problems,
    ).toEqual([
      'The reviewer\'s passage for "Gulf Paving LLC got the contract." (beat_1) is not inside the beat\'s cited passage.',
    ])
  })

  test('the clean fixture cites a passage for every beat', () => {
    const draft = cleanDraft()
    for (const statement of draftStatements(draft)) {
      if (statement.citedPassage === undefined) continue
      const result = supportedReview(draft).results.find(
        (r) => r.id === statement.id,
      )!
      for (const claim of result.claims) {
        expect(
          appearsVerbatim(claim.supportingPassage!, statement.citedPassage),
        ).toBe(true)
      }
    }
  })

  test('code finds the page or section from markers in the record', () => {
    const text = [
      'Cover letter text.',
      '[[Page 1]]',
      'The first page says hello.',
      '[[Page 2]]',
      'The council approved the paving contract.',
      '[[Section 3.2]]',
      'Section text about drainage.',
    ].join('\n')
    expect(locateQuote('Cover letter text', text)).toBe('Not stated')
    expect(locateQuote('The first page says hello', text)).toBe('Page 1')
    expect(locateQuote('approved the paving contract', text)).toBe('Page 2')
    expect(locateQuote('about drainage', text)).toBe('Section 3.2')
    expect(locateQuote('not in the record', text)).toBe('Not stated')
    expect(locateQuote('anything', TEST_DOCUMENT_TEXT)).toBe('Not stated')
  })

  test('a quote that copies a marker line is flagged', () => {
    const draft = cleanDraft()
    const text = `[[Page 4]]\n${TEST_DOCUMENT_TEXT}`
    draft.citations[0] = { quote: '[[Page 4]] RESOLUTION 2026-114' }
    expect(checkDraft(draft, text)).toEqual([
      'Citation 1 quote includes a page or section marker.',
    ])
  })
})

describe('round 2: heat and status scope (R6)', () => {
  const SMALL_RECORD =
    'The Parish Council approved a contract with Gulf Paving LLC in the amount of $50,000 to patch Main Street. The state also granted Acme an ITEP tax break worth $4,000,000 for a plant.'

  function smallDraft() {
    return cleanDraft({
      headline: 'Parish pays $50,000 to patch Main Street',
      tldrBullets: ['The Parish Council hired Gulf Paving LLC for $50,000.'],
      moneyImpact: { amountUsd: 50_000, summary: 'The parish pays $50,000.' },
      citizenHeatScore: 65,
      heatSignals: ['contract_over_100k'],
      citations: [
        {
          quote:
            'approved a contract with Gulf Paving LLC in the amount of $50,000',
        },
      ],
      videoBrief: {
        hook: 'A $50,000 patch job on Main Street.',
        beats: [{ text: 'Gulf Paving LLC got the job.', citationIndex: 0 }],
        angle: null,
      },
      whoIsAffected: null,
      nextDeadline: { date: null, action: null },
    })
  }

  test('contract_over_100k needs a stated amount of $100,000 or more', () => {
    const draft = smallDraft()
    const review = supportedReview(draft)
    for (const result of review.results) {
      for (const claim of result.claims) {
        claim.supportingPassage =
          'approved a contract with Gulf Paving LLC in the amount of $50,000'
      }
    }
    const decision = decideReviewState({
      draft,
      draftProblems: [],
      statements: draftStatements(draft),
      review: { kind: 'finished', result: review },
      documentText: SMALL_RECORD,
    })
    expect(decision.reviewState).toBe('verified')
    expect(decision.heat.signals).toEqual([])
    expect(decision.reviewNotes).toContain(
      'Dropped heat signal contract_over_100k: the receipt states no amount of $100,000 or more.',
    )
  })

  test('a listed tax_break_over_1m also needs the amount in this receipt', () => {
    // The record has a $4,000,000 tax break, but for another item.
    const draft = {
      ...smallDraft(),
      heatSignals: ['tax_break_over_1m' as const],
    }
    const review = supportedReview(draft)
    for (const result of review.results) {
      for (const claim of result.claims) {
        claim.supportingPassage =
          'approved a contract with Gulf Paving LLC in the amount of $50,000'
      }
    }
    const decision = decideReviewState({
      draft,
      draftProblems: [],
      statements: draftStatements(draft),
      review: { kind: 'finished', result: review },
      documentText: SMALL_RECORD,
    })
    expect(decision.heat.strongest).toBe('routine')
    expect(decision.reviewNotes).toContain(
      'Dropped heat signal tax_break_over_1m: the receipt states no amount of $1,000,000 or more.',
    )
  })

  test('approved means a yes, and a denial has its own status', () => {
    expect(RECEIPT_STATUS_DEFINITIONS.approved).toMatch(/adopted or authorized/)
    expect(RECEIPT_STATUS_DEFINITIONS.denied).toMatch(/turned down/)
  })

  test('both prompts scope status and signals to this receipt', () => {
    for (const prompt of [EXTRACTION_SYSTEM_PROMPT, REVIEW_SYSTEM_PROMPT]) {
      expect(prompt).toContain('not about the record as a whole')
    }
    expect(REVIEW_SYSTEM_PROMPT).toContain(
      'about that same decision or finding',
    )
    expect(EXTRACTION_SYSTEM_PROMPT).toContain(
      'Never write "votes", "voted", "approves", "passed", "introduces", or "introduced" for a scheduled item',
    )
  })
})

// Review round 3. Each case is one the third review used to pass the gate,
// or a near neighbor of one.
describe('round 3: spans cover every word (T1)', () => {
  const PAVING =
    'approved a contract with Gulf Paving LLC in the amount of $1,250,000'
  const TWO_PART =
    'Parish pays $1.25 million to repave Main Street. Every homeowner gets a free driveway.'

  function reviewWithHeadline(
    headline: string,
    claims: Array<{ span: string; passage?: string }>,
  ) {
    const draft = cleanDraft({ headline })
    const review = supportedReview(draft)
    const result = review.results.find((r) => r.id === 'headline')!
    result.claims = claims.map(({ span, passage }) => ({
      span,
      status: 'supported' as const,
      supportingPassage: passage ?? PAVING,
      note: null,
    }))
    result.verdict = 'supported'
    result.verdictNote = null
    return checkReview(review, draftStatements(draft), TEST_DOCUMENT_TEXT)
      .problems
  }

  test("Sol's case: a supported verdict over a skipped sentence is flagged", () => {
    expect(
      reviewWithHeadline(TWO_PART, [
        { span: 'Parish pays $1.25 million to repave Main Street' },
      ]),
    ).toEqual([
      'The reviewer\'s spans for headline leave out "Every homeowner gets a free driveway".',
    ])
  })

  test('and it does not verify', () => {
    const draft = cleanDraft({ headline: TWO_PART })
    const review = supportedReview(draft)
    review.results.find((r) => r.id === 'headline')!.claims = [
      {
        span: 'Parish pays $1.25 million to repave Main Street',
        status: 'supported',
        supportingPassage: PAVING,
        note: null,
      },
    ]
    expect(
      decideReviewState({
        draft,
        draftProblems: [],
        statements: draftStatements(draft),
        review: { kind: 'finished', result: review },
        documentText: TEST_DOCUMENT_TEXT,
      }).reviewState,
    ).toBe('flagged')
  })

  test('a span that is not in the statement is flagged', () => {
    expect(
      reviewWithHeadline('Parish pays $1.25 million to repave Main Street', [
        { span: 'Parish pays $1.25 million to repave Main Street' },
        { span: 'The council approved a paving contract' },
      ]),
    ).toEqual([
      'The reviewer\'s span "The council approved a paving contract" for headline is not in the statement.',
    ])
  })

  test('a span cut inside a word does not count', () => {
    expect(
      reviewWithHeadline('Parish pays $1.25 million to repave Main Street', [
        { span: 'Parish pays $1.25 million to re' },
        { span: 'pave Main Street' },
      ]),
    ).toEqual([
      'The reviewer\'s span "Parish pays $1.25 million to re" for headline is not in the statement.',
      'The reviewer\'s span "pave Main Street" for headline is not in the statement.',
      'The reviewer\'s spans for headline leave out "Parish pays $1.25 million to repave Main Street".',
    ])
  })

  test('overlapping spans are allowed, and each is checked on its own', () => {
    expect(
      reviewWithHeadline('Parish pays $1.25 million to repave Main Street', [
        { span: 'Parish pays $1.25 million' },
        { span: '$1.25 million to repave Main Street' },
      ]),
    ).toEqual([])
    // One overlapping span with a bad passage still fails.
    expect(
      reviewWithHeadline('Parish pays $1.25 million to repave Main Street', [
        { span: 'Parish pays $1.25 million' },
        {
          span: '$1.25 million to repave Main Street',
          passage: 'in the amount of $9,400,000',
        },
      ]),
    ).toEqual([
      'The reviewer\'s passage for "$1.25 million to repave Main Street" (headline) is not in the document.',
    ])
  })

  test('a statement fully covered by supported spans passes, in any order', () => {
    expect(
      reviewWithHeadline(
        TWO_PART.replace(' Every homeowner gets a free driveway.', ''),
        [
          {
            span: 'to repave Main Street',
            passage: 'to repave Main Street between First and Fifth Avenue',
          },
          { span: 'Parish pays $1.25 million' },
        ],
      ),
    ).toEqual([])
  })

  test('only whitespace and plain punctuation may be left out', () => {
    expect(
      spanCoverage('Gulf Paving, LLC: "hired".', [
        'Gulf Paving',
        'LLC',
        'hired',
      ]),
    ).toEqual({ missing: [], uncovered: [] })
    // Joining words, signs, and symbols must be inside a span.
    expect(
      spanCoverage('Paving and drainage', ['Paving', 'drainage']).uncovered,
    ).toEqual(['and'])
    // Round 7 (G4): "$5,000" is not on a boundary inside "-$5,000".
    expect(spanCoverage('A loss of -$5,000', ['A loss of', '$5,000'])).toEqual({
      missing: ['$5,000'],
      uncovered: ['-$5,000'],
    })
    // Round 7 (G4): a span cannot end inside "5%".
    expect(spanCoverage('Rates rise 5%', ['Rates rise 5'])).toEqual({
      missing: ['Rates rise 5'],
      uncovered: ['Rates rise 5%'],
    })
    expect(spanCoverage('Fees ($5,000)', ['Fees', '$5,000']).uncovered).toEqual(
      ['(', ')'],
    )
    expect(
      spanCoverage('Amount: $1,250,000.', ['$1,250,000']).uncovered,
    ).toEqual(['Amount'])
  })

  test('a repeated span covers each place it appears only once', () => {
    expect(
      spanCoverage('$5 now and $5 later', ['$5', '$5', 'now and', 'later']),
    ).toEqual({ missing: [], uncovered: [] })
    expect(
      spanCoverage('$5 now and $5 later', ['$5', 'now and', 'later']).uncovered,
    ).toEqual(['$5'])
  })

  test('the review schema asks for spans, not claims or missed signals', () => {
    const schema = JSON.stringify(REVIEW_JSON_SCHEMA)
    expect(schema).toContain('"span"')
    expect(schema).not.toContain('"claim"')
    expect(schema).not.toContain('missedSignals')
    expect(REVIEW_SYSTEM_PROMPT).toContain('any word outside every span fails')
  })
})

describe('round 3: locators (T2)', () => {
  test('only a marker alone on its own line counts', () => {
    const text = [
      '[[Page 4]]',
      'The council approved [[Page 99]] the paving contract.',
      'See [[Section 9]] below. Drainage is next.',
      '  [[Page 5]]  ',
      'Page five text.',
    ].join('\n')
    expect(locateQuote('the paving contract', text)).toBe('Page 4')
    expect(locateQuote('Drainage is next', text)).toBe('Page 4')
    expect(locateQuote('Page five text', text)).toBe('Page 5')
  })

  test('markers are read before folding, so a marker cannot join two lines', () => {
    const text = '[[Page 1]]\nOne.\n[[Page\n2]]\nTwo.'
    expect(locateQuote('Two', text)).toBe('Page 1')
  })

  test.each([
    '[[Page 99]]',
    '\n[[Page 99]]\n',
    '[[[Page 99]]]',
    '[[Section 1.2]] and [[Page 3]]',
    '  [[Page 7]]  ',
    '[[ Page 99 ]]',
  ])('neutralized source text %j can never become a locator', (raw) => {
    const neutral = neutralizeMarkers(raw)
    expect(containsMarker(neutral)).toBe(false)
    expect(containsMarker(foldForMatch(neutral))).toBe(false)
    const text = `${markerLine('Page', '2')}\nBefore.\n${neutral}\nThe quoted line.`
    expect(locateQuote('The quoted line', text)).toBe('Page 2')
  })

  test('neutralizing changes only the brackets', () => {
    expect(neutralizeMarkers('Item [3] of [[Page 4]] costs $5.')).toBe(
      'Item [3] of [ [Page 4] ] costs $5.',
    )
  })

  test('stored citations are rebuilt from the record', () => {
    expect(
      deriveCitations([{ quote: 'Page five text' }], {
        extractedText: '[[Page 5]]\nPage five text.',
        url: 'https://example.gov/doc.pdf',
      }),
    ).toEqual([
      {
        quote: 'Page five text',
        pageOrSection: 'Page 5',
        url: 'https://example.gov/doc.pdf',
      },
    ])
  })
})

describe('round 3: money parsing (T3)', () => {
  test.each([
    ['$1.25-million', 125_000_000],
    ['$1.25-billion', 125_000_000_000],
    ['$3-million', 300_000_000],
    ['$3 mil', 300_000_000],
    ['-$1.25-million', -125_000_000],
    // Round 7 (G2): in prose the sign of a parenthesized amount is unknown,
    // so the figure is unknown at its written size.
    ['($1.25 million)', 125_000_000],
    ['-$1.25 million', -125_000_000],
    ['5 million dollars', 500_000_000],
  ])('reads %s', (text, cents) => {
    expect([...dollarFiguresInCents(text)]).toEqual([cents])
  })

  // The record states $12, $1, and $1,250, so a figure cut short at the bad
  // comma would match. It must be unreadable instead.
  const RECORD = `${TEST_DOCUMENT_TEXT}\nFees: $12, $1, and $1,250.`
  test.each([
    '$12,50',
    '$1,25',
    '$1,2500',
    '$12.5.0',
    '$5mil2',
    '1,25 dollars',
  ])('%s is unreadable money', (figure) => {
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: [`The parish pays ${figure}.`] }),
        RECORD,
      ),
    ).toEqual([expect.stringContaining('has money the checker cannot read')])
  })

  test('punctuation after a figure is fine', () => {
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['It costs $12, then $1,250. That is all.'],
        }),
        RECORD,
      ),
    ).toEqual([])
  })

  test('a count above the total row is not dollars', () => {
    const text = 'Residents served 48,000\nTotal grant funding $3,982,500'
    expect(amountMatchesText(48_000, text)).toBe(false)
    expect(amountMatchesText(3_982_500, text)).toBe(true)
  })

  test('the LLA cash table adds up, so its unprefixed rows count', () => {
    for (const amount of [2_859_000, 343_996, 4_039_203, 7_242_199]) {
      expect(amountMatchesText(amount, LLA_TEXT)).toBe(true)
    }
  })

  test('a block that does not add up counts only its $ figures', () => {
    const text = [
      'Revenue $ 1,000,000',
      'Other income 200,000',
      'Total $ 1,300,000',
    ].join('\n')
    expect(amountMatchesText(1_000_000, text)).toBe(true)
    expect(amountMatchesText(1_300_000, text)).toBe(true)
    expect(amountMatchesText(200_000, text)).toBe(false)
  })

  test('a count between dollar rows counts only if the column adds up', () => {
    const adds = [
      'Grant award $ 3,982,500',
      'Residents served 48,000',
      'Total $ 4,030,500',
    ].join('\n')
    expect(amountMatchesText(48_000, adds)).toBe(true)
    const doesNot = adds.replace('4,030,500', '3,982,500')
    expect(amountMatchesText(48_000, doesNot)).toBe(false)
  })

  test('a total without a $ in its column does not qualify', () => {
    const text = [
      'Revenue $ 1,000,000',
      'Other 200,000',
      'Total 1,200,000',
    ].join('\n')
    expect(amountMatchesText(200_000, text)).toBe(false)
  })

  test('a loss in accounting parentheses: the prompt form passes end to end', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nNet loss on the project ($5,000)`
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('write "-$5,000"')
    const draft = cleanDraft({
      tldrBullets: ['The project ended at -$5,000.'],
      moneyImpact: {
        amountUsd: -5_000,
        summary: 'The project ended at -$5,000.',
      },
    })
    expect(checkDraft(draft, record)).toEqual([])
    expect(
      draftStatements(draft).find((s) => s.id === 'money_amount')?.text,
    ).toBe('Amount: -$5,000.')
  })

  test('a negative amount written without its sign or a loss word is flagged', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nNet loss on the project ($5,000)`
    expect(
      checkDraft(
        cleanDraft({
          tldrBullets: ['The project ended at $5,000.'],
          moneyImpact: { amountUsd: 5_000, summary: 'A balance of $5,000.' },
        }),
        record,
      ),
    ).toEqual([
      'moneyImpact.amountUsd 5000 does not match any dollar figure in the document.',
      'Dollar figure "$5,000" in the bullet 1 does not match any dollar figure in the record.',
      'Dollar figure "$5,000" in the money summary does not match any dollar figure in the record.',
    ])
  })
})

describe('round 3: heat signals (T4)', () => {
  function taxBreakDraft(headline: string) {
    return cleanDraft({
      headline,
      heatSignals: ['tax_break_over_1m'],
      citizenHeatScore: 85,
      moneyImpact: { amountUsd: null, summary: 'A tax break.' },
      tldrBullets: ['A tax break.'],
      videoBrief: {
        hook: 'A tax break.',
        beats: [{ text: 'A tax break.', citationIndex: 0 }],
        angle: null,
      },
    })
  }

  function decide(draft: ReturnType<typeof cleanDraft>, record: string) {
    const review = supportedReview(draft)
    for (const result of review.results) {
      for (const claim of result.claims) {
        claim.supportingPassage = 'granted Acme a tax break worth'
      }
    }
    return decideReviewState({
      draft,
      draftProblems: [],
      statements: draftStatements(draft),
      review: { kind: 'finished', result: review },
      documentText: record,
    })
  }

  test('a rounded $1.00 million does not keep tax_break_over_1m for $999,999', () => {
    const record = 'The board granted Acme a tax break worth $999,999.'
    const decision = decide(
      taxBreakDraft('Acme gets a $1.00 million tax break'),
      record,
    )
    expect(decision.heat.signals).toEqual([])
    expect(decision.reviewNotes).toContain(
      'Dropped heat signal tax_break_over_1m: the receipt states no amount of $1,000,000 or more.',
    )
  })

  test('the exact record figure decides, both ways', () => {
    // Round 7 (G3): the smallest of the draft figure and every record
    // figure it could stand for, so $1.0 million counts as $1,000,000.
    expect(
      largestStatedUsd(
        taxBreakDraft('Acme gets a $1.0 million tax break'),
        'The board granted Acme a tax break worth $1,049,999.',
      ),
    ).toBe(1_000_000)
    expect(
      largestStatedUsd(
        taxBreakDraft('Acme gets a $100K contract'),
        'A contract worth $99,500 was signed.',
      ),
    ).toBe(99_500)
    // A rounding that matches two record figures counts as the smaller.
    expect(
      largestStatedUsd(
        taxBreakDraft('Acme gets a $1.00 million tax break'),
        'Two breaks: $999,999 and $1,004,000.',
      ),
    ).toBe(999_999)
  })

  test('a reviewer cannot add a signal the draft did not list', () => {
    const review = supportedReview() as ReturnType<typeof supportedReview> & {
      missedSignals?: unknown
    }
    review.missedSignals = [
      {
        signal: 'utility_rate_hike',
        supportingPassage:
          'approved a contract with Gulf Paving LLC in the amount of $1,250,000',
      },
    ]
    const decision = decideReviewState({
      draft: cleanDraft(),
      draftProblems: [],
      statements: draftStatements(cleanDraft()),
      review: { kind: 'finished', result: review },
      documentText: TEST_DOCUMENT_TEXT,
    })
    expect(decision.heat.signals).toEqual([
      'contract_over_100k',
      'infrastructure_project',
    ])
    expect(decision.heat.score).toBe(65)
  })

  test('a signal statement must be covered like any other', () => {
    const review = supportedReview()
    review.results.find(
      (r) => r.id === 'signal_infrastructure_project',
    )!.claims[0].span = 'infrastructure_project'
    expect(
      checkReview(review, draftStatements(cleanDraft()), TEST_DOCUMENT_TEXT)
        .signals,
    ).toEqual(['contract_over_100k'])
  })

  test('rejecting every signal stores none, and routine only when listed and confirmed', () => {
    const review = supportedReview()
    for (const result of review.results) {
      if (result.id.startsWith('signal_')) result.verdict = 'unsupported'
    }
    const decision = decideReviewState({
      draft: cleanDraft(),
      draftProblems: [],
      statements: draftStatements(cleanDraft()),
      review: { kind: 'finished', result: review },
      documentText: TEST_DOCUMENT_TEXT,
    })
    expect(decision.heat).toMatchObject({ score: 49, signals: [] })

    const routine = cleanDraft({
      heatSignals: ['routine'],
      citizenHeatScore: 20,
    })
    const confirmed = decideReviewState({
      draft: routine,
      draftProblems: [],
      statements: draftStatements(routine),
      review: { kind: 'finished', result: supportedReview(routine) },
      documentText: TEST_DOCUMENT_TEXT,
    })
    expect(confirmed.heat).toMatchObject({ score: 20, signals: ['routine'] })
  })
})

// Round 4. Each block starts with the reviewer's own case, then tests the
// rule from other sides.

describe('round 4: a citation sits inside one page or section (U1)', () => {
  const PAGED = [
    'Cover note.',
    '[[Page 4]]',
    'The fund paid the first half in March',
    '[[Page\t5]]',
    'and the second half in May.',
    'The fund paid the first half in March',
  ].join('\n')

  test("Sol's case: a quote across a tab-written marker is flagged", () => {
    const draft = cleanDraft()
    draft.citations[0] = {
      quote: 'paid the first half in March [[Page\t5]] and the second half',
    }
    expect(checkDraft(draft, `${TEST_DOCUMENT_TEXT}\n${PAGED}`)).toContain(
      'Citation 1 quote includes a page or section marker.',
    )
  })

  test('the tab-written marker is a real page break', () => {
    expect(locateQuote('the second half in May', PAGED)).toBe('Page 5')
    expect(locateQuote('Cover note', PAGED)).toBe('Not stated')
  })

  test('a quote that only matches across a marker is flagged', () => {
    const draft = cleanDraft()
    draft.citations[0] = { quote: 'first half in March and the second half' }
    expect(checkDraft(draft, `${TEST_DOCUMENT_TEXT}\n${PAGED}`)).toEqual([
      'Citation 1 quote runs across a page or section break.',
    ])
  })

  test('a quote inside one segment passes and gets that locator', () => {
    const draft = cleanDraft()
    const record = `${TEST_DOCUMENT_TEXT}\n${PAGED}`
    draft.citations[0] = { quote: 'and the second half in May' }
    expect(checkDraft(draft, record)).toEqual([])
    expect(locateQuote('and the second half in May', record)).toBe('Page 5')
  })

  test('a quote in two segments takes the first one', () => {
    // "The fund paid the first half in March" is on Page 4 and again on
    // Page 5. The citation points at the first place it appears.
    expect(locateQuote('The fund paid the first half in March', PAGED)).toBe(
      'Page 4',
    )
  })

  test.each([
    'see [[Page 99]] here',
    'see [[page 99]] here',
    'see [[Page\t99]] here',
    'see [[Section  2.1]] here',
  ])('marker-shaped text %j inside a quote is flagged', (inline) => {
    const record = `${TEST_DOCUMENT_TEXT}\nPlease ${inline} for details.`
    const draft = cleanDraft()
    draft.citations[0] = { quote: `Please ${inline} for details` }
    expect(checkDraft(draft, record)).toEqual([
      'Citation 1 quote includes a page or section marker.',
    ])
  })

  test.each([
    ['tab', '[[Page\t5]]'],
    ['two spaces', '[[Page  5]]'],
    ['lower case', '[[page 5]]'],
    ['carriage returns', '[[Page 5]]'],
  ])('a marker written with %s splits the record', (_label, marker) => {
    const separator = _label === 'carriage returns' ? '\r' : '\n'
    const record = ['Before the break', marker, 'after the break'].join(
      separator,
    )
    expect(locateQuote('after the break', record)).toBe('Page 5')
    const draft = cleanDraft()
    draft.citations[0] = { quote: 'Before the break after the break' }
    expect(checkDraft(draft, `${TEST_DOCUMENT_TEXT}\n${record}`)).toEqual([
      'Citation 1 quote runs across a page or section break.',
    ])
  })

  test('a reviewer passage across a marker does not count', () => {
    const record = `${TEST_DOCUMENT_TEXT}\n${PAGED}`
    const review = supportedReview()
    review.results[0].claims[0].supportingPassage =
      'first half in March and the second half in May'
    expect(
      checkReview(review, draftStatements(cleanDraft()), record).problems,
    ).toEqual([
      `The reviewer's passage for "${cleanDraft().headline}" (headline) is not in the document.`,
    ])
  })
})

// What the tokenizer reads from one money string: every figure in cents, or
// "unreadable" when it finds money it cannot read and no figure.
function readMoney(text: string): number[] | 'unreadable' {
  const unreadable = unreadableMoney(text)
  const figures = dollarFigures(text)
  if (unreadable.length > 0) {
    expect(figures).toEqual([])
    return 'unreadable'
  }
  return figures.map((figure) => figure.cents)
}

function seededRandom(start: number) {
  let seed = start
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
    return seed / 2 ** 31
  }
}

// One money string from the grammar and its value in cents.
function generateMoney(random: () => number): { text: string; cents: number } {
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)]
  const SCALES: Array<[string, number, 'joined' | 'any']> = [
    ['', 1, 'any'],
    ['k', 1e3, 'joined'],
    ['K', 1e3, 'joined'],
    ['m', 1e6, 'joined'],
    ['M', 1e6, 'joined'],
    ['b', 1e9, 'joined'],
    ['mm', 1e6, 'any'],
    ['mn', 1e6, 'any'],
    ['bn', 1e9, 'any'],
    ['mil', 1e6, 'any'],
    ['mln', 1e6, 'any'],
    ['bln', 1e9, 'any'],
    ['tn', 1e12, 'any'],
    ['thousand', 1e3, 'any'],
    ['million', 1e6, 'any'],
    ['Million', 1e6, 'any'],
    ['billion', 1e9, 'any'],
    ['trillion', 1e12, 'any'],
  ]
  const whole = Math.floor(random() * 2_000_000)
  const grouped = random() < 0.5
  const digits = grouped ? whole.toLocaleString('en-US') : String(whole)
  const decimals = random() < 0.3 ? `.${Math.floor(random() * 100)}` : ''
  const [word, scale, join] = pick(SCALES)
  const separator =
    word === '' ? '' : join === 'joined' ? '' : pick(['', ' ', '-'])
  const number = `${digits}${decimals}${separator}${word}`
  const negative = random() < 0.2
  const form = pick(['$', 'US$', 'USD ', 'suffix'] as const)
  let text = form === 'suffix' ? `${number} dollars` : `${form}${number}`
  // Round 7 (G2): parentheses in prose no longer give a sign, so the
  // other negative form is the Unicode minus.
  if (negative) text = random() < 0.5 ? `-${text}` : `\u2212${text}`
  // Exact cents, so a large value is not off by a float rounding.
  const decimalDigits = decimals.slice(1)
  const step = Math.round(Math.log10(scale)) + 2 - decimalDigits.length
  const units = BigInt(`${whole}${decimalDigits}`) * 10n ** BigInt(step)
  const cents = Number(units) * (negative ? -1 : 1)
  return { text, cents: cents === 0 ? 0 : cents }
}

const TEST_DOCUMENT_TEXT_CENTS = new Set(
  dollarFigures(TEST_DOCUMENT_TEXT).map((figure) => figure.cents),
)

describe('round 4: money is read whole or not at all (U2)', () => {
  const M = 100_000_000 // $1 million in cents
  test.each<[string, number[] | 'unreadable']>([
    // Plain forms
    ['$5', [500]],
    ['$0.49', [49]],
    ['$1,250,000', [(125 * M) / 100]],
    ['$1,250,000.50', [125_000_050]],
    ['$ 2,859,000', [285_900_000]],
    ['US$5', [500]],
    ['USD 999', [99_900]],
    ['USD999', [99_900]],
    ['5 dollars', [500]],
    ['1,250,000 dollars', [125_000_000]],
    ['5-dollar', [500]],
    // Signs
    ['-$0.49', [-49]],
    ['$-5', [-500]],
    // Round 7 (G2): parentheses in prose leave the sign unknown.
    ['($5,000)', [500_000]],
    ['-$1.25 million', [-1.25 * M]],
    ['($1.25 million)', [1.25 * M]],
    ['Two Thousand ($2,000)', [200_000]],
    ['($2,000) Dollars', [200_000]],
    // Scale words
    ['$1.25 million', [1.25 * M]],
    ['$1.25million', [1.25 * M]],
    ['$1.25-million', [1.25 * M]],
    ['$1 trillion', [1_000_000 * M]],
    ['$2.5 bn', [2_500 * M]],
    ['$3 mil', [3 * M]],
    ['$5 mn', [5 * M]],
    ['$1.25mn', [1.25 * M]],
    ['$5m', [5 * M]],
    ['$5mm', [5 * M]],
    ['$450K', [45_000_000]],
    ['$5k', [500_000]],
    ['5 million dollars', [5 * M]],
    // Boundaries that end a figure
    ['$5.', [500]],
    ['$5,', [500]],
    ['$5;', [500]],
    ['$5)', [500]],
    ['$5/hour', [500]],
    ['"$5"', [500]],
    ['$5 million—more than planned', [5 * M]],
    ['$5 million or more', [5 * M]],
    // Ranges: both ends, at the stated scale
    ['$5–10 million', [5 * M, 10 * M]],
    // Round 7 (G1): two marks and one scale word are unreadable.
    ['$5-$10 million', 'unreadable'],
    ['$5 - $10 million', 'unreadable'],
    ['$5 to $10 million', 'unreadable'],
    ['$5 million-$10 million', [5 * M, 10 * M]],
    ['$5 million to $10 million', [5 * M, 10 * M]],
    ['between $5 million and $10 million', [5 * M, 10 * M]],
    ['$5,000 to $10,000', [500_000, 1_000_000]],
    // Round 6: a pair in the other order is still a pair.
    ['$10-$5', [1_000, 500]],
    ['$5 million to 10 parishes', [5 * M]],
    // Malformed numbers
    ['$12,50', 'unreadable'],
    ['$1,25', 'unreadable'],
    ['$1,2500', 'unreadable'],
    ['$12.5.0', 'unreadable'],
    ['1,25 dollars', 'unreadable'],
    // Trailing junk
    ['$5mil2', 'unreadable'],
    ['$1.25-million2', 'unreadable'],
    ['$5 millions', 'unreadable'],
    ['$5 milliona', 'unreadable'],
    ['$5 mill', 'unreadable'],
    ['$5 m', 'unreadable'],
    ['$5 k.', 'unreadable'],
    ['$5x', 'unreadable'],
    ['$5%', 'unreadable'],
    ['$5-', 'unreadable'],
    ['$5$', 'unreadable'],
    ['$5_', 'unreadable'],
    ['$5 billion-dollar', 'unreadable'],
    ['5 dollarss', 'unreadable'],
    ['$', 'unreadable'],
    ['USD', 'unreadable'],
  ])('%j reads as %j', (text, expected) => {
    expect(readMoney(text)).toEqual(expected)
  })

  // Round 6: these no longer have to be unreadable. Each one may be read,
  // but no figure in it is exact.
  test.each([
    '$500 to $1 million',
    '$5 to 10 parishes',
    'between $5 and 10 parishes',
    '$5 million-10',
    '($5-10 million)',
    '-$5-10 million',
    '$10-$5',
  ])('%j has no exact figure', (text) => {
    if (readMoney(text) === 'unreadable') return
    for (const figure of dollarFigures(text)) {
      expect([text, figure.qualifier !== null || figure.pair !== null]).toEqual(
        [text, true],
      )
    }
  })

  test("Sol's cases do not read a prefix", () => {
    expect(readMoney('$5–10 million')).not.toEqual([500])
    expect(readMoney('$1.25-million2')).toBe('unreadable')
    const record = `${TEST_DOCUMENT_TEXT}\nThe project costs $5–10 million.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The project costs $5.'] }),
        record,
      ),
    ).toEqual([
      'Dollar figure "$5" in the bullet 1 does not match any dollar figure in the record.',
    ])
  })

  test('unreadable money in a record is simply not there to match', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nA fee of $1.25-million2 applies.`
    expect(amountMatchesText(1.25, record)).toBe(false)
    expect(amountMatchesText(1_250_000, record)).toBe(true)
  })

  test('unreadable money in a draft flags it', () => {
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['A fee of $1.25-million2 applies.'] }),
        TEST_DOCUMENT_TEXT,
      ),
    ).toEqual([expect.stringContaining('has money the checker cannot read')])
  })

  // Builds money strings from the grammar, then appends one character. The
  // tokenizer must read the full value or call it unreadable, and never
  // stop early and return a figure that ends before the added character.
  test('fuzz: one more character never yields a prefix value', () => {
    const random = seededRandom(20261206)
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]
    const BOUNDARY = [' ', '.', ',', ';', ':', '!', '?', ')', ']', '"', "'"]
    const OTHER = [
      ...'abcdefghijklmnopqrstuvwxyzKMB0123456789',
      ...'-$%_&*+#@=<>~^|[{}(',
    ]
    for (let round = 0; round < 3_000; round += 1) {
      const { text, cents } = generateMoney(random)
      expect([text, readMoney(text)]).toEqual([text, [cents]])

      const boundary = random() < 0.4
      const extra = boundary ? pick(BOUNDARY) : pick(OTHER)
      const longer = `${text}${extra}`
      const figures = dollarFigures(longer)
      const unreadable = unreadableMoney(longer)
      if (boundary) {
        expect([longer, figures.map((f) => f.cents), unreadable]).toEqual([
          longer,
          [cents],
          [],
        ])
        continue
      }
      // Never a figure that stops before the added character.
      for (const figure of figures) {
        expect([longer, figure.end]).toEqual([longer, longer.length])
      }
      if (figures.length === 0) {
        expect([longer, unreadable.length > 0]).toEqual([longer, true])
      }
    }
  })

  // Round 5. Puts a random qualifier or range connector next to a figure
  // from the grammar. The figure must never come out plain: every figure
  // read is qualified, or the text is unreadable.
  test('fuzz: a qualifier or range connector never leaves a figure plain', () => {
    const random = seededRandom(20261207)
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]
    const randomCase = (word: string) =>
      [...word]
        .map((character) =>
          random() < 0.5 ? character.toUpperCase() : character.toLowerCase(),
        )
        .join('')
    const BEFORE = [
      'about',
      'approximately',
      'approx.',
      'an estimated',
      'roughly',
      'some',
      'nearly',
      'almost',
      'up to',
      'as much as',
      'no more than',
      'not more than',
      'not to exceed',
      'shall not exceed',
      'less than',
      'under',
      'below',
      'at most',
      'a maximum of',
      'at least',
      'more than',
      'over',
      'above',
      'in excess of',
      'no less than',
      'not less than',
      'a minimum of',
      'greater than',
      'not about',
      '~',
      '<',
      '>=',
    ]
    const AFTER = [
      ' or so',
      ' or less',
      ' or more',
      ' and up',
      ' more or less',
      ' (estimated)',
      ' (est.)',
      ' (approximate)',
      ' (not to exceed)',
      ' (maximum)',
      ' (2025 estimate)',
      ', estimated',
      ', approximately',
      ', or more',
      ', at least',
      ' - estimated',
      ' estimated',
      ' maximum',
      ' minimum',
    ]
    const CONNECTORS = [' to ', ' through ', ' thru ', '-', ' - ', '--', ' -- ']
    for (let round = 0; round < 3_000; round += 1) {
      const { text } = generateMoney(random)
      const other = generateMoney(random).text
      const bare = String(Math.floor(random() * 1_000))
      const form = pick([
        'before',
        'after',
        'rangeLow',
        'rangeHigh',
        'between',
        'bareLow',
      ] as const)
      const connector = randomCase(pick(CONNECTORS))
      const sentence =
        form === 'before'
          ? `It is ${randomCase(pick(BEFORE))} ${text} in all.`
          : form === 'after'
            ? `It is ${text}${randomCase(pick(AFTER))} in all.`
            : form === 'rangeLow'
              ? `It is ${text}${connector}${other} in all.`
              : form === 'rangeHigh'
                ? `It is ${other}${connector}${text} in all.`
                : form === 'between'
                  ? `It is ${randomCase('between')} ${other} ${randomCase('and')} ${text} in all.`
                  : `It is ${bare}${connector}${text} in all.`
      const figures = dollarFigures(sentence)
      const plain = figures.filter(
        (figure) => figure.qualifier === null && figure.pair === null,
      )
      expect([sentence, plain.map((figure) => figure.text)]).toEqual([
        sentence,
        [],
      ])
      const record = `${TEST_DOCUMENT_TEXT}\n${sentence}`
      for (const figure of figures) {
        expect([
          sentence,
          amountMatchesText(figure.cents / 100, record) &&
            !TEST_DOCUMENT_TEXT_CENTS.has(figure.cents),
        ]).toEqual([sentence, false])
      }
    }
  })
})

describe('round 4: qualified figures stay qualified (U3)', () => {
  const LPSC = `${TEST_DOCUMENT_TEXT}\nRatepayers will receive a total of approximately $265 million in rate credits.`

  test("Sol's case: approximately $265 million is not an exact amountUsd", () => {
    expect(amountMatchesText(265_000_000, LPSC)).toBe(false)
    expect(
      checkDraft(
        cleanDraft({
          moneyImpact: {
            amountUsd: 265_000_000,
            summary: 'Ratepayers get about $265 million in credits.',
          },
        }),
        LPSC,
      ),
    ).toEqual([
      'moneyImpact.amountUsd 265000000 is not an exact figure in the document. The record qualifies it or gives it as one of two amounts, so amountUsd must be null.',
    ])
  })

  test.each([
    ['approximately', 'about'],
    ['about', 'approximately'],
    ['around', 'roughly'],
    ['roughly', 'about'],
    ['an estimated', 'about'],
    ['estimated at', 'an estimated'],
    ['approx.', 'about'],
    ['nearly', 'almost'],
    ['almost', 'nearly'],
    ['up to', 'as much as'],
    ['as much as', 'up to'],
    ['no more than', 'up to'],
    ['not to exceed', 'no more than'],
    ['less than', 'under'],
    ['under', 'less than'],
    // Round 6: the draft keeps the record's kind of qualifier.
    ['at least', 'no less than'],
    ['more than', 'over'],
    ['over', 'more than'],
    ['in excess of', 'more than'],
  ])(
    'a record figure after "%s" needs a qualifier like "%s"',
    (recordWord, draftWord) => {
      const record = `${TEST_DOCUMENT_TEXT}\nThe credits total ${recordWord} $265 million.`
      expect(amountMatchesText(265_000_000, record)).toBe(false)
      const check = (text: string) =>
        unmatchedDollarFigures(cleanDraft({ tldrBullets: [text] }), record)
      expect(check(`Credits total ${draftWord} $265 million.`)).toEqual([])
      expect(check('Credits total $265 million.')).toEqual([
        expect.stringContaining(
          'Dollar figure "$265 million" in the bullet 1 drops the record\'s',
        ),
      ])
    },
  )

  test('a record figure after "some" matches nothing', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe credits total some $265 million.`
    expect(amountMatchesText(265_000_000, record)).toBe(false)
    for (const word of ['about', 'some', '']) {
      expect(
        unmatchedDollarFigures(
          cleanDraft({ tldrBullets: [`Credits total ${word} $265 million.`] }),
          record,
        ),
      ).toHaveLength(1)
    }
  })

  test('a qualifier after the figure counts too', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nGrants of $5 million or more need a vote.`
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    const check = (text: string) =>
      unmatchedDollarFigures(cleanDraft({ tldrBullets: [text] }), record)
    expect(check('Grants of at least $5 million need a vote.')).toEqual([])
    expect(check('Grants of $5 million or more need a vote.')).toEqual([])
    expect(check('Grants of up to $5 million need a vote.')).toHaveLength(1)
  })

  test('the direction must match', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe fund holds nearly $265 million.`
    const check = (text: string) =>
      unmatchedDollarFigures(cleanDraft({ tldrBullets: [text] }), record)
    expect(check('The fund holds almost $265 million.')).toEqual([])
    expect(check('The fund holds about $265 million.')).toHaveLength(1)
    expect(check('The fund holds more than $265 million.')).toHaveLength(1)
  })

  test('an exact statement elsewhere in the record still counts', () => {
    const record = `${LPSC}\nThe order lists $265,000,000 in credits.`
    expect(amountMatchesText(265_000_000, record)).toBe(true)
  })

  test('an unrelated "about" does not qualify a figure', () => {
    // Round 6: "asked about the $5,000,000 contract" now reads "about the"
    // as a qualifier. That fails closed, so it is left out here.
    for (const sentence of [
      'They talked about it. $5,000,000 was paid.',
      'The council paid $5,000,000 about two weeks later.',
      'Over the year the parish paid $5,000,000.',
    ]) {
      expect([
        sentence,
        amountMatchesText(5_000_000, `${TEST_DOCUMENT_TEXT}\n${sentence}`),
      ]).toEqual([sentence, true])
    }
  })

  test('a range is a qualified pair, not two exact amounts', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe work costs $5–10 million.`
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    expect(amountMatchesText(10_000_000, record)).toBe(false)
    const check = (text: string) =>
      unmatchedDollarFigures(cleanDraft({ tldrBullets: [text] }), record)
    expect(check('The work costs $5 million to $10 million.')).toEqual([])
    // Round 6: a pair is used only as the same pair.
    expect(check('The work costs up to $10 million.')).toHaveLength(1)
    expect(check('The work costs $10 million.')).toHaveLength(1)
  })

  test('thresholds count a qualified figure only when it proves the minimum', () => {
    const largest = (recordLine: string, draftText: string) =>
      largestStatedUsd(
        cleanDraft({
          headline: draftText,
          tldrBullets: [draftText],
          moneyImpact: { amountUsd: null, summary: draftText },
          videoBrief: {
            hook: 'A tax break.',
            beats: [{ text: 'A tax break.', citationIndex: 0 }],
            angle: null,
          },
        }),
        recordLine,
      )
    expect(
      largest(
        'A break of more than $1 million.',
        'A break of more than $1 million.',
      ),
    ).toBe(1_000_000)
    expect(
      largest(
        'A break of nearly $1.2 million.',
        'A break of nearly $1.2 million.',
      ),
    ).toBe(0)
    // Round 5: an estimate proves no minimum at all.
    expect(
      largest(
        'A break of about $1.2 million.',
        'A break of about $1.2 million.',
      ),
    ).toBe(0)
    expect(
      largest('A break of about $1 million.', 'A break of about $1 million.'),
    ).toBe(0)
  })

  test('the prompt keeps the record qualifier', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain(
      "keeps the record's kind of qualifier",
    )
  })
})

describe('round 4: thresholds with more than one matching figure (U7)', () => {
  function taxBreak(headline: string, amountUsd: number | null = null) {
    return cleanDraft({
      headline,
      heatSignals: ['tax_break_over_1m'],
      citizenHeatScore: 85,
      moneyImpact: { amountUsd, summary: 'A tax break.' },
      tldrBullets: ['A tax break.'],
      videoBrief: {
        hook: 'A tax break.',
        beats: [{ text: 'A tax break.', citationIndex: 0 }],
        angle: null,
      },
    })
  }
  const ACME_LOW =
    'The board gave Acme a tax break of $999,999. It gave Beta a tax break of $1,000,000.'
  const ACME_HIGH =
    'The board gave Acme a tax break of $1,000,000. It gave Beta a tax break of $999,999.'

  test("Sol's case: an exact match on another item does not win", () => {
    const draft = taxBreak('Acme gets a $1.00 million tax break')
    expect(largestStatedUsd(draft, ACME_LOW)).toBe(999_999)
    expect(
      applySignalMinimums(['tax_break_over_1m'], draft, ACME_LOW).signals,
    ).toEqual([])
  })

  test('the mirror: the rounding still cannot tell which item it means', () => {
    const draft = taxBreak('Acme gets a $1.00 million tax break')
    expect(largestStatedUsd(draft, ACME_HIGH)).toBe(999_999)
  })

  test('a figure written exactly matches only its own amount', () => {
    for (const record of [ACME_LOW, ACME_HIGH]) {
      expect(
        largestStatedUsd(taxBreak('Acme gets a $1,000,000 tax break'), record),
      ).toBe(1_000_000)
    }
  })

  test('every compatible figure must meet the threshold', () => {
    const record = 'Breaks of $1,040,000 and $1,000,000 were granted.'
    expect(largestStatedUsd(taxBreak('A $1.0 million tax break'), record)).toBe(
      1_000_000,
    )
  })
})

describe('round 4: spans are exact copies (U5)', () => {
  test("Sol's case: a straight apostrophe does not cover a curly one", () => {
    expect(
      spanCoverage('The parish won’t pay.', ["The parish won't pay."]),
    ).toEqual({
      missing: ["The parish won't pay."],
      uncovered: ['The parish won’t pay'],
    })
  })

  test('curly quotes left out of every span are not allowed gaps', () => {
    expect(
      spanCoverage('The mayor said “no.”', ['The mayor said', 'no.']).uncovered,
    ).toEqual(['“', '”'])
  })

  test('an apostrophe inside a word must be covered', () => {
    expect(
      spanCoverage("The parish won't pay.", ['The parish won', 't pay.'])
        .uncovered,
    ).toEqual(["'"])
  })

  test('exact spans still pass, with plain gaps between them', () => {
    expect(
      spanCoverage('The parish won’t pay. The mayor said “no.”', [
        'The parish won’t pay',
        'The mayor said “no.”',
      ]),
    ).toEqual({ missing: [], uncovered: [] })
    expect(
      spanCoverage('He said "no," then left.', ['He said', 'no', 'then left']),
    ).toEqual({ missing: [], uncovered: [] })
  })

  test('spacing and dashes must match too', () => {
    expect(spanCoverage('A 3–2 vote.', ['A 3-2 vote.']).missing).toEqual([
      'A 3-2 vote.',
    ])
    expect(
      spanCoverage('The council voted.', ['The  council voted.']).missing,
    ).toEqual(['The  council voted.'])
  })

  test('passages are still matched against the record with folding', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe parish won’t pay the fee.`
    const review = supportedReview()
    review.results[0].claims[0].supportingPassage =
      "The parish won't pay the fee"
    expect(
      checkReview(review, draftStatements(cleanDraft()), record).problems,
    ).toEqual([])
  })
})

describe('production false-alarm fixes', () => {
  test('combined estimate and cap passes in either order and still catches bare amounts', () => {
    const record = `${TEST_DOCUMENT_TEXT}\n12. Motion to buy a fire apparatus for Fire District No. 2. Estimated cost not to exceed $400,000.00.`
    const check = (text: string) =>
      unmatchedDollarFigures(cleanDraft({ tldrBullets: [text] }), record)

    expect(
      check('Fire truck purchase not to exceed an estimated $400,000.00 on agenda.'),
    ).toEqual([])
    expect(
      check(
        'A proposal would buy a fire apparatus for Fire District No. 2 for not to exceed an estimated $400,000.00.',
      ),
    ).toEqual([])
    expect(check('Fire truck purchase up to $400,000.00 on agenda.')).toEqual([
      'Dollar figure "$400,000.00" in the bullet 1 drops the record\'s estimate and cap qualifiers. Put "not to exceed an estimated" or "estimated up to" right before "$400,000.00".',
    ])
    expect(check('Fire truck purchase of $400,000.00 on agenda.')).toEqual([
      'Dollar figure "$400,000.00" in the bullet 1 drops the record\'s estimate and cap qualifiers. Put "not to exceed an estimated" or "estimated up to" right before "$400,000.00".',
    ])
    expect(amountMatchesText(400_000, record)).toBe(false)
  })

  test('quoted not-to-exceed and budget/cost lead-ins keep their qualifier class', () => {
    const quoted = `${TEST_DOCUMENT_TEXT}\nExecute a contract in an amount “not to exceed” $4,432,150 for billing.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['A not to exceed $4,432,150 billing contract for 2027.'],
        }),
        quoted,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['A $4,432,150 billing contract for 2027.'],
        }),
        quoted,
      ),
    ).toEqual([
      'Dollar figure "$4,432,150" in the bullet 1 drops the record\'s cap qualifier. Put "up to" or "not to exceed" right before "$4,432,150".',
    ])

    const budget = `${TEST_DOCUMENT_TEXT}\nThe Commission voted for a total not to exceed budget of $105,000.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The Commission approved up to $105,000 for the consultant.'],
        }),
        budget,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The Commission approved a $105,000 budget.'],
        }),
        budget,
      ),
    ).toEqual([
      'Dollar figure "$105,000" in the bullet 1 drops the record\'s cap qualifier. Put "up to" or "not to exceed" right before "$105,000".',
    ])

    const estimated = `${TEST_DOCUMENT_TEXT}\nEstimated construction cost is $2,500,000.00. These mandated stipends are estimated to cost $168 million annually.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: [
            'Project has an estimated $2,500,000.00 funded by State Act 961.',
            'Mandated stipends cost an estimated $168 million a year.',
          ],
        }),
        estimated,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['Project costs $2,500,000.00 funded by State Act 961.'],
        }),
        estimated,
      ),
    ).toEqual([
      'Dollar figure "$2,500,000.00" in the bullet 1 drops the record\'s estimate qualifier. Put "about" or "estimated" right before "$2,500,000.00".',
    ])
  })

  test('markdown table negative cell passes as a shortfall in prose and stays signed in amountUsd', () => {
    const record = [
      TEST_DOCUMENT_TEXT,
      '| PROJECTED BALANCE | $486,666 | $4,014,161 | ($540,677,905) | ($783,849,999) | ($1,230,072,910) |',
    ].join('\n')

    expect(
      unmatchedDollarFigures(
        cleanDraft({
          headline:
            'Louisiana budget forecast shows $540,677,905 shortfall in FY 2027-2028',
          plainEnglishSummary:
            'A state budget forecast shows a $540,677,905 shortfall in FY 2027-2028. The shortfall grows to $783,849,999 in FY 2028-2029 and $1,230,072,910 in FY 2029-2030.',
          tldrBullets: ['The baseline lists a $4,014,161 balance in FY 2026-2027.'],
        }),
        record,
      ),
    ).toEqual([])

    // Positive prose without a loss word still fails.
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The forecast shows a $540,677,905 balance in FY 2027-2028.'],
        }),
        record,
      ),
    ).toHaveLength(1)

    // amountUsd never flips sign.
    expect(amountMatchesText(540_677_905, record)).toBe(false)
    expect(amountMatchesText(-540_677_905, record)).toBe(true)
  })

  test('average salary matches when the draft keeps average and fails when dropped', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe company expects 3,000 jobs paying an average annual salary of $92,600, 192% above the parish average wage.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: [
            'The company expects 3,000 jobs paying an average annual salary of $92,600.',
          ],
        }),
        record,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The jobs pay an annual salary of $92,600.'],
        }),
        record,
      ),
    ).toEqual([
      'Dollar figure "$92,600" in the bullet 1 must keep "average" near "$92,600" to match the record.',
    ])
    expect(amountMatchesText(92_600, record)).toBe(false)
  })

  test('date range with between after a dollar figure stays exact', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThis is a $49.3 million increase over four years.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          whoIsAffected:
            'Louisiana traditional public school districts saw a $49.3 million increase in property insurance costs between 2021-22 and 2024-25.',
        }),
        record,
      ),
    ).toEqual([])
  })

  test('reviewer formatting slips: stray empty span passes, bare year passage fails without context', () => {
    const draft = cleanDraft({
      videoBrief: {
        hook: 'A paving contract for $1.25 million.',
        beats: [
          {
            text: 'The second phase runs into 2027.',
            citationIndex: 1,
          },
        ],
        angle: null,
      },
    })
    const statements = draftStatements(draft)
    const review = supportedReview(draft)
    // Stray empty supported span alongside full coverage of headline.
    review.results.find((r) => r.id === 'headline')!.claims.push({
      span: '',
      status: 'supported',
      supportingPassage: null,
      note: null,
    })
    // A passage with enough quoted context for the year passes.
    review.results.find((r) => r.id === 'beat_1')!.claims = [
      {
        span: 'The second phase runs into 2027.',
        status: 'supported',
        supportingPassage:
          'public hearing on the second phase is set for January 15, 2027',
        note: null,
      },
    ]
    expect(checkReview(review, statements, TEST_DOCUMENT_TEXT).problems).toEqual(
      [],
    )
    // A bare single-word year passage fails the minimum passage length.
    review.results.find((r) => r.id === 'beat_1')!.claims = [
      {
        span: 'The second phase runs into',
        status: 'supported',
        supportingPassage: 'public hearing on the second phase',
        note: null,
      },
      {
        span: '2027.',
        status: 'supported',
        supportingPassage: '2027',
        note: null,
      },
    ]
    expect(checkReview(review, statements, TEST_DOCUMENT_TEXT).problems).toEqual(
      [
        'The reviewer\'s passage for "2027." (beat_1) is too short to support anything.',
      ],
    )
  })

  test('completed status is valid and buildReviewMessages fences optional document title', () => {
    const draft = cleanDraft({ status: 'completed' })
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([])
    expect(RECEIPT_STATUS_DEFINITIONS.completed).toContain('finished')

    const withTitle = buildReviewMessages(
      TEST_DOCUMENT_TEXT,
      draftStatements(draft),
      'fence123',
      'Agenda Item No. C07 for Council Meeting of 11/24/2026',
    )
    expect(withTitle[1].content).toContain(
      'BEGIN DOCUMENT DETAILS fence123\nDocument title: Agenda Item No. C07 for Council Meeting of 11/24/2026\nEND DOCUMENT DETAILS fence123',
    )
    const withoutTitle = buildReviewMessages(
      TEST_DOCUMENT_TEXT,
      draftStatements(draft),
      'fence123',
    )
    expect(withoutTitle[1].content).not.toContain('BEGIN DOCUMENT DETAILS')
  })
})

describe('review findings S2, S4, S9, S13', () => {
  test('S2: positive spelling passes only when the amount directly names the loss', () => {
    const record = [
      TEST_DOCUMENT_TEXT,
      '| Net balance | ($500,000) |',
    ].join('\n')
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The fund posted a $500,000 surplus after the loss.'],
        }),
        record,
      ),
    ).toHaveLength(1)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The fund posted a $500,000 deficit.'],
        }),
        record,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The fund posted a shortfall of $500,000.'],
        }),
        record,
      ),
    ).toEqual([])
  })

  test('S4: pipe table estimate column does not infer unprefixed cells as exact amounts', () => {
    const record = [
      TEST_DOCUMENT_TEXT,
      '| Project | Description | Estimate |',
      '| --- | --- | --- |',
      '| Paving | Road resurfacing along Main Street | $200,000 |',
      '| Drainage | Culvert work along Oak Avenue | 300,000 |',
      '| Total | Combined project cost | $500,000 |',
    ].join('\n')
    expect(amountMatchesText(300_000, record)).toBe(false)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The city spent $300,000.'],
        }),
        record,
      ),
    ).toHaveLength(1)
  })

  test('S9: bare year passage does not verify a year from another sentence', () => {
    const record = [
      TEST_DOCUMENT_TEXT,
      'The license ends in 2024 under the current order.',
      'A separate hearing on drainage is set for 2027.',
    ].join('\n')
    const draft = cleanDraft({
      tldrBullets: ['The license ends in 2027.'],
    })
    const statements = draftStatements(draft)
    const review = supportedReview(draft)
    review.results.find((r) => r.id === 'bullet_1')!.claims = [
      {
        span: 'The license ends in',
        status: 'supported',
        supportingPassage: 'The license ends in',
        note: null,
      },
      {
        span: '2027.',
        status: 'supported',
        supportingPassage: '2027',
        note: null,
      },
    ]
    expect(checkReview(review, statements, record).problems).toContain(
      'The reviewer\'s passage for "2027." (bullet_1) is too short to support anything.',
    )
  })

  test('S13: repair hint gives exact source amount when draft rounds and drops qualifier', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe board approved up to $105,432.`
    const problems = unmatchedDollarFigures(
      cleanDraft({
        tldrBullets: ['The board approved $105 thousand.'],
      }),
      record,
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('$105,432')
    expect(problems[0]).not.toContain('right before "$105 thousand"')
  })
  test('S10: review prompt keeps actor and unit true and requires relationship support', () => {
    expect(REVIEW_SYSTEM_PROMPT).not.toContain('the council could renew')
    expect(REVIEW_SYSTEM_PROMPT).not.toContain('6,149 recruit applicants')
    expect(REVIEW_SYSTEM_PROMPT).toMatch(
      /passage.*support the relationship/i,
    )
  })

  test('S11: upcoming_vote stays for scheduled or possible votes, not vote-less hearings', () => {
    expect(RECEIPT_STATUS_DEFINITIONS.upcoming_vote).not.toMatch(/hearing/i)
    expect(RECEIPT_STATUS_DEFINITIONS.upcoming_vote).toMatch(/vote/i)
    expect(EXTRACTION_SYSTEM_PROMPT).not.toContain(
      'upcoming_vote for scheduled votes or public hearings',
    )
    expect(REVIEW_SYSTEM_PROMPT).not.toContain(
      'upcoming_vote fits an item introduced or scheduled for a future hearing',
    )
  })

  test('S12: extraction prompt distinguishes scheduled introductions from recorded past ones', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(
      /records.*(?:past|already happened|prior)/i,
    )
  })

  test('S14: extraction prompt restores "for" destination and nearby qualifier word guidance', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/write "for", not "to"/i)
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/maximum.*away|six words/i)
  })

  test('S15: review prompt states document title is context only and passages come from record body', () => {
    expect(REVIEW_SYSTEM_PROMPT).toMatch(/title is context only/i)
    expect(REVIEW_SYSTEM_PROMPT).toMatch(/supportingPassage.*record body|from the record body/i)
  })
})

describe('round 7: screens only subtract over every case in this file', () => {
  test('no case passes with screens on and fails with them off', () => {
    expect(CASES.length).toBeGreaterThan(100)
    expect(CASES.flatMap(screenViolations)).toEqual([])
  }, 15_000)
})

describe('cited spending items', () => {
  const quote =
    'Key investments include $750,000 for design and engineering of the E. Broussard Road widening, more than $500,000 for pedestrian safety improvements near schools, and $1 million for parishwide traffic signal optimization.'
  const document = TEST_DOCUMENT_TEXT + '\n' + quote
  function example() {
    const draft = cleanDraft()
    const citationIndex = draft.citations.push({ quote }) - 1
    draft.moneyImpact = {
      amountUsd: null,
      summary: 'Three planned improvements.',
      items: [
        {
          amount: '$750,000',
          label: 'Design for E. Broussard Road',
          citationIndex,
        },
        {
          amount: 'more than $500,000',
          label: 'Safer walks to school',
          citationIndex,
        },
        { amount: '$1 million', label: 'Traffic signals', citationIndex },
      ],
    }
    return draft
  }
  test('an itemized receipt asks the reviewer to verify the overall amount', () => {
    const draft = example()
    draft.moneyImpact.amountUsd = 750_000
    expect(draftStatements(draft).find((s) => s.id === 'money_amount')?.text).toBe(
      'Overall amount: $750,000.',
    )
    expect(REVIEW_SYSTEM_PROMPT).toContain('Reject a single component')
  })

  test('an itemized plan can lack an exact total', () => {
    const draft = example()
    expect(checkDraftRaw(draft, document)).toEqual([])
    const statements = draftStatements(draft)
    expect(
      statements
        .filter((s) => s.id.startsWith('item_'))
        .map((s) => s.citedPassage),
    ).toEqual([quote, quote, quote])
    const review = supportedReview(draft)
    review.results = review.results.filter((s) => s.id !== 'item_2')
    expect(
      checkReview(review, statements, document).problems.join(' '),
    ).toContain('item_2')
  })
  test.each([
    { amount: '$500,000' },
    { amount: '$500' },
    { amount: '$750,000', citationIndex: 2 },
    { citationIndex: -1 },
    { citationIndex: 1.5 },
    { label: 'Design for E. Broussard Road' },
    { label: 'Sidewalks $400,000' },
  ])('rejects an invalid row %j', (patch) => {
    const draft = example()
    Object.assign(draft.moneyImpact.items[1], patch)
    expect(checkDraftRaw(draft, document).join(' ')).toContain(
      'Spending item 2',
    )
  })
  test('the reviewer cannot use a passage from a different part of the record', () => {
    const draft = example()
    const review = supportedReview(draft)
    review.results.find((s) => s.id === 'item_2')!.claims[0].supportingPassage =
      draft.citations[0].quote
    expect(
      checkReview(review, draftStatements(draft), document).problems.join(' '),
    ).toContain("item's cited passage")
  })
})
