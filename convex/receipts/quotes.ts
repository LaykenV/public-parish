// Matching quotes against record text. All pure.

// Targeted folds for text copied out of PDFs and web pages. Each one changes
// only spacing or punctuation, never a letter or a digit, so a quote that
// matches is still the document's own words. Superscripts and fraction glyphs
// are left alone on purpose: "10²" is not "102".
const FOLDS: Array<[RegExp, string]> = [
  // Soft hyphens and zero-width characters.
  [/\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g, ''],
  // Curly and straight single quotes and apostrophes, and the prime.
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  // Curly and straight double quotes, and the double prime.
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  // Hyphen and dash variants, and the minus sign.
  [/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-'],
  // PDF ligatures.
  [/\uFB00/g, 'ff'],
  [/\uFB01/g, 'fi'],
  [/\uFB02/g, 'fl'],
  [/\uFB03/g, 'ffi'],
  [/\uFB04/g, 'ffl'],
  [/\uFB05|\uFB06/g, 'st'],
  // Every whitespace run, non-breaking spaces included, becomes one space.
  [/\s+/g, ' '],
]

export function foldForMatch(text: string): string {
  let folded = text
  for (const [pattern, replacement] of FOLDS) {
    folded = folded.replace(pattern, replacement)
  }
  return folded.trim()
}

// The rule (round 6). Digit and letter tests read whole code points, so a
// character outside the Basic Multilingual Plane, such as "𝟝", is one
// character, never two halves that pass for punctuation.
export function codePointAt(text: string, at: number): string | undefined {
  const point = text.codePointAt(at)
  return point === undefined ? undefined : String.fromCodePoint(point)
}

export function codePointBefore(text: string, at: number): string | undefined {
  if (at <= 0) return undefined
  const low = text.charCodeAt(at - 1)
  const high = at >= 2 ? text.charCodeAt(at - 2) : 0
  const pair =
    low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
  return text.slice(pair ? at - 2 : at - 1, at)
}

export function isDigit(character: string | undefined): boolean {
  return character !== undefined && /^\p{Nd}$/u.test(character)
}

export function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /^[\p{L}\p{N}]$/u.test(character)
}

// Marks that attach to the front of a number: ".5", ",5", "-5", "$5", "'25".
const NUMBER_FRONT = new Set(['.', ',', '-', '$', "'"])

// The rule (round 6). A match starts and ends on a token boundary: never
// inside a word or a number, and never right after a mark attached to the
// front of a number. "299,776" is not in "$6,299,776", "$6,299" is not
// either, and "5% sales tax" is not in "A .5% sales tax".
function startsOnBoundary(haystack: string, at: number): boolean {
  const first = codePointAt(haystack, at)
  const before = codePointBefore(haystack, at)
  if (isWordCharacter(first) && isWordCharacter(before)) return false
  return !(isDigit(first) && before !== undefined && NUMBER_FRONT.has(before))
}

function endsOnBoundary(haystack: string, end: number): boolean {
  const last = codePointBefore(haystack, end)
  const after = haystack[end]
  if (isWordCharacter(last) && isWordCharacter(codePointAt(haystack, end))) {
    return false
  }
  return !(
    isDigit(last) &&
    (after === ',' || after === '.') &&
    isDigit(codePointAt(haystack, end + 1))
  )
}

// Every place the folded needle appears in the folded haystack, starting
// and ending on a word or number boundary.
export function boundaryMatches(
  foldedHaystack: string,
  foldedNeedle: string,
): number[] {
  const found: number[] = []
  if (foldedNeedle.length === 0) return found
  let from = 0
  for (;;) {
    const at = foldedHaystack.indexOf(foldedNeedle, from)
    if (at === -1) return found
    if (
      startsOnBoundary(foldedHaystack, at) &&
      endsOnBoundary(foldedHaystack, at + foldedNeedle.length)
    ) {
      found.push(at)
    }
    from = at + 1
  }
}

// Where the quote first appears in the folded document text, starting and
// ending on a word or number boundary, or -1.
export function verbatimIndex(quote: string, documentText: string): number {
  return (
    boundaryMatches(foldForMatch(documentText), foldForMatch(quote))[0] ?? -1
  )
}

export function appearsVerbatim(quote: string, documentText: string): boolean {
  return verbatimIndex(quote, documentText) !== -1
}

const WORD = /[\p{L}\p{N}]+/gu

// How many runs of letters or digits the text has. "$1,250,000" has three.
export function wordCount(text: string): number {
  return text.match(WORD)?.length ?? 0
}
