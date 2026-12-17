// Owner-operated, offline replay. Keep the private OCR and its parent
// together. Never merge a changed base transcript or a different PDF.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  createOcrArchive,
  fitsPage,
  MAX_OCR_ARCHIVE_BYTES,
  noisyScan,
  ocrFromArchive,
  sha256,
} from '../convex/pipeline/readingOcr'
import type { OcrArchive, OcrResult } from '../convex/pipeline/readingOcr'
import { validBlankScan } from '../convex/pipeline/readingScan'
import { MAX_PACKET_PAGES, READER_VERSION } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import type { Capture } from './v2-ocr-repair-scan'

export type OcrRepair = {
  format: 'public-parish-ocr-repair/1'
  readerVersion: string
  digest: string
  parentDigest: string | null
  pages: Array<{ capture: Capture; prior: string | null; pin: string }>
}

// Bossier labels the rotated narrative sheets with one of two headings.
// A neighboring chart can have the same report title. No chart, amount,
// year, numbered row, or layout disagreement can use this prose rule.
export function isBudgetNarrative(row: Pick<Capture, 'text' | 'confidence'>) {
  const t = row.text,
    scores = row.confidence
  return (
    fitsPage(t) &&
    t.length >= 180 &&
    /^(?:GOALS|Administrative Activities)[.:]?[ \t]*\n/i.test(t) &&
    /^To [a-z]/im.test(t) &&
    !/\d|[$%|]|\b(?:balance|chart|schedule of|total|budgeted amount)\b/i.test(
      t,
    ) &&
    scores.length >= 30 &&
    scores.length === t.split(/\s+/).length &&
    scores.every((x) => Number.isFinite(x) && x >= 0 && x <= 100) &&
    scores.reduce((a, b) => a + b, 0) >= 88 * scores.length &&
    scores.filter((x) => x < 45).length <= scores.length * 0.06
  )
}

export function repairCandidate(row: Capture): OcrResult | null {
  if (
    !Number.isSafeInteger(row.number) ||
    row.number < 1 ||
    row.number > MAX_PACKET_PAGES ||
    !/^[a-f0-9]{64}$/.test(row.rasterDigest) ||
    !row.engine ||
    row.engine.length > 96
  )
    return null
  const t = row.text,
    scores = row.confidence
  if (row.confirm) {
    if (
      row.mode !== 'orientation' ||
      String(row.confirm.mode) !== 'clockwise-psm3' ||
      row.rasterDigest !== row.confirm.rasterDigest ||
      !isBudgetNarrative(row) ||
      !isBudgetNarrative(row.confirm) ||
      t.replace(/\s+/g, ' ') !== row.confirm.text.replace(/\s+/g, ' ')
    )
      return null
    return t
  }
  if (
    row.mode === 'blank' &&
    !t &&
    !scores.length &&
    validBlankScan(row.blank, row.number) &&
    row.blank.rasterDigest === row.rasterDigest
  )
    return row.blank
  if (
    row.mode !== 'orientation' ||
    !fitsPage(t) ||
    noisyScan(t) ||
    t.length < 350 ||
    scores.length !== t.split(/\s+/).length ||
    scores.some((x) => !Number.isFinite(x) || x < 0 || x > 100) ||
    scores.reduce((a, b) => a + b, 0) < 78 * scores.length ||
    scores.filter((s) => s < 45).length > scores.length * 0.18
  )
    return null
  // The title, adjustment codes and total identify the printed form. These
  // tests cannot verify a line amount or a signature. Every linked item must
  // still carry an explicit signature hold after the packet is read.
  if (
    !/AUTHORIZATION FOR BUDGETARY REVISIONS/i.test(t.slice(0, 250)) ||
    !/Budget Adjustment Codes/i.test(t) ||
    !/Total Adjustments/i.test(t) ||
    !/\bACCOUNT\b/i.test(t) ||
    !/\bMAYOR\b/i.test(t) ||
    !/\bDATE\b/i.test(t)
  )
    return null
  const words = t
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[.:]$/, ''))
  for (const phrase of [
    'authorization for budgetary revisions',
    'budget adjustment codes',
    'total adjustments',
  ]) {
    const tokens = phrase.split(' ')
    if (
      !words.some(
        (w, i) =>
          w === tokens[0] &&
          tokens.every(
            (part, j) => words[i + j] === part && scores[i + j] >= 70,
          ),
      )
    )
      return null
  }
  return t
}

function hash(value: unknown) {
  return sha256(JSON.stringify(value))
}

export function createRepair(
  bytes: Uint8Array,
  original: OcrArchive | null,
  captures: Capture[],
): OcrRepair {
  const prior = new Map(original?.pages.map((p) => [p.number, p.digest]))
  return {
    format: 'public-parish-ocr-repair/1',
    readerVersion: READER_VERSION,
    digest: sha256(bytes),
    parentDigest: original ? hash(original) : null,
    pages: [...captures]
      .sort((a, b) => a.number - b.number)
      .map((capture) => ({
        capture,
        prior: prior.get(capture.number) ?? null,
        pin: hash(capture),
      })),
  }
}

export function applyRepair(
  bytes: Uint8Array,
  original: OcrArchive | null,
  delta: OcrRepair,
) {
  if (original) ocrFromArchive(bytes, original)
  if (
    String(delta.format) !== 'public-parish-ocr-repair/1' ||
    delta.readerVersion !== READER_VERSION ||
    delta.digest !== sha256(bytes) ||
    delta.parentDigest !== (original ? hash(original) : null) ||
    !Array.isArray(delta.pages) ||
    !delta.pages.length ||
    delta.pages.length > MAX_PACKET_PAGES ||
    Buffer.byteLength(JSON.stringify(delta)) > MAX_OCR_ARCHIVE_BYTES
  )
    throw new Error('Mismatched OCR repair lineage.')
  const pages = new Map(original?.pages.map((p) => [p.number, p]))
  let last = 0
  for (const { capture, prior, pin } of delta.pages) {
    const number = capture.number,
      source = pages.get(number)
    const text = repairCandidate(capture)
    if (
      capture.digest !== delta.digest ||
      hash(capture) !== pin ||
      text === null ||
      number <= last ||
      prior !== (source?.digest ?? null) ||
      (source && (typeof source.text !== 'string' || !noisyScan(source.text)))
    )
      throw new Error(
        'Invalid repair page or attempted replacement of an accepted transcript.',
      )
    last = number
    pages.set(number, {
      number,
      text,
      digest: typeof text === 'string' ? sha256(text) : hash(text),
    })
  }
  const engine = 'local repair/1 ' + hash(delta)
  return createOcrArchive(
    bytes,
    engine,
    [...pages.values()].sort((a, b) => a.number - b.number),
  )
}

// Call only with the original archive from the manifest, not a temporary
// checkpoint. Absence of a repair file leaves a previously read PDF alone.
export async function loadOcrRepair(
  dir: string,
  bytes: Uint8Array,
  original: OcrArchive | null,
): Promise<OcrArchive | null> {
  const path = join(dir, sha256(bytes) + '-ocr.json')
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return original
  if (!stat.isFile() || stat.size > MAX_OCR_ARCHIVE_BYTES)
    throw new Error('Invalid local OCR repair file.')
  return applyRepair(bytes, original, JSON.parse(await readFile(path, 'utf8')))
}

// Before saving a delta, confirm each page's status with the real reader.
// A usable image of a financial table is still evidence for human review.
export function checkRepairedPages(
  before: PacketReading,
  after: PacketReading,
  captures: Capture[],
) {
  const changed = new Set(captures.map((c) => c.number))
  if (
    before.digest !== after.digest ||
    before.readerVersion !== after.readerVersion ||
    before.totalPages !== after.totalPages ||
    before.pages.length !== after.pages.length ||
    before.pages.some(
      (p, i) =>
        p.number !== i + 1 ||
        after.pages[i].number !== p.number ||
        (p.method !== 'blocked' &&
          (changed.has(p.number) ||
            after.pages[i].method !== p.method ||
            after.pages[i].digest !== p.digest)),
    )
  )
    throw new Error('Repair changed a previously readable page.')
  return captures.filter((c) => {
    const p = after.pages.at(c.number - 1)
    if (!p || p.method !== 'ocr') return false
    if (c.mode === 'blank')
      return (
        p.text === '' &&
        (c.number === after.totalPages || c.blank?.duplexBack === true)
      )
    if (c.confirm) return p.text === c.text && repairCandidate(c) === p.text
    const items = after.items.filter((i) =>
      i.spans.some((s) => s.page === c.number),
    )
    return (
      items.length > 0 &&
      items.every(
        (i) =>
          i.status === 'held' && i.issues.includes('signature_requires_review'),
      )
    )
  })
}
