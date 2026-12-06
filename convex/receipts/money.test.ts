import { describe, expect, test } from 'vitest'

import { cleanDraft, TEST_DOCUMENT_TEXT } from './testDocument.fixture'
import { EXTRACTION_SYSTEM_PROMPT } from './extractionPrompt'
import { locateQuote, markerLine } from './locators'
import {
  amountMatchesText,
  applySignalMinimums,
  dollarFigures,
  largestStatedUsd,
  recordFigures,
  spanCoverage,
  unmatchedDollarFigures,
  unreadableMoney,
} from './validation'

// Review round 5. The money check is fail-closed: code calls a record
// figure exact only when it is sure. Each finding below was first written
// as a failing test with the reviewer's own case.

const M = 100_000_000 // $1 million in cents

// Every figure the text gives, as [cents, qualifier], or "unreadable".
function read(text: string) {
  if (unreadableMoney(text).length > 0) return 'unreadable'
  return dollarFigures(text).map((figure) => [figure.cents, figure.qualifier])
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
  test.each([
    '$5 TO $10 MILLION',
    '$5 to $10 MILLION',
    '$5 To $10 Million',
    '5 to 10 million dollars',
    '5 TO 10 MILLION DOLLARS',
    '5-10 million dollars',
    '5 - 10 million dollars',
    'BETWEEN $5 AND $10 million',
    'Between $5 And $10 Million',
    'between 5 and 10 million dollars',
    '$5 through $10 million',
    '$5 THRU $10 million',
    '$5 -- $10 million',
    '$5 million to 10 million dollars',
  ])('%j is a range, never an exact end', (range) => {
    expect(read(range)).toEqual([
      [5 * M, 'atLeast'],
      [10 * M, 'atMost'],
    ])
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
    expect(
      draftCheck(
        'It costs 5 to 10 million dollars.',
        'It costs up to $10 million.',
      ),
    ).toEqual([])
  })

  test('a range whose low end cannot be read is not exact either', () => {
    for (const text of [
      'from 5 to $10 million',
      'between 5 and $10 million',
      '5-$10 million',
    ]) {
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
  test.each<[string, string]>([
    ['no less than $5 million', 'atLeast'],
    ['not less than $5 million', 'atLeast'],
    ['No Less Than $5 million', 'atLeast'],
    ['no more than $5 million', 'atMost'],
    ['not more than $5 million', 'atMost'],
    ['shall not exceed $5 million', 'atMost'],
    ['costs exceeded $5 million', 'atLeast'],
    ['not over $5 million', 'atMost'],
    ['not under $5 million', 'atLeast'],
    ['$265 million (estimated)', 'approx'],
    ['$265 million (est.)', 'approx'],
    ['$265 million (approximately)', 'approx'],
    ['$265 million (not to exceed)', 'atMost'],
    ['$265 million, estimated', 'approx'],
    ['$265 million, approximately', 'approx'],
    ['$265 million, or more', 'atLeast'],
    ['$265 million - estimated', 'approx'],
    ['$265 million estimated cost', 'approx'],
    ['$265 million more or less', 'approx'],
    ['ABOUT $265 MILLION', 'approx'],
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
    expect(amountMatchesText(25_000, table)).toBe(true)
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

  test('the same value with the same direction passes', () => {
    expect(
      draftCheck(
        'The fund holds at least $999,999.',
        'The fund holds more than $999,999.',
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

  test('a draft bound on an exact figure may not round either', () => {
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
  test("Sol's case: a leading decimal point", () => {
    expect(
      spanCoverage('The council approved a sales tax rate of .5%.', [
        'The council approved a sales tax rate of',
        '5%.',
      ]).uncovered,
    ).toEqual(['.'])
  })

  test.each<[string, string[], string[]]>([
    ['The fund fell to -5 points.', ['The fund fell to', '5 points.'], ['-']],
    ['A fee of $.50 applies.', ['A fee of $', '50 applies.'], ['.']],
    ['It costs .5 cents.', ['It costs', '5 cents.'], ['.']],
    ["The '25 budget.", ['The', '25 budget.'], ["'"]],
  ])('%j', (statement, spans, uncovered) => {
    expect(spanCoverage(statement, spans).uncovered).toEqual(uncovered)
  })

  test('a number split at its comma is not covered', () => {
    expect(
      spanCoverage('It costs 1,250 dollars.', ['It costs 1', '250 dollars.'])
        .missing.length +
        spanCoverage('It costs 1,250 dollars.', ['It costs 1', '250 dollars.'])
          .uncovered.length,
    ).toBeGreaterThan(0)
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

  test('only an exact figure or a lower bound counts, at its stated value', () => {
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
        'A break of $1 to $2 million.',
        'A break of $1 million to $2 million.',
      ),
    ).toBe(1_000_000)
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
  test.each(['\r', '\n', '\r\n', '\v', '\f', '\u0085', ' ', ' '])(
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

describe('round 5: V8 a change over time is two observations', () => {
  test.each([
    'increased from $31 million to $55 million',
    'Increased From $31 million To $55 million',
    'rose from $31 million to $55 million',
    'grew from $31 million to $55 million',
    'went up from $31 million to $55 million',
    'up from $31 million to $55 million',
    'increased from 31 million dollars to 55 million dollars',
  ])('%j', (text) => {
    expect(read(text)).toEqual([
      [31 * M, null],
      [55 * M, null],
    ])
  })

  test('a decrease keeps both ends too', () => {
    expect(read('decreased from $1.3 million to $1.1 million')).toEqual([
      [1.3 * M, null],
      [110_000_000, null],
    ])
    expect(read('fell from $1.3 million to $1.1 million')).toEqual([
      [1.3 * M, null],
      [110_000_000, null],
    ])
  })

  test('the Louisiana sentences verify', () => {
    const record =
      'Spending increased from $31 million to $55 million. Reserves decreased from $1.3 million to $1.1 million.'
    expect(amountMatchesText(55_000_000, record)).toBe(true)
    expect(amountMatchesText(31_000_000, record)).toBe(true)
    expect(amountMatchesText(1_100_000, record)).toBe(true)
    expect(draftCheck(record, 'Spending grew to $55 million.')).toEqual([])
  })

  test('years between the two amounts do not make a range', () => {
    expect(
      read(
        'Spending increased from $31 million in 2023 to $55 million in 2024.',
      ),
    ).toEqual([
      [31 * M, null],
      [55 * M, null],
    ])
  })

  test('without change wording, from X to Y stays a range', () => {
    expect(read('from $31 million to $55 million')).toEqual([
      [31 * M, 'atLeast'],
      [55 * M, 'atMost'],
    ])
    expect(read('increased the cap from $31 million to $55 million')).toEqual([
      [31 * M, 'atLeast'],
      [55 * M, 'atMost'],
    ])
  })

  test('a change with an unscaled first amount is unreadable', () => {
    expect(read('increased from $31 to $55 million')).toBe('unreadable')
  })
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

describe('round 5: V10 a whole ordinary word after a space is prose', () => {
  test.each([
    'military',
    'mileage',
    'miles',
    'millage',
    'billing',
    'monthly',
    'base',
    'bond',
    'kWh',
  ])('a five-dollar figure then %s reads as five dollars', (word) => {
    expect(read(`A $5 ${word} fee.`)).toEqual([[500, null]])
  })

  test('"$5 minimum" reads as $5, with its qualifier', () => {
    expect(read('A $5 minimum fee.')).toEqual([[500, 'atLeast']])
  })

  test.each([
    'm',
    'M',
    'mill',
    'milli',
    'millions',
    'millionx',
    'mils',
    'mile',
    'mnn',
    'bil',
    'bill',
    'billions',
    'thousands',
    'thousandth',
    'k',
    'b',
  ])('a five-dollar figure then %s stays unreadable', (word) => {
    expect(read(`A $5 ${word} fee.`)).toBe('unreadable')
  })
})

describe('round 5: the extraction prompt says how to write money', () => {
  test('a $ figure, a scale word, spaces before rate words, the record wording', () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain('"$5 a month", not "$5-a-month"')
    expect(EXTRACTION_SYSTEM_PROMPT).toContain(
      "Keep the record's own qualifier or range wording",
    )
  })
})

// Self-review for round 5. The fail-closed answer for each case was decided
// before it was run. "unsure:" marks a case where the right answer is a
// judgment call; the answer here is the safe one.
describe('round 5: self-review, money', () => {
  const B = 1_000 * M
  test.each<[string, ReturnType<typeof read>]>([
    // Mixed case
    ['APPROXIMATELY $265 MILLION', [[265 * M, 'approx']]],
    ['Up To $10 Million', [[10 * M, 'atMost']]],
    ['$5 MILLION OR MORE', [[5 * M, 'atLeast']]],
    ['$5 Million, Or Less', [[5 * M, 'atMost']]],
    ['$1.5 Billion', [[1.5 * B, null]]],
    ['$5 MILLIONS', 'unreadable'],
    // Qualifiers on either side
    ['at least $5 million or more', [[5 * M, 'atLeast']]],
    ['nearly $5 million or more', [[5 * M, 'unknown']]],
    ['> $5 million', [[5 * M, 'atLeast']]],
    ['≤ $5 million', [[5 * M, 'atMost']]],
    ['a $5,000 maximum fine', [[500_000, 'atMost']]],
    ['The fine is $500 (max.)', [[50_000, 'atMost']]],
    ['$265 million (2025 estimate)', [[265 * M, 'approx']]],
    ['$265 million (unaudited)', [[265 * M, null]]],
    // Nested parentheses. unsure: whether the outer "(" makes it negative.
    ['($5,000 (estimated))', [[500_000, 'approx']]],
    ['($5,000) (estimated)', [[-500_000, 'approx']]],
    ['(approximately $5,000)', [[500_000, 'approx']]],
    // Ranges with one scaled end
    [
      '$5 to 10 million dollars',
      [
        [5 * M, 'atLeast'],
        [10 * M, 'atMost'],
      ],
    ],
    ['$5 million to $10', 'unreadable'],
    [
      '$5 to $10 billion',
      [
        [5 * B, 'atLeast'],
        [10 * B, 'atMost'],
      ],
    ],
    // unsure: a natural range the grammar cannot scale, so it is unreadable.
    ['$500,000 to $1.2 million', 'unreadable'],
    ['between $5 million and the city share', 'unreadable'],
    // Negative ranges
    ['-$5 to -$10 million', 'unreadable'],
    ['($5)-($10) million', 'unreadable'],
    ['$-5 - $10', 'unreadable'],
    // Currency suffix forms
    ['5 million USD', [[5 * M, null]]],
    [
      '1,250,000 USD to 2,000,000 USD',
      [
        [125_000_000, 'atLeast'],
        [200_000_000, 'atMost'],
      ],
    ],
    [
      'USD 5 to USD 10 million',
      [
        [5 * M, 'atLeast'],
        [10 * M, 'atMost'],
      ],
    ],
    [
      '5 dollars to 10 dollars',
      [
        [500, 'atLeast'],
        [1_000, 'atMost'],
      ],
    ],
    // Figures in headings
    ['## $5 Million Grant Approved', [[5 * M, null]]],
    ['GRANT: $5M', [[5 * M, null]]],
    // Two figures in one sentence, one qualified
    [
      'about $5 million for roads and $3 million for drainage',
      [
        [5 * M, 'approx'],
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
    ['$５', 'unreadable'],
    ['５ million dollars', 'unreadable'],
    ['−$5,000', [[-500_000, null]]],
    [
      '$5,000 – $10,000',
      [
        [500_000, 'atLeast'],
        [1_000_000, 'atMost'],
      ],
    ],
    [
      '$5,000—$10,000',
      [
        [500_000, 'atLeast'],
        [1_000_000, 'atMost'],
      ],
    ],
    [
      'Between $5,000 And $10,000',
      [
        [500_000, 'atLeast'],
        [1_000_000, 'atMost'],
      ],
    ],
    // A bare number before a range connector
    ['from 2 to $5 per page', [[500, 'unknown']]],
    // unsure: a fund number and a dash read as a range. A false flag.
    ['Fund 201 - $25,000', [[2_500_000, 'unknown']]],
    ['The council voted 7-2 to spend $5 million.', [[5 * M, null]]],
    ['In 2024, $5 million was spent.', [[5 * M, null]]],
    // unsure: "grew ... to" is not change wording, so a year reads as a
    // range low end. A false flag.
    ['The fund grew in 2025 to $5 million.', [[5 * M, 'unknown']]],
    // Change wording that does not touch the first amount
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
        [31 * M, null],
        [55 * M, 'approx'],
      ],
    ],
  ])('%j reads as %j', (text, expected) => {
    expect(read(text)).toEqual(expected)
  })

  test('a range inside a table is not exact', () => {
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
    expect(amountMatchesText(250_000, table)).toBe(true)
  })

  test('the three real fixtures keep their exact figures', () => {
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
