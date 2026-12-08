import { describe, expect, test } from 'vitest'

import { HEAT_SIGNAL_MINIMUM_USD } from '../validators'
import type { HeatSignal, ReceiptDraft } from '../validators'
import { appearsInRecord } from './locators'
import { readMoney, sameValue, SCREENS_OFF, SCREENS_ON } from './money'
import type { Exact, MoneyOptions, Qualifier } from './money'
import { screenViolations } from './screens.fixture'
import { cleanDraft, TEST_DOCUMENT_TEXT } from './testDocument.fixture'
import {
  amountMatchesText,
  applySignalMinimums,
  checkDraft,
  recordFigures,
  unmatchedDollarFigures,
} from './validation'

// Review round 7. The money check has two tiers (top of money.ts).
// Tier 1 guarantees (G1 to G4) are tested as matrices built in code.
// Tier 2 screens (S1 to S11) are tested with Sol's cases and their
// neighbors, and by the property that screens only subtract.

// A written decimal, like "-1,250,000.50", as an Exact in cents.
function exact(decimal: string): Exact {
  const clean = decimal.replaceAll(',', '')
  const negative = clean.startsWith('-')
  const [whole, fraction = ''] = clean.replace('-', '').split('.')
  const units = BigInt(`${whole}${fraction}`)
  return { units: negative ? -units : units, exp: 2 - fraction.length }
}

// An Exact as a plain decimal in dollars, with no trailing zeros.
function show(value: Exact): string {
  let units = value.units
  let exp = value.exp - 2
  while (exp < 0 && units !== 0n && units % 10n === 0n) {
    units /= 10n
    exp += 1
  }
  if (units === 0n) return '0'
  if (exp >= 0) return (units * 10n ** BigInt(exp)).toString()
  const negative = units < 0n
  const digits = (negative ? -units : units).toString().padStart(1 - exp, '0')
  const point = digits.length + exp
  return `${negative ? '-' : ''}${digits.slice(0, point)}.${digits.slice(point)}`
}

type Reading = 'unreadable' | Array<[string, Qualifier | 'pair' | null]>

function reading(text: string, options: MoneyOptions = SCREENS_ON): Reading {
  const money = readMoney(text, options)
  if (money.unreadable.length > 0) return 'unreadable'
  return money.figures.map((figure) => [
    show(figure.value),
    figure.pair === null ? figure.qualifier : 'pair',
  ])
}

// Every case below that runs the whole check also lands here, so the
// screens-only-subtract property runs over it at the end of the file.
type Case = {
  record: string
  draft: ReceiptDraft
}
const CASES: Case[] = []

function record(line: string): string {
  return `${TEST_DOCUMENT_TEXT}\n${line}`
}

function bulletDraft(bullet: string): ReceiptDraft {
  return cleanDraft({ tldrBullets: [bullet] })
}

function draftCheck(
  recordLine: string,
  bullet: string,
  options: MoneyOptions = SCREENS_ON,
): string[] {
  const draft = bulletDraft(bullet)
  CASES.push({ record: record(recordLine), draft })
  return unmatchedDollarFigures(draft, record(recordLine), options)
}

function thresholdDraft(text: string, signal: HeatSignal): ReceiptDraft {
  return cleanDraft({
    headline: text,
    tldrBullets: [text],
    heatSignals: [signal],
    citizenHeatScore: 85,
    moneyImpact: { amountUsd: null, summary: text },
    videoBrief: {
      hook: 'A deal.',
      beats: [{ text: 'A deal.', citationIndex: 0 }],
      angle: null,
    },
  })
}

function keptSignals(
  recordText: string,
  draft: ReceiptDraft,
  options: MoneyOptions = SCREENS_ON,
): HeatSignal[] {
  CASES.push({ record: recordText, draft })
  return applySignalMinimums(draft.heatSignals, draft, recordText, options)
    .signals
}

function amountProblems(recordText: string, amountUsd: number): string[] {
  const draft = cleanDraft({ moneyImpact: { amountUsd, summary: 'A cost.' } })
  CASES.push({ record: recordText, draft })
  return checkDraft(draft, recordText).filter((problem) =>
    problem.includes('amountUsd'),
  )
}

describe('round 7: G1 what a money token is', () => {
  test("Sol's case: a U.S. dollars draft is money", () => {
    expect(
      draftCheck(
        'The fee is 100 U.S. dollars.',
        'The fee is 100,000 U.S. dollars.',
      ),
    ).toHaveLength(1)
    expect(
      draftCheck(
        'The fee is 100 U.S. dollars.',
        'The fee is 100 U.S. dollars.',
      ),
    ).toEqual([])
  })

  test("Sol's case: a fullwidth dollar sign is money", () => {
    expect(
      draftCheck('The fee is $100.', 'The fee is ＄100,000.'),
    ).toHaveLength(1)
    expect(draftCheck('The fee is $100.', 'The fee is ＄100.')).toEqual([])
  })

  test('fullwidth and math digits read as plain digits', () => {
    expect(reading('＄１００')).toEqual([['100', null]])
    expect(reading('$𝟓 million')).toEqual([['5000000', null]])
    expect(reading('５ dollars')).toEqual([['5', null]])
  })

  test("Sol's case: US $ is one mark, so the qualifier stays", () => {
    expect(reading('up to US $5 million')).toEqual([['5000000', 'atMost']])
    expect(reading('up to U.S. $5 million')).toEqual([['5000000', 'atMost']])
  })

  test("Sol's case: two marked amounts with one scale word are unreadable", () => {
    const line =
      'The fee rose from $1 to $5 million. The old fee was one dollar.'
    expect(reading(line)).toBe('unreadable')
    expect(
      draftCheck(line, 'The fee rose from $1 million to $5 million.'),
    ).not.toEqual([])
  })

  test('a shared scale is a stated convention', () => {
    expect(reading('$5-10 million', SCREENS_OFF)).toEqual([
      ['5000000', null],
      ['10000000', null],
    ])
    expect(reading('5 to 10 million dollars', SCREENS_OFF)).toEqual([
      ['5000000', null],
      ['10000000', null],
    ])
    expect(reading('$500,000 to $1 million', SCREENS_OFF)).toEqual([
      ['500000', null],
      ['1000000', null],
    ])
    expect(reading('$500 to $1 million')).toBe('unreadable')
  })
})

describe('round 7: G2 sign', () => {
  test("Sol's case: a spaced Unicode minus is a minus", () => {
    expect(reading('− $5,000', SCREENS_OFF)).toEqual([['-5000', null]])
    expect(reading('−$5,000', SCREENS_OFF)).toEqual([['-5000', null]])
    expect(
      draftCheck('The fund ended at − $5,000.', 'The fund ended at $5,000.'),
    ).toHaveLength(1)
  })

  test('a spaced ASCII hyphen is a separator', () => {
    expect(reading('Paving - $250,000', SCREENS_OFF)).toEqual([
      ['250000', null],
    ])
  })

  test('attached minus forms', () => {
    for (const text of ['-$5,000', '$-5,000', '$ -5,000', '-5,000 dollars']) {
      expect(reading(text, SCREENS_OFF)).toEqual([['-5000', null]])
    }
  })

  test("Sol's case: Louisiana restates amounts in parentheses", () => {
    const line =
      'The parish shall pay Two Hundred Fifty Thousand ($250,000.00) Dollars.'
    expect(reading(line)).toEqual([['250000', null]])
    expect(draftCheck(line, 'The parish pays $250,000.')).toEqual([])
    expect(draftCheck(line, 'The parish is at -$250,000.')).toHaveLength(1)
    expect(reading('($250,000.00) Dollars')).toEqual([['250000', null]])
    expect(reading('Fifty Thousand ( $50,000 )')).toEqual([['50000', null]])
  })

  test("Sol's case: parentheses in prose leave the sign unknown", () => {
    expect(reading('The fund lost ( $5,000 ).')).toEqual([['5000', 'unknown']])
    expect(reading('The fund lost ($5,000).')).toEqual([['5000', 'unknown']])
    expect(
      draftCheck('The fund lost ( $5,000 ).', 'The fund lost $5,000.'),
    ).toHaveLength(1)
  })

  test('a parenthesized table cell is negative', () => {
    const table = [
      'Revenue $ 500,000',
      'Refunds (100,000)',
      'Total net $ 400,000',
    ].join('\n')
    expect(amountMatchesText(-100_000, table)).toBe(true)
    expect(amountMatchesText(100_000, table)).toBe(false)
  })

  test("Sol's case: an unmatched parenthesis is not a cell", () => {
    const table = [
      'Cash held $ 100,000',
      'Paving (250,000',
      'Total cash $ 350,000',
    ].join('\n')
    expect(amountMatchesText(250_000, table)).toBe(false)
    expect(draftCheck(table, 'Paving costs $250,000.')).toHaveLength(1)
  })
})

describe('round 7: G3 value in exact decimals', () => {
  test("Sol's case: amountUsd 90071992547409.9 is not .91", () => {
    const line = 'The bond is $90,071,992,547,409.91.'
    expect(amountProblems(record(line), 90071992547409.9)).toHaveLength(1)
    expect(
      amountProblems(
        record('The bond is $90,071,992,547,409.90.'),
        90071992547409.9,
      ),
    ).toEqual([])
  })

  test("Sol's case: $999,999.9999999999999 is under $1 million", () => {
    const line = 'A tax break of $999,999.9999999999999.'
    const draft = thresholdDraft(
      'A tax break of $999,999.9999999999999.',
      'tax_break_over_1m',
    )
    expect(keptSignals(line, draft)).toEqual([])
  })

  test("Sol's case: amountUsd 1e307 is a draft error, not a throw", () => {
    expect(() => amountProblems(record('A fee of $5.'), 1e307)).not.toThrow()
    expect(amountProblems(record('A fee of $5.'), 1e307)).toHaveLength(1)
  })

  test('amountUsd past the safe-integer limit in cents is a draft error', () => {
    expect(
      amountProblems(record('A fee of $90,071,992,547,410.'), 90071992547410),
    ).toHaveLength(1)
  })
})

describe('round 7: G4 evidence boundaries', () => {
  test("Sol's cases", () => {
    expect(
      appearsInRecord('.5% of the price', 'A fee of 1.5% of the price.'),
    ).toBe(false)
    expect(
      appearsInRecord(
        '$1,250,000 was lost',
        'The fund ended -$1,250,000 was lost.',
      ),
    ).toBe(false)
    expect(
      appearsInRecord('The council voted 7', 'The council voted 7-2.'),
    ).toBe(false)
  })

  test('honest quotes still pass', () => {
    const text =
      'The board paid $1,250,000 for a cost-sharing agreement at 5%. The vote was 7-2 in a cost-sharing deal.'
    expect(appearsInRecord('$1,250,000 for a cost-sharing', text)).toBe(true)
    expect(appearsInRecord('agreement at 5%.', text)).toBe(true)
    expect(appearsInRecord('cost-sharing agreement', text)).toBe(true)
    expect(appearsInRecord('The vote was 7-2', text)).toBe(true)
    expect(appearsInRecord('7-2 in a cost-sharing', text)).toBe(true)
    // A hyphen between two letters is a boundary. This is allowed.
    expect(appearsInRecord('sharing agreement', text)).toBe(true)
  })
})

describe('round 7: S1 negation with a comparator', () => {
  test.each([
    'The contract did not go over $5 million.',
    'The cost will not be under $5 million.',
    "The cost didn't go above $5 million.",
    'The bid never came in below $5 million.',
    'It cannot run more than $5 million.',
  ])('%s is unknown', (text) => {
    expect(reading(text)).toEqual([['5000000', 'unknown']])
  })

  test.each([
    ['The council did not approve the $5 million contract.', null],
    ['It will cost no more than $5 million.', 'atMost'],
    ['It will cost not less than $5 million.', 'atLeast'],
    ['A not-to-exceed amount of $5 million.', 'atMost'],
  ])('%s stays %s', (text, qualifier) => {
    expect(reading(text)).toEqual([['5000000', qualifier]])
  })
})

describe('round 7: S2 lead-ins', () => {
  test.each<[string, Qualifier]>([
    ['up to a total of $5 million', 'atMost'],
    ['a not-to-exceed amount of $306,245.31', 'atMost'],
    ['at least the sum of $5 million', 'atLeast'],
    ['about an amount of $5 million', 'about'],
    ['up to the amount of $5 million', 'atMost'],
    ['up to a maximum of $5 million', 'atMost'],
    ['not to exceed amount of $5 million', 'atMost'],
    ['more than total of $5 million', 'moreThan'],
  ])('%s is %s', (text, qualifier) => {
    expect(reading(text)[0]).toEqual([expect.any(String), qualifier])
  })

  test('a lead-in alone qualifies nothing', () => {
    expect(reading('a total of $5 million')).toEqual([['5000000', null]])
  })
})

describe('round 7: S3 after forms', () => {
  test.each([
    '$1 million per fiscal year or less',
    '$12.00 per linear foot of frontage, whichever is less',
    '$5 million for each phase or more',
    '$5 million per lot or fewer',
    '$5 million for the work or greater',
    '$5 million in all, whichever is greater',
  ])('%s is unknown', (text) => {
    expect(reading(text)[0]?.[1]).toBe('unknown')
  })

  test('a listed phrase right after still classes the figure', () => {
    expect(reading('$5 million or less')).toEqual([['5000000', 'atMost']])
  })
})

describe('round 7: S4 symbols', () => {
  test.each(['≤', '≥', '<', '>', '~', '≈', '±'])(
    '%s makes it unknown',
    (symbol) => {
      expect(reading(`${symbol}$5 million`)).toEqual([['5000000', 'unknown']])
      expect(reading(`${symbol} $5 million`)).toEqual([['5000000', 'unknown']])
      expect(reading(`cost${symbol}$5 million`)).toEqual([
        ['5000000', 'unknown'],
      ])
    },
  )
})

describe('round 7: S5 pairs', () => {
  test("Sol's cases", () => {
    expect(reading('$5,000 through (about) $10,000')).toEqual([
      ['5000', 'unknown'],
      ['10000', 'unknown'],
    ])
    expect(reading('$5,000 to about 10,000')).toEqual([['5000', 'unknown']])
    expect(reading('$5,000 to $10,00', SCREENS_OFF)).toBe('unreadable')
    expect(readMoney('$5,000 to $10,00').figures[0].qualifier).toBe('unknown')
  })

  test('a bare number within four words after a connector', () => {
    expect(reading('$5,000 to the 2027 budget')).toEqual([['5000', 'unknown']])
    expect(reading('$5,000 to fund the work in 2027')).toEqual([['5000', null]])
  })
})

describe('round 7: S6 the zone has no character cap', () => {
  test("Sol's case: 205 dot leaders", () => {
    expect(reading(`The limit${'.'.repeat(205)} $5,000`)).toEqual([
      ['5000', 'unknown'],
    ])
    expect(reading(`The limit ${'_'.repeat(400)} $5,000`)).toEqual([
      ['5000', 'unknown'],
    ])
    expect(reading(`The limit ${'-'.repeat(400)} $5,000`)).toEqual([
      ['5000', 'unknown'],
    ])
  })

  test('a phrase before leaders still claims the figure', () => {
    expect(reading(`Up to${'.'.repeat(120)} $5,000`)).toEqual([
      ['5000', 'atMost'],
    ])
  })
})

describe('round 7: S7 tables', () => {
  const table = [
    'Cash held for protested taxes $ 2,859,000',
    'Cash held in escrow-overpaid taxes 343,996',
    'Cash available for disbursement to taxing bodies 4,039,203',
    'Total cash available for settlements $ 7,242,199',
  ]

  test('the table proves its cells', () => {
    expect(amountMatchesText(343_996, table.join('\n'))).toBe(true)
  })

  test("Sol's case: (estimated) on its own line after the total", () => {
    const text = [...table, '(estimated)'].join('\n')
    expect(amountMatchesText(343_996, text)).toBe(false)
    expect(
      recordFigures(text).some((figure) =>
        sameValue(figure.value, exact('343996')),
      ),
    ).toBe(false)
  })

  test('a qualified $ cell in the block proves nothing either', () => {
    const text = [
      'Cash held for protested taxes approximately $ 2,859,000',
      ...table.slice(1),
    ].join('\n')
    expect(amountMatchesText(343_996, text)).toBe(false)
  })

  test('a 166 KB block of 8,000 marked rows reads in under five seconds', () => {
    const rows = Array.from(
      { length: 8_000 },
      (_, index) =>
        `Line item number ${index} paid $ ${(index % 900) + 100},000`,
    )
    const text = rows.join('\n')
    expect(text.length).toBeGreaterThan(160_000)
    const started = performance.now()
    recordFigures(text)
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe('round 7: S8 labels', () => {
  test("Sol's case: fund in prose is not a label", () => {
    expect(
      reading('The project will fund 100,000–$250,000 in grants.'),
    ).not.toEqual([['250000', null]])
    expect(
      readMoney(
        'The project will fund 100,000–$250,000 in grants.',
      ).figures.every((figure) => figure.qualifier !== null),
    ).toBe(true)
  })

  test('a capitalized label word that starts its line', () => {
    expect(reading('Fund 201 - $25,000')).toEqual([['25000', null]])
    expect(reading('Intro\nAccount 4410 - $9,500')).toEqual([['9500', null]])
    expect(reading('the fund 201 - $25,000')[0]?.[1]).toBe('unknown')
    expect(reading('Fund 2,010 - $25,000')[0]?.[1]).toBe('unknown')
    expect(reading('Fund 201-$25,000')).toBe('unreadable')
  })
})

describe('round 7: S9 the year exception is gone', () => {
  test("Sol's case", () => {
    expect(reading('Bids came in 2025 to $3,000 each.')).toEqual([
      ['3000', 'unknown'],
    ])
  })
})

describe('round 7: S10 between', () => {
  test.each([
    'an agreement between the parish and Acme for $50,000',
    'repave Main Street between First and Fifth Avenue for $50,000',
    '$50,000 to repave Main Street between First and Fifth Avenue.',
  ])('%s stays exact', (text) => {
    expect(reading(text)).toEqual([['50000', null]])
  })

  test('the fixture keeps its original wording and verifies', () => {
    expect(TEST_DOCUMENT_TEXT).toContain(
      'of $1,250,000 to repave Main Street between First and Fifth Avenue.',
    )
    expect(checkDraft(cleanDraft(), TEST_DOCUMENT_TEXT)).toEqual([])
  })

  test.each([
    'between about $5 million and $10 million',
    'between 5 and $10 million',
  ])('%s stays non-exact', (text) => {
    expect(
      readMoney(text).figures.every((figure) => figure.qualifier !== null),
    ).toBe(true)
  })

  test('a date range after a figure stays exact', () => {
    expect(
      reading('a gap of $5 million between the 2024 and 2025 budgets'),
    ).toEqual([['5000000', null]])
    expect(
      reading(
        'districts saw a $49.3 million increase in property insurance costs between 2021-22 and 2024-25',
      ),
    ).toEqual([['49300000', null]])
    expect(
      reading('Between 2021-22 and 2024-25, insurance rose $49.3 million.'),
    ).toEqual([['49300000', null]])
  })
})

describe('round 7: S11 a claimed phrase belongs to its own figure', () => {
  test("Sol's case: a Baton Rouge Metro Council agenda form", () => {
    expect(
      reading(
        'an increase of $10,230.12 for a revised not-to-exceed amount of $306,245.31',
      ),
    ).toEqual([
      ['10230.12', null],
      ['306245.31', 'atMost'],
    ])
  })

  test('$5 million to about $10 million stays non-exact on both sides', () => {
    expect(reading('$5 million to about $10 million')).toEqual([
      ['5000000', 'unknown'],
      ['10000000', 'unknown'],
    ])
  })
})

// Round 7b. Two rules were too strict and hid true receipts.

describe('round 7b: S5 walks skip words only', () => {
  test('ordinary prose after a connector stays exact', () => {
    expect(reading('$3,982,500 to the FY 25/26 budget')).toEqual([
      ['3982500', null],
    ])
    expect(reading('$2 million to District 4')).toEqual([['2000000', null]])
    expect(reading('$5,000 to Ward 3 through the program')).toEqual([
      ['5000', null],
    ])
  })

  test('a number the walk reaches, or a mark in four words, is unknown', () => {
    expect(reading('$5,000 to about 10,000')).toEqual([['5000', 'unknown']])
    expect(reading('$5,000 through (about) $10,000')).toEqual([
      ['5000', 'unknown'],
      ['10000', 'unknown'],
    ])
    expect(readMoney('$5,000 to $10,00').figures[0].qualifier).toBe('unknown')
    expect(reading('$5 million to 10 million applicants')).toEqual([
      ['5000000', 'unknown'],
    ])
    expect(reading('$5 million to the 10 million applicants')).toEqual([
      ['5000000', 'unknown'],
    ])
    expect(reading('$5 million to as much as USD 7')).toEqual([
      ['5000000', 'unknown'],
      ['7', 'unknown'],
    ])
    // Over-strict, and a known limit: the walk reaches "3".
    expect(reading('$2 million to 3 contractors')).toEqual([
      ['2000000', 'unknown'],
    ])
    // "the" is a skip word, so the walk reaches "2026" too.
    expect(reading('$50,000 to the 2026 budget')).toEqual([
      ['50000', 'unknown'],
    ])
  })

  test('the same rule applies to a draft', () => {
    const line = 'The ordinance adds $3,982,500 to the budget.'
    expect(
      draftCheck(line, 'The ordinance adds $3,982,500 to the FY 25/26 budget.'),
    ).toEqual([])
    expect(
      draftCheck(line, 'The ordinance adds $3,982,500 to District 4.'),
    ).toEqual([])
    expect(
      draftCheck(line, 'The ordinance adds $3,982,500 to about 4,000,000.'),
    ).toHaveLength(1)
  })
})

describe('round 7b: G2 ordinance forms before the parentheses', () => {
  test('Louisiana ordinance forms are positive and exact', () => {
    expect(reading('Five Hundred Dollars ($500.00)')).toEqual([['500', null]])
    expect(
      reading('Fifty Thousand and No/100 ($50,000.00) Dollars'),
    ).toEqual([['50000', null]])
    expect(
      reading('Fifty Thousand and 00/100 Dollars ($50,000.00)'),
    ).toEqual([['50000', null]])
    expect(reading('Fifty Thousand and No/100 ($50,000.00)')).toEqual([
      ['50000', null],
    ])
    expect(reading('Five Hundred Dollars and No Cents ($500.00)')).toEqual([
      ['500', null],
    ])
    const line = 'The fee is Five Hundred Dollars ($500.00).'
    expect(draftCheck(line, 'The fee is $500.')).toEqual([])
  })

  test('any other word before the parentheses leaves the sign unknown', () => {
    expect(reading('The balance was ($5,000)')).toEqual([['5000', 'unknown']])
  })

  test('a table cell is still negative', () => {
    const table = [
      'Revenue $ 600,000',
      'Paving (250,000)',
      'Total net $ 350,000',
    ].join('\n')
    expect(amountMatchesText(-250_000, table)).toBe(true)
    expect(amountMatchesText(250_000, table)).toBe(false)
  })
})

// Tier 1 matrices.

const PREFIXES = ['$', 'US$', 'US $', 'U.S. $', 'U.S.$', 'USD ', 'USD']
const SUFFIXES = [' dollars', ' dollar', ' US dollars', ' U.S. dollars', ' USD']
// Each number form and the value it reads as, or null when unreadable.
const NUMBERS: Array<[string, string | null]> = [
  ['5', '5'],
  ['12.50', '12.5'],
  ['1250', '1250'],
  ['1,250', '1250'],
  ['1,250,000', '1250000'],
  ['0.016', '0.016'],
  ['999,999.99', '999999.99'],
  ['1,25', null],
  ['12,50,000', null],
  ['1250,000', null],
  ['1,2500', null],
  ['1 250', null],
]
const SCALES: Array<[string, number | null]> = [
  ['', 0],
  [' thousand', 3],
  [' million', 6],
  ['-million', 6],
  ['million', 6],
  [' billion', 9],
  [' trillion', 12],
  ['K', 3],
  ['k', 3],
  ['M', 6],
  ['B', 9],
  ['mm', 6],
  [' mln', 6],
  [' bn', 9],
  [' tn', 12],
  [' k', null],
  [' millon', null],
  [' mill', null],
]

// A sign form wraps a token. `sign` is what the spec says the result is.
type SignForm = {
  name: string
  wrap: (mark: string, number: string, scale: string, suffix: string) => string
  sign: 'plus' | 'minus' | 'unknown' | 'unreadable'
  prefixOnly?: boolean
  suffixOnly?: boolean
}
const SIGN_FORMS: SignForm[] = [
  { name: 'none', wrap: (m, n, s, x) => `${m}${n}${s}${x}`, sign: 'plus' },
  {
    name: 'minus first',
    wrap: (m, n, s, x) => `-${m}${n}${s}${x}`,
    sign: 'minus',
  },
  {
    name: 'minus after the mark',
    wrap: (m, n, s) => `${m}-${n}${s}`,
    sign: 'minus',
    prefixOnly: true,
  },
  {
    name: 'Unicode minus',
    wrap: (m, n, s, x) => `−${m}${n}${s}${x}`,
    sign: 'minus',
  },
  {
    name: 'Unicode minus and a space',
    wrap: (m, n, s, x) => `− ${m}${n}${s}${x}`,
    sign: 'minus',
  },
  {
    name: 'spaced hyphen',
    wrap: (m, n, s, x) => `Paving - ${m}${n}${s}${x}`,
    sign: 'plus',
  },
  {
    name: 'number words before parentheses',
    wrap: (m, n, s, x) => `Five Thousand (${m}${n}${s}${x})`,
    sign: 'plus',
  },
  {
    name: 'number words before spaced parentheses',
    wrap: (m, n, s, x) => `Fifty ( ${m}${n}${s}${x} )`,
    sign: 'plus',
  },
  {
    name: 'Dollars after parentheses',
    wrap: (m, n, s) => `(${m}${n}${s}) Dollars`,
    sign: 'plus',
    prefixOnly: true,
  },
  {
    name: 'Dollars before parentheses',
    wrap: (m, n, s, x) => `Five Hundred Dollars (${m}${n}${s}${x})`,
    sign: 'plus',
  },
  {
    name: 'Cents before parentheses',
    wrap: (m, n, s, x) => `Five Dollars and No Cents (${m}${n}${s}${x})`,
    sign: 'plus',
  },
  {
    name: 'No/100 before parentheses',
    wrap: (m, n, s, x) => `Fifty and No/100 (${m}${n}${s}${x})`,
    sign: 'plus',
  },
  {
    name: '00/100 Dollars before parentheses',
    wrap: (m, n, s, x) => `Fifty and 00/100 Dollars (${m}${n}${s}${x})`,
    sign: 'plus',
  },
  {
    name: 'parentheses in prose',
    wrap: (m, n, s, x) => `It was (${m}${n}${s}${x}).`,
    sign: 'unknown',
  },
  {
    name: 'spaced parentheses in prose',
    wrap: (m, n, s, x) => `It was ( ${m}${n}${s}${x} ).`,
    sign: 'unknown',
  },
  {
    name: 'minus inside parentheses',
    wrap: (m, n, s, x) => `(-${m}${n}${s}${x})`,
    sign: 'unreadable',
  },
]

function scaled(value: string, scale: number): string {
  const step = exact(value)
  return show({ units: step.units, exp: step.exp + scale })
}

describe('round 7: Tier 1 matrix, mark × number × scale × sign', () => {
  const rows: Array<[string, Reading]> = []
  const marks = [
    ...PREFIXES.map((mark) => ({ prefix: mark, suffix: '' })),
    ...SUFFIXES.map((mark) => ({ prefix: '', suffix: mark })),
  ]
  for (const { prefix, suffix } of marks) {
    for (const [number, value] of NUMBERS) {
      for (const [scale, power] of SCALES) {
        for (const form of SIGN_FORMS) {
          if (form.prefixOnly && prefix === '') continue
          if (form.suffixOnly && suffix === '') continue
          const text = form.wrap(prefix, number, scale, suffix)
          if (value === null || power === null || form.sign === 'unreadable') {
            rows.push([text, 'unreadable'])
            continue
          }
          const magnitude = scaled(value, power)
          const signed =
            form.sign === 'minus' && magnitude !== '0'
              ? `-${magnitude}`
              : magnitude
          rows.push([
            text,
            [[signed, form.sign === 'unknown' ? 'unknown' : null]],
          ])
        }
      }
    }
  }

  test(`${rows.length} rows read as the spec says, with screens off`, () => {
    const wrong = rows.filter(
      ([text, expected]) =>
        JSON.stringify(reading(text, SCREENS_OFF)) !== JSON.stringify(expected),
    )
    expect(
      wrong.slice(0, 10).map(([text, expected]) => ({
        text,
        expected,
        got: reading(text, SCREENS_OFF),
      })),
    ).toEqual([])
    expect(rows.length).toBeGreaterThan(10_000)
  })

  test('screens never change a value or make one readable', () => {
    for (const [text] of rows) {
      const on = readMoney(text, SCREENS_ON)
      const off = readMoney(text, SCREENS_OFF)
      expect(on.unreadable).toEqual(off.unreadable)
      expect(on.figures.map((figure) => show(figure.value))).toEqual(
        off.figures.map((figure) => show(figure.value)),
      )
    }
  })
})

describe('round 7: Tier 1 matrix, token × the character before and after', () => {
  // Readable tokens and their values.
  const tokens: Array<[string, string]> = []
  for (const mark of PREFIXES) {
    for (const [number, value] of NUMBERS.slice(0, 5)) {
      for (const [scale, power] of SCALES.slice(0, 10)) {
        const magnitude = scaled(value!, power!)
        tokens.push([`${mark}${number}${scale}`, magnitude])
        tokens.push([`-${mark}${number}${scale}`, `-${magnitude}`])
      }
    }
  }
  for (const mark of SUFFIXES) {
    for (const [number, value] of NUMBERS.slice(0, 5)) {
      for (const [scale, power] of SCALES.slice(0, 7)) {
        const magnitude = scaled(value!, power!)
        tokens.push([`${number}${scale}${mark}`, magnitude])
        tokens.push([`-${number}${scale}${mark}`, `-${magnitude}`])
      }
    }
  }
  const CLASSES = [
    'a',
    'Z',
    '7',
    '.',
    ',',
    '-',
    '/',
    ':',
    '%',
    '(',
    ')',
    ' ',
    '\n',
    '',
  ]
  const isDigit = (character: string) => /^[0-9]$/.test(character)

  test(`${tokens.length} tokens × ${CLASSES.length} × ${CLASSES.length} contexts give the full value or unreadable`, () => {
    const wrong: unknown[] = []
    let checked = 0
    for (const [token, value] of tokens) {
      const signed = token.startsWith('-')
      for (const before of CLASSES) {
        // A digit or a dash glued to a token that starts with a digit or a
        // sign makes one longer number or a pair. Those are other tokens.
        if (isDigit(before) && (isDigit(token[0]) || signed)) continue
        if (before === '-' && signed) continue
        for (const after of CLASSES) {
          if (isDigit(after) && isDigit(token[token.length - 1])) continue
          // "USD" glued to what follows is another token: "USDA" is a word,
          // and "USD7" is a mark on 7.
          if (/USD$/.test(token) && /^[a-zA-Z0-9]$/.test(after)) continue
          checked += 1
          const text = `${before}${token}${after}`
          const money = readMoney(text, SCREENS_OFF)
          if (money.unreadable.length > 0) continue
          const expected =
            before === '-' ? (value === '0' ? '0' : `-${value}`) : value
          const unknownAllowed = before === '('
          const ok =
            money.figures.length === 1 &&
            show(money.figures[0].value) === expected &&
            (money.figures[0].qualifier === null ||
              (unknownAllowed && money.figures[0].qualifier === 'unknown'))
          if (!ok) {
            wrong.push({
              text,
              expected,
              got: money.figures.map((figure) => [
                show(figure.value),
                figure.qualifier,
              ]),
            })
          }
        }
      }
    }
    expect(wrong.slice(0, 10)).toEqual([])
    expect(checked).toBeGreaterThan(50_000)
  })
})

describe('round 7: Tier 1 matrix, evidence boundaries', () => {
  const TOKENS = [
    '$1,250,000',
    '1.5%',
    '7-2',
    '-$5,000',
    '2023-2024',
    '10:30',
    '1/2',
    '$5',
    '12.50',
    '$12.50',
  ]
  // What can sit glued to the front of a token and make it part of a
  // longer one, by what the token starts with.
  const leftOf = (token: string) =>
    /^[0-9]/.test(token)
      ? ['-', '−', '$', '.', ',', '/', ':', "'", '1.', '1,', '1-', '1/', '1:']
      : token.startsWith('$')
        ? ['-', '−', '1-']
        : ['1']
  const RIGHT = ['%', '.5', ',000', '-2', '/3', ':00', '-$5']

  const cases: Array<[string, string, boolean]> = []
  for (const token of TOKENS) {
    for (const left of leftOf(token)) {
      cases.push([token, `Noted ${left}${token} here.`, false])
    }
    if (/[0-9]$/.test(token)) {
      for (const right of RIGHT) {
        cases.push([token, `Noted ${token}${right} here.`, false])
      }
    }
    // Honest neighbors.
    cases.push([token, `Noted ${token} here.`, true])
    cases.push([token, `Noted (${token}) here.`, true])
    cases.push([token, `${token}. Noted.`, true])
    cases.push([`Noted ${token}`, `Noted ${token}. Next.`, true])
    cases.push([`Noted ${token}.`, `Noted ${token}. Next.`, true])
    cases.push([`${token} here`, `Noted ${token} here.`, true])
  }

  test(`${cases.length} embeddings`, () => {
    const wrong = cases.filter(
      ([quote, text, found]) => appearsInRecord(quote, text) !== found,
    )
    expect(wrong).toEqual([])
  })
})

describe('round 7: Tier 1 matrix, decimal edges', () => {
  const DIGITS = '12345678901234567890'

  test('1 to 20 decimal places', () => {
    for (let places = 1; places <= 20; places += 1) {
      const written = `1.${DIGITS.slice(0, places)}`
      const line = `A rate of $${written} per unit.`
      expect(draftCheck(line, `A rate of $${written} per unit.`)).toEqual([])
      // One step off in the last place.
      const last = Number(written[written.length - 1])
      const off = `${written.slice(0, -1)}${(last + 1) % 10}`
      expect(draftCheck(line, `A rate of $${off} per unit.`)).toHaveLength(1)
      // Rounded half away from zero to one place less.
      if (places >= 2) {
        const value = exact(written)
        const step = 10n
        const rounded = (value.units * 2n + step) / (2n * step)
        const draft = show({ units: rounded, exp: value.exp + 1 })
        const padded = draft.includes('.')
          ? draft.padEnd(places + 1, '0')
          : `${draft}.${'0'.repeat(places - 1)}`
        expect(
          draftCheck(line, `A rate of $${padded} per unit.`),
          `${written} -> ${padded}`,
        ).toEqual([])
      }
      expect(amountProblems(record(line), Number(written)).length).toBe(
        places <= 2 ? 0 : 1,
      )
    }
  })

  test('values near every threshold, inclusive at the threshold', () => {
    for (const [signal, minimum] of Object.entries(HEAT_SIGNAL_MINIMUM_USD)) {
      const threshold = exact(String(minimum))
      const values = [
        exact(String(minimum)),
        { units: threshold.units + 1n, exp: 0 },
        { units: threshold.units - 1n, exp: 0 },
      ]
      for (let places = 3; places <= 20; places += 1) {
        values.push({
          units: threshold.units * 10n ** BigInt(places - 2) - 1n,
          exp: 2 - places,
        })
      }
      for (const value of values) {
        const text = `A deal of $${show(value)}.`
        const kept = keptSignals(
          text,
          thresholdDraft(text, signal as HeatSignal),
        )
        const exp = Math.min(value.exp, threshold.exp)
        const atLeast =
          value.units * 10n ** BigInt(value.exp - exp) >=
          threshold.units * 10n ** BigInt(threshold.exp - exp)
        expect([text, kept.length]).toEqual([text, atLeast ? 1 : 0])
      }
    }
  })

  test('values near the safe-integer limit', () => {
    const line = (value: string) => record(`The bond is $${value}.`)
    expect(
      amountProblems(line('90,071,992,547,409.90'), 90071992547409.9),
    ).toEqual([])
    expect(
      amountProblems(line('-90,071,992,547,409.90'), -90071992547409.9),
    ).toEqual([])
    expect(
      amountProblems(line('90,071,992,547,409.91'), 90071992547409.91),
    ).toHaveLength(1)
    // Past the limit: 9,007,199,254,740,998 cents.
    expect(
      amountProblems(line('90,071,992,547,409.98'), 90071992547409.98),
    ).toHaveLength(1)
    expect(
      amountProblems(line('90,071,992,547,410'), 90071992547410),
    ).toHaveLength(1)
    expect(amountProblems(line('5'), Number.MAX_VALUE)).toHaveLength(1)
    expect(amountProblems(line('5'), 1e-7)).toHaveLength(1)
  })
})

// The property that makes a screen a screen (screens.fixture.ts).

function assertScreensSubtract(each: Case) {
  expect(screenViolations(each)).toEqual([])
}

function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

describe('round 7: screens only subtract', () => {
  test('every case in this file', () => {
    expect(CASES.length).toBeGreaterThan(100)
    for (const each of CASES) assertScreensSubtract(each)
  })

  test('random record and draft pairs', () => {
    const random = seededRandom(20261207)
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]
    const FIGURES = [
      '$1,250,000',
      '$5 million',
      '$999,999.99',
      '$1,000,000',
      '$100,000',
      '$99,999',
      '5 million dollars',
      'USD 750,000',
      '$1.25 million',
      '($5,000)',
      '-$5,000',
      '$2.5 billion',
      '$12.50',
      '＄100,000',
      '100,000 U.S. dollars',
    ]
    const BEFORE = [
      '',
      'about ',
      'up to ',
      'at least ',
      'more than ',
      'not more than ',
      'nearly ',
      'did not go over ',
      'between ',
      'Fund 201 - ',
      'up to a total of ',
      '~',
      'Two Hundred Thousand ',
      'the cap of ',
    ]
    const AFTER = [
      '',
      ' or more',
      ' or less',
      ' to $10 million',
      '-2 million',
      ' and $3 million',
      ' per year or less',
      ' (estimated)',
      ' whichever is less',
      ' through about $8 million',
      ' Dollars',
    ]
    const FILLER = ['The parish paid', 'A contract for', 'Bids of', 'Costs hit']
    const piece = () =>
      `${pick(FILLER)} ${pick(BEFORE)}${pick(FIGURES)}${pick(AFTER)}.`
    for (let round = 0; round < 1_500; round += 1) {
      const recordText = [piece(), piece(), piece()].join(
        pick(['\n', ' ', '\n\n']),
      )
      const draftText =
        random() < 0.6 ? piece() : pick(recordText.split(/\n| (?=[A-Z])/))
      const figures = readMoney(recordText, SCREENS_OFF).figures
      const amount =
        figures.length > 0 && random() < 0.7
          ? Number(show(pick(figures).value))
          : null
      const draft = cleanDraft({
        headline: draftText,
        tldrBullets: [draftText],
        heatSignals: ['contract_over_100k', 'tax_break_over_1m'],
        citizenHeatScore: 85,
        moneyImpact: { amountUsd: amount, summary: draftText },
        whoIsAffected: null,
        nextDeadline: { date: null, action: null },
        videoBrief: {
          hook: 'A deal.',
          beats: [{ text: 'A deal.', citationIndex: 0 }],
          angle: null,
        },
      })
      assertScreensSubtract({ record: recordText, draft })
    }
  })
})
