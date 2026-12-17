// Offline, owner-operated OCR and packet replay. No network and no Convex.
// See docs/v2-reader.md for archive provenance and recovery steps.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { parseArgs } from 'node:util'

import {
  createOcrArchive,
  MAX_OCR_ARCHIVE_BYTES,
  ocrFromArchive,
  readPacket,
} from '../convex/pipeline/reading'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import { noisyScan, sha256 } from '../convex/pipeline/readingOcr'
import { MAX_PDF_BYTES } from '../convex/sources/http'
import type { OcrResult } from '../convex/pipeline/readingOcr'
import { localOcr, localOcrEngine } from './v2-read-ocr'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    type: { type: 'string' },
    sha256: { type: 'string' },
    out: { type: 'string' },
    'ocr-pages': { type: 'string' },
    'save-ocr': { type: 'string' },
    'from-ocr': { type: 'string' },
    'recover-rotation': { type: 'boolean' },
    'recover-slides': { type: 'boolean' },
  },
})

const budget = Number(values['ocr-pages'] ?? '0')
if (
  positionals.length !== 1 ||
  !values.source ||
  !Number.isSafeInteger(budget) ||
  budget < 0 ||
  budget > MAX_PACKET_PAGES ||
  ((values['save-ocr'] ||
    values['recover-rotation'] ||
    values['recover-slides']) &&
    !budget)
) {
  throw new Error(
    'Usage: npx jiti scripts/v2-read.ts <file> --source <slug> [--type <mime>] [--sha256 <hex>] [--out <reading.json>] [--ocr-pages <count> --save-ocr <archive.json> [--recover-rotation] [--recover-slides]] [--from-ocr <archive.json>]',
  )
}

async function readBounded(path: string, limit: number) {
  const file = await stat(path)
  if (!file.isFile() || file.size > limit)
    throw new Error('Input is not a file within the size limit.')
  const data = await readFile(path)
  if (data.length > limit) throw new Error('Input changed during read.')
  return data
}

const path = positionals[0]
const bytes = await readBounded(path, MAX_PDF_BYTES)
if (values.sha256 && values.sha256 !== sha256(bytes))
  throw new Error('File digest changed.')
const archive = values['from-ocr']
  ? ocrFromArchive(
      bytes,
      JSON.parse(
        (await readBounded(values['from-ocr'], MAX_OCR_ARCHIVE_BYTES)).toString(
          'utf8',
        ),
      ),
    )
  : undefined
const entries: Array<{ number: number; text: OcrResult }> = []
let attempts = 0
let cached = 0
const recoverRotation = values['recover-rotation'] ?? false
const recoverSlides = values['recover-slides'] ?? false
const engine = budget ? localOcrEngine(recoverRotation, recoverSlides) : ''

async function transcribe(number: number) {
  if (archive) {
    const prior = await archive(number).catch(() => undefined)
    if (
      prior !== undefined &&
      !(recoverRotation && typeof prior === 'string' && noisyScan(prior))
    ) {
      cached++
      entries.push({ number, text: prior })
      return prior
    }
  }
  if (attempts >= budget) throw new Error('No OCR capacity remaining.')
  attempts++
  const text = await localOcr(bytes, number, recoverRotation, recoverSlides)
  entries.push({ number, text })
  return text
}

const extension = extname(path).toLowerCase()
const contentType =
  values.type ??
  (extension === '.html' || extension === '.htm'
    ? 'text/html'
    : extension === '.txt'
      ? 'text/plain'
      : 'application/pdf')
const reading = await readPacket(bytes, {
  sourceSlug: values.source,
  title: basename(path),
  contentType,
  ...(budget || archive
    ? { ocr: transcribe, maxOcrPages: archive ? MAX_PACKET_PAGES : budget }
    : {}),
})
const privateFile = { flag: 'wx', mode: 0o600 }
if (values['save-ocr']) {
  const accepted = entries.filter(
    ({ number }) => reading.pages[number - 1]?.method === 'ocr',
  )
  const out = createOcrArchive(
    bytes,
    (cached ? 'resumed + ' : '') + engine,
    accepted,
  )
  await writeFile(values['save-ocr'], JSON.stringify(out), privateFile)
}
if (values.out)
  await writeFile(values.out, JSON.stringify(reading), privateFile)
console.log(
  JSON.stringify({
    readerVersion: reading.readerVersion,
    digest: reading.digest,
    complete: reading.complete,
    totalPages: reading.totalPages,
    inventoried: reading.pages.length,
    blocked: reading.pages
      .filter((p) => p.method === 'blocked')
      .map(({ number, issues }) => ({ number, issues })),
    items: reading.items.length,
    held: reading.items
      .filter((i) => i.status === 'held')
      .map(({ ordinal, issues }) => ({ ordinal, issues })),
    ocr: {
      attempts,
      cached,
      recovered: reading.pages.filter((p) => p.method === 'ocr').length,
    },
    issues: reading.issues,
  }),
)
if (!reading.complete) process.exitCode = 2
