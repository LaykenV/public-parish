import { describe, expect, test } from 'vitest'

import { cleanDraft, TEST_DOCUMENT_TEXT } from './testDocument.fixture'
import { EXTRACTION_SYSTEM_PROMPT } from './extractionPrompt'
import { appearsInRecord, locateQuote, markerLine } from './locators'
import {
  amountMatchesText as amountMatchesTextRaw,
  applySignalMinimums as applySignalMinimumsRaw,
  checkDraft as checkDraftRaw,
  decideReviewState as decideReviewStateRaw,
  dollarFigures,
  largestStatedUsd as largestStatedUsdRaw,
  recordFigures,
  spanCoverage,
  unmatchedDollarFigures as unmatchedDollarFiguresRaw,
  unreadableMoney,
} from './validation'
import type { HeatSignal, ReceiptDraft } from '../validators'
import type { ScreenCase } from './screens.fixture'
import { amountCase, screenViolations } from './screens.fixture'
import { draftStatements } from './statements'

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

// The money check, rounds 5 and 6. Each finding was first written as a
// failing test with the reviewer's own case. Round 6 states what code
// guarantees (C1 to C6 at the top of money.ts) and tests against that.

const M = 100_000_000 // $1 million in cents
const B = 1_000 * M

// Every figure the text gives, as [cents, qualifier], with "pair" for one
// side of a clean pair, or "unreadable".
function read(text: string) {
  if (unreadableMoney(text).length > 0) return 'unreadable'
  return dollarFigures(text).map((figure) => [
    figure.cents,
    figure.pair === null ? figure.qualifier : 'pair',
  ])
}

// True when no figure in the text is exact: each is qualified, one side of
// a pair, or the text is unreadable.
function failsClosed(text: string): boolean {
  if (unreadableMoney(text).length > 0) return true
  return dollarFigures(text).every(
    (figure) => figure.qualifier !== null || figure.pair !== null,
  )
}

// The money backstop on one bullet against one record line.
function draftCheck(recordLine: string, bullet: string): string[] {
  return unmatchedDollarFigures(
    cleanDraft({ tldrBullets: [bullet] }),
    `${TEST_DOCUMENT_TEXT}\n${recordLine}`,
  )
}

function thresholdDraft(text: string) {
  return cleanDraft({
    headline: text,
    tldrBullets: [text],
    heatSignals: ['tax_break_over_1m'],
    citizenHeatScore: 85,
    moneyImpact: { amountUsd: null, summary: text },
    videoBrief: {
      hook: 'A tax break.',
      beats: [{ text: 'A tax break.', citationIndex: 0 }],
      angle: null,
    },
  })
}

describe('round 5: V1 ranges in every case and form', () => {
  // Round 7 (G1): two marked amounts with one scale word, like "$5 to $10
  // million", are unreadable. They moved to the next table.
  test.each([
    '5 to 10 million dollars',
    '5 TO 10 MILLION DOLLARS',
    '5-10 million dollars',
    '5 - 10 million dollars',
    'between 5 and 10 million dollars',
    '$5 million to 10 million dollars',
  ])('%j is a pair, never an exact end', (range) => {
    expect(read(range)).toEqual([
      [5 * M, 'pair'],
      [10 * M, 'pair'],
    ])
    const record = `${TEST_DOCUMENT_TEXT}\nThe work costs ${range}.`
    expect(amountMatchesText(5, record)).toBe(false)
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    expect(amountMatchesText(10_000_000, record)).toBe(false)
  })

  test.each([
    '$5 TO $10 MILLION',
    '$5 to $10 MILLION',
    '$5 To $10 Million',
    'BETWEEN $5 AND $10 million',
    'Between $5 And $10 Million',
    '$5 through $10 million',
    '$5 THRU $10 million',
    '$5 -- $10 million',
  ])('round 7: %j is unreadable, never an exact end', (range) => {
    expect(read(range)).toBe('unreadable')
    const record = `${TEST_DOCUMENT_TEXT}\nThe work costs ${range}.`
    expect(amountMatchesText(5, record)).toBe(false)
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    expect(amountMatchesText(10_000_000, record)).toBe(false)
  })

  test("Sol's cases do not publish an exact amount", () => {
    expect(draftCheck('It costs $5 TO $10 MILLION.', 'It costs $5.')).toEqual([
      'Dollar figure "$5" in the bullet 1 does not match any dollar figure in the record.',
    ])
    expect(
      draftCheck('It costs 5 to 10 million dollars.', 'It costs $10 million.'),
    ).toHaveLength(1)
    // Round 6: a pair is used only as the same pair.
    expect(
      draftCheck(
        'It costs 5 to 10 million dollars.',
        'It costs up to $10 million.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'It costs 5 to 10 million dollars.',
        'It costs $5 million to $10 million.',
      ),
    ).toEqual([])
  })

  test('a pair whose low end cannot be read is not exact either', () => {
    for (const text of ['from 5 to $10 million', 'between 5 and $10 million']) {
      const figures = dollarFigures(text)
      expect([text, figures.map((f) => f.qualifier)]).toEqual([
        text,
        ['unknown'],
      ])
      expect([
        text,
        amountMatchesText(10_000_000, `${TEST_DOCUMENT_TEXT}\n${text}`),
      ]).toEqual([text, false])
    }
    // Round 7 (G1): a bare number glued to money by a hyphen is unreadable.
    expect(read('5-$10 million')).toBe('unreadable')
    expect(
      amountMatchesText(10_000_000, `${TEST_DOCUMENT_TEXT}\n5-$10 million`),
    ).toBe(false)
  })

  test('an unscaled figure that may borrow a later scale is not exact', () => {
    for (const text of ['$5 or $10 million', '$5 and $10 million']) {
      expect([text, read(text)]).toEqual([
        text,
        [
          [500, 'unknown'],
          [10 * M, null],
        ],
      ])
    }
  })
})

describe('round 5: V2 qualifiers, longest phrase first, on every side', () => {
  // Round 6: classes, and risk words after a figure make it unknown.
  test.each<[string, string]>([
    ['no less than $5 million', 'atLeast'],
    ['not less than $5 million', 'atLeast'],
    ['No Less Than $5 million', 'atLeast'],
    ['no more than $5 million', 'atMost'],
    ['not more than $5 million', 'atMost'],
    ['shall not exceed $5 million', 'atMost'],
    ['costs exceeded $5 million', 'moreThan'],
    ['not over $5 million', 'atMost'],
    ['not under $5 million', 'atLeast'],
    ['$265 million (estimated)', 'unknown'],
    ['$265 million (est.)', 'unknown'],
    ['$265 million (approximately)', 'unknown'],
    ['$265 million (not to exceed)', 'unknown'],
    ['$265 million, estimated', 'unknown'],
    ['$265 million, approximately', 'unknown'],
    ['$265 million, or more', 'atLeast'],
    ['$265 million - estimated', 'unknown'],
    ['$265 million estimated cost', 'unknown'],
    ['$265 million more or less', 'unknown'],
    ['ABOUT $265 MILLION', 'about'],
    ['up to about $265 million', 'unknown'],
    ['about $265 million or more', 'unknown'],
    ['not about $265 million', 'unknown'],
  ])('%j is %s', (text, qualifier) => {
    const figures = dollarFigures(text)
    expect(figures).toHaveLength(1)
    expect(figures[0].qualifier).toBe(qualifier)
    expect(amountMatchesText(figures[0].cents / 100, text)).toBe(false)
  })

  test("Sol's cases", () => {
    expect(
      draftCheck(
        'Credits are no less than $5 million.',
        'Credits are less than $5 million.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'Credits are no less than $5 million.',
        'Credits are at least $5 million.',
      ),
    ).toEqual([])
    expect(
      amountMatchesText(
        265_000_000,
        `${TEST_DOCUMENT_TEXT}\nCredits total $265 million (estimated).`,
      ),
    ).toBe(false)
  })

  test('an unrelated parenthesis or comma does not qualify a figure', () => {
    for (const sentence of [
      'The parish paid $5,000,000 (about 12% of the budget).',
      'The parish paid $5,000,000 (Item 4).',
      'The parish paid $5,000,000, over five years.',
      'The parish paid $5,000,000, about half in May.',
    ]) {
      expect([
        sentence,
        amountMatchesText(5_000_000, `${TEST_DOCUMENT_TEXT}\n${sentence}`),
      ]).toEqual([sentence, true])
    }
  })
})

describe('round 5: V3 a table row keeps its qualifier', () => {
  const PAVING = [
    'Paving cost not to exceed $250,000',
    'Landscaping $25,000',
    'Total $275,000',
  ].join('\n')

  test("Sol's case: the table adds up, but paving is still a cap", () => {
    expect(amountMatchesText(250_000, PAVING)).toBe(false)
    expect(amountMatchesText(25_000, PAVING)).toBe(true)
    expect(amountMatchesText(275_000, PAVING)).toBe(true)
  })

  test('an unmarked row takes the qualifier of its label', () => {
    const table = [
      'Landscaping $ 25,000',
      'Paving cost not to exceed 250,000',
      'Total $ 275,000',
    ].join('\n')
    expect(amountMatchesText(250_000, table)).toBe(false)
    // Round 6: "exceed" sits in the landscaping cell's zone, one line down.
    expect(amountMatchesText(25_000, table)).toBe(false)
    const estimated = [
      'Landscaping $ 25,000',
      'Estimated paving cost 250,000',
      'Total $ 275,000',
    ].join('\n')
    expect(amountMatchesText(250_000, estimated)).toBe(false)
  })

  test('a $ cell in a row whose label is qualified is qualified too', () => {
    const table = [
      'Estimated paving cost $ 250,000 $ 300,000',
      'Landscaping $ 25,000 $ 30,000',
    ].join('\n')
    expect(amountMatchesText(250_000, table)).toBe(false)
    expect(amountMatchesText(300_000, table)).toBe(false)
    expect(amountMatchesText(30_000, table)).toBe(true)
  })

  test('the arithmetic only supplies currency for unmarked cells', () => {
    const figures = recordFigures(PAVING).filter(
      (figure) => figure.cents === 25_000_000,
    )
    expect(figures.map((figure) => figure.qualifier)).toEqual(['atMost'])
  })
})

describe('round 5: V4 no rounding of a qualified figure', () => {
  test("Sol's cases: a rounded bound moves the bound", () => {
    expect(
      draftCheck(
        'The fund holds at least $999,999.',
        'The fund holds at least $1.00 million.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'The cap is no more than $1,000,001.',
        'The cap is no more than $1.00 million.',
      ),
    ).toHaveLength(1)
  })

  test('the same value with the same class passes', () => {
    expect(
      draftCheck(
        'The fund holds at least $999,999.',
        'The fund holds no less than $999,999.',
      ),
    ).toEqual([])
    expect(
      draftCheck(
        'Credits total approximately $1,250,000.',
        'Credits total about $1.25 million.',
      ),
    ).toEqual([])
    expect(
      draftCheck(
        'Credits total approximately $1,234,567.',
        'Credits total about $1.23 million.',
      ),
    ).toHaveLength(1)
  })

  test('a draft bound on an exact figure fails', () => {
    // "more than $6.3 million" would be false for $6,299,776.
    expect(
      draftCheck(
        'Deposits totaled $6,299,776.',
        'Deposits were more than $6.3 million.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'Deposits totaled $6,299,776.',
        'Deposits were about $6.3 million.',
      ),
    ).toEqual([])
  })
})

describe('round 5: V5 punctuation at the front of a number must be covered', () => {
  const notCovered = (statement: string, spans: string[]) => {
    const coverage = spanCoverage(statement, spans)
    return coverage.missing.length + coverage.uncovered.length > 0
  }

  test("Sol's case: a leading decimal point", () => {
    expect(
      notCovered('The council approved a sales tax rate of .5%.', [
        'The council approved a sales tax rate of',
        '5%.',
      ]),
    ).toBe(true)
  })

  test.each<[string, string[]]>([
    ['The fund fell to -5 points.', ['The fund fell to', '5 points.']],
    ['A fee of $.50 applies.', ['A fee of $', '50 applies.']],
    ['It costs .5 cents.', ['It costs', '5 cents.']],
    ["The '25 budget.", ['The', '25 budget.']],
  ])('%j', (statement, spans) => {
    expect(notCovered(statement, spans)).toBe(true)
  })

  test('a number split at its comma is not covered', () => {
    expect(
      notCovered('It costs 1,250 dollars.', ['It costs 1', '250 dollars.']),
    ).toBe(true)
  })

  test('a sentence that ends after a number still passes', () => {
    expect(
      spanCoverage('The tax rose in 2025.', ['The tax rose in 2025']),
    ).toEqual({ missing: [], uncovered: [] })
    expect(
      spanCoverage('It costs $5, then $6.', ['It costs $5', 'then $6']),
    ).toEqual({ missing: [], uncovered: [] })
  })
})

describe('round 5: V6 an estimate proves no minimum', () => {
  test("Sol's case: about $1,000,001 does not earn tax_break_over_1m", () => {
    const record = 'The board approved a tax break of about $1,000,001.'
    const draft = thresholdDraft('A tax break of about $1,000,001.')
    expect(largestStatedUsd(draft, record)).toBe(0)
    expect(
      applySignalMinimums(['tax_break_over_1m'], draft, record).signals,
    ).toEqual([])
  })

  test('only an exact figure, a lower bound, or a pair counts', () => {
    const largest = (record: string, text: string) =>
      largestStatedUsd(thresholdDraft(text), record)
    expect(
      largest(
        'A break of at least $1,000,000.',
        'A break of at least $1,000,000.',
      ),
    ).toBe(1_000_000)
    expect(
      largest(
        'A break of no less than $1,000,000.',
        'A break of no less than $1,000,000.',
      ),
    ).toBe(1_000_000)
    expect(
      largest(
        'A break of $1 million to $2 million.',
        'A break of $1 million to $2 million.',
      ),
    ).toBe(1_000_000)
    // Round 7 (G1): "$1 to $2 million" is unreadable, so it proves nothing.
    expect(
      largest(
        'A break of $1 to $2 million.',
        'A break of $1 million to $2 million.',
      ),
    ).toBe(0)
    expect(
      largest('A break of nearly $1,200,000.', 'A break of nearly $1,200,000.'),
    ).toBe(0)
    expect(
      largest(
        'A break of approximately $5,000,000.',
        'A break of about $5,000,000.',
      ),
    ).toBe(0)
  })
})

describe('round 5: V7 marker labels use the parser line breaks', () => {
  test.each(['\r', '\n', '\r\n', '\v', '\f', '\u0085', ' ', ' '])(
    'a label with %j stays one marker line',
    (lineBreak) => {
      const line = markerLine('Section', `A${lineBreak}B`)
      expect(line).toBe('[[Section A B]]')
      const record = `Intro text here.\n${line}\nThe parish paid the full amount.`
      expect(locateQuote('The parish paid the full amount.', record)).toBe(
        'Section A B',
      )
    },
  )
})

describe('round 5: V9 hyphenated rates', () => {
  test.each<[string, number]>([
    ['$250,000-a-year', 25_000_000],
    ['$5-per-month', 500],
    ['$5-a-month', 500],
    ['$5-per-year', 500],
    ['$5-a-day', 500],
    ['$5-per-day', 500],
    ['$15-an-hour', 1_500],
    ['$15-per-hour', 1_500],
    ['$3 million-a-year', 3 * M],
    ['$3-million-a-year', 3 * M],
    ['5-dollar-a-month', 500],
  ])('%j reads as its plain figure', (text, cents) => {
    expect(read(`A ${text} salary.`)).toEqual([[cents, null]])
  })

  test.each([
    '$5-a-yearly',
    '$5-per-week',
    '$5-a-year2',
    '$5-a',
    '$5-per',
    '$5-thing',
  ])('%j stays unreadable', (text) => {
    expect(read(`A ${text} fee.`)).toBe('unreadable')
  })

  test('a draft rate matches the record figure', () => {
    expect(
      draftCheck(
        'The director earns $250,000 a year.',
        'A $250,000-a-year job.',
      ),
    ).toEqual([])
  })
})

describe('round 5: V10 a whole ordinary word after a space', () => {
  test.each([
    'monthly',
    'base',
    'bond',
    'kWh',
    'funded',
    'billing',
    'bill',
    'millage',
  ])(
    'a five-dollar figure then %s reads as five dollars',
    (word) => {
      expect(read(`A $5 ${word} fee.`)).toEqual([[500, null]])
    },
  )

  test('"$5 minimum" is unknown: "minimum" is a risk word', () => {
    expect(read('A $5 minimum fee.')).toEqual([[500, 'unknown']])
  })

  test.each([
    'm',
    'M',
    'mill',
    'milln',
    'milli',
    'millions',
    'millionx',
    'mils',
    'mile',
    'mnn',
    'bil',
    'billions',
    'thousands',
    'thousandth',
    'k',
    'b',
    // Round 6 (W5): the safe side.
    'military',
    'mileage',
    'miles',
  ])('a five-dollar figure then %s stays unreadable', (word) => {
    expect(read(`A $5 ${word} fee.`)).toBe('unreadable')
  })
})

// Self-review for round 5, with the round 6 answers. The fail-closed answer
// for each case was decided before it was run.
describe('round 5: self-review, money', () => {
  test.each<[string, ReturnType<typeof read>]>([
    // Mixed case
    ['APPROXIMATELY $265 MILLION', [[265 * M, 'about']]],
    ['Up To $10 Million', [[10 * M, 'atMost']]],
    ['$5 MILLION OR MORE', [[5 * M, 'atLeast']]],
    ['$5 Million, Or Less', [[5 * M, 'atMost']]],
    ['$1.5 Billion', [[1.5 * B, null]]],
    ['$5 MILLIONS', 'unreadable'],
    // Qualifiers on either side
    // The same class twice is that class. Mixed classes are unknown.
    ['at least $5 million or more', [[5 * M, 'atLeast']]],
    ['nearly $5 million or more', [[5 * M, 'unknown']]],
    // Round 7 (S4): a symbol right before a figure makes it unknown.
    ['> $5 million', [[5 * M, 'unknown']]],
    ['≤ $5 million', [[5 * M, 'unknown']]],
    ['a $5,000 maximum fine', [[500_000, 'unknown']]],
    ['The fine is $500 (max.)', [[50_000, 'unknown']]],
    ['$265 million (2025 estimate)', [[265 * M, 'unknown']]],
    ['$265 million (unaudited)', [[265 * M, null]]],
    // Nested parentheses: the sign is unclear, so unknown.
    ['($5,000 (estimated))', [[500_000, 'unknown']]],
    // Round 7 (G2): parentheses in prose leave the sign unknown.
    ['($5,000) (estimated)', [[500_000, 'unknown']]],
    ['(approximately $5,000)', [[500_000, 'about']]],
    // Pairs with one scaled end. Round 7 (G1): "$" and "dollars" are two
    // marks with one scale word, so this one is unreadable.
    ['$5 to 10 million dollars', 'unreadable'],
    [
      '$5 to 10 million',
      [
        [5 * M, 'pair'],
        [10 * M, 'pair'],
      ],
    ],
    [
      '$5 million to $10',
      [
        [5 * M, 'unknown'],
        [1_000, 'unknown'],
      ],
    ],
    // Round 7 (G1): two marks, one scale word.
    ['$5 to $10 billion', 'unreadable'],
    [
      '$5-10 billion',
      [
        [5 * B, 'pair'],
        [10 * B, 'pair'],
      ],
    ],
    // F1 (round 6): each side at its own value.
    [
      '$500,000 to $1.2 million',
      [
        [50_000_000, 'pair'],
        [120_000_000, 'pair'],
      ],
    ],
    ['between $5 million and the city share', [[5 * M, 'unknown']]],
    // Signed pairs
    ['-$5 to -$10 million', 'unreadable'],
    [
      '-$5 million to -$10 million',
      [
        [-5 * M, 'unknown'],
        [-10 * M, 'unknown'],
      ],
    ],
    [
      '$-5 - $10',
      [
        [-500, 'unknown'],
        [1_000, 'unknown'],
      ],
    ],
    // Currency suffix forms
    ['5 million USD', [[5 * M, null]]],
    [
      '1,250,000 USD to 2,000,000 USD',
      [
        [125_000_000, 'pair'],
        [200_000_000, 'pair'],
      ],
    ],
    ['USD 5 to USD 10 million', 'unreadable'],
    [
      '5 dollars to 10 dollars',
      [
        [500, 'pair'],
        [1_000, 'pair'],
      ],
    ],
    // Figures in headings
    ['## $5 Million Grant Approved', [[5 * M, null]]],
    ['GRANT: $5M', [[5 * M, null]]],
    // Two figures in one sentence, one qualified
    [
      'about $5 million for roads and $3 million for drainage',
      [
        [5 * M, 'about'],
        [3 * M, null],
      ],
    ],
    [
      'up to $5 million, and $3 million more',
      [
        [5 * M, 'atMost'],
        [3 * M, null],
      ],
    ],
    [
      'A $5 fee and a $10 million bond',
      [
        [500, null],
        [10 * M, null],
      ],
    ],
    [
      '$5, $10 and $15 million',
      [
        [500, 'unknown'],
        [1_000, 'unknown'],
        [15 * M, null],
      ],
    ],
    // Thousands separators with spaces
    ['$1 250 000', 'unreadable'],
    ['$12 500 grant', 'unreadable'],
    ['1 250 000 dollars', 'unreadable'],
    // Unicode digits and minus signs
    // Round 7 (G1): fullwidth digits read as plain digits.
    ['$５', [[500, null]]],
    ['５ million dollars', [[5 * M, null]]],
    ['−$5,000', [[-500_000, null]]],
    [
      '$5,000 – $10,000',
      [
        [500_000, 'pair'],
        [1_000_000, 'pair'],
      ],
    ],
    [
      '$5,000—$10,000',
      [
        [500_000, 'pair'],
        [1_000_000, 'pair'],
      ],
    ],
    [
      'Between $5,000 And $10,000',
      [
        [500_000, 'pair'],
        [1_000_000, 'pair'],
      ],
    ],
    // A bare number before a connector
    ['from 2 to $5 per page', [[500, 'unknown']]],
    // F2 (round 6): a fund number is an identifier.
    ['Fund 201 - $25,000', [[2_500_000, null]]],
    ['The council voted 7-2 to spend $5 million.', [[5 * M, null]]],
    ['In 2024, $5 million was spent.', [[5 * M, null]]],
    // Round 7 (S9): the year exception is gone.
    ['The fund grew in 2025 to $5 million.', [[5 * M, 'unknown']]],
    [
      'increased from about $31 million to $55 million',
      [
        [31 * M, 'unknown'],
        [55 * M, 'unknown'],
      ],
    ],
    [
      'increased from $31 million to about $55 million',
      [
        [31 * M, 'unknown'],
        [55 * M, 'unknown'],
      ],
    ],
  ])('%j reads as %j', (text, expected) => {
    expect(read(text)).toEqual(expected)
  })

  test('a pair inside a table is not exact', () => {
    const table = [
      'Landscaping $ 25,000',
      'Paving 250,000 - 300,000',
      'Total $ 325,000',
    ].join('\n')
    expect(amountMatchesText(300_000, table)).toBe(false)
    expect(amountMatchesText(250_000, table)).toBe(false)
  })

  test('a qualifier inside a table, right before the cell', () => {
    const table = [
      'Landscaping $ 25,000',
      'Paving, approximately 250,000',
      'Total $ 275,000',
    ].join('\n')
    expect(amountMatchesText(250_000, table)).toBe(false)
  })

  test('"under protest" in a table label is not a cap', () => {
    const table = [
      'Taxes paid under protest $ 2,859,000',
      'Other 343,996',
      'Total $ 3,202,996',
    ].join('\n')
    expect(amountMatchesText(2_859_000, table)).toBe(true)
    expect(amountMatchesText(343_996, table)).toBe(true)
  })

  test('a qualified total makes the rows it adds up unsure', () => {
    const table = [
      'Paving $ 250,000',
      'Landscaping 25,000',
      'Total estimated cost $ 275,000',
    ].join('\n')
    expect(amountMatchesText(275_000, table)).toBe(false)
    expect(amountMatchesText(25_000, table)).toBe(false)
    // Round 6: "estimated" is within six words of the paving cell too.
    expect(amountMatchesText(250_000, table)).toBe(false)
  })

  test('the real fixture keeps its exact figure', () => {
    expect(
      amountMatchesText(
        6_299_776,
        `${TEST_DOCUMENT_TEXT}\nAs of June 30, 2026, deposits in the court registry totaled $6,299,776.`,
      ),
    ).toBe(true)
  })
})

describe('round 5: self-review, span coverage', () => {
  test.each<[string, string[]]>([
    ['A fee of $1.5 million.', ['A fee of $1', '5 million.']],
    ['Rates fell 0.5%.', ['Rates fell 0', '5%.']],
    ['A 3-2 vote.', ['A 3', '2 vote.']],
    ['Price: .99', ['Price', '99']],
    ['A ½ cent tax', ['A', 'cent tax']],
    ["Vote on the '26 budget", ['Vote on the', '26 budget']],
    ['A fee of $.50.', ['A fee of $', '50.']],
  ])('%j with %j is not fully covered', (statement, spans) => {
    const coverage = spanCoverage(statement, spans)
    expect(coverage.missing.length + coverage.uncovered.length).toBeGreaterThan(
      0,
    )
  })

  test.each<[string, string[]]>([
    ['It cost $5, or about $6.', ['It cost $5', 'or about $6']],
    ['Totals: 1, 2, and 3.', ['Totals: 1', '2', 'and 3']],
    ['In 2025.', ['In 2025']],
    ['The rate is ٥%', ['The rate is', '٥%']],
    ['"$5 million," she said.', ['$5 million', 'she said']],
  ])('%j with %j is covered', (statement, spans) => {
    expect(spanCoverage(statement, spans)).toEqual({
      missing: [],
      uncovered: [],
    })
  })
})

// Round 6. Each case below failed on the round 5 code.

describe('round 6: W1 pairs replace the range and change rules (C4)', () => {
  test.each([
    'The bids ranged from $5 million to about $10 million.',
    'The bids ranged from $5 million through approximately $10 million.',
    'The bids ranged from $5 million to just under $10 million.',
    'The bids went from $5 million to about $10 million.',
  ])('%j: the low end is not exact', (sentence) => {
    const record = `${TEST_DOCUMENT_TEXT}\n${sentence}`
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    expect(amountMatchesText(10_000_000, record)).toBe(false)
    expect(failsClosed(sentence)).toBe(true)
  })

  test("Sol's case: a bare number before a pair's high end", () => {
    const sentence =
      'Spending increased from $1 million to $2 million, while bids ranged from 3 to $4 million.'
    expect(
      amountMatchesText(4_000_000, `${TEST_DOCUMENT_TEXT}\n${sentence}`),
    ).toBe(false)
    expect(failsClosed(sentence)).toBe(true)
  })

  test("Sol's case: an unmarked second side cannot take currency", () => {
    const sentence = 'The grant went from $5 million to 10 million applicants.'
    expect(
      amountMatchesText(5_000_000, `${TEST_DOCUMENT_TEXT}\n${sentence}`),
    ).toBe(false)
    expect(read(sentence)).toEqual([[5 * M, 'unknown']])
  })

  test("Sol's case: rates on both sides are one pair", () => {
    expect(read('$5-a-month to $10-a-month')).toEqual([
      [500, 'pair'],
      [1_000, 'pair'],
    ])
    expect(
      amountMatchesText(
        5,
        `${TEST_DOCUMENT_TEXT}\nA $5-a-month to $10-a-month fee.`,
      ),
    ).toBe(false)
    expect(read('$5-a-month to $10 total')).toEqual([
      [500, 'unknown'],
      [1_000, 'unknown'],
    ])
  })

  test.each([
    ['increased from $31 million to $55 million', [31, 55]],
    ['decreased from $1.3 million to $1.1 million', [1.3, 1.1]],
    ['$5 million to $10 million', [5, 10]],
    ['$5-10 million', [5, 10]],
    ['5 to 10 million dollars', [5, 10]],
    ['BETWEEN $5 million AND $10 million', [5, 10]],
  ] as Array<[string, [number, number]]>)(
    '%j is a pair and passes as the same pair',
    (text, [low, high]) => {
      expect(read(text)).toEqual([
        [Math.round(low * M), 'pair'],
        [Math.round(high * M), 'pair'],
      ])
      const record = `The figure ${text}.`
      const draft = `It went from $${low} million to $${high} million.`
      expect(draftCheck(record, draft)).toEqual([])
      // Not one side alone, not the other order, not as exact amounts.
      expect(draftCheck(record, `It is $${high} million.`)).toHaveLength(1)
      expect(
        draftCheck(record, `It went from $${high} million to $${low} million.`),
      ).toHaveLength(2)
      expect(amountMatchesText(high * 1_000_000, record)).toBe(false)
    },
  )

  test('the change wording list is gone: a change is a pair', () => {
    const record =
      'Spending increased from $31 million to $55 million. Reserves decreased from $1.3 million to $1.1 million.'
    expect(amountMatchesText(55_000_000, record)).toBe(false)
    expect(draftCheck(record, 'Spending grew to $55 million.')).toHaveLength(1)
    expect(
      draftCheck(record, 'Spending grew from $31 million to $55 million.'),
    ).toEqual([])
  })

  test('two amounts that are not a pair in the record do not pass as one', () => {
    expect(
      draftCheck(
        'Roads get $5 million. Drainage gets $10 million.',
        'The parish spends $5 million to $10 million.',
      ),
    ).toHaveLength(2)
  })

  test('a year between two amounts makes both unknown', () => {
    expect(
      read(
        'Spending increased from $31 million in 2023 to $55 million in 2024.',
      ),
    ).toEqual([
      [31 * M, 'unknown'],
      [55 * M, 'unknown'],
    ])
  })

  test('a chain of three is unknown', () => {
    expect(read('$5 million to $10 million to $15 million')).toEqual([
      [5 * M, 'unknown'],
      [10 * M, 'unknown'],
      [15 * M, 'unknown'],
    ])
    // Round 7 (G1): with one scale word it is unreadable.
    expect(read('$5 to $10 to $15 million')).toBe('unreadable')
  })

  test('"between" a few words before a pair still blocks the high end', () => {
    expect(read('between about $5 million and $10 million')).toEqual([
      [5 * M, 'unknown'],
      [10 * M, 'unknown'],
    ])
  })
})

describe('round 6: W2 qualifier phrases and classes (C3)', () => {
  test.each<[string, string]>([
    ['not-to-exceed $1 million', 'atMost'],
    ['Not-To-Exceed $1 million', 'atMost'],
    ['a not to exceed $1 million cap', 'unknown'],
    ['Nearly a $5 million cost', 'nearly'],
    ['about the $5 million', 'about'],
    ['$1 million (not a guaranteed minimum)', 'unknown'],
    ['($5,000 (estimated))', 'unknown'],
    ['more than $1 million', 'moreThan'],
    ['at least $1 million', 'atLeast'],
    ['just under $1 million', 'nearly'],
    ['under $1 million', 'lessThan'],
    ['up to $1 million', 'atMost'],
  ])('%j is %s', (text, qualifier) => {
    expect(dollarFigures(text).map((figure) => figure.qualifier)).toEqual([
      qualifier,
    ])
  })

  test("Sol's case: not-to-exceed is never a lower bound", () => {
    const record = 'The contract is not-to-exceed $1 million.'
    expect(draftCheck(record, 'The contract is up to $1 million.')).toEqual([])
    expect(
      draftCheck(record, 'The contract is more than $1 million.'),
    ).toHaveLength(1)
    expect(
      largestStatedUsd(
        thresholdDraft('A break not-to-exceed $1 million.'),
        'A break not-to-exceed $1 million.',
      ),
    ).toBe(0)
  })

  test("Sol's cases: the draft keeps the record's class", () => {
    expect(
      draftCheck('It costs $1 million.', 'It costs more than $1 million.'),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'It costs at least $1 million.',
        'It costs more than $1 million.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck('It costs up to $5 million.', 'It costs nearly $5 million.'),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'It costs up to $5 million.',
        'It costs as much as $5 million.',
      ),
    ).toEqual([])
    expect(
      draftCheck('It costs nearly $5 million.', 'It costs almost $5 million.'),
    ).toEqual([])
  })

  test('an exact record figure takes a plain figure or an about rounding', () => {
    const record = 'Deposits totaled $6,299,776.'
    expect(draftCheck(record, 'It is $6.3 million.')).toEqual([])
    expect(draftCheck(record, 'It is about $6.3 million.')).toEqual([])
    expect(draftCheck(record, 'It is about $6,299,776.')).toHaveLength(1)
    expect(draftCheck(record, 'It is nearly $6.3 million.')).toHaveLength(1)
    expect(draftCheck(record, 'It is up to $6,299,776.')).toHaveLength(1)
  })
})

describe('round 6: W3 the zone rule (C2, C3)', () => {
  test.each([
    '$5 million to about $10 million',
    '$1 million-per-year or less',
    'Nearly a $5 million cost',
    '$1 million (not a guaranteed minimum)',
    'The cap on the program is $5 million this year.',
    'The program has a $5 million ceiling.',
    'The average award was $5,000 per family.',
    'The NTE amount for the work is $5 million.',
    'Estimated\nproject cost: $5 million.',
  ])('%j is not exact', (text) => {
    expect(failsClosed(text)).toBe(true)
    expect(amountMatchesText(5_000_000, text)).toBe(false)
  })

  test('a table row "Paving (up to) 250,000" is not exact, with or without $', () => {
    for (const cell of ['250,000', '$250,000']) {
      const table = [
        'Landscaping $25,000',
        `Paving (up to) ${cell}`,
        'Total $275,000',
      ].join('\n')
      expect([cell, amountMatchesText(250_000, table)]).toEqual([cell, false])
    }
  })

  test.each([
    'The board approved a $2 million contract over objections.',
    'Taxes paid under protest totaled $2,000,000.',
    'The council spent $2,000,000 on more than 40 roads.',
    'About half of the $2,000,000 went to drainage.',
  ])('ambiguous words outside a listed phrase leave %j exact', (text) => {
    expect(amountMatchesText(2_000_000, text)).toBe(true)
  })

  test('a risk word past six words, or past another money figure, does not count', () => {
    expect(
      amountMatchesText(
        2_000_000,
        'The estimate came in after the board met on that same day, and the parish paid $2,000,000.',
      ),
    ).toBe(true)
    expect(
      amountMatchesText(
        2_000_000,
        'An estimated $5 million, then $2,000,000 paid.',
      ),
    ).toBe(true)
  })
})

describe('round 6: W4 tables (C2, C3)', () => {
  test("Sol's case: a label qualifier in parentheses counts", () => {
    const table = [
      'Landscaping $25,000',
      'Paving (up to) 250,000',
      'Total $275,000',
    ].join('\n')
    expect(
      recordFigures(table).find((figure) => figure.cents === 25_000_000)
        ?.qualifier,
    ).toBe('atMost')
    expect(draftCheck(table, 'Paving costs up to $250,000.')).toEqual([])
  })

  test("Sol's case: a qualified total proves nothing about a component", () => {
    const table = [
      'Landscaping $25,000',
      'Paving 250,000',
      'Total minimum cost $275,000',
    ].join('\n')
    expect(amountMatchesText(250_000, table)).toBe(false)
    const total = [
      'Landscaping $25,000',
      'Paving 250,000',
      'Total, at least $275,000',
    ].join('\n')
    expect(amountMatchesText(250_000, total)).toBe(false)
    expect(
      largestStatedUsd(
        thresholdDraft('Paving costs at least $250,000.'),
        total,
      ),
    ).toBe(0)
  })
})

describe('round 6: W5 rates first, and scale words cut short or misspelled', () => {
  test("Sol's case: a rate suffix then a qualifier", () => {
    expect(read('$1 million-per-year or less')).toEqual([[M, 'atMost']])
    expect(read('$1 million a year or less')).toEqual([[M, 'atMost']])
  })

  test.each([
    'millon',
    'milIion',
    'bilion',
    'trilion',
    'thousnd',
    'hundred',
    'milion',
  ])('"$5 %s" is unreadable', (word) => {
    expect(read(`A $5 ${word} grant.`)).toBe('unreadable')
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: [`A $5 ${word} grant.`] }),
        `${TEST_DOCUMENT_TEXT}\nA $5 grant.`,
      ),
    ).toEqual([expect.stringContaining('cannot read')])
  })

  test('a misspelled scale before "dollars" is unreadable too', () => {
    expect(read('5 millon dollars')).toBe('unreadable')
  })
})

describe('round 6: W6 values at their written precision', () => {
  test("Sol's case: $0.016 is not $0.02", () => {
    const record = 'Customers pay at least $0.016 per kWh.'
    expect(
      draftCheck(record, 'Customers pay at least $0.02 per kWh.'),
    ).toHaveLength(1)
    expect(
      draftCheck(record, 'Customers pay at least $0.016 per kWh.'),
    ).toEqual([])
    expect(
      draftCheck('A rate of $0.016 per kWh.', 'A rate of $0.02 per kWh.'),
    ).toHaveLength(1)
  })

  test("Sol's case: amountUsd must be whole cents", () => {
    const draft = cleanDraft({
      moneyImpact: {
        amountUsd: 1_250_000.004,
        summary: 'The parish pays $1,250,000.',
      },
    })
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'moneyImpact.amountUsd 1250000.004 is not a whole number of cents.',
    ])
    expect(amountMatchesText(1_250_000.004, TEST_DOCUMENT_TEXT)).toBe(false)
    expect(
      amountMatchesText(
        1_250_000.5,
        `${TEST_DOCUMENT_TEXT}\nA fee of $1,250,000.50.`,
      ),
    ).toBe(true)
    const decision = decideReviewState({
      draft,
      draftProblems: checkDraft(draft, TEST_DOCUMENT_TEXT),
      statements: draftStatements(draft),
      review: { kind: 'skipped' },
      documentText: TEST_DOCUMENT_TEXT,
    })
    expect(decision.reviewState).toBe('flagged')
  })
})

describe('round 6: W7 evidence on token boundaries (C6)', () => {
  test("Sol's case: a quote cannot start after a leading decimal point", () => {
    const record = 'A .5% sales tax takes effect next year.'
    expect(
      appearsInRecord('5% sales tax takes effect next year.', record),
    ).toBe(false)
    expect(
      appearsInRecord('A .5% sales tax takes effect next year.', record),
    ).toBe(true)
  })

  test.each([
    ['The fee is $25 per month.', '25 per month'],
    ['The 2023-2024 budget passed.', '2024 budget passed'],
    ["The '25 budget passed.", '25 budget passed'],
    ['Fees of 1,250 apply here.', '250 apply here'],
  ])('%j does not hold %j', (record, quote) => {
    expect(appearsInRecord(quote, record)).toBe(false)
  })

  test("Sol's case: a digit outside the BMP is one character", () => {
    expect(
      spanCoverage('A .𝟝% tax.', ['A', '𝟝% tax.']).uncovered.length +
        spanCoverage('A .𝟝% tax.', ['A', '𝟝% tax.']).missing.length,
    ).toBeGreaterThan(0)
    expect(appearsInRecord('𝟝% tax applies', 'A .𝟝% tax applies')).toBe(false)
  })
})

describe('round 6: W8 thresholds need both sides to prove it (C5)', () => {
  test("Sol's case: up to $1 million against an exact $1 million", () => {
    const record = 'The board approved a tax break of $1,000,000.'
    const draft = thresholdDraft('A tax break of up to $1 million.')
    expect(largestStatedUsd(draft, record)).toBe(0)
    expect(
      applySignalMinimums(['tax_break_over_1m'], draft, record).signals,
    ).toEqual([])
  })

  test('a pair proves only its smaller value', () => {
    const largest = (record: string, text: string) =>
      largestStatedUsd(thresholdDraft(text), record)
    expect(
      largest(
        'A break of $900,000 to $3 million.',
        'A break of $900,000 to $3 million.',
      ),
    ).toBe(900_000)
    expect(
      largest(
        'A break of $3 million to $1 million.',
        'A break of $3 million to $1 million.',
      ),
    ).toBe(1_000_000)
    expect(
      largest(
        'A break of more than $1 million.',
        'A break of more than $1 million.',
      ),
    ).toBe(1_000_000)
  })
})

describe('round 6: W9 speed', () => {
  test('a 160 KB record with 8,000 figures reads in well under a second', () => {
    const lines: string[] = []
    for (let index = 0; index < 8_000; index += 1) {
      lines.push(
        `Item ${index} paid $${((index + 1) * 1_234).toLocaleString('en-US')}.`,
      )
    }
    const record = lines.join('\n')
    expect(record.length).toBeGreaterThan(160_000)
    const started = performance.now()
    const figures = recordFigures(record)
    largestStatedUsd(thresholdDraft('A break of $7,000.'), record)
    const draft = cleanDraft({ tldrBullets: ['It paid $7,000.'] })
    unmatchedDollarFigures(draft, record)
    const elapsed = performance.now() - started
    expect(figures.length).toBeGreaterThanOrEqual(8_000)
    expect(elapsed).toBeLessThan(1_000)
  })
})

describe('round 6: F1 to F3 narrow false flags, and their unsafe neighbors', () => {
  test('F1: "$500,000 to $1 million" is a pair at each side\'s own value', () => {
    expect(read('$500,000 to $1 million')).toEqual([
      [50_000_000, 'pair'],
      [M, 'pair'],
    ])
    expect(
      draftCheck(
        'Awards of $500,000 to $1 million.',
        'Awards of $500,000 to $1 million.',
      ),
    ).toEqual([])
  })

  test('F1 neighbor: "$500 to $1 million" fails closed', () => {
    expect(failsClosed('$500 to $1 million')).toBe(true)
    expect(failsClosed('$500,000 to 1 million dollars')).toBe(true)
  })

  test('F2: a number after a label word is an identifier', () => {
    for (const label of [
      'Fund 201',
      'Account 4410',
      'Acct. 12',
      'Item 4',
      'No. 7',
      'Ordinance 2026',
      'Resolution 15',
    ]) {
      const text = `${label} - $25,000`
      expect([text, read(text)]).toEqual([text, [[2_500_000, null]]])
    }
    // Round 7 (S8): a label is a capitalized label word, so "#12" is not.
    expect(read('#12 - $25,000')).toEqual([[2_500_000, 'unknown']])
  })

  test('F2 neighbor: "5 - $10 million" fails closed', () => {
    expect(read('5 - $10 million')).toEqual([[10 * M, 'unknown']])
  })

  test('F3 is gone in round 7 (S9): a year right after "in" counts', () => {
    expect(read('grew in 2025 to $5 million')).toEqual([[5 * M, 'unknown']])
  })

  test('F3 neighbors fail closed', () => {
    expect(read('2025 to $5 million')).toEqual([[5 * M, 'unknown']])
    expect(read('from 2025 to $5 million')).toEqual([[5 * M, 'unknown']])
    expect(read('grew in 25 to $5 million')).toEqual([[5 * M, 'unknown']])
  })
})

function seededRandom(start: number) {
  let seed = start
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
    return seed / 2 ** 31
  }
}

// Metamorphic fuzz (round 6). Start from a figure code reads as exact,
// insert one strong risk word, listed qualifier phrase, or connector plus
// number inside its zone, and assert the figure is no longer exact. A risk
// word goes anywhere in the six words on either side. A listed phrase and
// a connector go right next to the figure, since that is where they count.
// Each gets random case, hyphens for spaces, an article, or parentheses.
describe('round 6: metamorphic fuzz', () => {
  const FIGURES: Array<[string, number]> = [
    ['$1,250,000', 1_250_000],
    ['$5 million', 5_000_000],
    ['USD 999', 999],
    ['5 million dollars', 5_000_000],
    ['$3.5 billion', 3_500_000_000],
    ['$450K', 450_000],
    ['$12.50', 12.5],
    ['$250,000-a-year', 250_000],
  ]
  const FILLER = [
    'the',
    'parish',
    'board',
    'paid',
    'for',
    'road',
    'repairs',
    'last',
    'spring',
    'city',
    'work',
    'its',
    'new',
    'plan',
    'vendor',
    'council',
    'report',
    'said',
  ]
  const RISK = [
    'approximately',
    'approx.',
    'roughly',
    'estimated',
    'estimate',
    'est.',
    'nearly',
    'almost',
    'minimum',
    'maximum',
    'min',
    'max',
    'least',
    'most',
    'exceed',
    'exceeds',
    'exceeding',
    'excess',
    'cap',
    'capped',
    'ceiling',
    'limit',
    'NTE',
    // Round 7 (S10): "between" counts only before a number, so it has
    // its own tests.
    'range',
    'ranges',
    'ranged',
    'ranging',
    'average',
    'averaging',
    'circa',
  ]
  const BEFORE = [
    'about',
    'approximately',
    'around',
    'roughly',
    'an estimated',
    'nearly',
    'almost',
    'just under',
    'at least',
    'no less than',
    'not less than',
    'a minimum of',
    'more than',
    'over',
    'above',
    'in excess of',
    'exceeding',
    'up to',
    'as much as',
    'no more than',
    'not more than',
    'not to exceed',
    'a maximum of',
    'less than',
    'under',
    'below',
    'some',
    'close to',
    'upwards of',
  ]
  const AFTER = [
    'or more',
    'or less',
    'or so',
    'and up',
    'and above',
    'and over',
    'plus',
    'more or less',
  ]
  const CONNECTORS = [' to ', ' through ', ' thru ', '-', ' - ', ' -- ']
  const LEAD_INS = [
    '',
    'about ',
    'approximately ',
    'just under ',
    'an estimated ',
    'as much as ',
  ]
  const OTHERS = [
    '$10 million',
    '10 million',
    '$2,000,000',
    'USD 7',
    '9 million dollars',
  ]

  test('one risk word, phrase, or connector in the zone ends exactness', () => {
    const random = seededRandom(20261208)
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]
    const randomCase = (word: string) =>
      [...word]
        .map((character) =>
          random() < 0.5 ? character.toUpperCase() : character.toLowerCase(),
        )
        .join('')
    const hyphens = (phrase: string) =>
      random() < 0.5 ? phrase.replace(/ /g, '-') : phrase
    const words = (count: number) =>
      Array.from({ length: count }, () => pick(FILLER))
    for (let round = 0; round < 3_000; round += 1) {
      const [figure, dollars] = pick(FIGURES)
      const before = words(6 + Math.floor(random() * 3))
      const after = words(6 + Math.floor(random() * 3))
      const base = `${before.join(' ')} ${figure} ${after.join(' ')}.`
      expect([base, read(base)]).toEqual([
        base,
        [[Math.round(dollars * 100), null]],
      ])
      expect([base, amountMatchesText(dollars, base)]).toEqual([base, true])
      const kind = pick(['risk', 'phrase', 'connector'] as const)
      let left = before.join(' ')
      let right = after.join(' ')
      if (kind === 'risk') {
        let word = randomCase(pick(RISK))
        if (random() < 0.3) word = `(${word})`
        const slot = Math.floor(random() * 6)
        if (random() < 0.5) {
          const place = before.length - slot
          const joined = [...before]
          joined.splice(place, 0, word)
          left =
            random() < 0.2 && place > 0
              ? [
                  ...joined.slice(0, place - 1),
                  `${joined[place - 1]}-${word}`,
                  ...joined.slice(place + 1),
                ].join(' ')
              : joined.join(' ')
        } else {
          const joined = [...after]
          joined.splice(slot, 0, word)
          right = joined.join(' ')
        }
      } else if (kind === 'phrase') {
        if (random() < 0.6) {
          let phrase = hyphens(randomCase(pick(BEFORE)))
          if (random() < 0.3) phrase = `(${phrase})`
          if (random() < 0.3) phrase = `${phrase} ${pick(['a', 'an', 'the'])}`
          left = `${left} ${phrase}`
        } else {
          let phrase = hyphens(randomCase(pick(AFTER)))
          phrase =
            random() < 0.3
              ? `(${phrase})`
              : random() < 0.5
                ? `, ${phrase}`
                : phrase
          right = `${phrase} ${right}`
        }
      } else {
        const connector = randomCase(pick(CONNECTORS))
        if (random() < 0.5) {
          const other = pick(OTHERS)
          right = `${connector.trim() === '' ? connector : connector}${randomCase(pick(LEAD_INS))}${other} ${right}`
          right = right.replace(/^ +/, (spaces) => spaces)
        } else {
          const number =
            random() < 0.5
              ? String(1 + Math.floor(random() * 900))
              : pick(OTHERS)
          left =
            random() < 0.2
              ? `${left} ${randomCase('between')} ${number} ${randomCase('and')}`
              : `${left} ${number}${connector}`.replace(/  +/g, ' ')
        }
      }
      const glue = (a: string, b: string) =>
        a.endsWith(' ') ||
        b.startsWith(' ') ||
        b.startsWith(',') ||
        b.startsWith('-')
          ? `${a}${b}`
          : `${a} ${b}`
      const sentence = `${glue(glue(left, figure), right)}.`
      const hit = dollarFigures(sentence).find(
        (each) =>
          sentence.slice(each.start).startsWith(figure) ||
          each.text.includes(figure.replace(/^\$/, '')),
      )
      const exact =
        hit !== undefined && hit.qualifier === null && hit.pair === null
      expect([sentence, kind, exact]).toEqual([sentence, kind, false])
      expect([sentence, amountMatchesText(dollars, sentence)]).toEqual([
        sentence,
        false,
      ])
    }
  })
})

// Self-review (round 6). The answer for each case was decided before it
// ran. "unsure" marks a judgment call; the answer is the safe one or the
// one the stated rule gives.
describe('round 6: self-review against the contract', () => {
  test.each<[string, string, string, 'pass' | 'flag']>([
    // C1 value
    ['C1', 'The parish paid $6,299,776.', 'It paid $6.3 million.', 'pass'],
    ['C1', 'The parish paid $6,299,776.', 'It paid $6.30 million.', 'pass'],
    ['C1', 'The parish paid $6,299,776.', 'It paid $6 million.', 'flag'],
    ['C1', 'The parish paid $6,299,776.', 'It paid -$6.3 million.', 'flag'],
    // Round 7 (G2): parentheses in prose leave the sign unknown.
    ['C1', 'The fund lost ($5,000).', 'The fund is at -$5,000.', 'flag'],
    ['C1', 'The fund lost -$5,000.', 'The fund is at -$5,000.', 'pass'],
    ['C1', 'It costs $5 million.', 'It costs $5,000,000.00.', 'pass'],
    // unsure: half rounds up, so $1,250,000 is "$1.3 million".
    ['C1', 'It costs $1,250,000.', 'It costs $1.3 million.', 'pass'],
    ['C1', 'It costs $5 million.', 'It costs $5 milion.', 'flag'],
    ['C1', 'It costs $500.', 'It costs $5 hundred.', 'flag'],
    ['C1', 'A rate of $0.016 per kWh.', 'A rate of $0.016 per kWh.', 'pass'],
    // C3 qualifiers
    [
      'C3',
      'Credits of approximately $265 million.',
      'About $265 million.',
      'pass',
    ],
    ['C3', 'A break of at least $5 million.', 'More than $5 million.', 'flag'],
    ['C3', 'A cap of up to $5 million.', 'Nearly $5 million.', 'flag'],
    [
      'C3',
      'Credits of approximately $265 million.',
      'About $270 million.',
      'flag',
    ],
    ['C3', 'It costs $5 million.', 'More than $5 million.', 'flag'],
    // unsure: "about" on the same value is not a rounding.
    ['C3', 'It costs $5 million.', 'About $5 million.', 'flag'],
    ['C3', 'A projected $5 million.', 'A projected $5 million.', 'flag'],
    ['C3', 'Grants of $5 million or more.', 'At least $5 million.', 'pass'],
    ['C3', 'A not-to-exceed $1 million deal.', 'Up to $1 million.', 'pass'],
    // C4 pairs
    [
      'C4',
      'It rose from $31 million to $55 million.',
      'It rose to $55 million.',
      'flag',
    ],
    [
      'C4',
      'It rose from $31 million to $55 million.',
      'It went from $31 million to $55 million.',
      'pass',
    ],
    [
      'C4',
      'It rose from $31 million to $55 million.',
      'It went from $55 million to $31 million.',
      'flag',
    ],
    [
      'C4',
      'It costs $5-10 million.',
      'It costs $5 million to $10 million.',
      'pass',
    ],
    [
      'C4',
      'Roads get $5 million and drainage $10 million.',
      'It costs $5 million to $10 million.',
      'flag',
    ],
    [
      'C4',
      'It costs $5 million to $10 million.',
      'It costs between $5 million and $10 million.',
      'pass',
    ],
  ])('%s: %j, draft %j: %s', (_line, record, bullet, verdict) => {
    expect(draftCheck(record, bullet).length === 0 ? 'pass' : 'flag').toBe(
      verdict,
    )
  })

  test.each<[string, string, number, 'pass' | 'flag']>([
    // C2 exact amounts
    ['C2', 'Credits of about $5 million.', 5_000_000, 'flag'],
    ['C2', 'Awards of $5 million to $10 million.', 5_000_000, 'flag'],
    ['C2', 'A cost of $1,750,000 (estimated).', 1_750_000, 'flag'],
    ['C2', 'A rate of $0.016 per kWh.', 0.016, 'flag'],
    ['C2', 'A cost of $1,250,000.', 1_250_000.004, 'flag'],
    ['C2', 'Taxes paid under protest totaled $2,859,000.', 2_859_000, 'pass'],
    // unsure: "over" is not next to the figure, so it is prose.
    [
      'C2',
      'A contract approved over objections for $2,000,000.',
      2_000_000,
      'pass',
    ],
    ['C2', 'The cap is $2,000,000.', 2_000_000, 'flag'],
  ])('%s: %j, amountUsd %d: %s', (_line, record, amountUsd, verdict) => {
    const draft = cleanDraft({ moneyImpact: { amountUsd, summary: 'A cost.' } })
    const problems = checkDraft(draft, `${TEST_DOCUMENT_TEXT}\n${record}`)
    expect(
      problems.some((problem) => problem.includes('amountUsd'))
        ? 'flag'
        : 'pass',
    ).toBe(verdict)
  })

  test.each<[string, string, string, number]>([
    // C5 thresholds
    ['C5', 'A tax break of $1,000,000.', 'A tax break of up to $1 million.', 0],
    [
      'C5',
      'A tax break of $1 million to $3 million.',
      'A tax break of $1 million to $3 million.',
      1_000_000,
    ],
    [
      'C5',
      'A tax break of $900,000 to $3 million.',
      'A tax break of $900,000 to $3 million.',
      900_000,
    ],
    [
      'C5',
      'A tax break of more than $1 million.',
      'A tax break of more than $1 million.',
      1_000_000,
    ],
  ])('%s: %j, draft %j proves %d', (_line, record, text, proven) => {
    expect(largestStatedUsd(thresholdDraft(text), record)).toBe(proven)
  })

  test.each<[string, string, string, boolean]>([
    // C6 evidence
    [
      'C6',
      'A .5% sales tax takes effect next year.',
      '5% sales tax takes effect next year.',
      false,
    ],
    ['C6', 'The fee is $25 per month.', '25 per month', false],
    ['C6', 'The 2023-2024 budget passed.', '2024 budget passed', false],
    [
      'C6',
      'Intro.\n[[Page 2]]\nThe fee is $25 per month.',
      'Intro. The fee is',
      false,
    ],
    ['C6', 'The fee is $25 per month.', 'The fee is $25 per month.', true],
  ])('%s: %j holds %j: %s', (_line, record, quote, found) => {
    expect(appearsInRecord(quote, record)).toBe(found)
  })
})

describe('round 6: the extraction prompt', () => {
  test('rule 6 keeps the class and both sides of a pair', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('"$5 a month", not "$5-a-month"')
    expect(EXTRACTION_SYSTEM_PROMPT).toContain(
      '"about" for "approximately" is fine, "more than" for "at least" is not',
    )
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('both amounts in the same order')
    expect(EXTRACTION_SYSTEM_PROMPT).not.toContain('Otherwise null.')
    expect(EXTRACTION_SYSTEM_PROMPT).not.toContain(
      '"more than $1 million" for "more than $1 million"',
    )
  })
})

describe('review findings S1, S3, S5, S6, S7, S8', () => {
  test('S1: projected cost is a qualifier and does not support an exact draft or amountUsd', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe projected cost is $12 million.`
    expect(amountMatchesText(12_000_000, record)).toBe(false)
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The project cost $12 million.'] }),
        record,
      ),
    ).toHaveLength(1)
  })

  test('S3: between with punctuation before endpoints still flags a dollar range', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nCosts would be between, say, $5 million and $8 million.`
    expect(amountMatchesText(5_000_000, record)).toBe(false)
    expect(amountMatchesText(8_000_000, record)).toBe(false)
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The cost is $5 million.'] }),
        record,
      ),
    ).toHaveLength(1)
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The cost is $8 million.'] }),
        record,
      ),
    ).toHaveLength(1)
  })

  test('S5: trailing unrelated average mention does not supply the average qualifier', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nAverage annual pay was $92,600.`
    expect(amountMatchesText(92_600, record)).toBe(false)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: [
            'Every worker earned exactly $92,600, regardless of the industry average.',
          ],
        }),
        record,
      ),
    ).toHaveLength(1)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['Average annual pay was $92,600.'],
        }),
        record,
      ),
    ).toEqual([])
  })

  test('S6: estimated upper bound keeps both qualifiers and rejects a firm cap', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe project is estimated to cost up to $400,000.`
    expect(amountMatchesText(400_000, record)).toBe(false)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The project must cost no more than $400,000.'],
        }),
        record,
      ),
    ).toHaveLength(1)
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The project is estimated to cost up to $400,000.'],
        }),
        record,
      ),
    ).toEqual([])
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The project cost is not to exceed an estimated $400,000.'],
        }),
        record,
      ),
    ).toEqual([])
  })

  test('S7: negation across adverbs, quoted phrases, and No. of counts', () => {
    const adverb = `${TEST_DOCUMENT_TEXT}\nThe project was not originally estimated to cost $168 million.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: ['The project is estimated to cost $168 million.'],
        }),
        adverb,
      ),
    ).toHaveLength(1)

    const quoted = `${TEST_DOCUMENT_TEXT}\nThe contract is not "up to" $100,000.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The contract is up to $100,000.'] }),
        quoted,
      ),
    ).toHaveLength(1)

    const countNo = `${TEST_DOCUMENT_TEXT}\nNo. of payments over $5 million: zero.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The agency paid over $5 million.'] }),
        countNo,
      ),
    ).toHaveLength(1)

    // Real identifiers ("No. 24") and sentence-end "no." still allow qualifiers.
    const identifierNo = `${TEST_DOCUMENT_TEXT}\nSupplemental Agreement No. 24 increases the contract by an amount not to exceed $3,250,000.00.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({
          tldrBullets: [
            'Supplemental Agreement No. 24 increases the contract by an amount not to exceed $3,250,000.00.',
          ],
        }),
        identifierNo,
      ),
    ).toEqual([])
    const sentenceEndNo = `${TEST_DOCUMENT_TEXT}\nThe board voted no. Over $5 million was spent anyway.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The board spent over $5 million.'] }),
        sentenceEndNo,
      ),
    ).toEqual([])
  })

  test('S8: broken scale word like milln stays unreadable instead of matching a small fee', () => {
    const record = `${TEST_DOCUMENT_TEXT}\nThe park fee is $5 and the grant is $9 million.`
    expect(
      unmatchedDollarFigures(
        cleanDraft({ tldrBullets: ['The grant is $5 milln.'] }),
        record,
      ),
    ).toEqual([
      'The bullet 1 has money the checker cannot read near "$5 milln.". ',
    ].map((s) => s.trim()))
  })
})

describe('round 7: screens only subtract over every case in this file', () => {
  test(
    'no case passes with screens on and fails with them off',
    () => {
      expect(CASES.length).toBeGreaterThan(200)
      expect(CASES.flatMap(screenViolations)).toEqual([])
    },
    15_000,
  )
})
