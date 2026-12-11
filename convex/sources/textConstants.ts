// Pure text limits and Firecrawl markdown cleanup with ZERO Node/unpdf
// imports, so V8 Convex actions (adapters.ts, run.ts) never bundle pdf.js.

export const MAX_PDF_PAGES = 20
export const MAX_TEXT_CHARS = 80_000

// Firecrawl's markdown keeps bold marks, tags, escapes, and the line break
// after a hyphen that wrapped in the PDF ("Mayor-\nPresident"). A quote the
// model copies cleanly cannot match those word for word, so they go. Letters
// and digits are never changed.
export function plainText(markdown: string): string {
  return markdown
    .replace(/\*\*|__/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!$|])/g, '$1')
    .replace(/(\p{L})-[ \t]*\r?\n[ \t]*(?=\p{L})/gu, '$1-')
}
