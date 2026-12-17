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
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  readPacket,
  ocrFromArchive,
  MAX_OCR_ARCHIVE_BYTES,
  READER_VERSION,
} from '../convex/pipeline/reading'
import type { OcrArchive, PacketReading } from '../convex/pipeline/reading'
import { sha256, noisyScan } from '../convex/pipeline/readingOcr'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import { isPdfBytes, MAX_PDF_BYTES } from '../convex/sources/http'
import { localOcrEngine, renderGray } from './v2-read-ocr'
import { capturePage, checkClockwise } from './v2-ocr-repair-scan'
import type { Capture } from './v2-ocr-repair-scan'
import {
  repairCandidate,
  isBudgetNarrative,
  applyRepair,
  createRepair,
  checkRepairedPages,
} from './v2-ocr-repair-lib'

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
const limit = Number(values.limit ?? 100),
  seconds = Number(values.seconds ?? 900)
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
const root = await realpath(values.manifest),
  out = resolve(values.dir)
const checkout = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const candidates = join(out, 'candidates'),
  objects = join(root, 'objects')
function privatePath(path: string) {
  if ([root, checkout].some((d) => d === path || path.startsWith(d + sep)))
    throw new Error('Keep repairs separate from the manifest and checkout.')
}
privatePath(out)
await mkdir(out, { mode: 0o700, recursive: true })
if ((await realpath(out)) !== out || (await lstat(out)).mode & 0o077)
  throw new Error('Expected a private local directory.')
await mkdir(candidates, { mode: 0o700, recursive: true })
if ((await realpath(candidates)) !== candidates)
  throw new Error('Unexpected candidate directory.')
const clockwise = join(out, 'clockwise')
await mkdir(clockwise, { mode: 0o700, recursive: true })
if ((await realpath(clockwise)) !== clockwise)
  throw new Error('Unexpected verification directory.')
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
  } else await writeFile(path, data, { mode: 0o600, flag: 'wx' })
  return sha256(data)
}
async function inspect(entry: Entry, slug: string) {
  if (!entry.file || !entry.reading || !entry.blockedPages) return
  const { digest, contentType } = entry.file
  if (visited.has(digest)) return
  if (
    !/^[a-f0-9]{64}$/.test(digest) ||
    !entry.reading.startsWith(digest + '-') ||
    !/^[a-z0-9.-]+\.json$/i.test(entry.reading)
  )
    throw new Error('Invalid manifest reference.')
  const bytes = await bounded(join(objects, digest), MAX_PDF_BYTES)
  if (sha256(bytes) !== digest) throw new Error('Original digest mismatch.')
  if (!isPdfBytes(bytes)) return
  const snapshot = await bounded(join(objects, entry.reading), 96 * 1024 * 1024)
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
    const file = join(candidates, digest + '-' + number + '.json')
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
    if (result.mode === 'blank' && result.blank && number < before.totalPages) {
      result = { ...result, blank: { ...result.blank, duplexBack: true } }
    }
    if (slug === 'bossier-city-finance' && isBudgetNarrative(result)) {
      const proof = join(clockwise, digest + '-' + number + '.json')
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
  // A partial set of cached candidates can resume. Never seal an immutable
  // document delta midway through its scan because the run hit its limit.
  if (deferred) {
    counts.deferred++
    trace.push(summary)
    return
  }
  // If an independent page failed, replay only the remaining proposals.
  // A changing document never leaves a partially validated override.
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
            JSON.parse((await bounded(base, MAX_OCR_ARCHIVE_BYTES)).toString()),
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
await save(join(out, 'report-' + pin + '.json'), report)
console.log(JSON.stringify({ ...counts, expired: report.expired, pin }))
