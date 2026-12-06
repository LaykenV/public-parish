import { foldForMatch, verbatimIndex } from './quotes'

// Page and section markers in sourceDocuments.extractedText.
//
// Ingestion (Wave 3) writes one marker on its own line wherever a new page
// or section starts:
//   [[Page 4]]
//   [[Section 3.2]]
// The kind is "Page" or "Section", then a space, then a label of 1 to 40
// characters with no square brackets. Text before the first marker has no
// locator. Code, not the model, turns a quote into a locator: the last
// marker before the quote names its page or section. A quote with no
// marker before it gets NOT_STATED.

export const NOT_STATED = 'Not stated'

export type MarkerKind = 'Page' | 'Section'

const MARKER = /\[\[(Page|Section) ([^[\]\n]{1,40})\]\]/g

// The line ingestion writes for a page or section break.
export function markerLine(kind: MarkerKind, label: string): string {
  const clean = label
    .replace(/[[\]\n]/g, '')
    .trim()
    .slice(0, 40)
  if (clean.length === 0) throw new Error('A marker needs a label.')
  return `[[${kind} ${clean}]]`
}

export function containsMarker(text: string): boolean {
  return new RegExp(MARKER.source).test(text)
}

export function locateQuote(quote: string, documentText: string): string {
  const haystack = foldForMatch(documentText)
  const at = verbatimIndex(quote, documentText)
  if (at === -1) return NOT_STATED
  let found = NOT_STATED
  for (const marker of haystack.matchAll(MARKER)) {
    if (marker.index >= at) break
    found = `${marker[1]} ${marker[2].trim()}`
  }
  return found
}
