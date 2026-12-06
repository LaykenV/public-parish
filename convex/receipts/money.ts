import { foldForMatch } from './quotes'

// Reading dollar figures out of text. All pure.
//
// The rule (round 5). Code calls a figure exact only when it is sure.
// Whenever it is unsure what a figure means, the figure is qualified or
// unreadable, never plain. Being unsure can flag a draft. It can never
// pass one. A figure is plain only when it is not part of a range in any
// form below, no qualifier touches it, and it was read from money the
// grammar marks ("$", "US$", "USD", or "dollars"). validation.ts adds table
// cells whose row carries no qualifier.
//
// The grammar of one money expression, in order:
//   1. optional "(" for an accounting negative, or a "-" right before it
//   2. a currency mark: "$", "US$", or "USD"
//   3. optional "-" after the mark ("$-5")
//   4. digits: "1,250,000" (groups of three) or "1250000", then optional
//      decimals ".50". One to three digits, a space, and three more digits
//      ("$1 250 000") is unreadable.
//   5. optional scale word (see readAmount for the words after a space)
//   6. a closing ")" when step 1 opened one
//   7. a boundary: the end of the text, whitespace, a rate suffix such as
//      "-a-year" (RATE_SUFFIX), or ". , ; : ! ? ) " ' ] … (an ellipsis)",
//      where "." and "," and "/" must not be followed by a digit
// The suffix form is the same number and scale followed by "dollars",
// "dollar", or "USD" ("5 million dollars", "5-dollar"), then a boundary.
//
// Anything that starts like money and does not end on a boundary is
// unreadable: "$12,50", "$1.25-million2", "$5 millions", "$5 m", "$5%". An
// unreadable expression gives no figure at all, never a figure for the part
// that did parse. A draft with unreadable money is flagged. In a record,
// unreadable money is simply not there to match.
//
// Ranges. Connectors are "-" (with or without spaces, and "--"), "to",
// "through", "thru", and "and" after "between", in any letter case. Prefix
// and suffix forms read the same way: "$5-10 million", "$5 TO $10 MILLION",
// "5 to 10 million dollars", "between $5 and $10 million". A low end without
// a scale takes the high end's scale. A range is unreadable when the high
// end has no scale but the low end does ("$5 million-10"), when the low end
// is bigger than the high end, when it is signed or in parentheses, when
// "between" has no readable high end, or when a low end with no scale is
// followed by "to" and a bare number ("$5 to 10 parishes" could be money or
// a count). After a figure with a scale, "to" and a bare number then a word
// is prose: "$5 million to 10 parishes". The two ends of a range are
// bounds: the low end is "at least" and the high end "at most".
//
// Ranges the grammar cannot read whole still make a figure unsure. Its
// qualifier is "unknown" when:
//   - a loose end and a range connector come right before it ("5 to $10
//     million", "between 5 and $10 million", "($5) to $10"), or a range
//     connector and money come right after it ("($5) to $10"). The second
//     end of such a pair is unknown too.
//   - it has no scale and a list or range connector leads to a figure with
//     a scale ("$5 or $10 million", "$5, $10 and $15 million"). It may mean
//     millions.
// "USD" right before a number is that number's mark, never a suffix for
// the number before it: "262-USD 1,000" is not "262 USD".
//
// Changes over time. "increased from $31 million to $55 million" is two
// observations, not a range, when change wording (CHANGE_WORDS) comes right
// before the first amount. Both ends are plain. The first must carry its
// own scale when the second has one. In a sentence with change wording, a
// bare number before "to" is not a range low end either, so "increased
// from $31 million in 2023 to $55 million" reads both amounts. Without
// change wording, "from X to Y" is a range.

// "unknown": the record qualifies the figure, but code cannot tell how. It
// never matches amountUsd, no draft wording can use it, and it proves no
// minimum.
export type Qualifier = 'approx' | 'atMost' | 'atLeast' | 'unknown'
type Direction = Exclude<Qualifier, 'unknown'>

// The rule (round 5). One list. A figure with a "before" phrase right
// before it (only spaces between), or an "after" phrase right after it, is
// qualified. An "after" phrase may also be set off by a comma or a dash, or
// open a parenthesis, right after the figure: "$265 million (estimated)",
// "$265 million, estimated". The longest phrase wins, so "no less than" is
// at least, never "less than". "not" or "no" right before a phrase that
// does not start with it ("not about") makes the qualifier unknown, and so
// do two qualifiers of different directions ("up to about").
const QUALIFIER_WORDS: Record<
  Direction,
  { before: readonly string[]; after: readonly string[] }
> = {
  approx: {
    before: [
      'approximately',
      'approximate',
      'an approximate',
      'approx.',
      'approx',
      'about',
      'around',
      'roughly',
      'an estimated',
      'estimated at',
      'estimated',
      'est.',
      'est',
      'projected',
      'a projected',
      'some',
      'close to',
      'circa',
      'in the neighborhood of',
      'on the order of',
      '~',
      '≈',
      '±',
      '+/-',
    ],
    after: [
      'or so',
      'or thereabouts',
      'more or less',
      'give or take',
      'estimated',
      'estimate',
      'est.',
      'est',
      'approximately',
      'approximate',
      'approx.',
      'approx',
      'roughly',
      'projected',
    ],
  },
  atMost: {
    before: [
      'nearly',
      'almost',
      'up to',
      'as much as',
      'no more than',
      'not more than',
      'not to exceed',
      'not exceeding',
      'not exceed',
      'less than',
      'fewer than',
      'lower than',
      'no greater than',
      'not greater than',
      'no higher than',
      'not higher than',
      'under',
      'just under',
      'well under',
      'not over',
      'below',
      'just below',
      'well below',
      'not above',
      'at most',
      'a maximum of',
      'maximum of',
      'maximum',
      'max.',
      'max',
      'capped at',
      'limited to',
      'a cap of',
      'a ceiling of',
      'shy of',
      'just shy of',
      '<',
      '<=',
      '≤',
    ],
    after: [
      'or less',
      'or lower',
      'or under',
      'or below',
      'and under',
      'and below',
      'at most',
      'maximum',
      'max.',
      'max',
      'not to exceed',
    ],
  },
  atLeast: {
    before: [
      'at least',
      'more than',
      'over',
      'just over',
      'well over',
      'not under',
      'above',
      'just above',
      'well above',
      'not below',
      'in excess of',
      'upwards of',
      'upward of',
      'exceeding',
      'exceeds',
      'exceeded',
      'exceed',
      'no less than',
      'not less than',
      'a minimum of',
      'minimum of',
      'minimum',
      'min.',
      'greater than',
      'higher than',
      'starting at',
      'north of',
      '>',
      '>=',
      '≥',
    ],
    after: [
      'or more',
      'or greater',
      'or higher',
      'or above',
      'or over',
      'and up',
      'and upward',
      'and upwards',
      'or upward',
      'and above',
      'and over',
      'at least',
      'minimum',
      'min.',
      'min',
    ],
  },
}

const DIRECTIONS = Object.keys(QUALIFIER_WORDS) as Direction[]

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function phraseTable(side: 'before' | 'after') {
  const table = new Map<string, Direction>()
  for (const direction of DIRECTIONS) {
    for (const phrase of QUALIFIER_WORDS[direction][side]) {
      table.set(phrase.toLowerCase(), direction)
    }
  }
  // Longest first, so a regex alternation tries "no less than" first.
  const phrases = [...table.keys()].sort((a, b) => b.length - a.length)
  return { table, alternation: phrases.map(escape).join('|') }
}

const BEFORE = phraseTable('before')
const AFTER = phraseTable('after')

// A phrase must start after a non-letter, so "turnover $5" is not "over".
// The engine tries the earliest start first, which is the longest phrase.
const BEFORE_PATTERN = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(${BEFORE.alternation}) ?$`,
  'iu',
)
const NEGATION_BEFORE = /(?:^|[^\p{L}\p{N}])(?:not|no|never|nor) $/iu
const AFTER_PATTERN = new RegExp(
  `^(?: ?\\( ?| ?, ?| ?- ?| )?(${AFTER.alternation})(?![\\p{L}\\p{N}])`,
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

// The qualifier a phrase right before `end` gives, or null. Exported for
// table labels.
export function qualifierBefore(text: string, end: number): Qualifier | null {
  let window = text.slice(Math.max(0, end - 60), end)
  let found: Qualifier | null = null
  // A second qualifier right before the first one: "up to about $5".
  for (let step = 0; step < 3; step += 1) {
    const match = BEFORE_PATTERN.exec(window)
    if (match === null) return found
    const phrase = match[1].toLowerCase()
    const start =
      window.length - (match[0].endsWith(' ') ? 1 : 0) - match[1].length
    const before = window.slice(0, start)
    let qualifier: Qualifier = BEFORE.table.get(phrase) ?? 'unknown'
    if (!/^(?:not|no) /.test(phrase) && NEGATION_BEFORE.test(before)) {
      qualifier = 'unknown'
    }
    found = combineQualifiers(found, qualifier)
    window = before
  }
  return found
}

const PARENTHESIS_AFTER = /^ ?\(([^()]{1,60})\)/

// An "after" phrase, or a parenthesis right after the figure with one of
// LABEL_WORDS anywhere inside: "$265 million (2025 estimate)".
function qualifierAfter(text: string, start: number): Qualifier | null {
  const after = text.slice(start, start + 70)
  const match = AFTER_PATTERN.exec(after)
  let found: Qualifier | null =
    match === null
      ? null
      : (AFTER.table.get(match[1].toLowerCase()) ?? 'unknown')
  const parenthesis = PARENTHESIS_AFTER.exec(after)
  if (parenthesis !== null) {
    found = combineQualifiers(found, labelWordQualifier(parenthesis[1]))
  }
  return found
}

// Words that qualify a table row anywhere in its label. Short words such as
// "under" or "about" count only right before the cells, since a label like
// "Taxes paid under protest" is not a cap.
const LABEL_WORDS: Array<[RegExp, Direction]> = [
  [
    /(?<![\p{L}\p{N}])(?:estimated|estimate|est\.|approximate|approximately|approx\.?|projected)(?![\p{L}\p{N}])/iu,
    'approx',
  ],
  [
    /(?<![\p{L}\p{N}])(?:maximum|max\.|not to exceed|not-to-exceed)(?![\p{L}\p{N}])/iu,
    'atMost',
  ],
  [/(?<![\p{L}\p{N}])(?:minimum|min\.)(?![\p{L}\p{N}])/iu, 'atLeast'],
]

function labelWordQualifier(text: string): Qualifier | null {
  let found: Qualifier | null = null
  for (const [pattern, direction] of LABEL_WORDS) {
    if (pattern.test(text)) found = combineQualifiers(found, direction)
  }
  return found
}

// The qualifier a table row's label gives every cell in that row: a
// phrase right before the cells, one of LABEL_WORDS anywhere, or a range
// connector right before the cells ("Paving 250,000 - 300,000").
export function labelQualifier(label: string): Qualifier | null {
  const text = moneyText(label)
  let found = combineQualifiers(
    qualifierBefore(`${text} `, text.length + 1),
    labelWordQualifier(text),
  )
  if (RANGE_BEFORE.test(`${text} `)) found = 'unknown'
  return found
}

export type DollarFigure = {
  text: string
  // Signed. A leading minus or accounting parentheses make it negative.
  cents: number
  // The rounding step the writing implies, in cents. "$6.3 million" is
  // written to the nearest $100,000; "$6,299,776" to the nearest dollar.
  stepCents: number
  qualifier: Qualifier | null
  // Where the figure's expression sits in moneyText(text).
  start: number
  end: number
}

const SCALES: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
  mil: 1e6,
  mln: 1e6,
  bln: 1e9,
  mm: 1e6,
  mn: 1e6,
  bn: 1e9,
  tn: 1e12,
  k: 1e3,
  m: 1e6,
  b: 1e9,
}
// Longest first, so "mm" is tried before "m".
const SCALE_WORDS = Object.keys(SCALES).sort((a, b) => b.length - a.length)
const SPACED_SCALE_WORDS = SCALE_WORDS.filter((word) => word.length > 1)
const LONG_SCALE_WORDS = ['thousand', 'million', 'billion', 'trillion']

// The rule (round 5) for a word after a space. The whole word decides. It
// is the scale when it is a scale word of two or more letters ("$5 mil").
// It is junk, so the figure is unreadable, when it could be a scale word
// cut short or grown:
//   - a single scale letter: "$5 m", "$5 k"
//   - a cut-short start of a long scale word: "$5 mill", "$5 bil", "$5 thou"
//   - a scale word plus one letter: "$5 mils", "$5 mile", "$5 mnn"
//   - a long scale word plus any letters: "$5 millions", "$5 millionx"
// Any other word is prose and ends the figure: "$5 military discount",
// "$5 miles", "$5 mileage", "$5 millage", "$5 billing fee", "$5 monthly".
// Two or more letters past a short scale word read as a word, not a typo.
// "$5 bill" and "$5 mile" are junk under this rule.
function scaleJunk(word: string): boolean {
  const lower = word.toLowerCase()
  if (lower.length === 1) return lower in SCALES
  if (
    SPACED_SCALE_WORDS.some(
      (scale) => lower.length === scale.length + 1 && lower.startsWith(scale),
    )
  ) {
    return true
  }
  return LONG_SCALE_WORDS.some(
    (scale) => lower.startsWith(scale) || scale.startsWith(lower),
  )
}

// The rule (round 5). A hyphenated rate after a figure ends it, and the
// rate words stay in the text: "$250,000-a-year", "$3 million-per-month".
// Only this list. Anything else after a hyphen is unreadable.
const RATE_SUFFIX =
  /-(?:a-year|per-year|a-month|per-month|a-day|per-day|an-hour|per-hour)(?![\p{L}\p{N}-])/iuy

const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/y
// "USD999" is money; "USDA" is not.
const CURRENCY = /US\$|\$|USD(?!\p{L})/iuy
// "USD" right before a number belongs to that number: "262-USD 1,000" is
// not "262 USD".
const SUFFIX = /[ -]?(dollars|dollar|usd(?! ?\d))(?![\p{L}\p{N}])/iuy
// "$5 million dollars" reads as $5 million.
const TRAILING_DOLLARS = / dollars(?![\p{L}\p{N}])/iuy
const LETTERS = /\p{L}+/uy
const SPACE_GROUPED = / \d{3}(?!\d)/y
const isDigit = (character: string | undefined) =>
  character !== undefined && character >= '0' && character <= '9'
const isWordCharacter = (character: string | undefined) =>
  character !== undefined && /[\p{L}\p{N}]/u.test(character)

function stickyAt(pattern: RegExp, text: string, at: number) {
  pattern.lastIndex = at
  return pattern.exec(text)
}

// Step 7 of the grammar.
function endsOnBoundary(text: string, at: number): boolean {
  if (at >= text.length) return true
  const next = text[at]
  if (next === ' ') return true
  if (next === '-' && stickyAt(RATE_SUFFIX, text, at) !== null) return true
  if (next === '.' || next === ',' || next === '/') {
    return !isDigit(text[at + 1])
  }
  return /[;:!?)"'\]…]/.test(next)
}

type Amount = {
  value: number
  decimals: number
  scale: number | null
  end: number
}

// Steps 4 and 5. Returns null when no number starts here, or "junk" when a
// number starts but runs into something the grammar does not allow.
function readAmount(text: string, at: number): Amount | 'junk' | null {
  const number = stickyAt(NUMBER, text, at)
  if (number === null) return null
  // A group that did not match is undefined at runtime.
  const fraction = (number[2] as string | undefined) ?? ''
  const value = Number(`${number[1].replaceAll(',', '')}${fraction}`)
  const decimals = Math.max(fraction.length - 1, 0)
  let end = at + number[0].length
  if (!Number.isFinite(value)) return 'junk'
  // "$1 250 000" uses spaces for thousands.
  if (
    number[1].length <= 3 &&
    fraction === '' &&
    stickyAt(SPACE_GROUPED, text, end) !== null
  ) {
    return 'junk'
  }
  if (stickyAt(RATE_SUFFIX, text, end) !== null) {
    return { value, decimals, scale: null, end }
  }
  let scale: number | null = null
  const separator = text[end] === ' ' || text[end] === '-' ? text[end] : ''
  const wordAt = end + separator.length
  const letters = stickyAt(LETTERS, text, wordAt)?.[0] ?? ''
  const allowed = separator === '' ? SCALE_WORDS : SPACED_SCALE_WORDS
  const word = allowed.find((candidate) => letters.toLowerCase() === candidate)
  if (word !== undefined) {
    scale = SCALES[word]
    end = wordAt + word.length
  } else if (/^(?:dollars?|usd)$/i.test(letters)) {
    // The suffix form, read by the caller.
  } else if (separator === '-' && letters.length > 0) {
    // "$5-thing": only a scale, "dollar", or a rate may follow a hyphen.
    return 'junk'
  } else if (separator === ' ' && letters.length > 0 && scaleJunk(letters)) {
    return 'junk'
  }
  return { value, decimals, scale, end }
}

function centsOf(amount: Amount, scale: number): number {
  return Math.round(amount.value * scale * 100)
}

function stepOf(amount: Amount, scale: number): number {
  return Math.max(Math.round((scale * 100) / 10 ** amount.decimals), 1)
}

// The rule (round 5). Change wording, in one place. Each verb may be
// followed by "up" or "down", then "from": "went up from", "fell from".
const CHANGE_VERBS = [
  'increase',
  'increased',
  'increases',
  'increasing',
  'decrease',
  'decreased',
  'decreases',
  'decreasing',
  'rise',
  'rises',
  'rose',
  'risen',
  'rising',
  'fall',
  'falls',
  'fell',
  'fallen',
  'falling',
  'grow',
  'grows',
  'grew',
  'grown',
  'growing',
  'drop',
  'drops',
  'dropped',
  'dropping',
  'go',
  'goes',
  'went',
  'gone',
  'going',
  'climb',
  'climbs',
  'climbed',
  'climbing',
  'jump',
  'jumps',
  'jumped',
  'jumping',
  'decline',
  'declines',
  'declined',
  'declining',
  'shrink',
  'shrinks',
  'shrank',
  'shrunk',
  'shrinking',
  'change',
  'changes',
  'changed',
  'changing',
]
const CHANGE_WORDS = `(?:(?:${CHANGE_VERBS.join('|')})(?: up| down)?|up|down) from`
const CHANGE_BEFORE = new RegExp(`(?:^|[^\\p{L}\\p{N}])${CHANGE_WORDS} $`, 'iu')
const CHANGE_ANYWHERE = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])${CHANGE_WORDS}(?![\\p{L}\\p{N}])`,
  'iu',
)

const BETWEEN_BEFORE = /(?:^|[^\p{L}\p{N}])between $/iu
const RANGE_CONNECTOR = / ?-+ ?| (to|through|thru|and) /iy

const SCALE_ALTERNATION = SCALE_WORDS.join('|')
// One end of a range the grammar could not read whole: an optional
// parenthesis and sign, a currency mark, a number, a scale, "dollars".
const LOOSE_END = `\\(?-?(?:US\\$|\\$|USD ?)?-? ?\\d[\\d,]*(?:\\.\\d+)?(?:[ -]?(?:${SCALE_ALTERNATION}))?(?:[ -]?(?:dollars?|usd))?\\)?`
// A loose end and a range connector right before a figure: "5 to $10
// million", "between 5 and $10 million", "($5) to $10".
const RANGE_BEFORE = new RegExp(
  `(?:^|[^\\p{L}\\p{N}.,])(?:between ${LOOSE_END} and|${LOOSE_END} ?(?:-+|to|through|thru)) ?$`,
  'iu',
)
// A range connector and money right after a figure: "($5) to $10",
// "($5) - 10 million dollars". "$5 million to 10 parishes" is prose.
const RANGE_AFTER = new RegExp(
  `^(?: ?-+ ?| (?:to|through|thru) )(?:\\(?-?(?:US\\$|\\$|USD)|\\(?-?\\d[\\d,]*(?:\\.\\d+)?(?:(?:[ -]?(?:${SCALE_ALTERNATION}))(?![\\p{L}])|[ -]?(?:dollars?|usd)))`,
  'iu',
)
const BETWEEN_AFTER = new RegExp(
  `^ and (?:\\(?-?(?:US\\$|\\$|USD)|\\(?-?\\d)`,
  'iu',
)

// The text of the sentence before `at`.
function sentenceBefore(text: string, at: number): string {
  const before = text.slice(0, at)
  const breaks = [...before.matchAll(/[.;!?](?= )/g)]
  const last = breaks.length === 0 ? null : breaks[breaks.length - 1]
  return last === null ? before : before.slice(last.index + 1)
}

type RangeEnd = {
  amount: Amount
  start: number
  end: number
  word: string | null
  // The high end has its own currency mark.
  marked: boolean
}

// The high end of a range whose low end ends at `at`, or null when no range
// follows, or "junk" when a range starts but cannot be read.
function readRangeEnd(
  text: string,
  expressionStart: number,
  at: number,
  low: Amount,
): RangeEnd | 'junk' | null {
  if (stickyAt(RATE_SUFFIX, text, at) !== null) return null
  const connector = stickyAt(RANGE_CONNECTOR, text, at)
  if (connector === null) return null
  const word = (connector[1] as string | undefined)?.toLowerCase() ?? null
  const between = BETWEEN_BEFORE.test(text.slice(0, expressionStart))
  if (word === 'and' && !between) return null
  let position = at + connector[0].length
  const start = position
  // A sign or a parenthesis on the high end: "$5 to -$10".
  if (text[position] === '-' || text[position] === '(') {
    return isDigit(text[position + 1]) ||
      stickyAt(CURRENCY, text, position + 1) !== null
      ? 'junk'
      : between
        ? 'junk'
        : null
  }
  const currency = stickyAt(CURRENCY, text, position)
  if (currency !== null) {
    position += currency[0].length
    if (text[position] === ' ') position += 1
  }
  const amount = readAmount(text, position)
  if (amount === 'junk') return 'junk'
  if (amount === null) {
    // "$5 - the fee" and "$5 to the parish" are prose.
    return currency !== null || between ? 'junk' : null
  }
  const suffix = stickyAt(SUFFIX, text, amount.end)
  const end = amount.end + (suffix?.[0].length ?? 0)
  if (
    currency === null &&
    suffix === null &&
    amount.scale === null &&
    word !== null
  ) {
    // "$5 million to 10 parishes" is a full figure, then prose. "$5 to 10
    // parishes" may be "$5 to $10 million" or a count.
    if (low.scale !== null && !between && /^ \p{L}/u.test(text.slice(end))) {
      return null
    }
    return 'junk'
  }
  return { amount, start, end, word, marked: currency !== null }
}

// After a figure with no scale: does a list or range of figures follow
// that reaches a figure with a scale? "$5 or $10 million", "$5, $10 and
// $15 million".
const LIST_STEP =
  /(?:,? (?:and|or|nor|to|through|thru) |, | ?-+ ?)(?:US\$|\$|USD ?)?/iy
function borrowsScale(text: string, at: number): boolean {
  let position = at
  for (let step = 0; step < 6; step += 1) {
    const connector = stickyAt(LIST_STEP, text, position)
    if (connector === null) return false
    const amount = readAmount(text, position + connector[0].length)
    if (amount === null || amount === 'junk') return false
    if (amount.scale !== null) return true
    position =
      amount.end + (stickyAt(SUFFIX, text, amount.end)?.[0].length ?? 0)
  }
  return false
}

type Read = {
  figures: Array<
    Omit<DollarFigure, 'qualifier'> & { qualifier: Qualifier | null }
  >
  end: number
  // A single figure, not a range or a change.
  single: boolean
  scaled: boolean
}

type Expression =
  | ({ kind: 'figures' } & Read)
  | { kind: 'unreadable'; end: number }
  | { kind: 'none' }

function figureOf(
  text: string,
  amount: Amount,
  scale: number,
  negative: boolean,
  qualifier: Qualifier | null,
  start: number,
  end: number,
  textStart = start,
  textEnd = end,
) {
  const cents = centsOf(amount, scale)
  return {
    text: text.slice(textStart, textEnd),
    cents: negative && cents !== 0 ? -cents : cents,
    stepCents: stepOf(amount, scale),
    qualifier,
    start,
    end,
  }
}

// A low end and a high end: a range, or a change over time.
function pairOf(
  text: string,
  at: number,
  low: Amount,
  lowTextEnd: number,
  high: RangeEnd,
  signed: boolean,
): Expression {
  const unreadable: Expression = { kind: 'unreadable', end: high.end }
  if (signed) return unreadable
  if (!endsOnBoundary(text, high.end)) return unreadable
  if (low.scale !== null && high.amount.scale === null) return unreadable
  const highScale = high.amount.scale ?? 1
  const change = high.word === 'to' && CHANGE_BEFORE.test(text.slice(0, at))
  if (change) {
    // Each end must stand on its own.
    if (low.scale === null && high.amount.scale !== null) return unreadable
    return {
      kind: 'figures',
      end: high.end,
      single: false,
      scaled: true,
      figures: [
        figureOf(text, low, low.scale ?? 1, false, null, at, lowTextEnd),
        figureOf(
          text,
          high.amount,
          highScale,
          false,
          null,
          high.start,
          high.end,
        ),
      ],
    }
  }
  const lowScale = low.scale ?? highScale
  if (centsOf(low, lowScale) > centsOf(high.amount, highScale)) {
    return unreadable
  }
  return {
    kind: 'figures',
    end: high.end,
    single: false,
    scaled: true,
    figures: [
      figureOf(
        text,
        low,
        lowScale,
        false,
        'atLeast',
        at,
        high.end,
        at,
        high.start,
      ),
      figureOf(
        text,
        high.amount,
        highScale,
        false,
        'atMost',
        at,
        high.end,
        high.start,
        high.end,
      ),
    ],
  }
}

// Reads one money expression that starts at `at`. A start that is not a
// currency mark, a sign, a parenthesis, or a digit is "none".
function readExpression(text: string, at: number): Expression {
  let position = at
  const open = text[position] === '('
  if (open) position += 1
  const leadingMinus =
    text[position] === '-' &&
    !isWordCharacter(text[at - 1]) &&
    (stickyAt(CURRENCY, text, position + 1) !== null ||
      isDigit(text[position + 1]))
  if (leadingMinus) position += 1
  const currency = stickyAt(CURRENCY, text, position)
  const unreadable = (reach: number): Expression => {
    // Everything up to the next space belongs to the bad expression.
    let end = Math.max(reach, position)
    while (end < text.length && text[end] !== ' ') end += 1
    return { kind: 'unreadable', end }
  }

  if (currency === null) {
    // Only the suffix form starts with a digit.
    if (!isDigit(text[position])) return { kind: 'none' }
    const low = readAmount(text, position)
    if (low === null || low === 'junk') return { kind: 'none' }
    const lowSuffix = stickyAt(SUFFIX, text, low.end)
    if (lowSuffix === null) {
      // "5 to 10 million dollars": a range whose high end carries the
      // suffix. Without the suffix this is not money.
      if (open || leadingMinus) return { kind: 'none' }
      // A marked high end ("5 to $10 million") is read on its own, and
      // RANGE_BEFORE makes it unknown.
      const high = readRangeEnd(text, at, low.end, low)
      if (high === null || high === 'junk' || high.marked) {
        return { kind: 'none' }
      }
      if (stickyAt(SUFFIX, text, high.amount.end) === null) {
        return { kind: 'none' }
      }
      // In a sentence with change wording, a bare number before "to" is
      // not a range low end: "increased from 31 million dollars in 2023 to
      // 55 million dollars".
      if (
        !(high.word === 'to' && CHANGE_BEFORE.test(text.slice(0, at))) &&
        CHANGE_ANYWHERE.test(sentenceBefore(text, at))
      ) {
        return { kind: 'none' }
      }
      return pairOf(text, at, low, low.end, high, false)
    }
    let end = low.end + lowSuffix[0].length
    const high = readRangeEnd(text, at, end, low)
    if (high === 'junk') return unreadable(end)
    if (high !== null) {
      return pairOf(text, at, low, end, high, open || leadingMinus)
    }
    let negative = leadingMinus
    if (open) {
      if (text[end] !== ')') return { kind: 'none' }
      end += 1
      negative = !leadingMinus
      if (leadingMinus) return unreadable(end)
    }
    if (!endsOnBoundary(text, end)) return unreadable(end)
    return {
      kind: 'figures',
      end,
      single: true,
      scaled: low.scale !== null,
      figures: [figureOf(text, low, low.scale ?? 1, negative, null, at, end)],
    }
  }

  position += currency[0].length
  if (text[position] === ' ') position += 1
  const innerMinus = text[position] === '-'
  if (innerMinus) position += 1
  if (text[position] === ' ') position += 1
  const low = readAmount(text, position)
  if (low === null || low === 'junk') return unreadable(position)
  let end = low.end
  end += stickyAt(TRAILING_DOLLARS, text, end)?.[0].length ?? 0

  const high = readRangeEnd(text, at, end, low)
  if (high === 'junk') return unreadable(end)
  if (high !== null) {
    const pair = pairOf(
      text,
      at,
      low,
      end,
      high,
      open || leadingMinus || innerMinus,
    )
    return pair.kind === 'unreadable' ? unreadable(pair.end) : pair
  }

  let negative = leadingMinus || innerMinus
  if (open) {
    if (text[end] === ')') {
      end += 1
      if (negative) return unreadable(end)
      negative = true
    } else {
      // A "(" with no ")" right after the figure is ordinary prose.
      return readExpression(text, at + 1)
    }
  } else if (leadingMinus && innerMinus) {
    return unreadable(end)
  }
  if (!endsOnBoundary(text, end)) return unreadable(end)
  return {
    kind: 'figures',
    end,
    single: true,
    scaled: low.scale !== null,
    figures: [figureOf(text, low, low.scale ?? 1, negative, null, at, end)],
  }
}

// Only these can start money: "$" anywhere, "US$" or "USD" or "(" or "-"
// after a non-word character, and a digit that does not continue a word, a
// number ("25" in "1,25"), or a run of numbers ("000" in "1 250 000").
function mayStartMoney(text: string, at: number): boolean {
  const here = text[at]
  const before = text[at - 1]
  if (here === '$') return true
  if (isWordCharacter(before)) return false
  if (here === '(' || here === '-') return true
  if (/^(?:US\$|USD)/i.test(text.slice(at, at + 3))) return true
  if (!isDigit(here)) return false
  if (before === ' ' && isDigit(text[at - 2])) return false
  return !((before === ',' || before === '.') && isDigit(text[at - 2]))
}

// Where money starts: a currency mark, or a number that might take a
// "dollars" suffix. Each mark must sit inside a figure the parser read, or
// the text has money the checker cannot read. Any decimal digit counts, so
// "５ dollars" is unreadable, not invisible.
const MONEY_MARK =
  /US\$|\$|(?<![\p{L}\p{N}])USD(?!\p{L})|\p{Nd}[ -]?(?:(?:thousand|million|billion|trillion|mil|mln|bln|bn|mm|mn|tn|k|m|b)[ -]?)?dollar/giu

// The text money is read from: folded like quotes, with an em dash or a
// run of two or more hyphens set off by spaces, so "$5 million—more" ends
// the figure at the dash and "$5 -- $10" is a range.
export function moneyText(text: string): string {
  return foldForMatch(text.replace(/[—―]|-{2,}/g, ' - '))
}

export type MoneyReading = {
  figures: DollarFigure[]
  // A short snippet for each piece of money the parser could not read.
  unreadable: string[]
}

// The qualifier a figure gets from the words around it and from ranges the
// grammar could not read whole.
function contextQualifier(
  text: string,
  read: Read,
  figure: Read['figures'][number],
): Qualifier | null {
  let qualifier = combineQualifiers(
    qualifierBefore(text, figure.start),
    qualifierAfter(text, figure.end),
  )
  if (!read.single) return qualifier
  const before = text.slice(Math.max(0, figure.start - 80), figure.start)
  const after = text.slice(figure.end, figure.end + 80)
  const change = CHANGE_ANYWHERE.test(sentenceBefore(text, figure.start))
  if (RANGE_BEFORE.test(before) && !change) qualifier = 'unknown'
  if (RANGE_AFTER.test(after) && !change) qualifier = 'unknown'
  if (BETWEEN_BEFORE.test(before) && BETWEEN_AFTER.test(after)) {
    qualifier = 'unknown'
  }
  if (!read.scaled && borrowsScale(text, figure.end)) qualifier = 'unknown'
  return qualifier
}

export function readMoney(raw: string): MoneyReading {
  return readFoldedMoney(moneyText(raw))
}

// readMoney for text that has already been through moneyText. Positions
// are in that text.
export function readFoldedMoney(text: string): MoneyReading {
  const figures: DollarFigure[] = []
  const spans: Array<[number, number]> = []
  const unreadable: string[] = []
  let at = 0
  while (at < text.length) {
    const expression: Expression = mayStartMoney(text, at)
      ? readExpression(text, at)
      : { kind: 'none' }
    if (expression.kind === 'none') {
      at += 1
      continue
    }
    if (expression.kind === 'unreadable') {
      unreadable.push(text.slice(at, at + 16).trim())
    } else {
      for (const figure of expression.figures) {
        figures.push({
          ...figure,
          qualifier: combineQualifiers(
            figure.qualifier,
            contextQualifier(text, expression, figure),
          ),
        })
      }
    }
    spans.push([at, expression.end])
    at = Math.max(expression.end, at + 1)
  }
  for (const mark of text.matchAll(MONEY_MARK)) {
    const index = mark.index
    if (spans.some(([start, end]) => index >= start && index < end)) continue
    unreadable.push(text.slice(index, index + 16).trim())
  }
  return { figures, unreadable }
}
