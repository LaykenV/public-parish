// @vitest-environment node
import {
  chmod,
  link,
  mkdir,
  open,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import type * as fileSystem from 'node:fs/promises'
import type * as operatingSystem from 'node:os'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { authority, officialKey } from '../convex/pipeline/policy'
import { MAX_PDF_BYTES } from '../convex/sources/http'
import { inspectLinks } from './v2-read-links-lib'
import * as poppler from './v2-oversize-pdf'
import {
  BATCH,
  PAGE_LIMIT,
  parseCount,
  readPages,
  splitPages,
} from './v2-oversize-pdf'
import {
  chooseRecord,
  download,
  hash,
  MAX_DOWNLOAD,
} from './v2-oversize-source'
import {
  capture,
  identifyPdf,
  loadSource,
  openRegular,
  requireSpace,
  verify,
} from './v2-oversize-store'

const sandbox = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const os = await vi.importActual<typeof operatingSystem>('node:os')
  return mkdtemp(os.tmpdir() + '/v2-oversize-fixture-')
})
vi.mock('node:os', async (original) => ({
  ...(await original<typeof operatingSystem>()),
  homedir: () => sandbox,
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof fileSystem>()),
  statfs: async () => ({ bsize: 4096, bavail: 2 ** 22 }),
}))
const base = join(sandbox, '.cache', 'public-parish-v2')
beforeAll(async () => {
  await mkdir(base, { recursive: true, mode: 0o700 })
})
afterAll(async () => {
  if (!sandbox.includes('/v2-oversize-fixture-'))
    throw new Error('Invalid fixture directory')
  await rm(sandbox, { recursive: true })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const sourceSlug = 'hammond-council'
const url = 'https://hammond.org/wp-content/uploads/2026/12/test.pdf'
const asOfDay = '2026-12-17'
const declared = MAX_PDF_BYTES + 6
const encoded = (data: unknown) => Buffer.from(JSON.stringify(data))
function manifest() {
  const listingKey = sourceSlug + ':0'
  const doc = { url, title: 'Council agenda', recordKind: 'agenda' as const }
  const key = hash(officialKey(doc, authority(sourceSlug, listingKey, doc)))
  return {
    summary: { asOfDay },
    results: [
      {
        asOfDay,
        sourceSlug,
        listingKey,
        parish: 'tangipahoa-parish',
        entries: [{ ...doc, key, status: 'blocked', issue: 'size_limit' }],
      },
    ],
  }
}
function select(record = manifest()) {
  const bytes = encoded(record)
  return chooseRecord(bytes, hash(bytes), {
    entry: record.results[0].entries[0].key,
  })
}
function fixture() {
  const html = Buffer.from(
    '<p>Agenda</p><p>Attachments <a href="' + url + '">Resolutions</a></p>',
  )
  const original = {
    sourceSlug,
    url: 'https://hammond.org/council/',
    digest: hash(html),
  }
  const refs = inspectLinks(original, html, ['hammond.org'])
  const audit = {
    listing: { sources: [original], refs, reviewRequired: true },
    results: [{ state: 'held', issue: 'attachment_limit', declared }],
  }
  return { html, audit }
}
function linked({ html, audit } = fixture()) {
  const data = encoded(audit)
  return chooseRecord(data, hash(data), { html, ref: 0 })
}

test('only a pinned manifest, one exact registered listing and an actual size hold can select the URL', () => {
  expect(select()).toMatchObject({
    sourceSlug,
    url,
    proof: { kind: 'manifest', day: asOfDay },
  })
  const x = manifest()
  const listing = x.results[0]
  const entry = listing.entries[0]
  const bytes = encoded(x)
  expect(() =>
    chooseRecord(bytes, hash('another edition'), { entry: entry.key }),
  ).toThrow('digest_mismatch')
  expect(() =>
    chooseRecord(bytes, hash(bytes), { entry: hash('another entry') }),
  ).toThrow('absent_entry')
  listing.entries.push(entry)
  expect(() => select(x)).toThrow('ambiguous')
  listing.entries.pop()
  entry.issue = 'download_budget'
  expect(() => select(x)).toThrow('not_oversize_hold')
  entry.issue = 'size_limit'
  entry.url = 'https://hammond.org/other.pdf'
  expect(() => select(x)).toThrow('wrong_listing')
  entry.url = url
  listing.listingKey = 'hammond-council:71'
  expect(() => select(x)).toThrow('wrong_listing')
  listing.sourceSlug = 'unknown-source'
  expect(() => select(x)).toThrow('unknown_source')
})

test.each([
  'http://hammond.org/agenda.pdf',
  'https://hammond.org.bad/agenda.pdf',
  'https://hammond.org:9000/a.pdf',
  'https://reader@hammond.org/agenda.pdf',
  'https://hammond.org/a.pdf?token=abc',
  'https://hammond.org/%2Fagenda.pdf',
  'https://127.0.0.1/a.pdf',
  'https://hammond.org/a.pdf#other',
])('rejects unsafe target %s', (target) => {
  const x = manifest()
  x.results[0].entries[0].url = target
  expect(() => select(x)).toThrow('untrusted_url')
})

test('a linked PDF must replay its actual origin, paragraph, held index and exact href', () => {
  expect(linked()).toMatchObject({
    url,
    declared,
    proof: { kind: 'linked', paragraph: 2 },
  })
  const first = fixture()
  first.html = Buffer.from('<p>New page.</p>')
  expect(() => linked(first)).toThrow('digest_mismatch')
  const second = fixture()
  second.audit.listing.refs[0].paragraph++
  expect(() => linked(second)).toThrow('link_changed')
  const sibling = fixture()
  sibling.audit.listing.refs[0].url =
    'https://hammond.org/wp-content/uploads/2026/12/other.pdf'
  expect(() => linked(sibling)).toThrow('link_changed')
  const covered = fixture()
  covered.audit.results[0].state = 'captured'
  expect(() => linked(covered)).toThrow('not_oversize_hold')
  const excess = fixture()
  excess.audit.results[0].declared = MAX_DOWNLOAD + 1
  expect(() => linked(excess)).toThrow('download_limit')
})

function response(
  options: {
    status?: number
    url?: string
    headers?: Record<string, string>
    body?: BodyInit
  } = {},
) {
  const r = new Response(options.body ?? null, {
    status: options.status ?? 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(declared),
      ...options.headers,
    },
  })
  Object.defineProperty(r, 'url', { value: options.url ?? url })
  return r
}
const discard = async () => {}
test('a held URL cannot be swapped after resolution, and space is checked before both requests', async () => {
  const request = vi.fn<typeof fetch>(async () => response())
  const checked = select()
  await expect(
    download(
      { ...checked, url: 'https://hammond.org/other.pdf' },
      discard,
      discard,
      request,
    ),
  ).rejects.toThrow('unverified_source')
  await expect(
    download(
      checked,
      discard,
      async () => requireSpace(3 * 1024 ** 3),
      request,
    ),
  ).rejects.toThrow('insufficient_space')
  expect(request).not.toHaveBeenCalled()
  const guard = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('insufficient_space'))
  await expect(download(checked, discard, guard, request)).rejects.toThrow(
    'insufficient_space',
  )
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]).toMatchObject([
    url,
    { method: 'HEAD', redirect: 'manual', credentials: 'omit' },
  ])
})

test.each<[Parameters<typeof response>[0], string]>([
  [
    { status: 302, headers: { location: 'https://hammond.org/different.pdf' } },
    'unexpected_response',
  ],
  [{ status: 206 }, 'unexpected_response'],
  [{ url: 'https://hammond.org/different.pdf' }, 'unexpected_response'],
  [{ headers: { 'Content-Type': 'text/html' } }, 'unsafe_headers'],
  [{ headers: { 'Content-Encoding': 'gzip' } }, 'unsafe_headers'],
  [{ headers: { 'Content-Range': 'bytes 0-19/99' } }, 'unsafe_headers'],
  [{ headers: { 'Transfer-Encoding': 'chunked' } }, 'unsafe_headers'],
  [{ headers: { 'Content-Length': '1e8' } }, 'unknown_size'],
  [
    { headers: { 'Content-Length': String(MAX_PDF_BYTES) } },
    'below_oversize_limit',
  ],
  [
    { headers: { 'Content-Length': String(MAX_DOWNLOAD + 1) } },
    'download_limit',
  ],
  [{ headers: { 'Content-Length': String(declared + 1) } }, 'size_changed'],
])('HEAD rejection %# never issues a GET', async (opts, reason) => {
  const request = vi.fn<typeof fetch>(async () => response(opts))
  await expect(download(linked(), discard, discard, request)).rejects.toThrow(
    reason,
  )
  expect(request).toHaveBeenCalledOnce()
})

function streamed(extra = 0) {
  const block = new Uint8Array(1024 * 1024)
  block.set(Buffer.from('%PDF-1.7\n'))
  return new ReadableStream<Uint8Array>({
    start(stream) {
      for (let i = 0; i < 25; i++) stream.enqueue(block)
      stream.enqueue(Buffer.from('%%EOF\n' + ' '.repeat(extra)))
      stream.close()
    },
  })
}
test('the GET rechecks the edition, length, type and streamed byte count without retrying', async () => {
  for (const [body, reason] of [
    [response({ status: 307 }), 'unexpected_response'],
    [response({ headers: { 'Content-Type': 'text/plain' } }), 'unsafe_headers'],
    [
      response({ headers: { 'Content-Length': String(declared + 1) } }),
      'size_changed',
    ],
    [response({ headers: { etag: 'changed' } }), 'edition_changed'],
    [response({ headers: { etag: 'pinned' }, body: 'short' }), 'size_changed'],
    [
      response({ headers: { etag: 'pinned' }, body: streamed(1) }),
      'size_changed',
    ],
  ] as const) {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ headers: { etag: 'pinned' } }))
      .mockResolvedValueOnce(body)
    await expect(download(linked(), discard, discard, request)).rejects.toThrow(
      reason,
    )
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1]).toMatchObject([
      url,
      { method: 'GET', redirect: 'manual', credentials: 'omit' },
    ])
  }
})

const line =
  'One agenda page has enough readable words to inspect the source separately.\n'
function reader(
  total: number,
  disrupt?: 'boundary' | 'warning' | 'timeout' | 'large',
) {
  const ranges: string[] = []
  const run: NonNullable<Parameters<typeof readPages>[1]> = (tool, args) => {
    const out = (s: string, warned = false) => ({
      output: Buffer.from(s),
      warned,
    })
    if (tool === 'pdfinfo')
      return out(
        args[0] === '-v'
          ? 'pdfinfo version 26.01.0\n'
          : 'Encrypted: no\nPages: ' + total + '\n',
      )
    const start = Number(args[1]),
      end = Number(args[3])
    if (tool === 'pdfimages')
      return out(
        'page num type width height\n---------------------\n' +
          (start === 1 ? '   3    0 image 400 500 rgb\n' : ''),
      )
    ranges.push([start, end].join('-'))
    if (start === 1 && disrupt === 'timeout') throw new Error('time_limit')
    const pages = []
    for (let i = start; i <= end; i++) {
      pages.push(
        i === 2 || i === 3
          ? ''
          : i === 4
            ? 'Header'
            : i === 5
              ? 'bad\ufffd'
              : i + ' ' + line,
      )
    }
    if (start === 1 && disrupt === 'boundary') pages.shift()
    if (start === 1 && disrupt === 'large')
      pages[0] = 'a'.repeat(256 * 1024 + 1)
    return out(pages.join('\f') + '\f', disrupt === 'warning')
  }
  return { reading: readPages(-1, run), ranges }
}
test('Poppler requires one clear unencrypted page count and one form feed per page', () => {
  expect(parseCount('Encrypted: no\nPages: 13\n')).toBe(13)
  for (const s of [
    'Pages: 1\n',
    'Pages: 2\nEncrypted: yes\n',
    'Encrypted: no\nPages: 0\n',
    'Pages: 1\nPages: 2\nEncrypted: no\n',
  ])
    expect(() => parseCount(s)).toThrow()
  expect(splitPages(Buffer.from('a\f\fb\f'), 3)).toEqual(['a', '', 'b'])
  expect(() => splitPages(Buffer.from('a\fb'), 2)).toThrow(
    'page_boundary_mismatch',
  )
  expect(() => splitPages(Buffer.from('a\f\fb\f'), 2)).toThrow(
    'page_boundary_mismatch',
  )
  expect(() => splitPages(Buffer.from([0xff, 0x0c]), 1)).toThrow()
})
test('every page keeps its absolute locator, original text digest and scan or thin-text hold', () => {
  const { ranges, reading } = reader(2 * BATCH + 1)
  expect(ranges).toEqual(['1-10', '11-20', '21-21'])
  expect(reading.measuredPages).toBe(21)
  expect(reading.heldPages).toBe(4)
  expect(reading.pages.slice(1, 5).map((p) => p.hold)).toEqual([
    'blank_or_scanned',
    'image_without_text',
    'thin_text',
    'damaged_text',
  ])
  for (const [i, page] of reading.pages.entries()) {
    expect(page.page).toBe(i + 1)
    expect(page.locator).toBe('Page ' + (i + 1))
    expect(page.textSha256).toBe(hash(page.text))
  }
  expect(reading.pages.at(-1)?.text).toBe('21 ' + line)
})
test('a missing boundary holds that batch, keeps later page numbers, and never substitutes the next page', () => {
  const { reading } = reader(13, 'boundary')
  expect(
    reading.pages
      .slice(0, BATCH)
      .every((p) => p.hold === 'batch_failed' && p.text === ''),
  ).toBe(true)
  expect(reading.pages[10].text).toBe('11 ' + line)
  expect(reader(13, 'warning').reading.heldPages).toBe(13)
  const timeout = reader(13, 'timeout')
  expect(timeout.ranges).toEqual(['1-10'])
  expect(timeout.reading.pages.every((p) => p.hold === 'time_limit')).toBe(true)
  expect(reader(13, 'large').reading.pages[0]).toMatchObject({
    hold: 'output_limit',
    text: '',
  })
  const huge = reader(PAGE_LIMIT + 1)
  expect(huge.reading).toMatchObject({
    packetHold: 'page_limit',
    heldPages: PAGE_LIMIT + 1,
    measuredPages: 0,
  })
  expect(huge.ranges).toEqual([])
})

test('unknown files, oversized inputs, group-readable files, symlinks and duplicate hard links all fail closed', async () => {
  const location = join(base, 'sample')
  await writeFile(location, 'fixture', { mode: 0o600 })
  await expect(openRegular(location, 2)).rejects.toThrow('invalid_file')
  await expect(openRegular(base, 100)).rejects.toThrow('invalid_file')
  await chmod(location, 0o640)
  await expect(openRegular(location, 10)).rejects.toThrow('insecure_file')
  await chmod(location, 0o600)
  await symlink(location, location + '.link')
  await expect(openRegular(location + '.link', 10)).rejects.toThrow('symlink')
  await link(location, location + '.hard')
  await expect(openRegular(location, 10)).rejects.toThrow('insecure_file')
  await expect(
    loadSource({
      record: location + '.link',
      sha256: hash('fixture'),
      entry: hash('entry'),
    }),
  ).rejects.toThrow('symlink')
  await expect(
    loadSource({ record: join(sandbox, 'outside'), sha256: hash('outside') }),
  ).rejects.toThrow('outside_cache')
  await expect(capture(select(), '../../outside')).rejects.toThrow(
    'unsafe_destination',
  )
})

test('a spoofed content type and length cannot substitute an HTML response or a truncated PDF', async () => {
  const file = await open(join(base, 'spoof'), 'wx+', 0o600)
  try {
    await file.write('<!doctype html>')
    await file.truncate(declared)
    await expect(identifyPdf(file)).rejects.toThrow('invalid_pdf_header')
    await file.write('%PDF-1.7\n', 0)
    await expect(identifyPdf(file)).rejects.toThrow('invalid_pdf_end')
  } finally {
    await file.close()
  }
})

test('private capture, pinned replay, refusal to overwrite, changed source and changed report all work without network', async () => {
  const { html, audit } = fixture()
  const record = join(base, 'links.json')
  const original = join(base, 'origin.html')
  await writeFile(record, encoded(audit), { mode: 0o600 })
  await writeFile(original, html, { mode: 0o600 })
  const ref = { record, original, ref: '0', sha256: hash(encoded(audit)) }
  const target = await loadSource(ref)
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response({ body: streamed() }))
  vi.stubGlobal('fetch', request)
  const { reading } = reader(13)
  vi.spyOn(poppler, 'readPages').mockReturnValue(reading)
  const saved = await capture(target, 'sample-01')
  const dir = join(base, 'oversize', 'sample-01')
  const report = join(dir, 'audit.json')
  const pdf = join(dir, 'original.pdf')
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  expect((await stat(report)).mode & 0o777).toBe(0o600)
  expect((await stat(pdf)).mode & 0o777).toBe(0o600)
  expect((await stat(pdf)).size).toBe(declared)
  const bytes = await readFile(report)
  expect(hash(bytes)).toBe(saved.reportSha256)
  const facts = JSON.parse(bytes.toString()) as {
    modelEligible: boolean
    reading: typeof reading
  }
  expect(facts).toMatchObject({
    status: 'held',
    publishable: false,
    modelEligible: false,
    reviewRequired: true,
  })
  expect(await verify(target, 'sample-01', saved.reportSha256)).toEqual(saved)
  await expect(capture(target, 'sample-01')).rejects.toThrow(
    'destination_exists',
  )
  await expect(verify(target, 'sample-01', hash('wrong'))).rejects.toThrow(
    'digest_mismatch',
  )
  facts.reading.pages[0].text = 'A substituted vote.'
  facts.modelEligible = true
  const replacement = encoded(facts)
  await writeFile(report, replacement)
  await expect(verify(target, 'sample-01', hash(replacement))).rejects.toThrow(
    'replay_mismatch',
  )
  await writeFile(report, bytes)
  const handle = await open(pdf, 'r+')
  try {
    await handle.write('x', 200)
  } finally {
    await handle.close()
  }
  await expect(verify(target, 'sample-01', saved.reportSha256)).rejects.toThrow(
    'original_changed',
  )
  expect(request).toHaveBeenCalledTimes(2)
})
