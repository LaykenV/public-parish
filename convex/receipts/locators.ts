import { verbatimIndex } from './quotes'

// Page and section markers in sourceDocuments.extractedText.
//
// Ingestion (Wave 3) writes one marker alone on its own line wherever a new
// page or section starts:
//   [[Page 4]]
//   [[Section 3.2]]
// The kind is "Page" or "Section", then a space, then a label of 1 to 40
// characters with no square brackets. Spaces or tabs around it on the line
// are allowed; any other text on the line means it is not a marker. Text
// before the first marker has no locator. Code, not the model, turns a quote
// into a locator: the last marker line before the quote names its page or
// section. A quote with no marker line before it gets NOT_STATED.
//
// A source document can contain marker-shaped text of its own. Ingestion
// must pass the source text through neutralizeMarkers() before it adds its
// own marker lines, so only ingestion can ever write a marker.

export const NOT_STATED = 'Not stated'

export type MarkerKind = 'Page' | 'Section'

// Anything marker-shaped, anywhere. A citation quote that holds one is
// flagged.
const MARKER = /\[\[(Page|Section) ([^[\]\n]{1,40})\]\]/
// A real marker: the whole line, read from the raw text before any
// whitespace folding.
const MARKER_LINE = /^[ \t]*\[\[(Page|Section) ([^[\]\n]{1,40})\]\][ \t]*$/

// The line ingestion writes for a page or section break.
export function markerLine(kind: MarkerKind, label: string): string {
  const clean = label
    .replace(/[[\]\n]/g, '')
    .trim()
    .slice(0, 40)
  if (clean.length === 0) throw new Error('A marker needs a label.')
  return `[[${kind} ${clean}]]`
}

// Breaks every "[[" and "]]" in source text with a space, so nothing the
// source wrote can be read as a marker. Ingestion calls this on the raw
// source text, then adds its own marker lines.
export function neutralizeMarkers(sourceText: string): string {
  return sourceText.replace(/\[(?=\[)/g, '[ ').replace(/\](?=\])/g, '] ')
}

export function containsMarker(text: string): boolean {
  return MARKER.test(text)
}

type Segment = { locator: string; text: string }

// Splits the raw record at its marker lines.
function segments(documentText: string): Segment[] {
  const found: Segment[] = []
  let locator = NOT_STATED
  let lines: string[] = []
  for (const line of documentText.split(/\r?\n/)) {
    const marker = MARKER_LINE.exec(line)
    if (marker === null) {
      lines.push(line)
      continue
    }
    found.push({ locator, text: lines.join('\n') })
    locator = `${marker[1]} ${marker[2].trim()}`
    lines = []
  }
  found.push({ locator, text: lines.join('\n') })
  return found
}

// The page or section of the first place the quote appears. A quote that
// runs across a marker line would have to copy the marker, and checkDraft
// flags that, so each quote sits inside one segment.
export function locateQuote(quote: string, documentText: string): string {
  for (const segment of segments(documentText)) {
    if (verbatimIndex(quote, segment.text) !== -1) return segment.locator
  }
  return NOT_STATED
}

// Every stored citation's page or section and URL come from the record,
// never from the model or an earlier stored copy. The store calls this each
// time it writes a receipt or changes its review state.
export function deriveCitations(
  citations: ReadonlyArray<{ quote: string }>,
  document: { extractedText: string; url: string },
): Array<{ quote: string; pageOrSection: string; url: string }> {
  return citations.map(({ quote }) => ({
    quote,
    pageOrSection: locateQuote(quote, document.extractedText),
    url: document.url,
  }))
}
