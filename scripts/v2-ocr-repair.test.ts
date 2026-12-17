// @vitest-environment node
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
  createOcrArchive,
  noisyScan,
  sha256,
} from '../convex/pipeline/readingOcr'
import {
  applyRepair,
  createRepair,
  loadOcrRepair,
  repairCandidate,
} from './v2-ocr-repair-lib'
import { rotateGrayClockwise, wordsFromTsv } from './v2-ocr-repair-scan'
import type { Capture } from './v2-ocr-repair-scan'

const bytes = Buffer.from('%PDF immutable copy')
const corrupt = 'v ? # w ; \\ '.repeat(100)
const archive = createOcrArchive(bytes, 'first engine', [
  { number: 1, text: 'Prior page, originally legible.' },
  { number: 2, text: corrupt },
])
const form =
  'AUTHORIZATION FOR BUDGETARY REVISIONS\nBudget Adjustment Codes:\nACCOUNT AMOUNT\n' +
  'The committee proposed a change in funding for a road drainage project at a public hearing. '.repeat(
    4,
  ) +
  '\nTotal Adjustments\nMAYOR DATE'
const candidate = (text = form): Capture => ({
  number: 2,
  digest: sha256(bytes),
  rasterDigest: sha256('raster'),
  engine: 'local test',
  mode: 'orientation',
  text,
  confidence: text.split(/\s+/).map(() => 94),
})

test('rejects ambiguous rotations and low-confidence table anchors', () => {
  expect(noisyScan(corrupt)).toBe(true)
  expect(repairCandidate(candidate())).toBe(form)
  for (const part of [
    'Budget Adjustment Codes:',
    'Total Adjustments',
    'MAYOR DATE',
    'ACCOUNT',
  ]) {
    expect(repairCandidate(candidate(form.replace(part, '')))).toBeNull()
  }
  const confused = candidate()
  confused.confidence[0] = 25
  expect(repairCandidate(confused)).toBeNull()
  expect(repairCandidate({ ...candidate(), confidence: [99] })).toBeNull()
  expect(repairCandidate(candidate(corrupt))).toBeNull()
})

test('preserves prior readable entries and rejects wrong parents, page numbers and stale hashes', () => {
  const delta = createRepair(bytes, archive, [candidate()])
  const result = applyRepair(bytes, archive, delta)
  expect(result.pages[0]).toEqual(archive.pages[0])
  expect(result.pages[1].text).toBe(form)
  expect(archive.pages[1].text).toBe(corrupt)
  expect(() => applyRepair(Buffer.from('other'), archive, delta)).toThrow()
  expect(() =>
    applyRepair(bytes, { ...archive, engine: 'changed' }, delta),
  ).toThrow('lineage')
  expect(() => applyRepair(bytes, null, delta)).toThrow('lineage')
  expect(() =>
    applyRepair(
      bytes,
      archive,
      createRepair(bytes, archive, [{ ...candidate(), number: 1 }]),
    ),
  ).toThrow('replacement')
  expect(() =>
    applyRepair(bytes, archive, {
      ...delta,
      pages: [...delta.pages, ...delta.pages],
    }),
  ).toThrow('page')
  delta.pages[0].capture.text += ' '
  expect(() => applyRepair(bytes, archive, delta)).toThrow('page')
})

test('no override is a no-op and local replay adds only explicitly pinned pages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-pin-'))
  try {
    expect(await loadOcrRepair(dir, bytes, archive)).toBe(archive)
    const replacement = createRepair(bytes, null, [candidate()])
    await writeFile(
      join(dir, sha256(bytes) + '-ocr.json'),
      JSON.stringify(replacement),
    )
    expect(
      (await loadOcrRepair(dir, bytes, null))?.pages.map((p) => p.number),
    ).toEqual([2])
    await expect(loadOcrRepair(dir, bytes, archive)).rejects.toThrow('lineage')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('keeps printed line boundaries and exact TSV words in source order', () => {
  const line = (n: number, text: string) =>
    [5, 1, 1, 1, n, 1, 10, 20, 18, 21, 91.125, text].join('\t')
  const tsv = [line(1, 'First'), line(1, 'sentence.'), line(2, 'ACTION')].join(
    '\n',
  )
  expect(wordsFromTsv(tsv)).toEqual({
    text: 'First sentence.\nACTION',
    confidence: [91.13, 91.13, 91.13],
  })
  expect(() => wordsFromTsv(tsv.replace('91.125', '-1'))).toThrow('confidence')
  expect(() => wordsFromTsv('5\t1')).toThrow('columns')
})

test('rotates the full grayscale page, preserving every pixel and exact input', () => {
  const src = Buffer.from('P5\n3 2\n255\nabcdef')
  expect(rotateGrayClockwise(src).toString()).toBe('P5\n2 3\n255\ndaebfc')
  expect(src.toString()).toBe('P5\n3 2\n255\nabcdef')
  expect(() => rotateGrayClockwise(src.subarray(0, -1))).toThrow('dimensions')
})

test('two layouts must agree on every word and punctuation mark of a budget narrative', () => {
  const text =
    'GOALS\nTo publish regular updates about plans for accessible transportation across the city.\nTo improve service to residents by shortening road closures and providing advance notice to each affected neighborhood.\nTo review the work.'
  function proof(body: string) {
    const row = candidate(body)
    row.confirm = {
      mode: 'clockwise-psm3',
      text: row.text.replace('\nTo improve', ' To improve'),
      confidence: [...row.confidence],
      rasterDigest: row.rasterDigest,
    }
    return row
  }
  expect(repairCandidate(proof(text))).toBe(text)
  expect(repairCandidate(candidate(text))).toBeNull()
  for (const suffix of ['\n$2,000', '\nTotal', '\n2027', '\nTABLE | PLAN']) {
    expect(repairCandidate(proof(text + suffix))).toBeNull()
  }
  const mismatch = proof(text)
  mismatch.confirm!.text = mismatch.confirm!.text.replace('work.', 'work')
  expect(repairCandidate(mismatch)).toBeNull()
  const crossed = proof(text)
  crossed.confirm!.rasterDigest = sha256('different')
  expect(repairCandidate(crossed)).toBeNull()
  const low = proof(text)
  low.confirm!.confidence.fill(50)
  expect(repairCandidate(low)).toBeNull()
})
