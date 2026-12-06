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
import { REVIEW_JSON_SCHEMA, REVIEW_SYSTEM_PROMPT } from './reviewPrompt'
import { draftStatements } from './statements'
import {
  amountMatchesText,
  appearsVerbatim,
  checkDraft,
  checkReview,
  decideReviewState,
  dollarFiguresInCents,
  isCalendarDate,
  isValidSlug,
  largestStatedUsd,
  normalizeDraft,
  slugify,
  spanCoverage,
  unmatchedDollarFigures,
} from './validation'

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
      tldrBullets: ['a', 'b', 'c', 'd'],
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
        'There are 4 bullets; allowed is 1 to 3.',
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
      reviewNotes: 'All 15 statements matched the document.',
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
    ['($1,250,000)', -125_000_000],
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
    const record = 'The grant is $499,999. A loss of ($6,299,776) was booked.'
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
    // The record writes the loss in accounting parentheses.
    expect(figures('A $6.3 million loss')).toHaveLength(1)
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
    // The Lafayette agenda failed on this exact mix-up.
    expect(EXTRACTION_SYSTEM_PROMPT).toContain(
      '5:30 p.m. is when the meeting starts',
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
    expect(
      spanCoverage('A loss of -$5,000', ['A loss of', '$5,000']).uncovered,
    ).toEqual(['-'])
    expect(spanCoverage('Rates rise 5%', ['Rates rise 5']).uncovered).toEqual([
      '%',
    ])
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
    ['($1.25 million)', -125_000_000],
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
    expect(EXTRACTION_SYSTEM_PROMPT).not.toContain('a loss of $5,000')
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

  test('a negative amount written without its sign is flagged', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nNet loss on the project ($5,000)`
    expect(
      checkDraft(
        cleanDraft({
          tldrBullets: ['The project booked a loss of $5,000.'],
          moneyImpact: { amountUsd: 5_000, summary: 'A loss of $5,000.' },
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
    expect(
      largestStatedUsd(
        taxBreakDraft('Acme gets a $1.0 million tax break'),
        'The board granted Acme a tax break worth $1,049,999.',
      ),
    ).toBe(1_049_999)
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
