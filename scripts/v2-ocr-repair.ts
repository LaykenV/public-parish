// Private immutable deltas only. Run serially against completed listings.
import { existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  readPacket,
  ocrFromArchive,
  MAX_OCR_ARCHIVE_BYTES,
  READER_VERSION,
} from '../convex/pipeline/reading'
import type { OcrArchive, PacketReading } from '../convex/pipeline/reading'
import {
  createOcrArchive,
  fitsPage,
  noisyScan,
  sha256,
} from '../convex/pipeline/readingOcr'
import type { OcrResult } from '../convex/pipeline/readingOcr'
import { measureBlankScan, validBlankScan } from '../convex/pipeline/readingScan'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import { isPdfBytes, MAX_PDF_BYTES } from '../convex/sources/http'
import {
  isHexSha256,
  isInsideDir,
  PRIVATE_DIR,
  PRIVATE_FILE,
} from './v2-evidence'
import { localOcrEngine, renderGray, runOcrCommand } from './v2-read-ocr'

export type Capture = {
  number: number
  digest: string
  rasterDigest: string
  engine: string
  mode: 'orientation' | 'blank' | 'no_text'
  text: string
  confidence: number[]
  confirm?: ReturnType<typeof checkClockwise>
  blank?: NonNullable<ReturnType<typeof measureBlankScan>>
}

export type OcrRepair = {
  format: 'public-parish-ocr-repair/1'
  readerVersion: string
  digest: string
  parentDigest: string | null
  pages: Array<{ capture: Capture; prior: string | null; pin: string }>
}

export function wordsFromTsv(tsv: string) {
  const lines: string[] = []
  const confidence: number[] = []
  let previous = ''
  for (const line of tsv.split('\n')) {
    if (!line.startsWith('5\t')) continue
    const columns = line.split('\t')
    if (columns.length !== 12 || columns[1] !== '1')
      throw new Error('Unexpected OCR columns.')
    const score = Number(columns[10])
    const word = columns[11].trim()
    if (!word) continue
    if (!Number.isFinite(score) || score < 0 || score > 100)
      throw new Error('Missing OCR confidence.')
    const key = columns.slice(2, 5).join('.')
    if (key !== previous) lines.push(word)
    else lines[lines.length - 1] += ' ' + word
    previous = key
    confidence.push(Math.round(score * 100) / 100)
  }
  return { text: lines.join('\n'), confidence }
}

export function capturePage(
  bytes: Uint8Array,
  number: number,
  engine: string,
): Capture {
  const gray = renderGray(bytes, number)
  const header = {
    number,
    digest: sha256(bytes),
    rasterDigest: sha256(gray),
    engine,
  }
  const run = (mode: string, opts: string[] = []) =>
    runOcrCommand(
      'tesseract',
      ['stdin', 'stdout', '-l', 'eng', '--psm', mode, ...opts],
      gray,
      1024 * 1024,
      15_000,
    ).toString('utf8')
  const transcript = wordsFromTsv(run('1', ['-c', 'tessedit_create_tsv=1']))
  if (/[a-z0-9]/i.test(transcript.text))
    return { ...header, mode: 'orientation', ...transcript }
  const blank = measureBlankScan(gray, number, sha256)
  if (blank && !/[a-z0-9]/i.test(run('6') + run('3')))
    return { ...header, mode: 'blank', text: '', confidence: [], blank }
  return { ...header, mode: 'no_text', ...transcript }
}

// Rotate the original grayscale raster clockwise without cropping.
export function rotateGrayClockwise(input: Uint8Array) {
  const header = /^P5\n(\d{1,4}) (\d{1,4})\n255\n/.exec(
    new TextDecoder().decode(input.subarray(0, 32)),
  )
  if (!header) throw new Error('Missing grayscale header.')
  const w = Number(header[1])
  const h = Number(header[2])
  const data = input.subarray(header[0].length)
  if (!w || !h || w > 2800 || h > 2800 || data.length !== w * h)
    throw new Error('Invalid grayscale dimensions.')
  const out = Buffer.allocUnsafe(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[x * h + h - 1 - y] = data[y * w + x]
  return Buffer.concat([Buffer.from(`P5\n${h} ${w}\n255\n`), out])
}

export function checkClockwise(bytes: Uint8Array, number: number) {
  const raster = renderGray(bytes, number)
  const words = wordsFromTsv(
    runOcrCommand(
      'tesseract',
      [
        'stdin',
        'stdout',
        '-l',
        'eng',
        '--psm',
        '3',
        '-c',
        'tessedit_create_tsv=1',
      ],
      rotateGrayClockwise(raster),
      1024 * 1024,
      15_000,
    ).toString('utf8'),
  )
  return { mode: 'clockwise-psm3' as const, rasterDigest: sha256(raster), ...words }
}

// Bossier labels the rotated narrative sheets with one of two headings.
// No chart, amount, year, numbered row, or layout disagreement can use this rule.
export function isBudgetNarrative(row: Pick<Capture, 'text' | 'confidence'>) {
  const t = row.text
  const scores = row.confidence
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
    !isHexSha256(row.rasterDigest) ||
    !row.engine ||
    row.engine.length > 96
  )
    return null
  const t = row.text
  const scores = row.confidence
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
    scores.filter((s) => s < 45).length > scores.length * 0.18 ||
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

const jsonHash = (value: unknown) => sha256(JSON.stringify(value))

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
    parentDigest: original ? jsonHash(original) : null,
    pages: [...captures]
      .sort((a, b) => a.number - b.number)
      .map((capture) => ({
        capture,
        prior: prior.get(capture.number) ?? null,
        pin: jsonHash(capture),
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
    delta.parentDigest !== (original ? jsonHash(original) : null) ||
    !Array.isArray(delta.pages) ||
    !delta.pages.length ||
    delta.pages.length > MAX_PACKET_PAGES ||
    Buffer.byteLength(JSON.stringify(delta)) > MAX_OCR_ARCHIVE_BYTES
  )
    throw new Error('Mismatched OCR repair lineage.')
  const pages = new Map(original?.pages.map((p) => [p.number, p]))
  let last = 0
  for (const { capture, prior, pin } of delta.pages) {
    const number = capture.number
    const source = pages.get(number)
    const text = repairCandidate(capture)
    if (
      capture.digest !== delta.digest ||
      jsonHash(capture) !== pin ||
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
      digest: typeof text === 'string' ? sha256(text) : jsonHash(text),
    })
  }
  return createOcrArchive(
    bytes,
    'local repair/1 ' + jsonHash(delta),
    [...pages.values()].sort((a, b) => a.number - b.number),
  )
}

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

async function runCli() {
  const { values } = parseArgs({
    options: {
      manifest: { type: 'string' },
      source: { type: 'string', multiple: true },
      dir: { type: 'string' },
      limit: { type: 'string' },
      seconds: { type: 'string' },
      'replay-only': { type: 'boolean' },
    },
  })
  const limit = Number(values.limit ?? 100)
  const seconds = Number(values.seconds ?? 900)
  if (
    !values.manifest ||
    !values.dir ||
    !values.source?.length ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000 ||
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 7200 ||
    values.source.some((s) => !/^[a-z0-9-]+$/.test(s))
  )
    throw new Error(
      'Usage: --manifest ROOT --dir PRIVATE --source SLUG [--source SLUG] [--limit 100] [--seconds 900] [--replay-only]',
    )
  const root = await realpath(values.manifest)
  const out = resolve(values.dir)
  const checkout = await realpath(fileURLToPath(new URL('..', import.meta.url)))
  const candidates = join(out, 'candidates')
  const clockwise = join(out, 'clockwise')
  const objects = join(root, 'objects')
  if (isInsideDir(out, root) || isInsideDir(out, checkout))
    throw new Error('Keep repairs separate from the manifest and checkout.')
  await mkdir(out, { recursive: true, ...PRIVATE_DIR })
  if ((await realpath(out)) !== out || (await lstat(out)).mode & 0o077)
    throw new Error('Expected a private local directory.')
  for (const sub of [candidates, clockwise]) {
    await mkdir(sub, { recursive: true, ...PRIVATE_DIR })
    if ((await realpath(sub)) !== sub)
      throw new Error('Unexpected repair scratch directory.')
  }
  const free = await statfs(out)
  if (free.bavail * free.bsize < 128 * 1024 * 1024)
    throw new Error('Insufficient scratch space.')
  const deadline = Date.now() + seconds * 1000
  const engine = values['replay-only'] ? '' : localOcrEngine(true) + ' TSV'
  const counts = {
    documents: 0,
    attempted: 0,
    reused: 0,
    errors: 0,
    saved: 0,
    held: 0,
    recovered: 0,
    blank: 0,
    deferred: 0,
  }
  const visited = new Set<string>()
  const trace: Array<{
    digest: string
    read: string
    held: number[]
    recovered: number[]
    pin?: string
  }> = []
  type Entry = {
    file?: { digest: string; contentType: string }
    reading?: string
    title: string
    blockedPages?: number
  }
  async function bounded(path: string, max: number) {
    const s = await lstat(path)
    if (!s.isFile() || s.size > max)
      throw new Error('Expected a bounded regular file.')
    const data = await readFile(path)
    if (data.length !== s.size) throw new Error('Local file changed.')
    return data
  }
  async function save(path: string, obj: unknown) {
    const data = JSON.stringify(obj)
    if (existsSync(path)) {
      if ((await readFile(path, 'utf8')) !== data)
        throw new Error(
          'Existing private evidence has a different digest. Use a fresh directory.',
        )
    } else await writeFile(path, data, PRIVATE_FILE)
    return sha256(data)
  }
  async function inspect(entry: Entry, slug: string) {
    if (!entry.file || !entry.reading || !entry.blockedPages) return
    const { digest, contentType } = entry.file
    if (visited.has(digest)) return
    if (
      !isHexSha256(digest) ||
      !entry.reading.startsWith(digest + '-') ||
      !/^[a-z0-9.-]+\.json$/i.test(entry.reading)
    )
      throw new Error('Invalid manifest reference.')
    const bytes = await bounded(join(objects, digest), MAX_PDF_BYTES)
    if (sha256(bytes) !== digest) throw new Error('Original digest mismatch.')
    if (!isPdfBytes(bytes)) return
    const snapshot = await bounded(
      join(objects, entry.reading),
      96 * 1024 * 1024,
    )
    const before = JSON.parse(snapshot.toString()) as PacketReading
    if (
      before.digest !== digest ||
      before.readerVersion !== READER_VERSION ||
      before.pages.length !== before.totalPages ||
      before.pages.some(
        (p, i) => p.number !== i + 1 || sha256(p.text) !== p.digest,
      )
    )
      throw new Error('Invalid saved reading.')
    const held = before.pages.filter(
      (p) =>
        p.method === 'blocked' &&
        p.issues.some((issue) =>
          ['ocr_unreadable', 'ocr_failed'].includes(issue),
        ),
    )
    if (!held.length) return
    visited.add(digest)
    const base = join(objects, digest + '-ocr.json')
    const original = existsSync(base)
      ? (JSON.parse(
          (await bounded(base, MAX_OCR_ARCHIVE_BYTES)).toString(),
        ) as OcrArchive)
      : null
    const old = original ? ocrFromArchive(bytes, original) : null
    counts.documents++
    counts.held += held.length
    let proposed: Capture[] = []
    let deferred = false
    for (const p of held) {
      if (Date.now() > deadline) {
        deferred = true
        break
      }
      const number = p.number
      const archived = await old?.(number).catch(() => undefined)
      if (
        archived !== undefined &&
        (typeof archived !== 'string' || !noisyScan(archived))
      )
        continue
      const file = join(candidates, `${digest}-${number}.json`)
      let result: Capture
      if (existsSync(file)) {
        result = JSON.parse((await bounded(file, 2 * 1024 * 1024)).toString())
        counts.reused++
      } else {
        if (!engine) continue
        if (counts.attempted >= limit) {
          deferred = true
          break
        }
        counts.attempted++
        try {
          result = capturePage(bytes, number, engine)
        } catch {
          counts.errors++
          continue
        }
        await save(file, result)
      }
      if (result.number !== number || result.digest !== digest)
        throw new Error('Candidate and PDF disagree.')
      if (
        result.mode === 'blank' &&
        result.blank &&
        number < before.totalPages
      ) {
        result = { ...result, blank: { ...result.blank, duplexBack: true } }
      }
      if (slug === 'bossier-city-finance' && isBudgetNarrative(result)) {
        const proof = join(clockwise, `${digest}-${number}.json`)
        if (existsSync(proof)) {
          result.confirm = JSON.parse(
            (await bounded(proof, 2 * 1024 * 1024)).toString(),
          )
        } else if (engine && counts.attempted < limit && Date.now() < deadline) {
          counts.attempted++
          try {
            result.confirm = checkClockwise(bytes, number)
          } catch {
            counts.errors++
            continue
          }
          await save(proof, result.confirm)
        } else if (engine) {
          deferred = true
          break
        }
      }
      if (!repairCandidate(result)) continue
      if (sha256(renderGray(bytes, number)) !== result.rasterDigest)
        throw new Error('Candidate raster changed.')
      proposed.push(result)
    }
    const summary = {
      digest,
      read: sha256(snapshot),
      held: held.map((p) => p.number),
      recovered: [] as number[],
      pin: undefined as string | undefined,
    }
    if (deferred) {
      counts.deferred++
      trace.push(summary)
      return
    }
    for (let pass = 0; proposed.length && pass < 4; pass++) {
      const delta = createRepair(bytes, original, proposed)
      const merged = applyRepair(bytes, original, delta)
      const after = await readPacket(bytes, {
        sourceSlug: slug,
        title: entry.title,
        contentType,
        ocr: ocrFromArchive(bytes, merged),
        maxOcrPages: MAX_PACKET_PAGES,
      })
      const retained = checkRepairedPages(before, after, proposed)
      if (retained.length !== proposed.length) {
        proposed = retained
        continue
      }
      if (
        (original &&
          JSON.stringify(original) !==
            JSON.stringify(
              JSON.parse(
                (await bounded(base, MAX_OCR_ARCHIVE_BYTES)).toString(),
              ),
            )) ||
        (!original && existsSync(base))
      )
        throw new Error('Base transcript changed during repair.')
      summary.pin = await save(join(out, digest + '-ocr.json'), delta)
      summary.recovered = proposed.map((c) => c.number)
      counts.saved++
      counts.recovered += retained.length
      counts.blank += retained.filter((c) => c.mode === 'blank').length
      break
    }
    trace.push(summary)
    if (counts.documents % 10 === 0) console.log(JSON.stringify(counts))
  }
  const listingDir = join(root, 'listings')
  for (const slug of values.source) {
    const names = (await readdir(listingDir))
      .filter((name) => name.startsWith(slug + ':') && name.endsWith('.json'))
      .sort()
    if (!names.length) throw new Error('Unknown listing source.')
    for (const name of names) {
      const listing = JSON.parse(
        (await bounded(join(listingDir, name), 24 * 1024 * 1024)).toString(),
      ) as { sourceSlug: string; entries: Entry[] }
      if (listing.sourceSlug !== slug) throw new Error('Wrong source listing.')
      for (const e of listing.entries) {
        if (Date.now() > deadline) break
        await inspect(e, slug)
      }
    }
  }
  const report = {
    readerVersion: READER_VERSION,
    sources: values.source,
    counts,
    trace,
    expired: Date.now() > deadline,
  }
  const pin = sha256(JSON.stringify(report))
  await save(join(out, `report-${pin}.json`), report)
  console.log(JSON.stringify({ ...counts, expired: report.expired, pin }))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runCli()
}
