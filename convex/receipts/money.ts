import {
  codePointAt,
  codePointBefore,
  foldForMatch,
  isDigit,
  isWordCharacter,
} from './quotes'

// Reading dollar figures out of text. All pure.
//
// What the money check guarantees (round 6). Code cannot read English, so
// it promises only these lines and keeps them. Everything else is the
// reviewer model's job.
//   C1 Value. Every dollar figure in reader-facing text, and amountUsd,
//      equals a figure written in the record, or is that figure rounded by
//      the stated rule (validation.ts), with the same sign. Money-like text
//      code cannot read whole flags the draft.
//   C2 Exact amounts. amountUsd comes only from an exact record figure:
//      marked as money (or a table cell its column total proves), in whole
//      cents, not one of a pair, with no qualifier and no risk word in its
//      zone.
//   C3 Qualifiers kept. A record figure with a qualifier code knows matches
//      draft text only when the draft uses a qualifier of the same class at
//      the same value. No rounding. A figure with a qualifier code cannot
//      classify is "unknown" and matches nothing.
//   C4 Pairs kept. Two figures joined by a connector, a range or a change
//      over time, match draft text only as the same two values in the same
//      order.
//   C5 Thresholds. A threshold signal stays only when the draft figure and
//      the record figure it matched both prove the minimum.
//   C6 Evidence. A quote or supporting passage matches the record inside
//      one segment and on token boundaries (quotes.ts, locators.ts).
// Left to the reviewer: who paid whom, whether a figure is a rate or a
// total, a qualifier outside the zone, a misspelled qualifier word, and a
// non-dollar table row that completes a column sum.
//
// When code is unsure, a figure is "unknown" or unreadable. That can flag a
// draft. It can never pass one.
//
// One money expression, in order: an optional "(" or "-", a currency mark
// ("$", "US$", "USD"), an optional "-", digits ("1,250,000" or "1250000")
// with optional decimals, an optional scale word, an optional "dollars" or
// "USD" suffix (the only mark a number without a prefix can have), an
// optional rate ("-a-year", " per month"), the ")" that closes the "(",
// then a boundary. Anything that starts like money and does not end on a
// boundary is unreadable, and gives no figure at all.

export type QualifierClass =
  'about' | 'nearly' | 'atLeast' | 'moreThan' | 'atMost' | 'lessThan'
export type Qualifier = QualifierClass | 'unknown'

// A written value: units × 10^exp cents. exp is the step the writing
// rounds to, so "$6.3 million" is 63 × 10^7 and "$0.016" is 16 × 10^-1.
// Values compare exactly, at their written precision.
export type Exact = { units: bigint; exp: number }

export type DollarFigure = {
  text: string
  // Signed, for sizes and messages. Compare with `value`.
  cents: number
  value: Exact
  qualifier: Qualifier | null
  // Both values of a pair, in the order written, or null.
  pair: readonly [Exact, Exact] | null
  // Where the figure sits in moneyText(text).
  start: number
  end: number
}

const pow10 = (exp: number) => 10n ** BigInt(exp)

export function sameValue(a: Exact, b: Exact): boolean {
  const exp = Math.min(a.exp, b.exp)
  return a.units * pow10(a.exp - exp) === b.units * pow10(b.exp - exp)
}

// True when `record` rounded half away from zero to the step `draft` is
// written at gives `draft`.
export function roundsTo(record: Exact, draft: Exact): boolean {
  if (record.exp >= draft.exp) return sameValue(record, draft)
  const divisor = pow10(draft.exp - record.exp)
  const size = record.units < 0n ? -record.units : record.units
  const rounded = (size * 2n + divisor) / (2n * divisor)
  return (record.units < 0n ? -rounded : rounded) === draft.units
}

export const centsOf = (value: Exact) => Number(`${value.units}e${value.exp}`)

// Listed phrases, in one table. Each has a class, or "unknown" when the
// words qualify a figure in a way code will not classify. A space in a
// phrase also matches a hyphen ("not-to-exceed"), and the longest phrase
// wins, so "no less than" is at least, never "less than". A before phrase
// may be followed by "a", "an", or "the" and by parentheses: "nearly a $5
// million cost", "Paving (up to) 250,000".
const BEFORE_PHRASES: Record<Qualifier, readonly string[]> = {
  about: [
    'about',
    'approximately',
    'approx',
    'approx.',
    'around',
    'roughly',
    'an estimated',
    'estimated',
    'estimated at',
    'est',
    'est.',
    'circa',
    '~',
    '≈',
  ],
  nearly: ['nearly', 'almost', 'just under', 'just below'],
  atLeast: [
    'at least',
    'no less than',
    'not less than',
    'no fewer than',
    'a minimum of',
    'minimum of',
    'not under',
    'not below',
    '≥',
    '>=',
  ],
  moreThan: [
    'more than',
    'over',
    'above',
    'in excess of',
    'exceeding',
    'exceeds',
    'exceeded',
    'greater than',
    'higher than',
    '>',
  ],
  atMost: [
    'up to',
    'as much as',
    'no more than',
    'not more than',
    'not to exceed',
    'not exceeding',
    'not exceed',
    'a maximum of',
    'maximum of',
    'at most',
    'not over',
    'not above',
    'no greater than',
    'not greater than',
    '≤',
    '<=',
  ],
  lessThan: ['less than', 'under', 'below', 'fewer than', 'lower than', '<'],
  unknown: [
    'some',
    'close to',
    'upwards of',
    'upward of',
    'north of',
    'shy of',
    'projected',
    'a projected',
    'in the neighborhood of',
    'on the order of',
    'starting at',
    'limited to',
    '±',
    '+/-',
  ],
}
const AFTER_PHRASES: Partial<Record<Qualifier, readonly string[]>> = {
  about: ['or so'],
  atLeast: [
    'or more',
    'or greater',
    'or higher',
    'or above',
    'or over',
    'and up',
    'and upward',
    'and upwards',
    'and above',
    'and over',
  ],
  atMost: [
    'or less',
    'or lower',
    'or under',
    'or below',
    'and under',
    'and below',
  ],
  unknown: ['more or less', 'give or take', 'or thereabouts', 'plus'],
}

// The zone rule (round 6), the general backstop. A figure's zone is up to
// six words each way, stopping at the previous and next money figure,
// across line breaks. A strong risk word there that no listed phrase or
// pair claimed makes the figure unknown. Ambiguous words (over, under, up,
// about, around, more, less, above, below) count only inside a listed
// phrase, so "a $2 million contract approved over objections" stays exact.
const RISK_WORDS = new Set([
  'approximately',
  'approx',
  'roughly',
  'estimated',
  'estimate',
  'est',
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
  'nte',
  'between',
  'range',
  'ranges',
  'ranged',
  'ranging',
  'average',
  'averaging',
  'circa',
  // Other forms of the same words.
  'approximate',
  'approximated',
  'approximation',
  'estimates',
  'estimating',
  'projected',
  'projection',
  'minimums',
  'maximums',
  'limits',
  'caps',
  'averages',
  'averaged',
])
const ZONE_WORDS = 6

const escape = (word: string) =>
  word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ -]')
const phraseKey = (phrase: string) => phrase.toLowerCase().replace(/-/g, ' ')

function phraseTable(lists: Partial<Record<Qualifier, readonly string[]>>) {
  const table = new Map<string, Qualifier>()
  for (const [qualifier, phrases] of Object.entries(lists)) {
    for (const phrase of phrases) table.set(phrase, qualifier as Qualifier)
  }
  const phrases = [...table.keys()].sort((a, b) => b.length - a.length)
  return { table, alternation: phrases.map(escape).join('|') }
}

const BEFORE = phraseTable(BEFORE_PHRASES)
const AFTER = phraseTable(AFTER_PHRASES)
// The engine tries the earliest start first, which is the longest phrase.
const BEFORE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(${BEFORE.alternation})[ ()]*(?:(?:a|an|the)[ ()]+)?$`,
  'iu',
)
const NEGATION_BEFORE = /(?<![\p{L}\p{N}])(?:not|no|never|nor)[ -]$/iu
const AFTER_PATTERN = new RegExp(
  `^(?: ?[,(-] ?| )(${AFTER.alternation})(?![\\p{L}\\p{N}])`,
  'iu',
)

export function combineQualifiers(
  first: Qualifier | null,
  second: Qualifier | null,
): Qualifier | null {
  if (first === null) return second
  if (second === null || first === second) return first
  return 'unknown'
}

// The listed phrases right before `end`, and where the first one starts.
// "not" before a phrase that does not start with it ("not about"), and two
// phrases of different classes ("up to about"), make it unknown.
function phraseBefore(text: string, end: number) {
  let start = end
  let found: Qualifier | null = null
  for (let step = 0; step < 2; step += 1) {
    const from = Math.max(0, start - 60)
    const match = BEFORE_PATTERN.exec(text.slice(from, start))
    if (match === null) break
    // A phrase cut out of a longer word by the window does not count.
    if (match.index === 0 && cutsWord(text, from)) break
    const key = phraseKey(match[1])
    let qualifier = BEFORE.table.get(key) ?? 'unknown'
    start = from + match.index
    const negation = NEGATION_BEFORE.exec(
      text.slice(Math.max(0, start - 7), start),
    )
    if (negation !== null && !/^(?:not|no) /.test(key)) {
      qualifier = 'unknown'
      start -= negation[0].length
    }
    found = combineQualifiers(found, qualifier)
  }
  return { qualifier: found, start }
}

function phraseAfter(text: string, start: number) {
  const match = AFTER_PATTERN.exec(text.slice(start, start + 40))
  if (match === null) return { qualifier: null, end: start }
  return {
    qualifier: AFTER.table.get(phraseKey(match[1])) ?? 'unknown',
    end: start + match[0].length,
  }
}

const TOKENS = /[\p{L}\p{N}]+/gu
const cutsWord = (text: string, at: number) =>
  isWordCharacter(codePointBefore(text, at)) &&
  isWordCharacter(codePointAt(text, at))

function zoneHasRisk(
  text: string,
  start: number,
  end: number,
  previousEnd: number,
  nextStart: number,
): boolean {
  const from = Math.max(previousEnd, start - 200)
  let back: string[] = text.slice(from, start).match(TOKENS) ?? []
  // A word cut by the window is not a word.
  if (from > previousEnd && cutsWord(text, from)) {
    back = back.slice(1)
  }
  const to = Math.min(nextStart, end + 200)
  let ahead: string[] = text.slice(end, to).match(TOKENS) ?? []
  if (to < nextStart && cutsWord(text, to)) {
    ahead = ahead.slice(0, -1)
  }
  return [...back.slice(-ZONE_WORDS), ...ahead.slice(0, ZONE_WORDS)].some(
    (word) => RISK_WORDS.has(word.toLowerCase()),
  )
}

// The qualifier from listed phrases and the zone around text[start, end).
function qualifierAround(
  text: string,
  start: number,
  end: number,
  previousEnd: number,
  nextStart: number,
): Qualifier | null {
  const before = phraseBefore(text, start)
  const after = phraseAfter(text, end)
  if (zoneHasRisk(text, before.start, after.end, previousEnd, nextStart)) {
    return 'unknown'
  }
  return combineQualifiers(before.qualifier, after.qualifier)
}

// The qualifier a table row's label gives every cell in that row: a listed
// phrase right before the cells, or a risk word in its last six words.
export function labelQualifier(label: string): Qualifier | null {
  const text = `${moneyText(label)} `
  return qualifierAround(text, text.length, text.length, 0, text.length)
}

// Scale words, as powers of ten.
const SCALES: Record<string, number> = {
  thousand: 3,
  million: 6,
  billion: 9,
  trillion: 12,
  mil: 6,
  mln: 6,
  bln: 9,
  mm: 6,
  mn: 6,
  bn: 9,
  tn: 12,
  k: 3,
  m: 6,
  b: 9,
}
const LONG_SCALES = ['thousand', 'million', 'billion', 'trillion']
const isScale = (word: string) =>
  Object.prototype.hasOwnProperty.call(SCALES, word)

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    row = next
  }
  return row[b.length]
}

// The rule (round 6) for a word right after an unscaled figure and a
// space. It makes the figure unreadable when it could be a scale word
// misspelled, cut short, or grown: a single scale letter ("$5 m"), the
// same first three letters as a scale word ("$5 mill", "$5 military",
// "$5 billing"), within two edits of a long scale word or "hundred" ("$5
// millon", "$5 milIion"), or a two-letter abbreviation plus letters ("$5
// mnx"). "$5 monthly", "$5 base", and "$5 kWh" stay prose.
function scaleJunk(word: string): boolean {
  if (word.length === 1) return isScale(word)
  const prefix = word.slice(0, 3)
  return (
    (word.length >= 3 &&
      [...LONG_SCALES, 'mln', 'bln'].some((scale) =>
        scale.startsWith(prefix),
      )) ||
    [...LONG_SCALES, 'hundred'].some(
      (scale) =>
        Math.abs(scale.length - word.length) <= 2 &&
        editDistance(word, scale) <= 2,
    ) ||
    ['mm', 'mn', 'bn', 'tn'].some((scale) => word.startsWith(scale))
  )
}

const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/y
// "USD999" is money; "USDA" is not.
const CURRENCY = /US\$|\$|USD(?!\p{L})/iuy
// "USD" right before a number belongs to that number: "262-USD 1,000" is
// not "262 USD".
const SUFFIX = /[ -]?(?:dollars|dollar|usd(?! ?\d))(?![\p{L}\p{N}])/iuy
// "$5 million dollars" reads as $5 million.
const TRAILING_DOLLARS = / dollars(?![\p{L}\p{N}])/iuy
// A rate is read as part of the figure, so pair and qualifier detection
// run after it: "$5-a-month to $10-a-month", "$1 million-per-year or less".
const RATE = /[ -](?:a|an|per)[ -](year|month|day|hour)(?![\p{L}\p{N}-])/iuy
const LETTERS = /\p{L}+/uy
const SPACE_GROUPED = / \d{3}(?!\d)/y
const isAsciiDigit = (character: string | undefined) =>
  character !== undefined && character >= '0' && character <= '9'

function sticky(pattern: RegExp, text: string, at: number) {
  pattern.lastIndex = at
  return pattern.exec(text)
}

function endsOnBoundary(text: string, at: number): boolean {
  const next = text[at] as string | undefined
  if (next === undefined || next === ' ') return true
  // A dash is a boundary only when another number follows: "$5-10".
  if (next === '-') return /^- ?(?:[($\d]|US)/i.test(text.slice(at, at + 4))
  if (next === '.' || next === ',' || next === '/') {
    return !isDigit(codePointAt(text, at + 1))
  }
  return /[;:!?)"'\]…]/.test(next)
}

type Atom = {
  start: number
  end: number
  digits: string
  scale: number | null
  mark: 'prefix' | 'suffix' | null
  rate: string | null
  negative: boolean
  signed: boolean
  // "(" with no ")" right after: code cannot tell the sign.
  unclosed: boolean
  // Filled in by the passes below.
  pair: readonly [Exact, Exact] | null
  partner: Atom | null
  second: boolean
  unknown: boolean
  // Where the text the figure claims starts ("between" for a pair).
  claimStart: number
}

// One number at `at`, money or not. Returns "junk" when money starts here
// but runs into something the grammar does not allow, and null when no
// number starts here or a number without a currency mark is malformed.
function readAtom(text: string, at: number): Atom | 'junk' | null {
  let position = at
  const open = text[position] === '('
  if (open) position += 1
  const minus =
    text[position] === '-' &&
    (isAsciiDigit(text[position + 1]) ||
      sticky(CURRENCY, text, position + 1) !== null)
  if (minus) position += 1
  const currency = sticky(CURRENCY, text, position)
  let inner = false
  if (currency !== null) {
    position += currency[0].length
    if (text[position] === ' ') position += 1
    inner = text[position] === '-'
    if (inner) position += 1
    if (text[position] === ' ') position += 1
  }
  const fail = currency === null ? null : 'junk'
  const number = sticky(NUMBER, text, position)
  if (number === null) return fail
  const fraction = number[2] as string | undefined
  let end = position + number[0].length
  // "$1 250 000" uses spaces for thousands.
  if (
    number[1].length <= 3 &&
    fraction === undefined &&
    sticky(SPACE_GROUPED, text, end) !== null
  ) {
    return fail
  }
  let scale: number | null = null
  if (sticky(RATE, text, end) === null) {
    const separator = text[end] === ' ' || text[end] === '-' ? 1 : 0
    const letters = sticky(LETTERS, text, end + separator)?.[0] ?? ''
    const lower = letters.toLowerCase()
    if (isScale(lower) && (separator === 0 || lower.length > 1)) {
      scale = SCALES[lower]
      end += separator + letters.length
    } else if (
      separator === 1 &&
      letters !== '' &&
      !/^(?:dollars?|usd)$/.test(lower) &&
      // "269-US$5" is a number, a dash, then money.
      sticky(CURRENCY, text, end + 1) === null
    ) {
      // Only a scale, "dollar", or a rate may follow a hyphen.
      if (text[end] === '-' || scaleJunk(lower)) return fail
    }
  }
  let mark: Atom['mark'] = currency === null ? null : 'prefix'
  if (currency === null) {
    const suffix = sticky(SUFFIX, text, end)
    if (suffix !== null) {
      mark = 'suffix'
      end += suffix[0].length
    }
  } else {
    end += sticky(TRAILING_DOLLARS, text, end)?.[0].length ?? 0
  }
  const rate = sticky(RATE, text, end)
  if (rate !== null) end += rate[0].length
  let negative = minus || inner
  let unclosed = false
  if (open && text[end] === ')') {
    end += 1
    if (negative) return mark === null ? null : 'junk'
    negative = true
  } else if (open) {
    unclosed = true
  } else if (minus && inner) {
    return mark === null ? null : 'junk'
  }
  if (!endsOnBoundary(text, end)) return mark === null ? null : 'junk'
  return {
    start: at,
    end,
    digits: `${number[1]}${fraction ?? ''}`,
    scale,
    mark,
    rate: rate === null ? null : rate[1].toLowerCase(),
    negative,
    signed: negative || open,
    unclosed,
    pair: null,
    partner: null,
    second: false,
    unknown: false,
    claimStart: at,
  }
}

function exactOf(atom: Atom, scale: number | null): Exact {
  const [whole, fraction = ''] = atom.digits.replaceAll(',', '').split('.')
  const units = BigInt(`${whole}${fraction}`)
  return {
    units: atom.negative ? -units : units,
    exp: (scale ?? 0) + 2 - fraction.length,
  }
}

const compare = (a: Exact, b: Exact) =>
  sameValue(a, b) ? 0 : centsOf(a) < centsOf(b) ? -1 : 1

// The rule (round 6). A pair is two numbers joined by a connector: a dash,
// "to", "through", "thru", or "and" after "between". It may be a range or
// a change over time, in either order of size; code does not tell them
// apart. It reads cleanly only when:
//   - neither side has a sign or parentheses, and both have the same rate
//   - both sides are marked as money, or the first has "$" and no scale
//     and the second has a scale ("$5-10 million"), or the first is bare
//     and the second ends in "dollars" or "USD" ("5 to 10 million dollars")
//   - a first side with no scale takes the second side's scale, unless it
//     has thousands separators. Then both need their own "$" and are read
//     at their own values ("$500,000 to $1 million"). A borrowed scale that
//     makes the first side bigger fails ("$500 to $1 million").
//   - a second side with no scale has a first side with no scale.
function cleanPair(first: Atom, second: Atom): readonly [Exact, Exact] | null {
  if (first.signed || second.signed || first.rate !== second.rate) return null
  const marked =
    (first.mark !== null && second.mark !== null) ||
    (first.mark === 'prefix' &&
      second.mark === null &&
      first.scale === null &&
      second.scale !== null) ||
    (first.mark === null && second.mark === 'suffix')
  if (!marked) return null
  if (first.scale !== null && second.scale === null) return null
  let scale = first.scale
  const grouped = first.digits.includes(',')
  if (scale === null && second.scale !== null) {
    if (grouped && first.mark === 'prefix' && second.mark === 'prefix') {
      return [exactOf(first, null), exactOf(second, second.scale)]
    }
    if (grouped) return null
    scale = second.scale
  }
  const low = exactOf(first, scale)
  const high = exactOf(second, second.scale)
  if (scale !== first.scale && compare(low, high) > 0) return null
  return [low, high]
}

const CONNECTOR = / ?-+ ?| (to|through|thru|and) /iy
const BETWEEN_BEFORE = /(?<![\p{L}\p{N}])between $/iu
// "between" a few words back: "between about $5 million and $10 million".
const BETWEEN_NEAR = /(?<![\p{L}\p{N}])between (?:[\p{L}'-]+ ){1,3}$/iu
// A number right after one of these is an identifier, never one side of a
// pair: "Fund 201 - $25,000", "Item 4 to ...".
const LABEL_BEFORE =
  /(?:(?<![\p{L}\p{N}])(?:fund|account|acct|item|line|no|dept|object|code|ordinance|resolution)\.?|#) ?$/iu
// A year right after "in": "grew in 2025 to $5 million".
const IN_BEFORE = /(?<![\p{L}\p{N}])in $/iu
const moneyLike = (atom: Atom) => atom.mark !== null || atom.scale !== null

function isIdentifier(text: string, atom: Atom): boolean {
  if (atom.mark !== null || atom.scale !== null) return false
  const before = text.slice(Math.max(0, atom.start - 16), atom.start)
  return (
    LABEL_BEFORE.test(before) ||
    (/^\d{4}$/.test(atom.digits) && IN_BEFORE.test(before))
  )
}

function markUnknown(atom: Atom) {
  for (const each of [atom, atom.partner]) {
    if (each === null) continue
    each.unknown = true
    each.pair = null
  }
}

// Up to three words, then a connector, between two money figures:
// "$31 million in 2023 to $55 million".
const WORDS_THEN_CONNECTOR =
  /^ (?:[\p{L}\p{N}']+ ){1,3}(?:-+|to|through|thru) $/iu

// After a connector, look ahead. A number right after it makes a pair,
// which is unknown when it does not read cleanly. A money figure up to
// three words after the connector, or a connector up to three words after
// a money figure, makes both unknown: "$5 million to about $10 million".
// A bare number that ends a pair ("7-2") starts no new one, so "voted 7-2
// to spend $5 million" stays exact.
function linkPairs(text: string, atoms: Atom[]) {
  atoms.forEach((first, index) => {
    const second = atoms[index + 1] as Atom | undefined
    if (second === undefined || isIdentifier(text, first)) return
    if (first.second && !moneyLike(first)) return
    for (const later of [second, atoms[index + 2] as Atom | undefined]) {
      if (
        later !== undefined &&
        moneyLike(first) &&
        moneyLike(later) &&
        WORDS_THEN_CONNECTOR.test(text.slice(first.end, later.start))
      ) {
        markUnknown(first)
        markUnknown(later)
      }
    }
    const connector = sticky(CONNECTOR, text, first.end)
    if (connector === null) return
    const word = connector[1] as string | undefined
    const between = word?.toLowerCase() === 'and'
    const before = text.slice(Math.max(0, first.start - 8), first.start)
    if (between && !BETWEEN_BEFORE.test(before)) {
      const near = text.slice(Math.max(0, first.start - 48), first.start)
      if (BETWEEN_NEAR.test(near) && moneyLike(first) && moneyLike(second)) {
        markUnknown(first)
        markUnknown(second)
      }
      return
    }
    const from = first.end + connector[0].length
    const gap = second.start > from ? text.slice(from, second.start) : ''
    if (gap === '') {
      second.second = true
      const pair = first.partner === null ? cleanPair(first, second) : null
      if (pair !== null) {
        first.pair = second.pair = pair
        first.partner = second
        second.partner = first
        if (between) first.claimStart = first.start - 'between '.length
      } else if (first.mark !== null || second.mark !== null) {
        markUnknown(first)
        markUnknown(second)
      }
    } else if (
      moneyLike(first) &&
      moneyLike(second) &&
      /^[\p{L}' -]+$/u.test(gap) &&
      (gap.match(TOKENS)?.length ?? 0) <= 3
    ) {
      markUnknown(first)
      markUnknown(second)
    }
  })
}

// A figure with no scale before a list that reaches a figure with a scale
// may borrow it: "$5 or $10 million", "$5, $10 and $15 million".
const LIST_GAP = /^(?:,? (?:and|or|nor) |, )$/i
function borrowsScale(text: string, money: Atom[], index: number): boolean {
  for (
    let next = index + 1;
    next < money.length && next <= index + 6;
    next += 1
  ) {
    if (!LIST_GAP.test(text.slice(money[next - 1].end, money[next].start))) {
      return false
    }
    if (money[next].scale !== null) return true
  }
  return false
}

// Only these can start money: "$" anywhere, "US$" or "USD" or "(" or "-"
// after a non-word character, and a digit that does not continue a word, a
// number ("25" in "1,25"), or a run of numbers ("000" in "1 250 000").
function mayStartMoney(text: string, at: number): boolean {
  const here = text[at]
  if (here === '$') return true
  const before = codePointBefore(text, at)
  if (isWordCharacter(before)) return false
  if (here === '(' || here === '-') return true
  if (/^(?:US\$|USD)/i.test(text.slice(at, at + 3))) return true
  if (!isAsciiDigit(here)) return false
  const earlier = codePointBefore(text, at - (before?.length ?? 1))
  return !(
    (before === ' ' || before === ',' || before === '.') &&
    isDigit(earlier)
  )
}

// Where money starts: a currency mark, or a number and at most one word
// before "dollar". Each must sit inside a figure the parser read, or the
// text has money the checker cannot read. Any decimal digit counts, so
// "５ dollars" and "5 millon dollars" are unreadable, not invisible.
const MONEY_MARK =
  /US\$|\$|(?<![\p{L}\p{N}])USD(?!\p{L})|\p{Nd}[ -]?(?:\p{L}+[ -]?)?dollar/giu

// The text money is read from: folded like quotes, with an em dash or a
// run of two or more hyphens set off by spaces, so "$5 million—more" ends
// the figure at the dash and "$5 -- $10" is a pair.
export function moneyText(text: string): string {
  return foldForMatch(text.replace(/[—―]|-{2,}/g, ' - '))
}

export type MoneyReading = {
  figures: DollarFigure[]
  // A short snippet for each piece of money the parser could not read.
  unreadable: string[]
}

export function readMoney(raw: string): MoneyReading {
  return readFoldedMoney(moneyText(raw))
}

// readMoney for text that has already been through moneyText. Positions
// are in that text.
export function readFoldedMoney(text: string): MoneyReading {
  const atoms: Atom[] = []
  const spans: Array<[number, number]> = []
  const unreadable: string[] = []
  for (let at = 0; at < text.length;) {
    const atom = mayStartMoney(text, at) ? readAtom(text, at) : null
    if (atom === null) {
      at += 1
    } else if (atom === 'junk') {
      let end = at + 1
      while (end < text.length && text[end] !== ' ') end += 1
      unreadable.push(text.slice(at, at + 16).trim())
      spans.push([at, end])
      at = end
    } else {
      atoms.push(atom)
      at = Math.max(atom.end, at + 1)
    }
  }
  linkPairs(text, atoms)
  const money = atoms.filter((atom) => atom.mark !== null || atom.pair !== null)
  money.forEach((atom, index) => {
    spans.push([atom.start, atom.end])
    if (atom.unclosed) atom.unknown = true
    if (
      atom.scale === null &&
      atom.pair === null &&
      borrowsScale(text, money, index)
    ) {
      atom.unknown = true
    }
  })
  const figures: DollarFigure[] = money.map((atom, index) => {
    // A pair is read as one unit: the text around both sides. Its two
    // sides sit next to each other in `money`.
    const partner = atom.pair === null ? null : atom.partner
    const firstIndex =
      partner !== null && partner.start < atom.start ? index - 1 : index
    const lastIndex =
      partner !== null && partner.start > atom.start ? index + 1 : index
    const first = money[firstIndex]
    const last = money[lastIndex]
    const previous = money[firstIndex - 1] as Atom | undefined
    const next = money[lastIndex + 1] as Atom | undefined
    let qualifier = qualifierAround(
      text,
      first.claimStart,
      last.end,
      previous?.end ?? 0,
      next?.start ?? text.length,
    )
    if (atom.unknown || (atom.pair !== null && qualifier !== null)) {
      qualifier = 'unknown'
    }
    const value =
      atom.pair?.[atom === last && partner !== null ? 1 : 0] ??
      exactOf(atom, atom.scale)
    return {
      text: text.slice(atom.start, atom.end),
      cents: centsOf(value),
      value,
      qualifier,
      pair: qualifier === 'unknown' ? null : atom.pair,
      start: atom.start,
      end: atom.end,
    }
  })
  spans.sort((a, b) => a[0] - b[0])
  let span = 0
  for (const mark of text.matchAll(MONEY_MARK)) {
    while (span < spans.length && spans[span][1] <= mark.index) span += 1
    if (span < spans.length && spans[span][0] <= mark.index) continue
    unreadable.push(text.slice(mark.index, mark.index + 16).trim())
  }
  return { figures, unreadable }
}
