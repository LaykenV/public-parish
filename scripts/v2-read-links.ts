// Usage and exact review semantics in docs/v2-reader.md.
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { configuration } from '../convex/pipeline/catalog'
import { sha256 } from '../convex/pipeline/readingOcr'
import { MAX_PDF_BYTES } from '../convex/sources/http'
import {
  downloadLinks,
  verifyLinks,
  inspectLinks,
  MAX_HTML,
  MAX_LINK_BYTES,
  MAX_LINKS,
} from './v2-read-links-lib'
import type { LinkRef, Original, Observation } from './v2-read-links-lib'

const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    dir: { type: 'string' },
    download: { type: 'boolean' },
    verify: { type: 'string' },
  },
})
if (
  !values.input ||
  (values.download && values.verify !== undefined) ||
  (values.verify !== undefined && !/^[a-f0-9]{64}$/.test(values.verify)) ||
  ((values.download || values.verify) && !values.dir)
)
  throw new Error(
    'Use --input JSON [--dir CACHE (--download | --verify REPORT_SHA256)].',
  )

async function local(path: string, limit: number) {
  const meta = await lstat(path)
  if (!meta.isFile() || meta.size > limit)
    throw new Error('Expected a bounded regular file.')
  return readFile(path)
}
const input = JSON.parse(
  (await local(values.input, 256 * 1024)).toString(),
) as Array<Original & { file: string }>
if (!Array.isArray(input) || !input.length || input.length > MAX_LINKS)
  throw new Error('Expected an array of source pins.')
const refs: LinkRef[] = []
const sources: Original[] = []
for (const { sourceSlug, url, digest, file } of input) {
  const source = { sourceSlug, url, digest }
  const links = inspectLinks(
    source,
    await local(file, MAX_HTML),
    configuration(sourceSlug).allowedHosts,
  )
  if (!links.length || refs.length + links.length > MAX_LINKS)
    throw new Error('No link candidates or too many references.')
  refs.push(...links)
  sources.push(source)
}
const listing = { sources, refs, reviewRequired: true as const }
console.log(
  JSON.stringify({
    sources: sources.length,
    links: refs.length,
    pdfs: refs.filter((r) => r.kind === 'pdf').length,
    unsupported: refs.filter((r) => r.issue).length,
    listing: sha256(JSON.stringify(listing)),
  }),
)
if (values.dir && (values.download || values.verify)) {
  const root = resolve(values.dir)
  const checkout = await realpath(fileURLToPath(new URL('..', import.meta.url)))
  const parent = await realpath(dirname(root))
  if (
    parent !== dirname(root) ||
    root === checkout ||
    root.startsWith(checkout + sep)
  )
    throw new Error('Use a new, private directory outside the checkout.')
  const path = join(root, 'audit.json')
  let digest: string, results: Observation[]
  if (values.download) {
    const free = await statfs(parent)
    if (free.bavail * free.bsize < MAX_LINK_BYTES + MAX_HTML)
      throw new Error('Insufficient free space.')
    await mkdir(root, { mode: 0o700 })
    const seen = new Set<string>()
    const capture = await downloadLinks(refs, async (facts, kind, data) => {
      if (seen.has(facts.digest)) return
      await writeFile(join(root, facts.digest + '.' + kind), data, {
        mode: 0o600,
        flag: 'wx',
      })
      seen.add(facts.digest)
    })
    results = capture.results
    const body =
      JSON.stringify(
        { listing, capturedAt: new Date().toISOString(), ...capture },
        null,
        2,
      ) + '\n'
    await writeFile(path, body, { mode: 0o600, flag: 'wx' })
    digest = sha256(body)
  } else {
    if ((await realpath(root)) !== root)
      throw new Error('Expected a private directory.')
    const bytes = await local(path, MAX_HTML)
    digest = values.verify!
    results = await verifyLinks(bytes, digest, listing, (pin, kind) =>
      local(join(root, pin + '.' + kind), MAX_PDF_BYTES),
    )
  }
  const captured = results.filter((r) => r.state === 'captured').length
  console.log(
    JSON.stringify({
      digest,
      captured,
      held: results.length - captured,
      reviewRequired: true,
    }),
  )
}
