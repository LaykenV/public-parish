'use node'

import { getDocumentProxy, getResolvedPDFJS, inspectPages } from 'unpdf'

import { neutralizeMarkers } from '../receipts/locators'
import { BLOCKED_PAGE, isPdfBytes, MAX_PDF_BYTES } from '../sources/http'
import { hasGarbledEncoding, renderPageItems } from '../sources/pdfText'
import { renderAmendments } from './readingAmendments'
import { htmlSections } from './readingHtml'
import { DOCX, wordSections } from './readingWord'
import { fitsPage, noisyScan, sha256 } from './readingOcr'
import type { OcrResult } from './readingOcr'
import { validBlankScan } from './readingScan'
import { inventoryItems, MAX_PACKET_PAGES, READER_VERSION } from './segments'
import type { PacketPage, PacketReading } from './segments'

export {
  createOcrArchive,
  MAX_OCR_ARCHIVE_BYTES,
  ocrFromArchive,
} from './readingOcr'
export type { OcrArchive, OcrResult } from './readingOcr'
export { READER_VERSION, assembleEvidence, primaryEvidence } from './segments'
export type {
  PacketPage,
  PacketItem,
  PacketSpan,
  PacketReading,
} from './segments'

export type ReadOptions = {
  contentType: string
  sourceSlug: string
  title: string
  // The callback reads just one physical PDF page, never a whole-document
  // Markdown summary. Hosted callers can supply a pinned, offline archive.
  ocr?: (page: number) => Promise<OcrResult>
  maxOcrPages?: number
}

// The limits below are safety stops with explicit issues, not an invitation
// to treat the first N pages of a large packet as a complete reading.
const MAX_PACKET_TEXT_BYTES = 12 * 1024 * 1024
const MAX_HTML_BYTES = 4 * 1024 * 1024
const MAX_OCR_MS = 45_000
const MIN_OCR_CHARACTERS = 8
const LINE_BREAK_RE = /\r\n?|[\v\f\u0085\u2028\u2029]/g
const NON_ALNUM_RE = /[^a-z0-9]/gi
const ANNOTATION_SUBTYPE_RE =
  /^(?:Widget|Ink|FreeText|Stamp|FileAttachment|Redact|Text|StrikeOut)$/
const LAFAYETTE_AMENDMENTS_RE = /General Amendments and Separate Amendments/i
const BOND_STAMP_RE = /\bAgenda Item # \d{1,3}\b/
const BOND_STAMP_EXACT_RE = /^Agenda Item # \d{1,3}$/
const BOND_STAMP_NUM_RE = /\bAgenda Item # (\d+)\b/g
const BOND_STAMP_ALT_RE = /\bAgenda[ \t]+Item[ \t]*-?[ \t]*#[ \t]*(\d+)\b/gi
const CHARSET_RE = /charset\s*=\s*["']?([\w-]+)/i
const HTML_START_RE = /^\s*<(?:!doctype html|html)\b/i

let cachedLayoutOps: { showText: number; layout: Set<number> } | undefined

async function getLayoutOps() {
  if (!cachedLayoutOps) {
    const { OPS } = await getResolvedPDFJS()
    cachedLayoutOps = {
      showText: OPS.showText,
      layout: new Set([
        OPS.beginMarkedContentProps,
        OPS.beginMarkedContent,
        OPS.endMarkedContent,
        OPS.beginText,
        OPS.endText,
        OPS.dependency,
        OPS.setFont,
        OPS.setTextMatrix,
        OPS.setFillRGBColor,
        OPS.setCharSpacing,
        OPS.setWordSpacing,
        OPS.save,
        OPS.restore,
      ]),
    }
  }
  return cachedLayoutOps
}

function hasControlChars(text: string) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 32 && c !== 9 && c !== 10 && c !== 12 && c !== 13) return true
  }
  return false
}

function garbled(text: string) {
  return (
    hasGarbledEncoding(text) || text.includes('\uFFFD') || hasControlChars(text)
  )
}

function pageEntry(
  number: number,
  locator: 'Page' | 'Section',
  text: string,
  method: PacketPage['method'],
  problem?: string,
): PacketPage {
  const safe = neutralizeMarkers(text.replace(LINE_BREAK_RE, '\n'))
  const issue = !fitsPage(safe) ? 'page_size_limit' : problem
  const stored = issue === 'page_size_limit' ? '' : safe
  return {
    number,
    locator: `${locator} ${number}`,
    text: stored,
    digest: sha256(stored),
    method: issue ? 'blocked' : method,
    issues: issue ? [issue] : [],
  }
}

// A blank scan can clear only the back sheet of a multi-page packet.
async function isBackSheet(pdf: PDF, page: number, duplex: boolean) {
  if (page <= 1) return false
  if (duplex) {
    if (
      page % 2 ||
      pdf.numPages % 2 ||
      page >= pdf.numPages ||
      pdf.numPages < 4
    )
      return false
    // A printed insert or a native page cannot substantiate a scanned back.
    const { pages: fronts } = await inspectPages(pdf, {
      pages: [page - 1, page + 1],
    })
    if (
      fronts.length !== 2 ||
      fronts.some((p) => p.imageCount !== 1 || p.imageCoverage < 0.95)
    )
      return false
  } else if (page !== pdf.numPages) return false
  const sheet = await pdf.getPage(page)
  try {
    const {
      pages: [metrics],
    } = await inspectPages(pdf, { pages: [page] })
    return (
      metrics.imageCount === 1 &&
      metrics.imageCoverage >= 0.95 &&
      metrics.textLength === 0 &&
      metrics.invisibleTextLength === 0 &&
      (await sheet.getAnnotations()).length === 0
    )
  } finally {
    sheet.cleanup()
  }
}

async function ocrPage(
  pdf: PDF,
  page: number,
  original: string,
  ocr: NonNullable<ReadOptions['ocr']>,
  duplexBacks: Set<number>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), MAX_OCR_MS)
    })
    const text = await Promise.race([ocr(page), timeout])
    if (text === null)
      return pageEntry(page, 'Page', original, 'blocked', 'ocr_timeout')
    if (
      !original.trim() &&
      validBlankScan(text, page) &&
      (await isBackSheet(pdf, page, Boolean(text.duplexBack)))
    ) {
      if (text.duplexBack) duplexBacks.add(page)
      return pageEntry(page, 'Page', '', 'ocr')
    }
    if (
      typeof text !== 'string' ||
      !fitsPage(text) ||
      garbled(text) ||
      noisyScan(text) ||
      BLOCKED_PAGE.test(text) ||
      text.replace(NON_ALNUM_RE, '').length < MIN_OCR_CHARACTERS
    ) {
      return pageEntry(page, 'Page', original, 'blocked', 'ocr_unreadable')
    }
    // The raster can include a large scan and an equally important
    // visible text layer. A short transcript cannot displace that layer.
    // Hidden text often duplicates sentences or uses broken encodings.
    if (
      original.length >= 400 &&
      !garbled(original) &&
      text.length < original.length / 2
    ) {
      const sheet = await pdf.getPage(page)
      try {
        const {
          pages: [metrics],
        } = await inspectPages(pdf, { pages: [page] })
        if (!metrics.invisibleTextLength) {
          return pageEntry(page, 'Page', original, 'blocked', 'ocr_incomplete')
        }
      } finally {
        sheet.cleanup()
      }
    }
    return pageEntry(page, 'Page', text, 'ocr')
  } catch {
    // A missing archive entry and an OCR service failure both need work.
    // Keep private paths, provider errors and scraped content out of logs.
    return pageEntry(page, 'Page', original, 'blocked', 'ocr_failed')
  } finally {
    clearTimeout(timer)
  }
}

type Inventory = { pages: PacketPage[]; totalPages: number; issues: string[] }
type PDF = Awaited<ReturnType<typeof getDocumentProxy>>

async function nativePage(
  pdf: PDF,
  number: number,
  source: string,
  hasOmittedPaint: (page: number) => Promise<boolean>,
) {
  const page = await pdf.getPage(number)
  try {
    const { items } = await page.getTextContent()
    let text = renderPageItems(items)
    const annotations = await page.getAnnotations()
    if (annotations.some((a) => ANNOTATION_SUBTYPE_RE.test(a.subtype))) {
      return pageEntry(number, 'Page', text, 'blocked', 'annotation_review')
    }
    if (
      source === 'lafayette-parish' &&
      LAFAYETTE_AMENDMENTS_RE.test(text)
    ) {
      const rows = renderAmendments(
        items.filter((i) => 'str' in i),
        page.view[2] - page.view[0],
      )
      if (!rows)
        return pageEntry(number, 'Page', text, 'blocked', 'ambiguous_table')
      text = rows
    }
    if (!fitsPage(text))
      return pageEntry(number, 'Page', '', 'blocked', 'page_size_limit')
    if (garbled(text))
      return pageEntry(number, 'Page', text, 'blocked', 'garbled_text')
    // A single scanned attachment matters even when every other page was
    // born digital. A typed page number or letterhead is not the scan.
    const {
      pages: [metrics],
    } = await inspectPages(pdf, { pages: [number] })
    const sparse = text.replace(NON_ALNUM_RE, '').length < 60
    if (
      metrics.imageCoverage >= 0.25 ||
      (sparse && metrics.imageCount > 0) ||
      metrics.invisibleTextLength > 0
    ) {
      return pageEntry(number, 'Page', text, 'blocked', 'ocr_required')
    }
    const operators = await page.getOperatorList()
    if (
      !operators.fnArray.length &&
      (text.trim() || (await hasOmittedPaint(number)))
    )
      return pageEntry(number, 'Page', text, 'blocked', 'ocr_required')
    if (!text.trim()) {
      // A blank interleaf can contain a single space in an artifact tag.
      // Unrecognized paint operations (including outlined text) need OCR.
      const { layout, showText } = await getLayoutOps()
      const blank = operators.fnArray.every((op, i) => {
        if (layout.has(op)) return true
        if (op !== showText) return false
        const glyphs = operators.argsArray[i]?.[0]
        return (
          Array.isArray(glyphs) &&
          glyphs.every(
            (g) =>
              typeof g === 'number' ||
              (typeof g?.unicode === 'string' && !g.unicode.trim()),
          )
        )
      })
      if (!blank)
        return pageEntry(number, 'Page', text, 'blocked', 'ocr_required')
    }
    return pageEntry(number, 'Page', text, 'native')
  } finally {
    page.cleanup()
  }
}

// A scanned state supplement can have a separate, legible number over
// the image. Preserve a missed native stamp on its own line. A different
// OCR number stays in the evidence and the outline holds a double match.
async function preserveBondStamp(pdf: PDF, page: PacketPage, native: string) {
  if (page.method !== 'ocr' || !BOND_STAMP_RE.test(native)) return page
  const sheet = await pdf.getPage(page.number)
  try {
    const viewport = sheet.getViewport({ scale: 1 })
    const { items } = await sheet.getTextContent()
    const stamps = items.flatMap((item) => {
      if (!('str' in item) || !BOND_STAMP_EXACT_RE.test(item.str)) return []
      const [x, y] = viewport.convertToViewportPoint(
        item.transform[4],
        item.transform[5],
      )
      return x >= viewport.width * 0.68 &&
        x < viewport.width &&
        y > 0 &&
        y <= viewport.height * 0.14
        ? [item.str]
        : []
    })
    if (stamps.length !== 1) return page
    const number = stamps[0].split('#')[1].trim()
    const printed = [...native.matchAll(BOND_STAMP_NUM_RE)]
    if (
      printed.length !== 1 ||
      printed[0][1] !== number ||
      [...page.text.matchAll(BOND_STAMP_ALT_RE)].some((m) => m[1] === number)
    )
      return page
    const {
      pages: [metrics],
    } = await inspectPages(pdf, { pages: [page.number] })
    if (metrics.invisibleTextLength) return page
    return pageEntry(page.number, 'Page', page.text + '\n' + stamps[0], 'ocr')
  } finally {
    sheet.cleanup()
  }
}

async function pdfInventory(
  bytes: Uint8Array,
  options: ReadOptions,
): Promise<Inventory> {
  const result: Inventory = { totalPages: 0, pages: [], issues: [] }
  let pdf: PDF | undefined
  let paintProbe: PDF | undefined
  // On exceeding its image limit pdf.js can discard the whole operator
  // list, including the positioning transform of a full-page scan. Check
  // apparently empty streams in a second pass that skips image decoding.
  // Use that pass only to require OCR. It never supplies evidence.
  async function hasOmittedPaint(page: number) {
    paintProbe ??= await getDocumentProxy(Uint8Array.from(bytes), {
      verbosity: 0,
      stopAtErrors: false,
      maxImageSize: 0,
    })
    const sheet = await paintProbe.getPage(page)
    try {
      return (await sheet.getOperatorList()).fnArray.length > 0
    } finally {
      sheet.cleanup()
    }
  }
  const duplexBacks = new Set<number>()
  try {
    // A Buffer.slice() can alias caller-owned bytes. Give pdf.js a real
    // copy so a detached backing buffer can't break archival or hashing.
    pdf = await getDocumentProxy(Uint8Array.from(bytes), {
      verbosity: 0,
      stopAtErrors: true,
      maxImageSize: 16_000_000,
    })
    result.totalPages = pdf.numPages
    if (pdf.numPages > MAX_PACKET_PAGES) {
      result.issues.push('page_limit')
      return result
    }
    const attachments = await pdf.getAttachments()
    if (attachments?.size) result.issues.push('embedded_attachment')
    let remaining = options.maxOcrPages ?? 8
    if (!Number.isSafeInteger(remaining) || remaining < 0) remaining = 0
    let textBytes = 0
    for (let number = 1; number <= pdf.numPages; number++) {
      let page: PacketPage
      try {
        page = await nativePage(
          pdf,
          number,
          options.sourceSlug,
          hasOmittedPaint,
        )
      } catch {
        page = pageEntry(number, 'Page', '', 'blocked', 'page_read_failed')
      }
      if (
        page.method === 'blocked' &&
        options.ocr &&
        !page.issues.some(
          (s) =>
            s === 'page_size_limit' ||
            s === 'ambiguous_table' ||
            s === 'annotation_review',
        )
      ) {
        if (remaining > 0) {
          remaining--
          const native = page.text
          page = await ocrPage(pdf, number, native, options.ocr, duplexBacks)
          if (options.sourceSlug === 'state-bond-commission') {
            try {
              page = await preserveBondStamp(pdf, page, native)
            } catch {
              page = pageEntry(
                number,
                'Page',
                page.text,
                'blocked',
                'attachment_stamp_unreadable',
              )
            }
          }
        } else page.issues.push('ocr_budget')
      }
      textBytes += Buffer.byteLength(page.text)
      if (textBytes > MAX_PACKET_TEXT_BYTES) {
        result.issues.push('packet_text_limit')
        break
      }
      result.pages.push(page)
    }
  } catch {
    result.issues.push('pdf_unreadable')
  } finally {
    if (paintProbe) await paintProbe.loadingTask.destroy()
    if (pdf) await pdf.loadingTask.destroy()
  }
  // Wait for the next page. A blank proof alone cannot establish a run of
  // readable fronts, especially if reading stopped at a budget or size cap.
  for (const number of duplexBacks) {
    const legible = [
      result.pages.at(number - 2),
      result.pages.at(number),
    ].every(
      (p) =>
        p?.method === 'ocr' && p.text.replace(/[^a-z0-9]/gi, '').length >= 60,
    )
    if (!legible && number <= result.pages.length)
      result.pages[number - 1] = pageEntry(
        number,
        'Page',
        '',
        'blocked',
        'ocr_unreadable',
      )
  }
  return result
}

function textInventory(bytes: Uint8Array, options: ReadOptions): Inventory {
  const reject = (issue: string): Inventory => ({
    pages: [],
    totalPages: 0,
    issues: [issue],
  })
  const type = options.contentType.split(';')[0].trim().toLowerCase()
  if (type === DOCX) {
    const { sections, issues } = wordSections(bytes)
    const pages = sections.map((text, i) =>
      pageEntry(
        i + 1,
        'Section',
        text,
        'text',
        garbled(text) ? 'garbled_text' : undefined,
      ),
    )
    return { pages, totalPages: sections.length, issues }
  }
  const isHtml = type === 'text/html' || type === 'application/xhtml+xml'
  if (!isHtml && !['text/plain', 'text/markdown'].includes(type))
    return reject('unsupported_type')
  if (bytes.byteLength > (isHtml ? MAX_HTML_BYTES : MAX_PACKET_TEXT_BYTES))
    return reject('packet_text_limit')
  const charset = CHARSET_RE.exec(options.contentType)?.[1] ?? 'utf-8'
  let decoded: string
  try {
    decoded = new TextDecoder(charset, { fatal: true }).decode(bytes)
  } catch {
    return reject('invalid_encoding')
  }
  if (decoded.includes('\u0000')) return reject('unsupported_type')
  if (!isHtml && (BLOCKED_PAGE.test(decoded) || HTML_START_RE.test(decoded))) {
    return reject('blocked_response')
  }
  const { sections, issues } = isHtml
    ? htmlSections(decoded)
    : { sections: decoded.split('\f'), issues: [] }
  if (sections.length > MAX_PACKET_PAGES) return reject('page_limit')
  const pages = sections.map((text, index) =>
    pageEntry(
      index + 1,
      'Section',
      text,
      isHtml ? 'html' : 'text',
      !text.trim()
        ? 'empty_section'
        : garbled(text)
          ? 'garbled_text'
          : undefined,
    ),
  )
  return { pages, totalPages: sections.length, issues }
}

export async function readPacket(
  bytes: Uint8Array,
  options: ReadOptions,
): Promise<PacketReading> {
  const digest = sha256(bytes)
  const inventory =
    bytes.length > MAX_PDF_BYTES
      ? { pages: [], totalPages: 0, issues: ['file_size_limit'] }
      : isPdfBytes(bytes)
        ? await pdfInventory(bytes, options)
        : textInventory(bytes, options)
  const { pages, totalPages } = inventory
  const { items, issues } = inventoryItems(pages, options.sourceSlug, sha256)
  const problems = new Set([...inventory.issues, ...issues])
  if (!totalPages) problems.add('unknown_page_count')
  if (pages.length !== totalPages) problems.add('partial_read')
  if (pages.some((p) => p.method === 'blocked')) problems.add('blocked_pages')
  return {
    readerVersion: READER_VERSION,
    digest,
    complete: problems.size === 0,
    totalPages,
    pages,
    items,
    issues: [...problems],
  }
}
