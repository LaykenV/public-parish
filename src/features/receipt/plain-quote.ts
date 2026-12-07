// A stored quote is the scraped text of the official record. The scraper
// writes markdown: asterisks for bold type, pipes for table cells, and HTML
// entities like &amp;. The official document has none of those, so a quote
// shows the words and figures alone.
//
// A table row reads as its cells joined with a middle dot. Rows on separate
// lines are joined with a slash. Divider rows like `| --- | --- |` are
// dropped. A quote with no table rows keeps its words and only has its
// whitespace collapsed.
export function plainQuote(quote: string): string {
  const text = decodeEntities(quote.replace(/\*\*/g, ''))
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (!lines.some(isTableRow)) return collapse(text)
  return lines
    .map((line) => (isTableRow(line) ? tableRow(line) : collapse(line)))
    .filter((line) => line.length > 0)
    .join(' / ')
}

// A markdown table row has a pipe at one end and at least one more inside.
// Prose almost never does, so a stray pipe in a sentence stays put.
function isTableRow(line: string) {
  const pipes = line.split('|').length - 1
  return pipes >= 2 && (line.startsWith('|') || line.endsWith('|'))
}

// Returns '' for a divider row, so the caller drops it.
function tableRow(line: string) {
  const cells = line
    .split('|')
    .map(collapse)
    .filter((cell) => cell.length > 0)
  if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return ''
  return cells.join(' · ')
}

function collapse(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(text: string) {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const value =
        code[1] === 'x' || code[1] === 'X'
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10)
      return Number.isFinite(value) && value > 0 && value < 0x110000
        ? String.fromCodePoint(value)
        : whole
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}
