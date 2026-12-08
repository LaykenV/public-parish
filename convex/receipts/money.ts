import {
  codePointAt,
  codePointBefore,
  foldForMatch,
  isWordCharacter,
} from './quotes'

// Reading dollar figures out of text. All pure.
//
// The money check has two tiers (round 7).
//
// Tier 1, guarantees. Mechanical rules with an exact spec. A miss is a bug.
//
//   G1 What a money token is. Text is read after a compatibility map:
//      fullwidth ASCII (U+FF01 to U+FF5E) and the small dollar sign
//      (U+FE69) become plain ASCII, and every decimal digit (\p{Nd}, math
//      digits included) becomes its ASCII digit. Quotes are matched on the
//      original text, so no quote offset moves.
//      Currency marks before the number: "$", "US$", "US $", "U.S.$",
//      "U.S. $", "USD" ("US" in capitals, "USD" in any case). After the
//      number: "dollars", "dollar", "US dollars", "U.S. dollars", "USD".
//      The number: digits with correct thousands grouping ("1,250,000") or
//      none ("1250000"), optional decimals. An optional scale word, from
//      this closed list: thousand, million, billion, trillion, mil, mln,
//      bln, mm, mn, bn, tn, k, m, b. A single letter only with no space
//      ("$5m"). An optional rate ("a year", "-per-month"), which does not
//      change the value.
//      Unreadable: a digit-bearing token touching a currency mark that this
//      grammar cannot read whole, such as "$12,50", "$5 millon", "$.5", "5
//      k dollars", "a-$5", or "7-$5". In a draft it flags. In a record it
//      matches nothing.
//      Two numbers joined by a connector (a dash, "to", "through", "thru",
//      or "and" after "between") share a mark and a scale by this
//      convention:
//        - "$5-10 million": the first has a prefix mark and no scale, the
//          second no mark and a scale. Both are money at that scale.
//        - "5 to 10 million dollars": the first has no mark, the second a
//          suffix mark. The first takes the mark, and the scale when it has
//          none.
//        - "$1 to $5 million": both marked, only the second has a scale,
//          and the first has no thousands separators. Both are unreadable.
//        - "$500,000 to $1 million": the same with separators. Each side
//          is read at its own value.
//        - Sharing fails, and both sides are unreadable, when a side is
//          signed or in parentheses, when a borrowed scale meets thousands
//          separators, when it would make the first side bigger, or when
//          the first side has a scale and the second does not.
//        - Two numbers glued by a hyphen that fit none of these ("7-$5",
//          "$5-10", "5 dollars-10") are unreadable.
//   G2 Sign.
//        - An attached minus is negative: "-$5,000", "$-5,000", "$ -5,000",
//          "-5,000 dollars", and the Unicode minus "−" with or without a
//          space after it.
//        - A spaced ASCII hyphen or a dash before a figure is a separator,
//          never a minus: "Paving - $250,000" is positive. A run of two or
//          more hyphens, an em dash, and a horizontal bar are dashes.
//        - A parenthesized amount is negative when it is a cell in a table
//          row. Outside a table row it is positive when the token right
//          before the "(" is a number word (one to nineteen, the tens,
//          hundred, thousand, million, billion, trillion), "dollar" or
//          "dollars", "cents", or a fraction of a dollar ("NN/100" or
//          "No/100"), or when "dollars" comes right after the ")": "Two
//          Hundred Fifty Thousand ($250,000.00) Dollars", "Five Hundred
//          Dollars ($500.00)", "Fifty Thousand and No/100 ($50,000.00)".
//          The written cents in "00/100 Dollars" are not money. Anywhere
//          else its sign is not known and the figure is "unknown". Spaces
//          inside the parentheses do not change this. A "(" with no ")" is
//          unknown. A minus inside parentheses is unreadable.
//   G3 Value. A draft figure matches a record figure when it is equal, or
//      is that figure rounded half away from zero to the draft's own
//      precision, with at least two significant digits and the same sign
//      (validation.ts). Values are exact decimals; no float is compared.
//      amountUsd must be finite, whole cents read from its shortest decimal
//      form, with its cents inside the safe-integer range. Thresholds are
//      exact and inclusive, and use the smallest value among the draft
//      figure and every record figure it could stand for.
//   G4 Evidence boundaries (quotes.ts). A quote or passage may not start or
//      end inside a numeric token.
//
// Tier 2, screens. Best-effort rules that catch the common ways a draft can
// misstate a figure: qualifier phrases, pairs, the zone, and table labels.
// A screen can only make a figure "unknown" or give it a qualifier class.
// It never changes a value, never makes text readable, and never adds a
// figure, so a draft that passes with screens on passes with screens off
// (`SCREENS_OFF`). The reviewer model is the check on meaning; screens are
// a second net under it. A phrase no screen lists is a known limit, not a
// bug. The screens are described where they are coded below.

export type QualifierClass =
  | 'about'
  | 'nearly'
  | 'atLeast'
  | 'moreThan'
  | 'atMost'
  | 'estimatedAtMost'
  | 'lessThan'
  | 'average'
export type Qualifier = QualifierClass | 'unknown'

// A written value: units × 10^exp cents. exp is the step the writing
// rounds to, so "$6.3 million" is 63 × 10^7 and "$0.016" is 16 × 10^-1.
// Values compare exactly, at their written precision.
export type Exact = { units: bigint; exp: number }

export type MoneyOptions = { screens: boolean }
export const SCREENS_ON: MoneyOptions = { screens: true }
export const SCREENS_OFF: MoneyOptions = { screens: false }

export type DollarFigure = {
  text: string
  // Signed, for messages and tests only. No decision reads it (G3).
  cents: number
  value: Exact
  // With screens off this is null, or "unknown" when the sign is unknown.
  qualifier: Qualifier | null
  // Both values of a clean pair, in the order written, or null. Screens.
  pair: readonly [Exact, Exact] | null
  // Where the figure sits in the text it was read from.
  start: number
  end: number
}

const pow10 = (exp: number) => 10n ** BigInt(exp)

export function compareExact(a: Exact, b: Exact): number {
  const exp = Math.min(a.exp, b.exp)
  const left = a.units * pow10(a.exp - exp)
  const right = b.units * pow10(b.exp - exp)
  return left === right ? 0 : left < right ? -1 : 1
}

export const sameValue = (a: Exact, b: Exact) => compareExact(a, b) === 0

export const minExact = (a: Exact, b: Exact) =>
  compareExact(a, b) <= 0 ? a : b

// True when `record` rounded half away from zero to the step `draft` is
// written at gives `draft`.
export function roundsTo(record: Exact, draft: Exact): boolean {
  if (record.exp >= draft.exp) return sameValue(record, draft)
  const divisor = pow10(draft.exp - record.exp)
  const size = record.units < 0n ? -record.units : record.units
  const rounded = (size * 2n + divisor) / (2n * divisor)
  return (record.units < 0n ? -rounded : rounded) === draft.units
}

// For messages and tests only.
export const centsOf = (value: Exact) => Number(`${value.units}e${value.exp}`)

// amountUsd as exact cents, read from the number's shortest decimal form
// (G3): 90071992547409.9 is .90, never .91.
export function amountExact(
  amount: number,
):
  | { value: Exact }
  | { error: 'not a number' | 'not whole cents' | 'too large' } {
  if (!Number.isFinite(amount)) return { error: 'not a number' }
  const match = /^(-)?(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(amount))
  if (match === null) return { error: 'not a number' }
  const fraction = (match[3] as string | undefined) ?? ''
  let units = BigInt(`${match[2]}${fraction}`)
  let exp = Number((match[4] as string | undefined) ?? 0) - fraction.length + 2
  if (exp < 0) {
    if (units % pow10(-exp) !== 0n) return { error: 'not whole cents' }
    units /= pow10(-exp)
    exp = 0
  }
  if (exp > 20) return { error: 'too large' }
  const cents = units * pow10(exp)
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return { error: 'too large' }
  return { value: { units: match[1] === '-' ? -cents : cents, exp: 0 } }
}

// G1. The compatibility map.
const digitValues = new Map<string, string>()
function asciiDigit(digit: string): string {
  const known = digitValues.get(digit)
  if (known !== undefined) return known
  // Decimal digits come in runs of ten from 0 to 9.
  let zero = digit.codePointAt(0)!
  while (/^\p{Nd}$/u.test(String.fromCodePoint(zero - 1))) zero -= 1
  const value = String((digit.codePointAt(0)! - zero) % 10)
  digitValues.set(digit, value)
  return value
}

function compatible(text: string): string {
  return text
    .replace(/[\uFF01-\uFF5E]/g, (character) =>
      String.fromCharCode(character.charCodeAt(0) - 0xfee0),
    )
    .replace(/\uFE69/g, '$')
    .replace(/(?![0-9])\p{Nd}/gu, asciiDigit)
}

// The text money is read from: the compatibility map, the Unicode minus
// glued to what follows (G2), dashes set off by spaces, then folded like
// quotes. "$5 million—more" ends the figure at the dash, and "$5 -- $10"
// is joined by a spaced dash.
export function moneyText(text: string): string {
  return foldForMatch(
    compatible(text)
      .replace(/\u2212\s*/g, '\u2212')
      .replace(/[—―]|-{2,}/g, ' - '),
  )
}

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/

// Lines folded on their own and joined with a space, which is what folding
// the whole text gives, with where each line starts.
export type MoneyLines = {
  text: string
  lines: Array<{ index: number; start: number; end: number }>
}

export function moneyLines(lines: readonly string[]): MoneyLines {
  let text = ''
  const spans: MoneyLines['lines'] = []
  lines.forEach((line, index) => {
    const folded = moneyText(line)
    if (folded.length === 0) return
    if (text.length > 0) text += ' '
    spans.push({ index, start: text.length, end: text.length + folded.length })
    text += folded
  })
  return { text, lines: spans }
}

// Scale words, as powers of ten (G1).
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

// A word right after an unscaled figure and a space makes the figure
// unreadable when it could be a scale word misspelled, cut short, or grown:
// a single scale letter ("$5 m"), the same first three letters as a scale
// word ("$5 mill", "$5 milln"), within two edits of a long scale word or
// "hundred" ("$5 millon"), or a two-letter abbreviation plus letters
// ("$5 mnx"). Targeted ordinary words ("funded", "billing", "bill",
// "bills", "millage") plus unrelated prose ("monthly", "base", "kWh") stay
// prose.
const PROSE_NOT_SCALE = new Set([
  'funded',
  'billing',
  'bill',
  'bills',
  'millage',
])

function scaleJunk(word: string): boolean {
  if (word.length === 1) return isScale(word)
  if (PROSE_NOT_SCALE.has(word)) return false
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
const CURRENCY = /(?:U\.S\.|US) ?\$|\$|[Uu][Ss][Dd](?!\p{L})/uy
const US_MARK = /^(?:(?:U\.S\.|US) ?\$|[Uu][Ss][Dd](?!\p{L}))/u
// "USD" right before a number belongs to that number: "262-USD 1,000" is
// not "262 USD".
const SUFFIX =
  /[ -]?(?:(?:(?:U\.S\.|US) )?(?:dollars|dollar)|usd(?! ?\d))(?![\p{L}\p{N}])/iuy
// "$5 million dollars" reads as $5 million.
const TRAILING_DOLLARS = / (?:(?:U\.S\.|US) )?dollars(?![\p{L}\p{N}])/iuy
// "dollars" right after the ")" of a parenthesized amount (G2).
const DOLLARS_AFTER = / ?dollars?(?![\p{L}\p{N}])/iuy
// A rate is read as part of the figure: "$5-a-month to $10-a-month".
const RATE = /[ -](?:a|an|per)[ -](year|month|day|hour)(?![\p{L}\p{N}-])/iuy
const LETTERS = /\p{L}+/uy
const SPACE_GROUPED = / \d{3}(?!\d)/y
// The word right before "(" that makes a parenthesized amount positive
// (G2): a number word, "dollar" or "dollars", "cents", or a fraction of a
// dollar, "NN/100" or "No/100".
const WORD_BEFORE_PAREN =
  /(?<![\p{L}\p{N}/])(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|dollars?|cents|\d{2}\/100|no\/100) ?$/iu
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
  if (next === '-') {
    // A hyphen then a Unicode minus reads "--" here: "89-−5".
    return /^- ?-?(?:[($\d]|US|U\.S\.)/i.test(text.slice(at, at + 7))
  }
  if (next === '.' || next === ',' || next === '/') {
    return !isAsciiDigit(text[at + 1])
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
  minus: boolean
  paren: boolean
  unclosed: boolean
  dollarsAfter: boolean
  // Tier 1, after sharing (G1) and sign (G2).
  money: boolean
  unreadable: boolean
  signUnknown: boolean
  negative: boolean
  // The atom joined to this one by a connector, either side.
  next: Atom | null
  previous: Atom | null
  glued: boolean
  // Screens.
  pair: readonly [Exact, Exact] | null
  partner: Atom | null
  unknown: boolean
  qualifier: Qualifier | null
  claimStart: number
}

// One number at `at`, money or not. Returns "junk" when money starts here
// but runs into something the grammar does not allow, and null when no
// number starts here or a number without a currency mark is malformed.
function readAtom(text: string, at: number): Atom | 'junk' | null {
  let position = at
  const open = text[position] === '('
  if (open) {
    position += 1
    if (text[position] === ' ') position += 1
  }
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
    inner = text[position] === '-' && isAsciiDigit(text[position + 1])
    if (inner) position += 1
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
  let paren = false
  let unclosed = false
  let dollarsAfter = false
  if (open) {
    const close = text[end] === ' ' && text[end + 1] === ')' ? end + 1 : end
    if (text[close] === ')') {
      if (minus || inner) return mark === null ? null : 'junk'
      paren = true
      end = close + 1
      const dollars = sticky(DOLLARS_AFTER, text, end)
      if (dollars !== null) {
        dollarsAfter = true
        end += dollars[0].length
        mark ??= 'suffix'
      }
    } else {
      unclosed = true
    }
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
    minus: minus || inner,
    paren,
    unclosed,
    dollarsAfter,
    money: mark !== null,
    unreadable: false,
    signUnknown: false,
    negative: minus || inner,
    next: null,
    previous: null,
    glued: false,
    pair: null,
    partner: null,
    unknown: false,
    qualifier: null,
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

// Only these can start money: "$" anywhere; "(" and "-" anywhere (the scan
// decides what a glued one means); "US$", "US $", "U.S. $", or "USD" after
// a non-word character; and a digit after a non-word character other than
// ".", ",", "/", ":", or "'", which glue it to what comes before. A digit
// after a space that follows a digit continues a run ("000" in "1 250
// 000").
function mayStartMoney(text: string, at: number): boolean {
  const here = text[at]
  if (here === '$' || here === '(' || here === '-') return true
  const before = codePointBefore(text, at)
  if (isWordCharacter(before)) return false
  if (here === 'U' || here === 'u') {
    return US_MARK.test(text.slice(at, at + 6))
  }
  if (!isAsciiDigit(here)) return false
  if (before !== undefined && /[.,/:']/.test(before)) return false
  return !(before === ' ' && isAsciiDigit(text[at - 2]))
}

// Where money starts: a currency mark, or a number and at most one word
// before "dollar". Each must sit inside a figure the parser read, or the
// text has money the checker cannot read. The cents in "Fifty Thousand
// and 00/100 Dollars" are not money (G2).
const MONEY_MARK =
  /\$|USD(?= ?\d)|(?<![\p{L}\p{N}])USD(?!\p{L})|(?<!(?<![\p{L}\p{N}])(?:\d{2}|no)\/10)\d[ -]?(?:\p{L}+[ -]?)?(?:(?:U\.S\.|US) )?dollar/giu

// Tier 1 joins (G1). Connectors: a dash, glued or spaced, "to", "through",
// "thru", and "and" after "between".
const CONNECTOR_GAP = /^(?:-| - | -|- | (?:to|through|thru|and) )$/i
const BETWEEN_BEFORE = /(?<![\p{L}\p{N}])between $/iu
const grouped = (atom: Atom) => atom.digits.includes(',')
const signed = (atom: Atom) => atom.minus || atom.paren || atom.unclosed

function join(text: string, first: Atom, second: Atom) {
  const gap = text.slice(first.end, second.start)
  if (!CONNECTOR_GAP.test(gap)) return
  if (
    /^ and $/i.test(gap) &&
    !BETWEEN_BEFORE.test(text.slice(Math.max(0, first.start - 8), first.start))
  ) {
    return
  }
  first.next = second
  second.previous = first
  first.glued = gap === '-'
  const unreadable = () => {
    first.unreadable = second.unreadable = true
  }
  const unsigned = !signed(first) && !signed(second)
  if (first.mark !== null && second.mark !== null) {
    if (first.scale === null && second.scale !== null && !grouped(first)) {
      unreadable()
    }
    return
  }
  if (first.mark === 'prefix' && second.mark === null) {
    if (first.scale !== null || second.scale === null) {
      if (first.glued) unreadable()
      return
    }
    const low = exactOf(first, second.scale)
    if (
      !unsigned ||
      grouped(first) ||
      compareExact(low, exactOf(second, second.scale)) > 0
    ) {
      unreadable()
      return
    }
    first.scale = second.scale
    second.money = true
    return
  }
  if (first.mark === null && second.mark === 'suffix') {
    let scale = first.scale
    if (scale === null && second.scale !== null) {
      if (grouped(first)) {
        unreadable()
        return
      }
      scale = second.scale
    }
    if (
      !unsigned ||
      (first.scale !== null && second.scale === null) ||
      (scale !== first.scale &&
        compareExact(exactOf(first, scale), exactOf(second, second.scale)) > 0)
    ) {
      unreadable()
      return
    }
    first.scale = scale
    first.money = true
    return
  }
  if (first.glued && (first.mark !== null || second.mark !== null)) unreadable()
}

// G2. The sign of a parenthesized amount.
function resolveSign(
  text: string,
  atom: Atom,
  cellStarts: ReadonlySet<number>,
) {
  if (atom.unclosed) atom.signUnknown = true
  if (!atom.paren) return
  if (cellStarts.has(atom.start)) {
    atom.negative = true
  } else if (
    !atom.dollarsAfter &&
    !WORD_BEFORE_PAREN.test(
      text.slice(Math.max(0, atom.start - 12), atom.start),
    )
  ) {
    atom.signUnknown = true
  }
}

export type MoneyReading = {
  figures: DollarFigure[]
  // A short snippet for each piece of money the parser could not read.
  unreadable: string[]
}

export type MoneyContext = MoneyOptions & {
  // Where each line starts in the text, for the label screen (S8).
  lineStarts?: readonly number[]
  // Where each table cell starts, for the sign of "(250,000)" (G2).
  cellStarts?: ReadonlySet<number>
}

export function readMoney(
  raw: string,
  options: MoneyOptions = SCREENS_ON,
): MoneyReading {
  const { text, lines } = moneyLines(raw.split(LINE_BREAK))
  return readMoneyText(text, {
    ...options,
    lineStarts: lines.map((line) => line.start),
  })
}

// readMoney for text that has already been through moneyText. Positions
// are in that text.
export function readMoneyText(
  text: string,
  context: MoneyContext,
): MoneyReading {
  const atoms: Atom[] = []
  const spans: Array<[number, number]> = []
  const unreadable: Array<[number, string]> = []
  const junk = (at: number) => {
    let end = at + 1
    while (end < text.length && text[end] !== ' ') end += 1
    unreadable.push([at, text.slice(at, at + 16).trim()])
    spans.push([at, end])
    return end
  }
  for (let at = 0; at < text.length;) {
    const atom = mayStartMoney(text, at) ? readAtom(text, at) : null
    if (atom === null) {
      at += 1
    } else if (atom === 'junk') {
      at = junk(at)
    } else if (
      text[at] !== '$' &&
      text[at] !== '(' &&
      isWordCharacter(codePointBefore(text, at))
    ) {
      // A "-" glued to a word or number on its left. Right after a number
      // it is a connector ("$5-$10", "7-2"). Otherwise it joins money to a
      // word ("a-$5"), which is unreadable, or it is a hyphen in a word.
      const last = atoms[atoms.length - 1] as Atom | undefined
      if (last?.end === at) at += 1
      else if (atom.mark !== null) at = junk(at)
      else at += 1
    } else {
      atoms.push(atom)
      at = Math.max(atom.end, at + 1)
    }
  }
  for (let index = 0; index + 1 < atoms.length; index += 1) {
    join(text, atoms[index], atoms[index + 1])
  }
  const cellStarts = context.cellStarts ?? new Set<number>()
  for (const atom of atoms) {
    if (atom.unreadable) {
      unreadable.push([
        atom.start,
        text.slice(atom.start, atom.start + 16).trim(),
      ])
      spans.push([atom.start, atom.end])
      continue
    }
    resolveSign(text, atom, cellStarts)
  }
  const money = atoms.filter((atom) => atom.money && !atom.unreadable)
  for (const atom of money) spans.push([atom.start, atom.end])
  if (context.screens) {
    screen(text, atoms, money, context.lineStarts ?? [0])
  }
  const figures: DollarFigure[] = money.map((atom) => {
    const value = exactOf(atom, atom.scale)
    let qualifier: Qualifier | null = null
    if (atom.signUnknown) qualifier = 'unknown'
    else if (context.screens)
      qualifier = atom.unknown ? 'unknown' : atom.qualifier
    return {
      text: text.slice(atom.start, atom.end),
      cents: centsOf(value),
      value,
      qualifier,
      pair: qualifier === null ? atom.pair : null,
      start: atom.start,
      end: atom.end,
    }
  })
  spans.sort((a, b) => a[0] - b[0])
  let span = 0
  for (const mark of text.matchAll(MONEY_MARK)) {
    while (span < spans.length && spans[span][1] <= mark.index) span += 1
    if (span < spans.length && spans[span][0] <= mark.index) continue
    unreadable.push([
      mark.index,
      text.slice(mark.index, mark.index + 16).trim(),
    ])
  }
  unreadable.sort((a, b) => a[0] - b[0])
  return { figures, unreadable: unreadable.map(([, snippet]) => snippet) }
}

// ---------------------------------------------------------------------
// Tier 2, screens. Each one can only make a figure unknown or class it.

// Listed phrases, in one table. Each has a class, or "unknown" when the
// words qualify a figure in a way code will not classify. A space in a
// phrase also matches a hyphen ("not-to-exceed"), and the longest phrase
// wins, so "no less than" is at least, never "less than".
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
  ],
  estimatedAtMost: [],
  lessThan: ['less than', 'under', 'below', 'fewer than', 'lower than'],
  average: [
    'average',
    'an average',
    'an average of',
    'average of',
    'averaging',
    'averaged',
    'averages',
  ],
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
  average: ['on average'],
  unknown: ['more or less', 'give or take', 'or thereabouts', 'plus'],
}
// S2. Words that may sit between a listed phrase and its figure.
const CORE_LEAD_INS = [
  'a total of',
  'the sum of',
  'an amount of',
  'the amount of',
  'a maximum of',
  'amount of',
  'total of',
]
// Common public-record wording between a qualifier and its amount, such as
// "not to exceed budget of $105,000" and "estimated to cost $168 million".
const LEAD_INS = [
  ...CORE_LEAD_INS,
  'total budget of',
  'a budget of',
  'the budget of',
  'budget of',
  'construction cost is',
  'project cost is',
  'total cost is',
  'cost is',
  'total is',
  'construction cost of',
  'project cost of',
  'total cost of',
  'a cost of',
  'the cost of',
  'cost of',
  'a fee of',
  'fee of',
  'a price of',
  'price of',
  'contract amount of',
  'contract of',
  'to cost',
  'to be',
]

// The zone screen. A figure's zone is up to six words each way, stopping at
// the text the previous and next figures claim (S11), across line breaks,
// with no character cap (S6). A strong risk word there that no listed
// phrase claimed makes the figure unknown. Ambiguous words (over, under,
// up, about, around, more, less, above, below) count only inside a listed
// phrase or with a negation (S1), so "a $2 million contract approved over
// objections" stays exact.
const ESTIMATE_WORDS = new Set([
  'estimated',
  'estimate',
  'est',
  'estimates',
  'estimating',
])
// Averages stay non-exact so bare figures and amountUsd fail, while a draft
// that keeps "average" near the amount matches the record.
const AVERAGE_WORDS = new Set(['average', 'averaging', 'averages', 'averaged'])
const RISK_WORDS = new Set([
  'approximately',
  'approx',
  'roughly',
  ...ESTIMATE_WORDS,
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
  'range',
  'ranges',
  'ranged',
  'ranging',
  ...AVERAGE_WORDS,
  'circa',
  // Other forms of the same words.
  'approximate',
  'approximated',
  'approximation',
  'projected',
  'projection',
  'minimums',
  'maximums',
  'limits',
  'caps',
])
const ZONE_WORDS = 6
// S1.
const NEGATIONS = new Set(['not', 'no', 'never', 'without', 'cannot'])
const COMPARATORS = new Set([
  'over',
  'under',
  'above',
  'below',
  'more',
  'less',
  'exceed',
  'exceeds',
  'exceeded',
  'exceeding',
])
// S3. Read anywhere in the zone after a figure.
const AFTER_FORMS = [
  ['or', 'less'],
  ['or', 'more'],
  ['or', 'fewer'],
  ['or', 'greater'],
  ['whichever', 'is', 'less'],
  ['whichever', 'is', 'greater'],
]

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
// A phrase, an optional lead-in (S2), and an optional article, ending
// where the separators before the figure start. The engine tries the
// earliest start first, which is the longest phrase.
const BEFORE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(${BEFORE.alternation})(?:[ ()-]+(?:${LEAD_INS.map(escape).join('|')}))?(?:[ ()]+(?:a|an|the))?$`,
  'iu',
)
const NEGATION_BEFORE =
  /(?<![\p{L}\p{N}])(?:not|no|never|nor)(?:[ -]+["'(]*|["'(]+)$/iu
// "average" modifying a measure directly before the figure: "an average
// annual salary of $92,600", "average annual pay was $92,600".
const AVERAGE_MEASURE_BEFORE =
  /(?<![\p{L}\p{N}])(?:(?:an? )?(?:average|averaging|averaged|averages))(?:[ -]+(?:annual|monthly|weekly|daily|hourly|yearly|parish|state|statewide|local|base|starting|median|household|customer|residential|commercial|utility|property|tax|electric|water|sewer|per-?capita)){0,2}[ -]+(?:salary|salaries|pay|wage|wages|bill|bills|cost|costs|price|prices|rate|rates|fee|fees|tax|taxes|payment|payments|benefit|benefits|income|grant|award|value|amount|total|budget|spend|spending)(?:[ -]+(?:of|is|was|at|were))?$/iu
// "estimated" modifying a cap directly before "not to exceed" / "up to":
// "Estimated cost not to exceed $400,000.00".
const ESTIMATED_BEFORE_CAP =
  /(?<![\p{L}\p{N}])(?:an? )?(?:estimated|est\.?)(?:[ -]+(?:(?:total|project|construction|contract)[ -]+)?(?:cost|budget|price|amount)|[ -]+to[ -]+(?:cost|be))?$/iu
const AFTER_PATTERN = new RegExp(
  `^(?: ?[,(-] ?| )(${AFTER.alternation})(?![\\p{L}\\p{N}])`,
  'iu',
)
// S4. A symbol right before a figure, with or without a space.
const SYMBOL_BEFORE = /[≤≥<>~≈±]=?[ (]*$/u

export function combineQualifiers(
  first: Qualifier | null,
  second: Qualifier | null,
): Qualifier | null {
  if (first === null) return second
  if (second === null || first === second) return first
  return 'unknown'
}

const cutsWord = (text: string, at: number) =>
  isWordCharacter(codePointBefore(text, at)) &&
  isWordCharacter(codePointAt(text, at))

// Back over what may sit between a phrase and its figure: spaces, quotes,
// parentheses, a spaced dash, and leader runs of dots, underscores, or
// ellipses (S6). Quotes let agendas like 'in an amount "not to exceed" $4M'
// keep their cap class.
function skipSeparators(text: string, end: number): number {
  let at = end
  while (at > 0) {
    const character = text[at - 1]
    if (/[ ()_…"']/.test(character)) at -= 1
    else if (character === '.' && text[at - 2] === '.') {
      while (at > 0 && text[at - 1] === '.') at -= 1
    } else if (character === '-' && text[at - 2] === ' ') at -= 1
    else break
  }
  return at
}

const isEstimatedKey = (key: string) =>
  key === 'estimated' ||
  key === 'an estimated' ||
  key === 'estimated at' ||
  key === 'est' ||
  key === 'est.'

// The listed phrases right before `end`, and where the first one starts.
// "not" before a phrase that does not start with it ("not about"), and two
// phrases of different classes ("up to about"), make it unknown. Combining
// an upper bound with "estimated" ("Estimated cost not to exceed $400,000",
// "estimated to cost up to $400,000", "not to exceed an estimated $400,000")
// keeps both qualifiers as "estimatedAtMost" so a firm cap cannot drop the
// estimate.
function phraseBefore(text: string, end: number) {
  const symbol = SYMBOL_BEFORE.exec(text.slice(Math.max(0, end - 8), end))
  if (symbol !== null) {
    return { qualifier: 'unknown' as Qualifier, start: end - symbol[0].length }
  }
  let start = end
  let found: Qualifier | null = null
  let foundEstimated = false
  for (let step = 0; step < 2; step += 1) {
    const to = skipSeparators(text, start)
    const from = Math.max(0, to - 80)
    const slice = text.slice(from, to)
    let key: string | null = null
    let qualifier: Qualifier | null = null
    let matchIndex = -1
    let estimated = false
    const match = BEFORE_PATTERN.exec(slice)
    if (match !== null && !(match.index === 0 && cutsWord(text, from))) {
      key = phraseKey(match[1])
      qualifier = BEFORE.table.get(key) ?? 'unknown'
      matchIndex = match.index
      estimated = isEstimatedKey(key) && qualifier === 'about'
    } else if (found === null) {
      const avgMatch = AVERAGE_MEASURE_BEFORE.exec(slice)
      if (avgMatch !== null && !(avgMatch.index === 0 && cutsWord(text, from))) {
        key = 'average'
        qualifier = 'average'
        matchIndex = avgMatch.index
      }
    } else if (found === 'atMost') {
      const estMatch = ESTIMATED_BEFORE_CAP.exec(slice)
      if (estMatch !== null && !(estMatch.index === 0 && cutsWord(text, from))) {
        key = 'estimated'
        qualifier = 'about'
        matchIndex = estMatch.index
        estimated = true
      }
    }
    if (qualifier === null || key === null) break
    start = from + matchIndex
    const negation = NEGATION_BEFORE.exec(
      text.slice(Math.max(0, start - 12), start),
    )
    if (negation !== null && !/^(?:not|no) /.test(key)) {
      qualifier = 'unknown'
      estimated = false
      start -= negation[0].length
    }
    if (
      (found === 'atMost' && estimated) ||
      (foundEstimated && qualifier === 'atMost')
    ) {
      found = 'estimatedAtMost'
      foundEstimated = false
    } else {
      found = combineQualifiers(found, qualifier)
      foundEstimated = found === 'about' && estimated
    }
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

type Word = { word: string; start: number; end: number }

const wordAt = (text: string, at: number, step: 1 | -1) =>
  step === 1 ? codePointAt(text, at) : codePointBefore(text, at)

// Up to `limit` words from `from`, forward or back, never past `stop`. A
// word cut by `stop` is not a word. Walks characters, so a long run of
// leaders costs its length once, with no cap (S6).
function words(
  text: string,
  from: number,
  stop: number,
  limit: number,
  step: 1 | -1,
): Word[] {
  const found: Word[] = []
  let at = from
  const inside = (position: number) =>
    step === 1 ? position < stop : position > stop
  while (found.length < limit && inside(at)) {
    let character = wordAt(text, at, step)
    while (inside(at) && !isWordCharacter(character)) {
      at += step * (character?.length ?? 1)
      character = wordAt(text, at, step)
    }
    if (!inside(at)) break
    let other = at
    while (inside(other) && isWordCharacter(wordAt(text, other, step))) {
      other += step * (wordAt(text, other, step)?.length ?? 1)
    }
    if (!inside(other) && cutsWord(text, stop)) break
    const [start, end] = step === 1 ? [at, other] : [other, at]
    found.push({ word: text.slice(start, end).toLowerCase(), start, end })
    at = other
  }
  return step === 1 ? found : found.reverse()
}

const hasDigit = (word: Word) => /\d/.test(word.word)

// S10. "between" is a risk word when a digit-bearing word follows within
// three words, or two digit-bearing words follow within twelve with "and"
// between them, except for an explicit date or year range ("between 2021-22
// and 2024-25", "between the 2024 and 2025 budgets").
const MONTH_NAME =
  '(?:january|february|march|april|may|june|july|august|september|october|november|december|jan\\.?|feb\\.?|mar\\.?|apr\\.?|jun\\.?|jul\\.?|aug\\.?|sep\\.?|sept\\.?|oct\\.?|nov\\.?|dec\\.?)'
const DATE_TOKEN = `(?:(?:fy ?)?(?:19|20)\\d{2}(?:-\\d{2,4})?|${MONTH_NAME} \\d{1,2}(?:,? (?:19|20)\\d{2})?|${MONTH_NAME} (?:19|20)\\d{2})`
const BETWEEN_DATE_RANGE = new RegExp(
  `^ (?:the )?(?:(?:academic|fiscal|calendar|school) )?(?:years? )?${DATE_TOKEN} and (?:the )?${DATE_TOKEN}(?![\\p{L}\\p{N}])(?![ -]*(?:dollars?|usd|thousand|million|billion|trillion)(?![\\p{L}\\p{N}]))`,
  'iu',
)

function betweenIsRisk(text: string, word: Word): boolean {
  if (BETWEEN_DATE_RANGE.test(text.slice(word.end, word.end + 80))) {
    return false
  }
  const after = words(text, word.end, text.length, 12, 1)
  if (after.slice(0, 3).some(hasDigit)) return true
  let digit = false
  let and = false
  for (const each of after) {
    if (hasDigit(each)) {
      if (digit && and) return true
      digit = true
    } else if (digit && each.word === 'and') {
      and = true
    }
  }
  return false
}

// "No." is exempt only when it is an identifier ("District No. 2", "Order
// No. C07") or the end of a prior sentence ("voted no. Over $5 million").
// "No. of payments over $5 million: zero" stays a negation.
const isNumberAbbreviation = (text: string, word: Word) =>
  word.word === 'no' &&
  /^\.\s*[A-Za-z0-9-]*\d/.test(text.slice(word.end, word.end + 20))

const isSentenceEndNo = (text: string, word: Word) =>
  word.word === 'no' &&
  word.start > 0 &&
  /[\p{L}\p{N}]\s+$/u.test(text.slice(Math.max(0, word.start - 5), word.start)) &&
  /^\.\s+\p{Lu}/u.test(text.slice(word.end, word.end + 10))

const isNegation = (text: string, word: Word) =>
  (NEGATIONS.has(word.word) &&
    !isNumberAbbreviation(text, word) &&
    !isSentenceEndNo(text, word)) ||
  (word.word === 't' && /n'$/i.test(text.slice(word.start - 2, word.start)))

type Unit = {
  atoms: Atom[]
  start: number
  end: number
  claimStart: number
  claimEnd: number
  phraseStart: number
  before: Qualifier | null
  after: Qualifier | null
}

// A number right after one of these words, when the word is capitalized
// and starts its line, has no thousands separator, and is followed by a
// spaced dash, is an identifier, never one side of a pair (S8): "Fund 201
// - $25,000".
const LABEL_WORDS = new Set([
  'fund',
  'account',
  'acct',
  'item',
  'line',
  'no',
  'dept',
  'object',
  'code',
  'ordinance',
  'resolution',
])

function isLabel(text: string, atom: Atom, lineStarts: readonly number[]) {
  if (atom.mark !== null || atom.scale !== null || grouped(atom)) return false
  if (text.slice(atom.end, atom.end + 3) !== ' - ') return false
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (lineStarts[middle] <= atom.start) low = middle
    else high = middle - 1
  }
  const lead = /^(\p{Lu}\p{L}*)\.? $/u.exec(
    text.slice(lineStarts[low] ?? 0, atom.start),
  )
  return lead !== null && LABEL_WORDS.has(lead[1].toLowerCase())
}

function markUnknown(atom: Atom | null) {
  for (const each of [atom, atom?.partner ?? null]) {
    if (each === null || !each.money) continue
    each.unknown = true
    each.pair = null
  }
}

// Up to three words, then a connector, between two money figures:
// "$31 million in 2023 to $55 million".
const WORDS_THEN_CONNECTOR =
  /^ (?:[\p{L}\p{N}']+ ){1,3}(?:-+|to|through|thru) $/iu
// "between" a few words or parenthetical punctuation back:
// "between about $5 million and $10 million", "between, say, $5 million and $8 million".
const BETWEEN_NEAR = /(?<![\p{L}\p{N}])between[ ,]+(?:[\p{L}'-]+[ ,]+){0,3}$/iu
const CONNECTOR_AFTER = /(?: ?-+ ?| (?:to|through|thru) )/iy
const AND_AFTER = / and /iy
// A figure with no scale before a list that reaches a figure with a scale
// may borrow it: "$5 or $10 million", "$5, $10 and $15 million".
const LIST_GAP = /^(?:,? (?:and|or|nor) |, )$/i
// S5. The words the walk after a connector passes over: articles, "from",
// "of", and the words of the listed phrases and core lead-ins.
const SKIP_WORDS = new Set([
  'a',
  'an',
  'the',
  'from',
  'of',
  ...[...Object.values(BEFORE_PHRASES).flat(), ...CORE_LEAD_INS].flatMap(
    (phrase) =>
      phrase.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean),
  ),
])
const SKIP_WALK = 24

function pairScreens(
  text: string,
  atoms: Atom[],
  money: Atom[],
  lineStarts: readonly number[],
) {
  // A clean pair: two money figures joined by a connector, neither signed
  // or in parentheses, with the same rate, and not a scaled first side
  // with an unscaled second. Any other join of money is unknown, unless the
  // first side is a label (S8).
  for (const first of atoms) {
    const second = first.next
    if (second === null || first.unreadable || second.unreadable) continue
    if (isLabel(text, first, lineStarts)) continue
    if (!first.money && !second.money) continue
    const clean =
      first.money &&
      second.money &&
      first.partner === null &&
      !signed(first) &&
      !signed(second) &&
      first.rate === second.rate &&
      !(first.scale !== null && second.scale === null)
    if (clean) {
      const pair = [
        exactOf(first, first.scale),
        exactOf(second, second.scale),
      ] as const
      first.pair = second.pair = pair
      first.partner = second
      second.partner = first
      if (
        BETWEEN_BEFORE.test(
          text.slice(Math.max(0, first.start - 8), first.start),
        )
      ) {
        first.claimStart = first.start - 'between '.length
      }
    } else {
      markUnknown(first)
      markUnknown(second)
    }
  }
  // S5. After a figure and a connector, walk ahead through skip words
  // only and stop at the first other word. The figure is unknown when that
  // word bears a digit, or when a currency mark, readable or not, sits
  // within four words. So does the figure that word or mark belongs to.
  // "$3,982,500 to the FY 25/26 budget" stays exact.
  money.forEach((first, index) => {
    if (first.partner !== null && first.partner.start > first.start) return
    const between = BETWEEN_BEFORE.test(
      text.slice(Math.max(0, first.claimStart - 8), first.claimStart),
    )
    const connector =
      sticky(CONNECTOR_AFTER, text, first.end) ??
      (between ? sticky(AND_AFTER, text, first.end) : null)
    if (connector === null) return
    const from = first.end + connector[0].length
    const ahead = words(text, from, text.length, 4, 1)
    const limit = ahead[ahead.length - 1]?.end ?? from
    const stop = words(text, from, text.length, SKIP_WALK, 1).find(
      (word) => !SKIP_WORDS.has(word.word),
    )
    const reached = stop !== undefined && hasDigit(stop) ? stop : null
    const later = money.slice(index + 1, index + 6)
    // A figure is one token, so "as much as USD 7" counts "USD 7".
    const owners = later.filter(
      (owner) =>
        (owner.start >= from && owner.start < limit) ||
        (reached !== null &&
          owner.start <= reached.start &&
          reached.start < owner.end),
    )
    const marked = [...text.slice(from, limit).matchAll(MONEY_MARK)].length > 0
    if (owners.length === 0 && reached === null && !marked) return
    markUnknown(first)
    for (const owner of owners) markUnknown(owner)
  })
  money.forEach((first, index) => {
    const laterOnes: Array<Atom | undefined> = [
      money[index + 1],
      money[index + 2],
    ]
    for (const later of laterOnes) {
      if (
        later !== undefined &&
        WORDS_THEN_CONNECTOR.test(text.slice(first.end, later.start))
      ) {
        markUnknown(first)
        markUnknown(later)
      }
    }
    const second = money[index + 1] as Atom | undefined
    if (
      first.pair === null &&
      second !== undefined &&
      /^ and $/i.test(text.slice(first.end, second.start)) &&
      BETWEEN_NEAR.test(text.slice(Math.max(0, first.start - 48), first.start))
    ) {
      markUnknown(first)
      markUnknown(second)
    }
    if (first.scale === null && first.pair === null) {
      for (
        let next = index + 1;
        next < money.length && next <= index + 6;
        next += 1
      ) {
        if (
          !LIST_GAP.test(text.slice(money[next - 1].end, money[next].start))
        ) {
          break
        }
        if (money[next].scale !== null) {
          first.unknown = true
          break
        }
      }
    }
  })
}

function screen(
  text: string,
  atoms: Atom[],
  money: Atom[],
  lineStarts: readonly number[],
) {
  pairScreens(text, atoms, money, lineStarts)
  // A pair is read as one unit: the text around both sides.
  const units: Unit[] = []
  for (const atom of money) {
    const partner = atom.pair === null ? null : atom.partner
    if (partner !== null && partner.start < atom.start) continue
    const members = partner === null ? [atom] : [atom, partner]
    const last = members[members.length - 1]
    const before = phraseBefore(text, atom.claimStart)
    const after = phraseAfter(text, last.end)
    units.push({
      atoms: members,
      start: atom.claimStart,
      end: last.end,
      claimStart: before.start,
      claimEnd: after.end,
      phraseStart: before.start,
      before: before.qualifier,
      after: after.qualifier,
    })
  }
  units.forEach((unit, index) => {
    const previousEnd = units[index - 1]?.claimEnd ?? 0
    const nextStart = units[index + 1]?.claimStart ?? text.length
    const back = words(
      text,
      unit.claimStart,
      Math.min(previousEnd, unit.claimStart),
      ZONE_WORDS,
      -1,
    )
    const ahead = words(
      text,
      unit.claimEnd,
      Math.max(nextStart, unit.claimEnd),
      ZONE_WORDS,
      1,
    )
    const isAverage = unit.before === 'average' || unit.after === 'average'
    const risky =
      back.some((word) =>
        word.word === 'between'
          ? betweenIsRisk(text, word)
          : RISK_WORDS.has(word.word),
      ) ||
      ahead.some((word) =>
        word.word === 'between'
          ? betweenIsRisk(text, word)
          : RISK_WORDS.has(word.word) &&
            !(isAverage && AVERAGE_WORDS.has(word.word)),
      )
    // S1. A negation before a listed qualifier (in the same sentence) or a
    // negation and comparator before the figure that the listed phrase does
    // not cover make it unknown.
    const phrase = words(text, unit.phraseStart, unit.start, 20, 1)
    const window = [...back, ...phrase]
    const covered = (word: Word) =>
      word.start >= unit.phraseStart && unit.before !== null
    const negations = window.filter((word) => isNegation(text, word))
    const comparators = window.filter((word) => COMPARATORS.has(word.word))
    const uncoveredNegationBeforeQualifier =
      unit.before !== null &&
      back.some(
        (word) =>
          isNegation(text, word) &&
          !/[.!?;]/.test(text.slice(word.end, unit.phraseStart)),
      )
    const negated =
      uncoveredNegationBeforeQualifier ||
      (negations.length > 0 &&
        comparators.length > 0 &&
        ![...negations, ...comparators].every(covered))
    // S3. "or less", "whichever is less", and the rest anywhere in the
    // zone after the figure.
    const later = words(
      text,
      unit.claimEnd,
      Math.max(nextStart, unit.claimEnd),
      ZONE_WORDS + 2,
      1,
    )
    const afterForm = later
      .slice(0, ZONE_WORDS)
      .some((_, start) =>
        AFTER_FORMS.some((form) =>
          form.every((word, offset) => later[start + offset]?.word === word),
        ),
      )
    let qualifier = combineQualifiers(unit.before, unit.after)
    if (risky || negated || afterForm) qualifier = 'unknown'
    if (unit.atoms.length === 2 && qualifier !== null) qualifier = 'unknown'
    for (const atom of unit.atoms) {
      atom.qualifier = qualifier
      if (qualifier === 'unknown') atom.pair = null
    }
  })
}

// The qualifier a table row's label gives every cell in that row: a listed
// phrase right before the cells, or a risk word in its last six words.
export function labelQualifier(label: string): Qualifier | null {
  const text = `${moneyText(label)} `
  const before = phraseBefore(text, text.length)
  const back = words(text, before.start, 0, ZONE_WORDS, -1)
  if (
    back.some((word) =>
      word.word === 'between'
        ? betweenIsRisk(text, word)
        : RISK_WORDS.has(word.word),
    )
  ) {
    return 'unknown'
  }
  return before.qualifier
}
