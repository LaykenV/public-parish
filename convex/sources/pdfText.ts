import { getDocumentProxy } from 'unpdf'

import { markerLine, neutralizeMarkers } from '../receipts/locators'
import { MAX_PDF_PAGES, MAX_TEXT_CHARS, plainText } from './textConstants'

export { MAX_PDF_PAGES, MAX_TEXT_CHARS, plainText }

// A page with fewer alphanumeric characters than this is treated as likely
// scanned/image-only or blank.
// - For 4+ page packets, fall back when >30% of parsed pages are low-text
//   (catches mixed agenda packets whose attached exhibits/contracts are
//   scanned without tripping on a single cover or signature page).
// - For 1-3 page agendas, only fall back when ALL parsed pages are low-text
//   (avoids sending a normal 2-page born-digital agenda with a short "Adjourn"
//   second page to Firecrawl).
const MIN_ALNUM_PER_PAGE = 60
const MAX_EMPTY_PAGE_RATIO = 0.3
const MIN_PAGES_FOR_RATIO = 4
const MIN_TOTAL_CHARS = 200

// Some PDFs use custom font encodings without a valid ToUnicode CMap,
// emitting gibberish extended-Latin/IPA glyphs ("Áǝƺ !ȒȇɀȒǼǣƳƏɎƺƳ").
// Standard English Latin, common typography/punctuation/symbols/checkboxes
// (U+2000-U+27BF), and Private Use Area bullet glyphs (U+E000-U+F8FF, common
// in Word-to-PDF) are ignored; if >4% of remaining non-space characters fall
// outside normal English Latin, trigger Firecrawl OCR.
const MAX_GARBLED_CHAR_RATIO = 0.04
const ALLOWED_PDF_CHAR =
  /[\x20-\x7E\u00A0-\u00FF\u2000-\u27BF\uE000-\uF8FF]/

export function hasGarbledEncoding(text: string): boolean {
  let nonSpace = 0
  let unusual = 0
  for (const ch of text) {
    if (/\s/.test(ch)) continue
    nonSpace += 1
    if (!ALLOWED_PDF_CHAR.test(ch)) unusual += 1
  }
  return nonSpace >= 100 && unusual / nonSpace > MAX_GARBLED_CHAR_RATIO
}

export type PdfExtractionResult = {
  text: string
  truncated: boolean
  totalPages: number
  parsedPages: number
  emptyPages: number
  needsOcrFallback: boolean
}

type TextContentItem = {
  str?: string
  hasEOL?: boolean
  transform?: number[]
}

// Reconstructs readable lines from pdf.js text items so table rows and agenda
// headings stay separated rather than collapsing onto one line.
function renderPageItems(items: ReadonlyArray<unknown>): string {
  const lines: string[] = []
  let current = ''
  let lastY: number | null = null

  const flush = () => {
    const cleaned = current.replace(/[ \t]+/g, ' ').trim()
    if (cleaned.length > 0) lines.push(cleaned)
    current = ''
  }

  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null || !('str' in raw)) continue
    const item = raw as TextContentItem
    const text = item.str ?? ''
    const y =
      Array.isArray(item.transform) && typeof item.transform[5] === 'number'
        ? item.transform[5]
        : null
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 3.5) {
      flush()
    }
    if (text.length > 0) {
      if (
        current.length > 0 &&
        !current.endsWith(' ') &&
        !current.endsWith('-') &&
        !text.startsWith(' ')
      ) {
        current += ' '
      }
      current += text
    }
    if (y !== null) lastY = y
    if (item.hasEOL) {
      flush()
      lastY = null
    }
  }
  flush()
  // Unwrap soft hyphenated line breaks ("Mayor-\nPresident" -> "Mayor-President")
  // without altering letters or digits.
  return lines
    .join('\n')
    .replace(/(\p{L})-[ \t]*\r?\n[ \t]*(?=\p{L})/gu, '$1-')
}

// Extracts text sequentially from the first `maxPages` pages of a PDF, adding
// verified [[Page N]] markers so citations carry exact physical page locators.
// Always copies `bytes` before handing it to pdf.js because pdf.js detaches
// the underlying ArrayBuffer.
export async function extractPdfText(
  bytes: Uint8Array,
  maxPages = MAX_PDF_PAGES,
): Promise<PdfExtractionResult> {
  const pdf = await getDocumentProxy(bytes.slice())
  try {
    const totalPages = pdf.numPages
    const parsedPages = Math.min(totalPages, maxPages)
    const sections: string[] = []
    let emptyPages = 0
    let totalAlnum = 0
    let charBudgetExceeded = false
    let runningChars = 0

    for (let pageNum = 1; pageNum <= parsedPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum)
      try {
        const content = await page.getTextContent()
        const rendered = neutralizeMarkers(renderPageItems(content.items))
        const alnum = rendered.replace(/[^a-z0-9]/gi, '').length
        totalAlnum += alnum
        if (alnum < MIN_ALNUM_PER_PAGE) {
          emptyPages += 1
        }
        if (rendered.length > 0) {
          const block = `${markerLine('Page', String(pageNum))}\n${rendered}`
          if (runningChars + block.length > MAX_TEXT_CHARS) {
            const remaining = MAX_TEXT_CHARS - runningChars
            if (remaining > 0) sections.push(block.slice(0, remaining))
            charBudgetExceeded = true
            break
          }
          sections.push(block)
          runningChars += block.length + 2
        }
      } finally {
        if (typeof page.cleanup === 'function') {
          page.cleanup()
        }
      }
    }

    const text = sections.join('\n\n').slice(0, MAX_TEXT_CHARS)
    const scannedRatioTripped =
      parsedPages >= MIN_PAGES_FOR_RATIO
        ? emptyPages / parsedPages > MAX_EMPTY_PAGE_RATIO
        : parsedPages > 0 && emptyPages === parsedPages
    const needsOcrFallback =
      text.length < MIN_TOTAL_CHARS ||
      totalAlnum < MIN_TOTAL_CHARS / 2 ||
      scannedRatioTripped ||
      hasGarbledEncoding(text)

    return {
      text,
      truncated: totalPages > parsedPages || charBudgetExceeded,
      totalPages,
      parsedPages,
      emptyPages,
      needsOcrFallback,
    }
  } finally {
    const closable = pdf as {
      destroy?: () => Promise<void> | void
      cleanup?: () => Promise<void> | void
    }
    if (typeof closable.destroy === 'function') {
      await closable.destroy()
    } else if (typeof closable.cleanup === 'function') {
      await closable.cleanup()
    }
  }
}
