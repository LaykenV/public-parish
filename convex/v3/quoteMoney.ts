import { moneyText, readMoney, SCREENS_OFF } from '../receipts/money'
import type { Exact } from '../receipts/money'

// The parser must read the same value in the quote and in a draft
// reproducing its exact spacing. Never change the stored text or quote.
export function normalizeDollarGroups(text: string): string {
  return text.replace(
    /\$[ \t]*\d{1,3}(?:[ \t]*,[ \t]*\d{3})+(?:\.\d{2})?(?!\d|[ \t]*,[ \t]*\d|\.\d)/g,
    (value) => value.replace(/[ \t]*,[ \t]*/g, ','),
  )
}

// The reviewer checks the heading belongs to these rows. A separate
// citation may supply it only within the very same archived segment.
// Restrict implicit scaling to repeated fixed-point table cells with
// sub-cent precision. Whole dollar prices in prose stay unscaled.
export function citedTableUnit(
  segment: string,
  quotes: string[],
): string | undefined {
  const headings = [
    ...segment.matchAll(
      /\((?:\$[ \t]*)?(?:in[ \t]+)?(thousand|million|billion|trillion)s\)[ \t]*$/gim,
    ),
  ]
  if (headings.length !== 1) return
  // A second unit label, including unparenthesized headings, makes
  // the scope ambiguous. Never borrow a scale across those tables.
  if (
    [...segment.matchAll(/\b(?:thousand|million|billion|trillion)s\b/gi)]
      .length !== 1
  )
    return
  const [heading] = headings
  const marker = heading[0].trim()
  if (!quotes.some((quote) => quote.includes(marker))) return
  return heading[1].toLowerCase()
}

function normalizeCitedUnits(quote: string, unit?: string): string {
  // Join only an explicit uppercase abbreviation on the same line.
  const text = quote.replace(
    /(\$[ \t]*\d[\d,]*(?:\.\d+)?)[ \t]+([KMB])(?![\p{L}\p{N}_]|[ \t]*[&/\u2010-\u2014-])/gu,
    '$1$2',
  )
  if (!unit) return text
  const cells = /\$\d{1,3}(?:,\d{3})*\.\d{3,}(?=\)?(?:[ \t]+\(?\$|[ \t]*$))/gm
  if ([...text.matchAll(cells)].length < 2) return text
  return text.replace(cells, (value) => value + ' ' + unit)
}

// Use only after the original quote has matched the archived text. Keep
// cents, magnitude and direction exact. Do not turn a bare table cell into
// money or guess whether a space separates two columns.
export function citedDollarValues(
  quote: string,
  signedChanges = false,
  tableUnit?: string,
): Exact[] {
  // Some PDF budget columns put the currency sign after each amount.
  // Require a consistent suffix on multiple labeled lines. A single
  // stranded sign could instead belong to the next column or line.
  const trailing =
    /^([A-Za-z][A-Za-z &/]+?)[ \t]+(\d{1,3}(?:,\d{3})+(?:\.\d{2})?)[ \t]+\$[ \t]*$/gm
  const rows = [...quote.matchAll(trailing)]
  const source =
    rows.length >= 2
      ? quote.replace(
          trailing,
          (_, label: string, amount: string) => label + ' $' + amount,
        )
      : quote
  const normalized = normalizeCitedUnits(
    normalizeDollarGroups(source),
    tableUnit,
  )
  const text = moneyText(normalized)
  const values: Exact[] = []
  for (const figure of readMoney(normalized, SCREENS_OFF).figures) {
    // Never treat a prefix of a broken number as a smaller amount.
    if (/^ *, *\d/.test(text.slice(figure.end))) continue
    values.push(figure.value)
    // "decrease ... by $X" states the magnitude as a positive number
    // but also supports a chart showing a signed change of -$X.
    if (!signedChanges || figure.value.units <= 0n) continue
    const before = text.slice(0, figure.start)
    if (
      /\b(?:decreas(?:e|ed|ing)|reduc(?:e|ed|ing)|cut|cutting)(?: (?:the|budgeted|beginning|ending|general|fund|balance|appropriation|budget|state|funding|allocation|expenditures|revenues|spending)){0,6} by $/i.test(
        before,
      ) &&
      !/\b(?:not|never|without|no|cancel|reverse|reject|increase|increased|raise|raised|or)\b/i.test(
        before.split(/[.;:]/).pop() ?? '',
      )
    ) {
      values.push({ units: -figure.value.units, exp: figure.value.exp })
    }
  }
  return values
}
