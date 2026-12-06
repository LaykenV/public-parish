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

const WORD_CHARACTER = /[\p{L}\p{N}]/u

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHARACTER.test(character)
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= '0' && character <= '9'
}

// A match must not start or end inside a word or a number. "299,776" is not
// in "$6,299,776", and "$6,299" is not either.
function startsOnBoundary(haystack: string, at: number): boolean {
  const first = haystack[at]
  const before = haystack[at - 1]
  if (isWordCharacter(first) && isWordCharacter(before)) return false
  if (
    isDigit(first) &&
    (before === ',' || before === '.') &&
    isDigit(haystack[at - 2])
  ) {
    return false
  }
  return true
}

function endsOnBoundary(haystack: string, end: number): boolean {
  const last = haystack[end - 1]
  const after = haystack[end]
  if (isWordCharacter(last) && isWordCharacter(after)) return false
  if (
    isDigit(last) &&
    (after === ',' || after === '.') &&
    isDigit(haystack[end + 1])
  ) {
    return false
  }
  return true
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
