import {
  HEAT_SIGNAL_BANDS,
  HEAT_SIGNAL_MINIMUM_USD,
  RECEIPT_CATEGORIES,
  RECEIPT_STATUSES,
} from '../validators'
import type { HeatSignal, ReceiptDraft, ReviewState } from '../validators'
import type { HeatDecision } from './heat'
import { enforceHeatBand } from './heat'
import type { ReviewResult } from './reviewPrompt'
import type { Statement, StatementId } from './statements'
import { formatUsd, ITEM_IDS, signalOfStatement } from './statements'
import type { DollarFigure, Exact, MoneyOptions, Qualifier } from './money'
import {
  amountExact,
  centsOf,
  combineQualifiers,
  compareExact,
  labelQualifier,
  minExact,
  moneyLines,
  readMoney,
  readMoneyText,
  roundsTo,
  sameValue,
  SCREENS_OFF,
  SCREENS_ON,
} from './money'
import {
  appearsVerbatim,
  boundaryMatches,
  codePointAt,
  codePointBefore,
  isWordCharacter,
  wordCount,
} from './quotes'
import {
  appearsInRecord,
  containsMarker,
  parseRecord,
  runsAcrossBreak,
} from './locators'

export { appearsVerbatim, foldForMatch } from './quotes'

// Deterministic checks that run before and after the reviewer. All pure.

export const LIMITS = {
  headline: 100,
  plainSummary: 550,
  bullet: 200,
  maxBullets: 4,
  moneySummary: 220,
  maxItems: ITEM_IDS.length,
  itemAmount: 40,
  itemLabel: 72,
  whoIsAffected: 180,
  deadlineAction: 160,
  heatReason: 220,
  minCitations: 1,
  maxCitations: 6,
  minQuote: 8,
  maxQuote: 600,
  hookWords: 20,
  hook: 140,
  minBeats: 1,
  maxBeats: 3,
  beat: 200,
  angle: 220,
  maxSignals: 4,
  slug: 96,
} as const

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Dollar figures. The reader and both tiers are in money.ts.

export type { DollarFigure, MoneyOptions, Qualifier } from './money'
export { SCREENS_OFF, SCREENS_ON } from './money'

// Every dollar figure the text writes: "$1,250,000", "-$1.25 million",
// "USD 999", "1,250,000 dollars", both ends of "$5-10 million".
export function dollarFigures(
  text: string,
  options: MoneyOptions = SCREENS_ON,
): DollarFigure[] {
  return readMoney(text, options).figures
}

// For tests and messages only.
export function dollarFiguresInCents(text: string): Set<number> {
  return new Set(dollarFigures(text).map((figure) => figure.cents))
}

// Money the parser could not read whole. Returns a short snippet for each.
// Tier 1, so screens do not change it.
export function unreadableMoney(text: string): string[] {
  return readMoney(text, SCREENS_OFF).unreadable
}

// Financial tables often put a dollar sign only on the first and total
// rows:
//   Cash held for protested taxes $ 2,859,000
//   Cash held in escrow-overpaid taxes 343,996
//   Cash available for disbursement to taxing bodies 4,039,203
//   Total cash available for settlements $ 7,242,199
// An unprefixed number counts as dollars only when the arithmetic proves
// it (Tier 1): in a column, the rows from a row with a dollar sign down to
// the row before a "Total" row that also has a dollar sign must add up to
// that total. The sum only supplies the currency for the unmarked cells in
// that run; the "$" cells are read like any other money. A cell is a
// comma-grouped number with optional cents, an optional "$", and either a
// leading "-" or matched parentheses, which make it negative (G2).
// "Paving (250,000" is not a cell. A label that ends in a number or a
// connector may hold one side of a pair or an identifier, so it is not a
// table row. A block that does not add up adds nothing here.
//
// Screens (S7). Every cell in a row keeps the qualifier of the row's label
// (labelQualifier in money.ts), so "Paving (up to) 250,000" is a cap even
// when the table adds up. When the reader marks any figure on a block's
// lines as anything other than exact, the total included, or the total
// row's label is qualified, the block proves no inferred cells.
const TABLE_CELL =
  /^(?:\((\$)?(\d{1,3}(?:,\d{3})+)(\.\d{2})?\)|(-)?(\$)?(\d{1,3}(?:,\d{3})+)(\.\d{2})?)$/
const PAIR_LABEL = /(?:\p{Nd}|-|(?<![\p{L}\p{N}])(?:to|through|thru|and))$/iu

type TableRow = {
  label: string
  // Where each cell starts in the folded line.
  cells: Array<{ value: Exact; hasSign: boolean; start: number }>
}

function parseCellToken(
  token: string,
  start: number,
): TableRow['cells'][number] | null {
  const normalized = token
    .replace(/^\(\s*/, '(')
    .replace(/\s*\)$/, ')')
    .replace(/^\$\s+/, '$')
    .replace(/^\(\$\s+/, '($')
  const match = TABLE_CELL.exec(normalized)
  if (!match) return null
  // Groups that did not match are undefined at runtime.
  const groups = match as unknown as Array<string | undefined>
  const paren = groups[2] !== undefined
  const digits = paren ? groups[2]! : groups[6]!
  const cents = paren ? groups[3] : groups[7]
  const units = BigInt(`${digits.replaceAll(',', '')}${(cents ?? '').slice(1)}`)
  return {
    value: {
      units: paren || groups[4] !== undefined ? -units : units,
      exp: cents === undefined ? 2 : 0,
    },
    hasSign: (paren ? groups[1] : groups[5]) !== undefined,
    start,
  }
}

// A row read from one whitespace-separated line already through moneyText.
// Pipe-delimited Markdown tables are excluded from unprefixed cell inference
// because column headers (such as "ESTIMATE") are not read here; their
// parenthesized dollar cells are handled separately for negative signs.
function tableRow(folded: string): TableRow | null {
  if (folded.includes('|')) return null
  const cells: TableRow['cells'] = []
  const tokens: Array<{ text: string; start: number }> = []
  for (const match of folded.matchAll(/\S+/g)) {
    const last = tokens[tokens.length - 1] as
      | { text: string; start: number }
      | undefined
    // "$ 2,859,000" is one cell.
    if (last?.text === '$' && match.index === last.start + 2) {
      last.text = `$${match[0]}`
    } else {
      tokens.push({ text: match[0], start: match.index })
    }
  }
  while (tokens.length > 0) {
    const token = tokens[tokens.length - 1]
    const cell = parseCellToken(token.text, token.start)
    if (!cell) break
    tokens.pop()
    cells.unshift(cell)
  }
  const label = tokens.map((token) => token.text).join(' ')
  if (cells.length === 0 || !/\p{L}/u.test(label) || PAIR_LABEL.test(label)) {
    return null
  }
  return { label, cells }
}

const PIPE_SIGNED_CELL =
  /^\(\s*\$\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?\s*\)$/

// Parenthesized dollar cells (such as "($540,677,905)") in a Markdown pipe
// table row. Supplies cellStarts for negative-sign resolution (G2) without
// inferring currency on unprefixed cells.
function pipeSignedCellStarts(folded: string): number[] {
  if (!folded.includes('|')) return []
  const segments: Array<{ text: string; start: number }> = []
  let at = 0
  while (at <= folded.length) {
    const next = folded.indexOf('|', at)
    const end = next === -1 ? folded.length : next
    let trimStart = at
    while (trimStart < end && folded[trimStart] === ' ') trimStart += 1
    let trimEnd = end
    while (trimEnd > trimStart && folded[trimEnd - 1] === ' ') trimEnd -= 1
    const isOuterEmpty =
      trimStart === trimEnd && (at === 0 || next === -1)
    if (!isOuterEmpty) {
      segments.push({
        text: folded.slice(trimStart, trimEnd),
        start: trimStart,
      })
    }
    if (next === -1) break
    at = next + 1
  }
  if (segments.length < 2 || !/\p{L}/u.test(segments[0].text)) return []
  const starts: number[] = []
  for (let i = 1; i < segments.length; i += 1) {
    if (PIPE_SIGNED_CELL.test(segments[i].text)) {
      starts.push(segments[i].start)
    }
  }
  return starts
}

const isTotalRow = (row: TableRow) => /^total\b/i.test(row.label)

type TableCell = { value: Exact; qualifier: Qualifier | null }

// Linear: totals are found first, and each column is summed once, upward
// from its total, with a running sum.
function tableBlockCells(
  block: ReadonlyArray<{ row: TableRow; qualifier: Qualifier | null }>,
): TableCell[] {
  const found: TableCell[] = []
  let segmentStart = 0
  block.forEach(({ row: total }, end) => {
    if (!isTotalRow(total)) return
    const width = total.cells.length
    total.cells.forEach((totalCell, column) => {
      if (!totalCell.hasSign) return
      const target = totalCell.value
      let sum = 0n
      let lowest: number | null = null
      for (let start = end - 1; start >= segmentStart; start -= 1) {
        const cells = block[start].row.cells
        if (cells.length !== width) break
        sum +=
          cells[column].value.units * 10n ** BigInt(cells[column].value.exp)
        if (
          cells[column].hasSign &&
          sameValue({ units: sum, exp: 0 }, target)
        ) {
          lowest = start
        }
      }
      if (lowest === null) return
      for (let index = lowest; index < end; index += 1) {
        const cell = block[index].row.cells[column]
        if (cell.hasSign) continue
        found.push({ value: cell.value, qualifier: block[index].qualifier })
      }
    })
    segmentStart = end + 1
  })
  return found
}

// A dollar figure the record states. qualifier is null for an exact
// amount; pair holds both values when it is one of a pair.
export type RecordFigure = Pick<
  DollarFigure,
  'cents' | 'value' | 'qualifier' | 'pair'
>

// The last record read, per mode. A review reads the same record many
// times.
const lastRecord = new Map<boolean, { text: string; figures: RecordFigure[] }>()

// Every dollar figure the record states. Money is read from the record with
// its page and section marker lines taken out, so a page break cannot split
// a figure from its qualifier. Each line is folded on its own and joined
// with a space, so every figure can be traced back to its line and that
// line's table row.
export function recordFigures(
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): RecordFigure[] {
  const cached = lastRecord.get(options.screens)
  if (cached !== undefined && cached.text === documentText) {
    return cached.figures
  }
  const { text, lines } = moneyLines(
    parseRecord(documentText).withoutMarkers.split('\n'),
  )
  const rows = lines.map((line) => tableRow(text.slice(line.start, line.end)))
  const cellStarts = new Set<number>()
  rows.forEach((row, index) => {
    for (const cell of row?.cells ?? []) {
      cellStarts.add(lines[index].start + cell.start)
    }
    for (const start of pipeSignedCellStarts(
      text.slice(lines[index].start, lines[index].end),
    )) {
      cellStarts.add(lines[index].start + start)
    }
  })
  const reading = readMoneyText(text, {
    ...options,
    lineStarts: lines.map((line) => line.start),
    cellStarts,
  })
  const labels = rows.map((row) =>
    options.screens && row !== null ? labelQualifier(row.label) : null,
  )
  const found = new Map<string, RecordFigure>()
  const add = (figure: RecordFigure) => {
    const pair = figure.pair?.map((side) => `${side.units}e${side.exp}`)
    const key = `${figure.value.units}e${figure.value.exp}|${figure.qualifier}|${pair}`
    found.set(key, figure)
  }
  // Figures come in text order, so one pointer finds each one's line.
  const inexactLine = new Array<boolean>(lines.length).fill(false)
  let line = 0
  for (const figure of reading.figures) {
    while (line < lines.length - 1 && figure.start >= lines[line].end) {
      line += 1
    }
    const qualifier = combineQualifiers(figure.qualifier, labels[line] ?? null)
    if (qualifier !== null || figure.pair !== null) inexactLine[line] = true
    add({
      cents: figure.cents,
      value: figure.value,
      qualifier,
      pair: qualifier === null ? figure.pair : null,
    })
  }
  // Table blocks: runs of lines that are rows.
  let block: Array<{ row: TableRow; qualifier: Qualifier | null }> = []
  let inexact = false
  const close = () => {
    if (block.length > 0 && !inexact) {
      for (const cell of tableBlockCells(block)) {
        add({ ...cell, cents: centsOf(cell.value), pair: null })
      }
    }
    block = []
    inexact = false
  }
  rows.forEach((row, index) => {
    // A blank line ends a block too.
    if (
      row === null ||
      lines[index].index !== (lines[index - 1]?.index ?? -2) + 1
    ) {
      close()
    }
    if (row === null) return
    block.push({ row, qualifier: labels[index] })
    if (inexactLine[index] || (isTotalRow(row) && labels[index] !== null)) {
      inexact = true
    }
  })
  close()
  const figures = [...found.values()]
  lastRecord.set(options.screens, { text: documentText, figures })
  return figures
}

// True when the amount is a whole number of cents read from its decimal
// form: 1250000.5 is, and 1250000.004 is not.
export function isWholeCents(amount: number): boolean {
  const read = amountExact(amount)
  return 'value' in read || read.error === 'too large'
}

// True when the record states this exact amount (G3): a figure of equal
// value that, in this mode, has no qualifier and is not one of a pair.
export function amountMatchesText(
  amountUsd: number,
  text: string,
  options: MoneyOptions = SCREENS_ON,
): boolean {
  const read = amountExact(amountUsd)
  if (!('value' in read)) return false
  return recordFigures(text, options).some(
    (figure) =>
      figure.qualifier === null &&
      figure.pair === null &&
      sameValue(figure.value, read.value),
  )
}

const significantDigits = (value: Exact) =>
  (value.units < 0n ? -value.units : value.units).toString().replace(/^0+/, '')
    .length

// G3. True when the draft value equals the record value, or is that value
// correctly rounded to the step the draft writes it at, is not zero, keeps
// at least two significant digits, and has the same sign. "$6.3 million"
// passes for "$6,299,776". "$6 million" and "$0 million" do not.
export function sameAmount(draft: Exact, record: Exact): boolean {
  if (sameValue(draft, record)) return true
  return significantDigits(draft) >= 2 && roundsTo(record, draft)
}

const samePair = (a: readonly [Exact, Exact], b: readonly [Exact, Exact]) =>
  sameValue(a[0], b[0]) && sameValue(a[1], b[1])

// Every record figure a draft figure could stand for. With screens off,
// every qualifier is null except an unknown sign, so this is G3 alone.
//   - A pair matches only a pair with the same two values in the same
//     order.
//   - An exact record figure takes a plain draft figure, rounded or not, or
//     an "about" one that rounds it. Nothing else.
//   - A record figure with a qualifier class takes only the same class at
//     the same value, with no rounding.
//   - An unknown qualifier, on either side, matches nothing.
export function compatibleRecordFigures(
  figure: DollarFigure,
  record: readonly RecordFigure[],
): RecordFigure[] {
  if (figure.qualifier === 'unknown') return []
  return record.filter((candidate) => {
    if (figure.pair !== null || candidate.pair !== null) {
      return (
        figure.pair !== null &&
        candidate.pair !== null &&
        samePair(figure.pair, candidate.pair)
      )
    }
    if (candidate.qualifier === null) {
      if (figure.qualifier === null) {
        return sameAmount(figure.value, candidate.value)
      }
      return (
        figure.qualifier === 'about' &&
        !sameValue(figure.value, candidate.value) &&
        sameAmount(figure.value, candidate.value)
      )
    }
    return (
      candidate.qualifier !== 'unknown' &&
      candidate.qualifier === figure.qualifier &&
      sameValue(figure.value, candidate.value)
    )
  })
}

// Prose loss wording that lets a positive amount stand for a negative record
// figure ONLY when the amount directly names the loss: "a $540,677,905
// shortfall", "a shortfall of $500,000", "the shortfall grows to $783,849,999
// in FY 2028-2029 and $1,230,072,910 in FY 2029-2030". amountUsd stays
// strictly signed; this applies only to reader-facing prose.
const LOSS_NOUN =
  '(?:shortfall|shortfalls|deficit|deficits|loss|losses|shortage|shortages|overdraft|overdrafts)'
const LOSS_AFTER = new RegExp(
  `^ (?:(?:budget|annual|operating|state|fiscal) )?${LOSS_NOUN}(?![\\p{L}\\p{N}])`,
  'iu',
)
const LOSS_BEFORE = new RegExp(
  `(?<![\\p{L}\\p{N}])${LOSS_NOUN} (?:of|at|is|was|totals?|totaled|reaches?|reached|(?:grows?|grew|rises?|rose|widens?|widened|expands?|expanded|climbs?|climbed) to) $`,
  'iu',
)
const COORDINATED_LOSS_GAP =
  /^(?: (?:in|for) (?:FY )?\d{4}(?:-\d{2,4})?)?(?:, |,? and )$/i
const POSITIVE_NOUN_AFTER =
  /^ (?:surplus|surpluses|balance|balances|profit|profits|gain|gains)(?![\p{L}\p{N}])/iu
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/

function formatExactUsd(value: Exact): string {
  const negative = value.units < 0n
  const size = negative ? -value.units : value.units
  let whole: string
  let frac = ''
  if (value.exp >= 2) {
    whole = (size * 10n ** BigInt(value.exp - 2)).toString()
  } else {
    const scale = 2 - value.exp
    const raw = size.toString().padStart(scale + 1, '0')
    whole = raw.slice(0, -scale)
    const rawFrac = raw.slice(-scale).replace(/0+$/, '')
    frac = rawFrac.length === 1 ? `${rawFrac}0` : rawFrac
  }
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}$${grouped}${frac ? `.${frac}` : ''}`
}

function negatedFigure(figure: DollarFigure): DollarFigure {
  return {
    ...figure,
    cents: -figure.cents,
    value: { units: -figure.value.units, exp: figure.value.exp },
  }
}

const QUALIFIER_FIX_HINTS: Record<Exclude<Qualifier, 'unknown'>, string> = {
  atMost:
    'drops the record\'s cap qualifier. Put "up to" or "not to exceed" right before',
  estimatedAtMost:
    'drops the record\'s estimate and cap qualifiers. Put "not to exceed an estimated" or "estimated up to" right before',
  about:
    'drops the record\'s estimate qualifier. Put "about" or "estimated" right before',
  atLeast:
    'drops the record\'s lower-bound qualifier. Put "at least" right before',
  moreThan: 'drops the record\'s qualifier. Put "more than" right before',
  lessThan: 'drops the record\'s qualifier. Put "less than" right before',
  nearly: 'drops the record\'s qualifier. Put "nearly" right before',
  average: 'must keep "average" near',
}

// Why a draft figure matched nothing, in words the extraction model and the
// owner can act on.
function figureProblem(
  figure: DollarFigure,
  label: string,
  record: readonly RecordFigure[],
): string {
  const close = record.filter((candidate) =>
    sameAmount(figure.value, candidate.value),
  )
  const where = `Dollar figure "${figure.text}" in the ${label}`
  if (figure.pair !== null) {
    return `${where} is one of two amounts. The record must give the same two amounts in the same order.`
  }
  if (close.some((candidate) => candidate.pair !== null)) {
    return `${where} is one of two amounts in the record. Give both amounts, in the record's order.`
  }
  if (
    close.some(
      (candidate) =>
        candidate.qualifier !== null &&
        candidate.qualifier !== 'unknown' &&
        candidate.qualifier === figure.qualifier,
    )
  ) {
    return `${where} rounds a figure the record qualifies. Copy the record's figure exactly.`
  }
  if (close.length > 0) {
    const expected =
      close.find(
        (candidate): candidate is RecordFigure & {
          qualifier: Exclude<Qualifier, 'unknown'>
        } =>
          candidate.qualifier !== null &&
          candidate.qualifier !== 'unknown' &&
          sameValue(figure.value, candidate.value),
      ) ??
      close.find(
        (candidate): candidate is RecordFigure & {
          qualifier: Exclude<Qualifier, 'unknown'>
        } => candidate.qualifier !== null && candidate.qualifier !== 'unknown',
      )
    if (expected !== undefined) {
      const hint = QUALIFIER_FIX_HINTS[expected.qualifier]
      if (!sameValue(figure.value, expected.value)) {
        const exact = formatExactUsd(expected.value)
        return `${where} rounds a figure the record qualifies and ${hint} "${exact}" instead of rounding it.`
      }
      return expected.qualifier === 'average'
        ? `${where} ${hint} "${figure.text}" to match the record.`
        : `${where} ${hint} "${figure.text}".`
    }
    if (
      close.some((candidate) => candidate.qualifier === null) &&
      figure.qualifier !== null
    ) {
      return `${where} adds a qualifier the record does not put on it. Write "${figure.text}" plain, or round it with "about".`
    }
    return `${where} does not keep the record's kind of qualifier. "about" for "approximately" is fine; "more than" for "at least" is not.`
  }
  return `${where} does not match any dollar figure in the record.`
}

// Every place a resident or a viewer reads words from the draft.
export function readerFacingTexts(
  draft: ReceiptDraft,
): Array<{ label: string; text: string }> {
  const texts = [
    { label: 'headline', text: draft.headline },
    { label: 'plain-English summary', text: draft.plainEnglishSummary },
    ...draft.tldrBullets.map((text, index) => ({
      label: `bullet ${index + 1}`,
      text,
    })),
    { label: 'money summary', text: draft.moneyImpact.summary },
    ...draft.moneyImpact.items.map((item, index) => ({
      label: `spending item ${index + 1}`,
      text: item.amount,
    })),
    { label: 'who is affected', text: draft.whoIsAffected },
    { label: 'deadline action', text: draft.nextDeadline.action },
    { label: 'video hook', text: draft.videoBrief.hook },
    ...draft.videoBrief.beats.map((beat, index) => ({
      label: `beat ${index + 1}`,
      text: beat.text,
    })),
    { label: 'video angle', text: draft.videoBrief.angle },
  ]
  return texts.filter(
    (entry): entry is { label: string; text: string } => entry.text !== null,
  )
}

// The money backstop. It does not depend on the reviewer: a dollar figure a
// resident reads must be one the record states, or a correct rounding of
// one, and any money the checker cannot read flags the draft.
export function unmatchedDollarFigures(
  draft: ReceiptDraft,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): string[] {
  return unmatchedFiguresIn(readerFacingTexts(draft), documentText, options)
}

// The same backstop on any labeled texts, such as one new summary.
export function unmatchedFiguresIn(
  texts: ReadonlyArray<{ label: string; text: string }>,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): string[] {
  const record = recordFigures(documentText, options)
  const problems: string[] = []
  for (const { label, text } of texts) {
    const { text: folded, lines } = moneyLines(text.split(LINE_BREAK))
    const reading = readMoneyText(folded, {
      ...options,
      lineStarts: lines.map((line) => line.start),
    })
    for (const snippet of reading.unreadable) {
      problems.push(
        `The ${label} has money the checker cannot read near "${snippet}".`,
      )
    }
    let lastPrefixLossEnd: number | null = null
    for (const figure of reading.figures) {
      if (compatibleRecordFigures(figure, record).length > 0) {
        lastPrefixLossEnd = null
        continue
      }
      if (figure.value.units > 0n && figure.pair === null) {
        const afterPositive = POSITIVE_NOUN_AFTER.test(
          folded.slice(figure.end, figure.end + 20),
        )
        const prefixLoss =
          !afterPositive &&
          LOSS_BEFORE.test(
            folded.slice(Math.max(0, figure.start - 40), figure.start),
          )
        const coordinatedLoss: boolean =
          !afterPositive &&
          lastPrefixLossEnd !== null &&
          COORDINATED_LOSS_GAP.test(
            folded.slice(lastPrefixLossEnd, figure.start),
          )
        const suffixLoss = LOSS_AFTER.test(
          folded.slice(figure.end, figure.end + 30),
        )
        if (
          (prefixLoss || coordinatedLoss || suffixLoss) &&
          compatibleRecordFigures(negatedFigure(figure), record).length > 0
        ) {
          lastPrefixLossEnd = prefixLoss || coordinatedLoss ? figure.end : null
          continue
        }
      }
      lastPrefixLossEnd = null
      problems.push(figureProblem(figure, label, record))
    }
  }
  return problems
}

// Dates

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

// Draft checks

function tooLong(label: string, value: string, max: number): string | null {
  return value.trim().length === 0
    ? `${label} is empty.`
    : value.length > max
      ? `${label} is ${value.length} characters; the cap is ${max}.`
      : null
}

// Blank optional fields mean "not stated". Turn them into null so a model
// that writes "" instead of null is not flagged for it.
// How the notes start on a receipt flagged by the code checks, before any
// reviewer ran.
export const FAILED_CHECKS_PREFIX = 'Failed checks before review:'

export function normalizeDraft(draft: ReceiptDraft): ReceiptDraft {
  const blankToNull = (value: string | null) =>
    value === null || value.trim().length === 0 ? null : value
  return {
    ...draft,
    whoIsAffected: blankToNull(draft.whoIsAffected),
    nextDeadline: {
      date: blankToNull(draft.nextDeadline.date),
      action: blankToNull(draft.nextDeadline.action),
    },
    videoBrief: {
      ...draft.videoBrief,
      angle: blankToNull(draft.videoBrief.angle),
    },
  }
}

// Checks a draft before any reviewer sees it. Returns plain problems; an
// empty list means the draft passed.
export function checkDraft(
  draft: ReceiptDraft,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): string[] {
  const problems: Array<string | null> = []
  problems.push(tooLong('Headline', draft.headline, LIMITS.headline))
  problems.push(
    tooLong(
      'Plain-English summary',
      draft.plainEnglishSummary,
      LIMITS.plainSummary,
    ),
  )
  if (!RECEIPT_CATEGORIES.includes(draft.category)) {
    problems.push(`Category ${draft.category} is not allowed.`)
  }
  if (!RECEIPT_STATUSES.includes(draft.status)) {
    problems.push(`Status ${draft.status} is not allowed.`)
  }
  if (
    draft.tldrBullets.length === 0 ||
    draft.tldrBullets.length > LIMITS.maxBullets
  ) {
    problems.push(
      `There are ${draft.tldrBullets.length} bullets; allowed is 1 to ${LIMITS.maxBullets}.`,
    )
  }
  draft.tldrBullets.forEach((bullet, index) =>
    problems.push(tooLong(`Bullet ${index + 1}`, bullet, LIMITS.bullet)),
  )
  problems.push(
    tooLong('Money summary', draft.moneyImpact.summary, LIMITS.moneySummary),
  )
  const items = draft.moneyImpact.items
  if (items.length === 1 || items.length > LIMITS.maxItems) {
    problems.push(`Give 2 to ${LIMITS.maxItems} spending items or none.`)
  }
  const labels = new Set<string>()
  items.forEach(({ amount, label, citationIndex }, index) => {
    const name = `Spending item ${index + 1}`
    problems.push(
      tooLong(name, label, LIMITS.itemLabel),
      tooLong(`${name} amount`, amount, LIMITS.itemAmount),
    )
    const key = label.trim().toLowerCase()
    if (labels.has(key)) problems.push(`${name} repeats a purpose.`)
    labels.add(key)
    if (label.includes('$') || dollarFigures(label).length)
      problems.push(`${name} includes money in its label.`)
    const quote = draft.citations[citationIndex]?.quote
    if (!Number.isInteger(citationIndex) || !quote) {
      problems.push(`${name} needs a valid citation.`)
      return
    }
    // Require a literal match and check the figure in context. Copying
    // "$500,000" out of "more than $500,000" changes the claim.
    const figures = dollarFigures(amount)
    const [figure] = figures
    if (
      figures.length !== 1 ||
      !amount.includes('$') ||
      figure.pair ||
      figure.qualifier === 'unknown' ||
      !appearsVerbatim(amount, quote) ||
      !dollarFigures(quote).some(
        (other) =>
          !other.pair &&
          sameValue(figure.value, other.value) &&
          figure.qualifier === other.qualifier,
      )
    )
      problems.push(
        `${name} must copy one dollar amount with its qualifier from its citation.`,
      )
  })
  const amount = draft.moneyImpact.amountUsd
  if (amount !== null) {
    // Signed like the record: a loss a table shows as (5,000) is -5000.
    const read = amountExact(amount)
    if (!('value' in read)) {
      problems.push(
        read.error === 'not a number'
          ? 'moneyImpact.amountUsd is not a number.'
          : read.error === 'not whole cents'
            ? `moneyImpact.amountUsd ${amount} is not a whole number of cents.`
            : `moneyImpact.amountUsd ${amount} is too large to check to the cent.`,
      )
    } else if (!amountMatchesText(amount, documentText, options)) {
      problems.push(
        recordFigures(documentText, options).some((figure) =>
          sameValue(figure.value, read.value),
        )
          ? `moneyImpact.amountUsd ${amount} is not an exact figure in the document. The record qualifies it or gives it as one of two amounts, so amountUsd must be null.`
          : `moneyImpact.amountUsd ${amount} does not match any dollar figure in the document.`,
      )
    }
  }
  if (draft.whoIsAffected !== null) {
    problems.push(
      tooLong('Who is affected', draft.whoIsAffected, LIMITS.whoIsAffected),
    )
  }
  if (
    draft.nextDeadline.date !== null &&
    !isCalendarDate(draft.nextDeadline.date)
  ) {
    problems.push(
      `nextDeadline.date ${draft.nextDeadline.date} is not a real YYYY-MM-DD date.`,
    )
  }
  if (draft.nextDeadline.action !== null) {
    problems.push(
      tooLong(
        'Deadline action',
        draft.nextDeadline.action,
        LIMITS.deadlineAction,
      ),
    )
  }
  if (
    !Number.isInteger(draft.citizenHeatScore) ||
    draft.citizenHeatScore < 1 ||
    draft.citizenHeatScore > 100
  ) {
    problems.push(
      `citizenHeatScore ${draft.citizenHeatScore} is not a whole number from 1 to 100.`,
    )
  }
  if (
    draft.heatSignals.length === 0 ||
    draft.heatSignals.length > LIMITS.maxSignals ||
    draft.heatSignals.some(
      (signal) =>
        !Object.prototype.hasOwnProperty.call(HEAT_SIGNAL_BANDS, signal),
    )
  ) {
    problems.push('heatSignals must list 1 to 4 rubric signals.')
  }
  problems.push(tooLong('Heat reason', draft.heatReason, LIMITS.heatReason))
  if (
    draft.citations.length < LIMITS.minCitations ||
    draft.citations.length > LIMITS.maxCitations
  ) {
    problems.push(
      `There are ${draft.citations.length} citations; allowed is ${LIMITS.minCitations} to ${LIMITS.maxCitations}.`,
    )
  }
  draft.citations.forEach((citation, index) => {
    const label = `Citation ${index + 1}`
    if (
      citation.quote.trim().length < LIMITS.minQuote ||
      citation.quote.length > LIMITS.maxQuote
    ) {
      problems.push(
        `${label} quote must be ${LIMITS.minQuote} to ${LIMITS.maxQuote} characters.`,
      )
    } else if (containsMarker(citation.quote)) {
      problems.push(`${label} quote includes a page or section marker.`)
    } else if (runsAcrossBreak(citation.quote, documentText)) {
      problems.push(`${label} quote runs across a page or section break.`)
    } else if (!appearsInRecord(citation.quote, documentText)) {
      problems.push(
        `${label} quote does not appear word for word in the document.`,
      )
    }
  })
  const { hook, beats, angle } = draft.videoBrief
  problems.push(tooLong('Video hook', hook, LIMITS.hook))
  if (hook.trim().split(/\s+/).length > LIMITS.hookWords) {
    problems.push(`Video hook is over ${LIMITS.hookWords} words.`)
  }
  if (beats.length < LIMITS.minBeats || beats.length > LIMITS.maxBeats) {
    problems.push(
      `There are ${beats.length} video beats; allowed is ${LIMITS.minBeats} to ${LIMITS.maxBeats}.`,
    )
  }
  beats.forEach((beat, index) => {
    problems.push(tooLong(`Beat ${index + 1}`, beat.text, LIMITS.beat))
    if (
      !Number.isInteger(beat.citationIndex) ||
      beat.citationIndex < 0 ||
      beat.citationIndex >= draft.citations.length
    ) {
      problems.push(
        `Beat ${index + 1} points at citation ${beat.citationIndex}, which does not exist.`,
      )
    }
  })
  if (angle !== null) {
    problems.push(tooLong('Video angle', angle, LIMITS.angle))
  }
  problems.push(...unmatchedDollarFigures(draft, documentText, options))
  return problems.filter((problem): problem is string => problem !== null)
}

// What checkDraft says about a draft rebuilt from a receipt saved before the
// summary existed. A review retry of such a receipt ignores it.
export const EMPTY_SUMMARY_PROBLEM = 'Plain-English summary is empty.'

// The code checks on one new summary for a receipt that is already
// published: length, then the money backstop.
export function checkPlainSummary(
  summary: string,
  documentText: string,
): string[] {
  const length = tooLong('Plain-English summary', summary, LIMITS.plainSummary)
  return [
    ...(length === null ? [] : [length]),
    ...unmatchedFiguresIn(
      [{ label: 'plain-English summary', text: summary }],
      documentText,
    ),
  ]
}

// Review checks

export type ReviewCheck = {
  // Problems that keep the receipt from being verified.
  problems: string[]
  // Heat signals after the reviewer's corrections. A wrong signal changes
  // the ranking; it never blocks the receipt.
  signals: HeatSignal[]
  signalNotes: string[]
  statementsChecked: number
}

// A supporting passage needs real content: enough characters and at least
// two runs of letters or digits. "$1,250,000" passes. "." does not.
export const MIN_PASSAGE_CHARACTERS = 8
export const MIN_PASSAGE_WORDS = 2

// What the reviewer's spans may leave uncovered in a statement: whitespace
// and these punctuation marks, nothing else. No joining words. A dash, a
// parenthesis, "$", "%", and every letter and digit must sit inside a span,
// since each of them can change what a statement says ("-$5", "($5)", "5%").
// Even these marks must be covered when they sit right before a digit, since
// then they are part of the number: ".5%", "$.50", "'25".
export const UNCOVERED_ALLOWED = /^[\s.,;:!?"']*$/

type ReviewEntry = ReviewResult['results'][number]
type ReviewClaim = ReviewEntry['claims'][number]

export type SpanCoverage = {
  // Spans that do not appear in the statement text.
  missing: string[]
  // Stretches of the statement no span covers, other than allowed gaps.
  uncovered: string[]
}

// Code, not the reviewer, checks that the spans cover the statement.
//
// The rule (rounds 4 and 5). A span is an exact copy of part of the statement:
// spans are matched and gaps are measured against the original statement
// text, with no folding of quotes, dashes, or spaces, on word boundaries.
// Folding is only for matching passages against the record. A span that
// appears more than once covers its first occurrence that no identical
// span has taken yet. Spans may overlap and may come in any order. Every
// character outside all spans must be whitespace or one of
// UNCOVERED_ALLOWED, a gap with no whitespace in it that sits between two
// letters or digits is inside a word ("won't") and must be covered, and a
// mark right before a digit is part of the number (".5%") and must be
// covered. "in 2025." may leave its final period out.
export function spanCoverage(
  statementText: string,
  spans: readonly string[],
): SpanCoverage {
  const text = statementText
  const covered = new Array<boolean>(text.length).fill(false)
  const taken = new Map<string, Set<number>>()
  const missing: string[] = []
  for (const span of spans) {
    const matches = boundaryMatches(text, span)
    if (wordCount(span) === 0 || matches.length === 0) {
      missing.push(span)
      continue
    }
    const used = taken.get(span) ?? new Set<number>()
    const at = matches.find((index) => !used.has(index)) ?? matches[0]
    used.add(at)
    taken.set(span, used)
    covered.fill(true, at, at + span.length)
  }
  const uncovered: string[] = []
  for (let index = 0; index < text.length;) {
    if (covered[index]) {
      index += 1
      continue
    }
    let end = index
    while (end < text.length && !covered[end]) end += 1
    const gap = text.slice(index, end)
    const insideWord =
      !/\s/.test(gap) &&
      isWordCharacter(codePointBefore(text, index)) &&
      isWordCharacter(codePointAt(text, end))
    // A mark right before a digit is part of the number. Code points, so
    // the "." in ".𝟝%" counts.
    let frontOfNumber = false
    for (let at = index; at < end; at += 1) {
      if (
        !/\s/.test(text[at]) &&
        /^\p{N}/u.test(codePointAt(text, at + 1) ?? '')
      ) {
        frontOfNumber = true
      }
    }
    if (frontOfNumber) {
      uncovered.push(gap.trim())
    } else if (!UNCOVERED_ALLOWED.test(gap) || insideWord) {
      const trimmed = gap.replace(/^[\s.,;:!?"']+|[\s.,;:!?"']+$/g, '')
      uncovered.push(trimmed.length > 0 ? trimmed : gap)
    }
    index = end
  }
  return { missing, uncovered }
}

function passageProblem(
  statement: Statement,
  claim: ReviewClaim,
  documentText: string,
): string | null {
  const passage = claim.supportingPassage ?? ''
  const trimmed = passage.trim()
  const where = `"${claim.span}" (${statement.id})`
  if (
    trimmed.length < MIN_PASSAGE_CHARACTERS ||
    wordCount(trimmed) < MIN_PASSAGE_WORDS
  ) {
    return `The reviewer's passage for ${where} is too short to support anything.`
  }
  if (!appearsInRecord(passage, documentText)) {
    return `The reviewer's passage for ${where} is not in the document.`
  }
  // A beat or spending item is checked against its own citation, not the whole record.
  if (
    statement.citedPassage !== undefined &&
    !appearsVerbatim(passage, statement.citedPassage)
  ) {
    return `The reviewer's passage for ${where} is not inside the ${statement.id.startsWith('item_') ? 'item' : 'beat'}'s cited passage.`
  }
  return null
}

function claimProblems(
  statement: Statement,
  claim: ReviewClaim,
  documentText: string,
): string[] {
  if (claim.status !== 'supported') {
    return [
      `${claim.status === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): ${claim.span}${claim.note ? `. ${claim.note}` : ''}`,
    ]
  }
  const passage = passageProblem(statement, claim, documentText)
  return passage === null ? [] : [passage]
}

// A statement is supported only when its spans cover every word of it,
// each span is supported by a real passage of its own, and the verdict on
// its full text is supported.
function statementProblems(
  statement: Statement,
  entry: ReviewEntry,
  documentText: string,
): string[] {
  if (entry.claims.length === 0) {
    return [`The reviewer did not check ${statement.id}.`]
  }
  // Ignore stray empty supported spans when other spans are present. Coverage
  // still checks that the remaining spans cover every word of the statement.
  const hasNonEmpty = entry.claims.some((claim) => claim.span.trim().length > 0)
  const claims = hasNonEmpty
    ? entry.claims.filter(
        (claim) =>
          claim.span.trim().length > 0 || claim.status !== 'supported',
      )
    : entry.claims
  const coverage = spanCoverage(
    statement.text,
    claims.map((claim) => claim.span),
  )
  const problems = [
    ...coverage.missing.map(
      (span) =>
        `The reviewer's span "${span}" for ${statement.id} is not in the statement.`,
    ),
    ...coverage.uncovered.map(
      (words) =>
        `The reviewer's spans for ${statement.id} leave out "${words}".`,
    ),
  ]
  problems.push(
    ...claims.flatMap((claim) =>
      claimProblems(statement, claim, documentText),
    ),
  )
  if (entry.verdict !== 'supported') {
    problems.push(
      `${entry.verdict === 'contradicted' ? 'Contradicted' : 'Unsupported'} (${statement.id}): the statement as written.${entry.verdictNote ? ` ${entry.verdictNote}` : ''}`,
    )
  }
  return problems
}

// Code owns coverage. The reviewer must answer exactly once for every
// statement it was sent and for nothing else. Heat signals are statements
// too: the reviewer confirms or rejects each signal the draft listed, and
// cannot add one.
export function checkReview(
  review: ReviewResult,
  statements: readonly Statement[],
  documentText: string,
): ReviewCheck {
  const sent = new Set(statements.map((statement) => statement.id))
  const answers = new Map<StatementId, ReviewEntry[]>()
  const problems: string[] = []
  const signalNotes: string[] = []
  const signals: HeatSignal[] = []
  for (const entry of review.results) {
    const seen = answers.get(entry.id)
    if (seen === undefined) answers.set(entry.id, [entry])
    else seen.push(entry)
  }
  for (const [id, entries] of answers) {
    if (!sent.has(id)) {
      problems.push(`The reviewer answered ${id}, which was not sent.`)
    } else if (entries.length > 1) {
      problems.push(`The reviewer answered ${id} more than once.`)
    }
  }
  for (const statement of statements) {
    const entries = answers.get(statement.id) ?? []
    const signal = signalOfStatement(statement.id)
    if (entries.length !== 1) {
      if (entries.length === 0) {
        problems.push(`The reviewer did not check ${statement.id}.`)
      }
      // Coverage problems block the receipt, so the signal is moot.
      if (signal !== null) signals.push(signal)
      continue
    }
    const failures = statementProblems(statement, entries[0], documentText)
    if (signal === null) {
      problems.push(...failures)
    } else if (failures.length > 0) {
      signalNotes.push(`Dropped heat signal ${signal}: ${failures.join(' ')}`)
    } else {
      signals.push(signal)
    }
  }
  return {
    problems,
    signals,
    signalNotes,
    statementsChecked: statements.length,
  }
}

// The largest amount the receipt itself states, measured by the record
// (G3). amountUsd counts when it equals an exact record figure. A draft
// figure counts at the smallest value among itself and every record figure
// it could stand for by value alone, so "$1.00 million" with $999,999 and
// $1,000,000 in the record counts as $999,999. With screens on, it also
// needs a qualifier that proves a minimum ("at least", "more than", or
// none), every record figure it matched must prove one too, and a pair
// proves only its smaller value. An estimate, an upper bound, or an
// unknown qualifier proves nothing, on either side. Exact decimals, no
// floats. null when nothing counts.
const provesMinimum = (qualifier: Qualifier | null) =>
  qualifier === null || qualifier === 'atLeast' || qualifier === 'moreThan'

const maxExact = (a: Exact | null, b: Exact) =>
  a === null || compareExact(b, a) > 0 ? b : a

export function largestStated(
  draft: ReceiptDraft,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): Exact | null {
  const record = recordFigures(documentText, options)
  const byValue = recordFigures(documentText, SCREENS_OFF)
  let largest: Exact | null = null
  const amount = draft.moneyImpact.amountUsd
  if (amount !== null && amountMatchesText(amount, documentText, options)) {
    const read = amountExact(amount)
    if ('value' in read) largest = read.value
  }
  for (const { text } of readerFacingTexts(draft)) {
    for (const figure of readMoney(text, options).figures) {
      if (figure.qualifier === 'unknown') continue
      if (!provesMinimum(figure.qualifier)) continue
      const matches = compatibleRecordFigures(figure, record)
      if (matches.length === 0) continue
      if (matches.some((match) => !provesMinimum(match.qualifier))) continue
      let proven = figure.value
      for (const candidate of byValue) {
        if (
          candidate.qualifier === null &&
          sameAmount(figure.value, candidate.value)
        ) {
          proven = minExact(proven, candidate.value)
        }
      }
      for (const match of matches) {
        proven = minExact(proven, match.value)
        if (match.pair !== null) {
          proven = minExact(proven, minExact(match.pair[0], match.pair[1]))
        }
      }
      largest = maxExact(largest, proven)
    }
  }
  return largest
}

// For tests and messages: the same in dollars, 0 when nothing counts.
export function largestStatedUsd(
  draft: ReceiptDraft,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): number {
  const largest = largestStated(draft, documentText, options)
  return largest === null || largest.units < 0n ? 0 : centsOf(largest) / 100
}

// Drops a threshold signal, such as contract_over_100k, when the receipt
// states no record amount at or over its threshold. Inclusive.
export function applySignalMinimums(
  signals: readonly HeatSignal[],
  draft: ReceiptDraft,
  documentText: string,
  options: MoneyOptions = SCREENS_ON,
): { signals: HeatSignal[]; notes: string[] } {
  const largest = largestStated(draft, documentText, options)
  const kept: HeatSignal[] = []
  const notes: string[] = []
  for (const signal of signals) {
    const minimum = HEAT_SIGNAL_MINIMUM_USD[signal]
    if (
      minimum !== undefined &&
      (largest === null ||
        compareExact(largest, { units: BigInt(minimum) * 100n, exp: 0 }) < 0)
    ) {
      notes.push(
        `Dropped heat signal ${signal}: the receipt states no amount of ${formatUsd(minimum)} or more.`,
      )
    } else {
      kept.push(signal)
    }
  }
  return { signals: kept, notes }
}

export type ReviewDecision = {
  reviewState: ReviewState
  reviewNotes: string
  heat: HeatDecision
}

export type ReviewInput =
  | { kind: 'finished'; result: ReviewResult }
  | { kind: 'failed'; detail: string }
  | { kind: 'skipped' }

function heatNote(heat: HeatDecision): string | null {
  return heat.clamped
    ? `Heat score ${heat.modelScore} was clamped to ${heat.score} to fit the ${heat.strongest} band.`
    : null
}

// verified needs a clean draft, a finished review that answers for every
// statement, and every claim supported by text that is really there.
export function decideReviewState(input: {
  draft: ReceiptDraft
  draftProblems: string[]
  statements: readonly Statement[]
  review: ReviewInput
  documentText: string
}): ReviewDecision {
  const draftSignals = applySignalMinimums(
    input.draft.heatSignals,
    input.draft,
    input.documentText,
  )
  const draftHeat = enforceHeatBand(
    input.draft.citizenHeatScore,
    draftSignals.signals,
  )
  const join = (parts: Array<string | null>) =>
    parts.filter((part): part is string => part !== null).join(' ')
  if (input.draftProblems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: join([
        `${FAILED_CHECKS_PREFIX} ${input.draftProblems.join(' ')}`,
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'skipped') {
    return {
      reviewState: 'pending',
      reviewNotes: join([
        'Review has not run yet.',
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  if (input.review.kind === 'failed') {
    return {
      reviewState: 'pending',
      reviewNotes: join([
        `Review did not finish: ${input.review.detail}`,
        ...draftSignals.notes,
        heatNote(draftHeat),
      ]),
      heat: draftHeat,
    }
  }
  const checked = checkReview(
    input.review.result,
    input.statements,
    input.documentText,
  )
  const minimums = applySignalMinimums(
    checked.signals,
    input.draft,
    input.documentText,
  )
  const heat = enforceHeatBand(input.draft.citizenHeatScore, minimums.signals)
  const tail = [...checked.signalNotes, ...minimums.notes, heatNote(heat)]
  if (checked.problems.length > 0) {
    return {
      reviewState: 'flagged',
      reviewNotes: join([...checked.problems, ...tail]),
      heat,
    }
  }
  return {
    reviewState: 'verified',
    reviewNotes: join([
      `All ${checked.statementsChecked} statements matched the document.`,
      ...tail,
    ]),
    heat,
  }
}

export function slugify(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\$/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const trimmed = base.slice(0, LIMITS.slug - 8).replace(/-+$/, '')
  return trimmed.length > 0 ? trimmed : 'receipt'
}

export function isValidSlug(slug: string): boolean {
  return slug.length <= LIMITS.slug && SLUG_PATTERN.test(slug)
}
