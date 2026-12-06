import { boundaryMatches, foldForMatch } from './quotes'

// Page and section markers in sourceDocuments.extractedText.
//
// Ingestion (Wave 3) writes one marker alone on its own line wherever a new
// page or section starts:
//   [[Page 4]]
//   [[Section 3.2]]
// markerLine() writes them. neutralizeMarkers() must run on the source text
// first, so only ingestion can ever write a marker.
//
// The rule (round 4). The record is parsed once, by parseRecord(), into
// segments split at marker lines. Every check that matches a quote or a
// passage against the record matches it inside one segment, and the
// segment it first matches in gives its locator. A quote that would only
// match across a marker matches nothing. Text before the first marker has
// no locator (NOT_STATED). A quote that appears in more than one segment
// takes the first one.
//
// A marker line is read generously, so that nothing that looks like a
// break can be stepped over: any line break (\n, \r, \v, \f, U+0085,
// U+2028, U+2029) ends a line, the kind is "Page" or "Section" in any
// case, spaces or tabs may sit inside the brackets and between the kind
// and the label, and spaces or tabs may surround the marker. The label is 1 to 40
// characters with no square brackets. Any other text on the line means it
// is not a marker.

export const NOT_STATED = 'Not stated'

export type MarkerKind = 'Page' | 'Section'

const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
const LINE_BREAKS = new RegExp(LINE_BREAK.source, 'g')
const MARKER_LINE =
  /^[ \t]*\[\[[ \t]*(page|section)[ \t]+([^[\]\n]*?)[ \t]*\]\][ \t]*$/i
// Anything marker-shaped, anywhere, after folding. A citation quote that
// holds one is flagged: a real marker line is never inside a segment, so a
// quote that copies one cannot be the record's own words.
const MARKER_SHAPED = /\[\[\s*(?:page|section)\b[^\]]*\]\]/i

// The line ingestion writes for a page or section break. Every line break
// the parser knows (LINE_BREAK) becomes a space, so the marker stays one
// line, and brackets are dropped. Spaces and tabs collapse the way
// readMarker collapses them.
export function markerLine(kind: MarkerKind, label: string): string {
  const clean = label
    .replace(LINE_BREAKS, ' ')
    .replace(/[[\]]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim()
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
  return MARKER_SHAPED.test(foldForMatch(text))
}

function readMarker(line: string): string | null {
  const match = MARKER_LINE.exec(line)
  if (match === null) return null
  const label = match[2].replace(/[ \t]+/g, ' ')
  if (label.length === 0 || label.length > 40) return null
  const kind = match[1].toLowerCase() === 'page' ? 'Page' : 'Section'
  return `${kind} ${label}`
}

export type RecordSegment = {
  locator: string
  text: string
  folded: string
}

export type ParsedRecord = {
  segments: RecordSegment[]
  // The record with its marker lines taken out. Money is read from this,
  // so a page break in the middle of "approximately $265 million" cannot
  // hide the qualifier.
  withoutMarkers: string
}

// One parse per record text. The checks call this many times for the same
// record, so the last result is kept.
let lastParsed: { text: string; parsed: ParsedRecord } | null = null

export function parseRecord(documentText: string): ParsedRecord {
  if (lastParsed !== null && lastParsed.text === documentText) {
    return lastParsed.parsed
  }
  const segments: RecordSegment[] = []
  const kept: string[] = []
  let locator = NOT_STATED
  let lines: string[] = []
  const close = () => {
    const text = lines.join('\n')
    segments.push({ locator, text, folded: foldForMatch(text) })
  }
  for (const line of documentText.split(LINE_BREAK)) {
    const marker = readMarker(line)
    if (marker === null) {
      lines.push(line)
      kept.push(line)
      continue
    }
    close()
    locator = marker
    lines = []
  }
  close()
  const parsed = { segments, withoutMarkers: kept.join('\n') }
  lastParsed = { text: documentText, parsed }
  return parsed
}

// The first segment the quote appears in, matched on folded text and on
// word boundaries, or null.
export function findInRecord(
  quote: string,
  documentText: string,
): RecordSegment | null {
  const needle = foldForMatch(quote)
  if (needle.length === 0) return null
  for (const segment of parseRecord(documentText).segments) {
    if (boundaryMatches(segment.folded, needle).length > 0) return segment
  }
  return null
}

export function appearsInRecord(quote: string, documentText: string): boolean {
  return findInRecord(quote, documentText) !== null
}

// True when the quote is in the record only if a page or section break is
// ignored. checkDraft uses it to say why a quote failed.
export function runsAcrossBreak(quote: string, documentText: string): boolean {
  if (appearsInRecord(quote, documentText)) return false
  const joined = foldForMatch(parseRecord(documentText).withoutMarkers)
  return boundaryMatches(joined, foldForMatch(quote)).length > 0
}

// The page or section of the first segment the quote appears in.
export function locateQuote(quote: string, documentText: string): string {
  return findInRecord(quote, documentText)?.locator ?? NOT_STATED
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
