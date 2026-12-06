import { foldForMatch } from './quotes'

// Reading dollar figures out of text. All pure.
//
// The rule (round 4). A money expression is read whole or it is
// unreadable. The grammar, in order:
//   1. optional "(" for an accounting negative, or a "-" right before it
//   2. a currency mark: "$", "US$", or "USD"
//   3. optional "-" after the mark ("$-5")
//   4. digits: "1,250,000" (groups of three) or "1250000", then optional
//      decimals ".50"
//   5. optional scale word. Any scale word may be joined straight on
//      ("$5m", "$1.25million"). Only a word of two or more letters may
//      follow a space or a hyphen ("$5 million", "$1.25-million", "$3 mil")
//   6. a closing ")" when step 1 opened one
//   7. a boundary: the end of the text, whitespace, or ". , ; : ! ? ) " ' ]
//      \u2026 (an ellipsis)", where "." and "," and "/" must not be followed by a digit
// The suffix form is the same number and scale followed by "dollars",
// "dollar", or "USD" ("5 million dollars", "5-dollar"), then a boundary.
//
// Anything that starts like money and does not end on a boundary is
// unreadable: "$12,50", "$1.25-million2", "$5 millions", "$5 m", "$5%". An
// unreadable expression gives no figure at all, never a figure for the part
// that did parse. A draft with unreadable money is flagged. In a record,
// unreadable money is simply not there to match.
//
// Ranges are read on purpose. "$5-10 million", "$5-$10 million",
// "$5 to $10 million", "$5 million to $10 million", and "between $5 million
// and $10 million" give both ends. A low end without a scale takes the high
// end's scale. A range is unreadable when the high end has no scale but the
// low end does ("$5 million-10"), when the low end is bigger than the high
// end after scaling ("$500 to $1 million"), when it is signed or in
// parentheses, or when a low end with no scale is followed by "to" and a
// bare number ("$5 to 10 parishes" could be money or a count). After a
// figure with a scale, "to" and a bare number is prose: "$5 million to 10
// parishes". The two ends of a range are bounds,
// not exact amounts: the low end is "at least" and the high end "at most"
// (see QUALIFIER_WORDS).

export type Qualifier = 'approx' | 'atMost' | 'atLeast'

// The rule (round 4). A figure with one of these words right before it, or
// a phrase right after it, is a qualified figure: the record does not state
// it as an exact amount. "Right before" means only spaces between the word
// and the figure, so "asked about the $5,000,000 contract" is not
// qualified. A qualified record figure never matches moneyImpact.amountUsd,
// and a draft may use it only with a qualifier of the same direction. Keep
// this the one list.
const QUALIFIER_WORDS: Record<
  Qualifier,
  { before: readonly string[]; after: readonly string[] }
> = {
  approx: {
    before: [
      'approximately',
      'approx.',
      'approx',
      'about',
      'around',
      'roughly',
      'an estimated',
      'estimated at',
      'estimated',
      'est.',
      'some',
      'close to',
      'circa',
      '~',
    ],
    after: ['or so'],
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
      'less than',
      'under',
      'below',
      'at most',
      'a maximum of',
      'maximum of',
      'just under',
    ],
    after: ['or less', 'or lower', 'or under', 'and under', 'and below'],
  },
  atLeast: {
    before: [
      'at least',
      'more than',
      'over',
      'above',
      'in excess of',
      'upwards of',
      'upward of',
      'exceeding',
      'no less than',
      'not less than',
      'a minimum of',
      'minimum of',
      'greater than',
      'just over',
    ],
    after: [
      'or more',
      'or greater',
      'or higher',
      'or above',
      'or over',
      'and up',
      'and above',
      'and over',
    ],
  },
}

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const QUALIFIER_PATTERNS = (
  Object.entries(QUALIFIER_WORDS) as Array<
    [Qualifier, { before: readonly string[]; after: readonly string[] }]
  >
).map(([qualifier, words]) => ({
  qualifier,
  // A word must start after a non-letter, so "turnover $5" is not "over".
  before: new RegExp(
    `[^\\p{L}\\p{N}](?:${words.before.map(escape).join('|')}) ?$`,
    'iu',
  ),
  after: new RegExp(
    `^ ?(?:${words.after.map(escape).join('|')})(?![\\p{L}\\p{N}])`,
    'iu',
  ),
}))

function qualifierAround(
  text: string,
  start: number,
  end: number,
): Qualifier | null {
  // A qualifier word must follow a non-letter. The space stands in for the
  // start of the text, and a window that starts mid-word cannot match.
  const before = `${start <= 40 ? ' ' : ''}${text.slice(Math.max(0, start - 40), start)}`
  const after = text.slice(end, end + 40)
  for (const pattern of QUALIFIER_PATTERNS) {
    if (pattern.before.test(before)) return pattern.qualifier
  }
  for (const pattern of QUALIFIER_PATTERNS) {
    if (pattern.after.test(after)) return pattern.qualifier
  }
  return null
}

export type DollarFigure = {
  text: string
  // Signed. A leading minus or accounting parentheses make it negative.
  cents: number
  // The rounding step the writing implies, in cents. "$6.3 million" is
  // written to the nearest $100,000; "$6,299,776" to the nearest dollar.
  stepCents: number
  qualifier: Qualifier | null
  // Where the figure sits in moneyText(text).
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

const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/y
// "USD999" is money; "USDA" is not.
const CURRENCY = /US\$|\$|USD(?!\p{L})/iuy
const SUFFIX = /[ -]?(dollars|dollar|usd)(?![\p{L}\p{N}])/iuy
// "$5 million dollars" reads as $5 million.
const TRAILING_DOLLARS = / dollars(?![\p{L}\p{N}])/iuy
const LETTERS = /\p{L}+/uy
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
  if (next === '.' || next === ',' || next === '/') {
    return !isDigit(text[at + 1])
  }
  return /[;:!?)"'\]\u2026]/.test(next)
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
  } else if (separator !== '' && letters.length > 0) {
    // "$5 millions", "$5 mill", "$5 m", "$5-thing": letters that start
    // like a scale word, or a single scale letter after a space, are a
    // scale the grammar does not allow, not the end of the figure.
    const lower = letters.toLowerCase()
    const startsLikeScale = SPACED_SCALE_WORDS.some((candidate) =>
      lower.startsWith(candidate),
    )
    if (separator === '-' || startsLikeScale || lower in SCALES) return 'junk'
  }
  if (!Number.isFinite(value)) return 'junk'
  return { value, decimals, scale, end }
}

function centsOf(amount: Amount, scale: number): number {
  return Math.round(amount.value * scale * 100)
}

function stepOf(amount: Amount, scale: number): number {
  return Math.max(Math.round((scale * 100) / 10 ** amount.decimals), 1)
}

type Expression =
  | { kind: 'figures'; figures: DollarFigure[]; end: number }
  | { kind: 'unreadable'; end: number }
  | { kind: 'none' }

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
    const amount = readAmount(text, position)
    if (amount === null || amount === 'junk') return { kind: 'none' }
    const suffix = stickyAt(SUFFIX, text, amount.end)
    if (suffix === null) return { kind: 'none' }
    let end = amount.end + suffix[0].length
    let negative = leadingMinus
    if (open) {
      if (text[end] !== ')') return { kind: 'none' }
      end += 1
      negative = !leadingMinus
      if (leadingMinus) return unreadable(end)
    }
    if (!endsOnBoundary(text, end)) return unreadable(end)
    const scale = amount.scale ?? 1
    const cents = centsOf(amount, scale)
    return {
      kind: 'figures',
      end,
      figures: [
        {
          text: text.slice(at, end),
          cents: negative && cents !== 0 ? -cents : cents,
          stepCents: stepOf(amount, scale),
          qualifier: null,
          start: at,
          end,
        },
      ],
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

  const high = readRangeEnd(text, at, end, low.scale !== null)
  if (high === 'junk') return unreadable(end)
  if (high !== null) {
    if (open || leadingMinus || innerMinus) return unreadable(high.end)
    if (low.scale !== null && high.amount.scale === null) {
      return unreadable(high.end)
    }
    const highScale = high.amount.scale ?? 1
    const lowScale = low.scale ?? highScale
    const lowCents = centsOf(low, lowScale)
    const highCents = centsOf(high.amount, highScale)
    if (lowCents > highCents || !endsOnBoundary(text, high.end)) {
      return unreadable(high.end)
    }
    return {
      kind: 'figures',
      end: high.end,
      figures: [
        {
          text: text.slice(at, high.start),
          cents: lowCents,
          stepCents: stepOf(low, lowScale),
          qualifier: 'atLeast',
          start: at,
          end: high.end,
        },
        {
          text: text.slice(high.start, high.end),
          cents: highCents,
          stepCents: stepOf(high.amount, highScale),
          qualifier: 'atMost',
          start: at,
          end: high.end,
        },
      ],
    }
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
  const scale = low.scale ?? 1
  const cents = centsOf(low, scale)
  return {
    kind: 'figures',
    end,
    figures: [
      {
        text: text.slice(at, end),
        cents: negative && cents !== 0 ? -cents : cents,
        stepCents: stepOf(low, scale),
        qualifier: null,
        start: at,
        end,
      },
    ],
  }
}

// The high end of a range that starts with a low end ending at `at`, or
// null when no range follows, or "junk" when a range starts but cannot be
// read.
function readRangeEnd(
  text: string,
  expressionStart: number,
  at: number,
  lowHasScale: boolean,
): { amount: Amount; start: number; end: number } | 'junk' | null {
  const dash = /^ ?- ?/.exec(text.slice(at, at + 3))
  const to = text.startsWith(' to ', at)
  const between =
    text.startsWith(' and ', at) &&
    /(?:^|[^\p{L}])between $/iu.test(text.slice(0, expressionStart))
  if (dash === null && !to && !between) return null
  const separator = dash !== null ? dash[0].length : to ? 4 : 5
  let position = at + separator
  const start = position
  const currency = stickyAt(CURRENCY, text, position)
  if (currency !== null) {
    position += currency[0].length
    if (text[position] === ' ') position += 1
  } else if (dash === null) {
    // "$5 to 10 parishes" may be "$5 to $10 million" or a count, so it is
    // unreadable. "$5 million to 10 parishes" is a full figure, then prose.
    return isDigit(text[position]) && !lowHasScale ? 'junk' : null
  }
  const amount = readAmount(text, position)
  if (amount === null) return currency === null ? null : 'junk'
  if (amount === 'junk') return 'junk'
  const end =
    amount.end + (stickyAt(TRAILING_DOLLARS, text, amount.end)?.[0].length ?? 0)
  return { amount, start, end }
}

// Only these can start money: "$" anywhere, "US$" or "USD" or "(" or "-"
// after a non-word character, and a digit that does not continue a word or
// a number ("25" in "1,25" is not a start).
function mayStartMoney(text: string, at: number): boolean {
  const here = text[at]
  const before = text[at - 1]
  if (here === '$') return true
  if (isWordCharacter(before)) return false
  if (here === '(' || here === '-') return true
  if (/^(?:US\$|USD)/i.test(text.slice(at, at + 3))) return true
  if (!isDigit(here)) return false
  return !((before === ',' || before === '.') && isDigit(text[at - 2]))
}

// Where money starts: a currency mark, or a number that might take a
// "dollars" suffix. Each mark must sit inside a figure the parser read, or
// the text has money the checker cannot read.
const MONEY_MARK =
  /US\$|\$|(?<![\p{L}\p{N}])USD(?!\p{L})|\d[ -]?(?:(?:thousand|million|billion|trillion|mil|mln|bln|bn|mm|mn|tn|k|m|b)[ -]?)?dollar/giu

// The text money is read from: folded like quotes, with an em dash set off
// by spaces, so "$5 million—more" ends the figure at the dash.
export function moneyText(text: string): string {
  return foldForMatch(text.replace(/[\u2014\u2015]/g, ' - '))
}

export type MoneyReading = {
  figures: DollarFigure[]
  // A short snippet for each piece of money the parser could not read.
  unreadable: string[]
}

export function readMoney(raw: string): MoneyReading {
  const text = moneyText(raw)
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
          qualifier:
            figure.qualifier ?? qualifierAround(text, figure.start, figure.end),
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
