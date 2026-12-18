/// <reference types="node" />
'use node'

import { createHash } from 'node:crypto'

import type { BlankScan } from './readingScan'
import { validBlankScan } from './readingScan'
import { MAX_PACKET_PAGES, READER_VERSION } from './segments'

export const MAX_PAGE_BYTES = 128 * 1024
export const MAX_OCR_ARCHIVE_BYTES = 12 * 1024 * 1024

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

// Maps and rotated ledgers can yield hundreds of one-letter “words”.
// Do not count ordinary accounting symbols or grouped digits as noise.
export function noisyScan(text: string) {
  if (text.length < 240) return false
  const marks = text.replace(/[\p{L}\d\s,.$(%):-]/gu, '').length
  if (marks <= text.replace(/\s/g, '').length * 0.1) return false
  const tokens = text.trim().split(/\s+/)
  const fragments = tokens.filter((t) => !/[\p{L}\d]{3}/u.test(t)).length
  return fragments > tokens.length * 0.58
}

// Bound serialized size too. A control character can take six JSON bytes.
export function fitsPage(text: string): boolean {
  return (
    text.length <= MAX_PAGE_BYTES &&
    Buffer.byteLength(JSON.stringify(text)) <= MAX_PAGE_BYTES
  )
}

export type OcrResult = string | BlankScan

function pageDigest(value: OcrResult) {
  return sha256(typeof value === 'string' ? value : JSON.stringify(value))
}

export type OcrArchive = {
  format: 'public-parish-ocr/1'
  readerVersion: string
  digest: string
  engine: string
  pages: Array<{ number: number; text: OcrResult; digest: string }>
}

export function createOcrArchive(
  bytes: Uint8Array,
  engine: string,
  entries: Array<{ number: number; text: OcrResult }>,
): OcrArchive {
  const archive: OcrArchive = {
    format: 'public-parish-ocr/1',
    readerVersion: READER_VERSION,
    digest: sha256(bytes),
    engine,
    pages: entries.map((page) => ({ ...page, digest: pageDigest(page.text) })),
  }
  ocrFromArchive(bytes, archive)
  if (Buffer.byteLength(JSON.stringify(archive)) > MAX_OCR_ARCHIVE_BYTES) {
    throw new Error('OCR archive too large')
  }
  return archive
}

// The digest pins this transcript to one revision. It does not authenticate
// the operator or prove a transcription. Only accept owner-supplied archives
// from private storage and run the normal item and citation checks.
export function ocrFromArchive(
  bytes: Uint8Array,
  archive: unknown,
): (page: number) => Promise<OcrResult> {
  if (
    !archive ||
    typeof archive !== 'object' ||
    !('format' in archive) ||
    archive.format !== 'public-parish-ocr/1' ||
    !('readerVersion' in archive) ||
    archive.readerVersion !== READER_VERSION ||
    !('digest' in archive) ||
    archive.digest !== sha256(bytes) ||
    !('engine' in archive) ||
    typeof archive.engine !== 'string' ||
    !archive.engine.trim() ||
    archive.engine.length > 128 ||
    !('pages' in archive) ||
    !Array.isArray(archive.pages) ||
    archive.pages.length > MAX_PACKET_PAGES
  )
    throw new Error('Invalid OCR archive or mismatched packet version')
  const pages = new Map<number, OcrResult>()
  let size = 0
  for (const entry of archive.pages) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !Number.isSafeInteger(entry.number) ||
      entry.number < 1 ||
      entry.number > MAX_PACKET_PAGES ||
      pages.has(entry.number) ||
      (typeof entry.text === 'string'
        ? !fitsPage(entry.text)
        : !validBlankScan(entry.text, entry.number)) ||
      pageDigest(entry.text) !== entry.digest
    )
      throw new Error('Invalid or duplicate OCR page')
    size += Buffer.byteLength(JSON.stringify(entry.text))
    if (size > MAX_OCR_ARCHIVE_BYTES) throw new Error('OCR archive too large')
    pages.set(entry.number, entry.text)
  }
  return async (page: number) => {
    const text = pages.get(page)
    if (text === undefined) throw new Error('Missing OCR page')
    return text
  }
}
