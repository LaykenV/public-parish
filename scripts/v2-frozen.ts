// Replay the first independent capture of each file. This deliberately
// cannot supply a URL, body, receipt or publication to a live generation.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import targets from '../evals/parish-sample.json'
import { readPacket, ocrFromArchive } from '../convex/pipeline/reading'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import { isPdfBytes, MAX_PDF_BYTES } from '../convex/sources/http'
import {
  hash,
  sampleDigest,
  primaryMatch,
  validatePacket,
  readListings,
  relation,
} from './v2-evidence'

const { values: args } = parseArgs({
  options: {
    originals: { type: 'string' },
    dir: { type: 'string' },
    ocr: { type: 'string', multiple: true },
    out: { type: 'string' },
  },
})
if (!args.originals || !args.dir || !args.out)
  throw new Error(
    'Pass --originals <frozen directory> --dir <current manifest> --ocr <object directory> --out <file>.',
  )
if (hash(await readFile('evals/parish-sample.json')) !== sampleDigest)
  throw new Error('Sample changed.')
const out = resolve(args.out)
if (out.startsWith(process.cwd() + '/'))
  throw new Error('Use a private report outside this checkout.')
const sources = readListings(args.dir)
const files = new Map<string, string>()
const needs = new Set(targets.map((t) => t.sha256))
for (const entry of await readdir(args.originals, { withFileTypes: true })) {
  if (
    !entry.isFile() ||
    !/\.(html?|bin|orig|pdf|docx|txt|md)$/i.test(entry.name)
  )
    continue
  const path = join(args.originals, entry.name)
  const data = await readFile(path)
  const digest = hash(data)
  if (data.byteLength <= MAX_PDF_BYTES && needs.has(digest))
    files.set(digest, path)
  if (files.size === needs.size) break
}
if (files.size !== needs.size)
  throw new Error(
    'Missing ' + (needs.size - files.size) + ' independent captures.',
  )
const observations = []
for (const [digest, file] of files) {
  const sample = targets.filter((t) => t.sha256 === digest)
  const one = sample[0]
  const data = await readFile(file)
  if (hash(data) !== digest) throw new Error('Original changed during replay.')
  // Use a real listing title and reader settings where possible. A missing
  // channel gets a generic reader and still receives no discovery credit.
  const matches = sources
    .flatMap((s) =>
      s.entries.flatMap((e) => {
        const kind = relation(one, s, e)
        return kind
          ? [
              {
                slug: s.sourceSlug,
                title: e.title,
                priority: { exact: 1, same_bytes: 2, possible_alias: 3 }[kind],
              },
            ]
          : []
      }),
    )
    .sort((a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug))
  const source = matches.at(0)
  const path = args.ocr
    ?.map((dir) => join(dir, digest + '-ocr.json'))
    .find((p) => existsSync(p))
  const ocr = path
    ? ocrFromArchive(data, JSON.parse(await readFile(path, 'utf8')))
    : undefined
  const packet = await readPacket(data, {
    sourceSlug: source?.slug ?? 'unknown',
    title: source?.title ?? 'Official record',
    contentType: isPdfBytes(data) ? 'application/pdf' : 'text/html',
    ...(ocr ? { ocr, maxOcrPages: MAX_PACKET_PAGES } : {}),
  })
  validatePacket(packet, digest, source?.slug ?? 'unknown')
  const issues = [
    ...new Set([
      ...packet.issues,
      ...packet.pages.flatMap((p) => p.issues),
      ...packet.items.flatMap((i) => i.issues),
    ]),
  ]
  observations.push({
    digest,
    sourceSlug: source?.slug,
    pages: packet.totalPages,
    ocr: packet.pages.filter((p) => p.method === 'ocr').length,
    unreadable: packet.pages.filter((p) => p.method === 'blocked').length,
    complete: packet.complete,
    issues,
    claims: sample.map((t) => ({
      id: t.id,
      parish: t.parish,
      ...primaryMatch(t, packet),
    })),
  })
}
observations.sort((a, b) => a.digest.localeCompare(b.digest))
const claims = observations.flatMap((d) => d.claims)
const summary = {
  documents: observations.length,
  completeDocuments: observations.filter((o) => o.complete).length,
  pages: observations.reduce((n, o) => n + o.pages, 0),
  ocr: observations.reduce((n, o) => n + o.ocr, 0),
  unreadable: observations.reduce((n, o) => n + o.unreadable, 0),
  targets: claims.length,
  quote: claims.filter((c) => c.page).length,
  primary: claims.filter((c) => c.primary).length,
  ready: claims.filter((c) => c.ready).length,
  full: claims.filter((c) => c.full).length,
}
await writeFile(
  out,
  JSON.stringify({ sampleDigest, summary, observations }, null, 2) + '\n',
  { mode: 0o600, flag: 'wx' },
)
console.log(JSON.stringify(summary))
if (summary.full !== targets.length) process.exitCode = 2
