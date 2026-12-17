// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import { officialKey } from '../convex/pipeline/policy'
import { READER_VERSION } from '../convex/pipeline/segments'
import { evaluate, hash, readListings, sampleDigest } from './v2-evidence'
import { parseLocalHtml, recoverLocalHtml } from './v2-local-html-lib'
import type { Entry, Listing } from './v2-manifest'

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  spawnSync: run,
}))

const slug = 'calcasieu-school-news'
const source = configuration(slug)
const prefix = source.rootUrl + '/news-details/~board/cpsb-news-feed/post/'
const url = prefix + 'grant'
const title = 'School grant applications'
const quote = 'The café will accept applications through Friday.'
const article =
  '<!doctype html><html><body><article><h1>' +
  title +
  '</h1><p>' +
  quote +
  '</p></article></body></html>\r\n'
const key = slug + ':0'
const day = '2026-12-17'
const roots: string[] = []

function response(address = url, rawHtml = article) {
  return {
    success: true,
    data: {
      source: 'local',
      rawHtml,
      metadata: {
        sourceURL: address,
        url: address,
        engine: 'local-fetch',
        statusCode: 200,
        contentType: 'text/html; charset=utf-8',
        creditsUsed: 0,
      },
    },
  }
}
function reply(value: unknown, status = 0) {
  run.mockReturnValueOnce({
    status,
    stdout: Buffer.from(JSON.stringify(value)),
  })
}
function parse(data: unknown, address = url) {
  return parseLocalHtml(data, address, source.allowedHosts)
}
function entry(id = 'grant', change: Partial<Entry> = {}): Entry {
  const doc = {
    title,
    url: prefix + id,
    recordKind: 'other' as const,
    postedDay: day,
  }
  return {
    ...doc,
    key: hash(officialKey(doc, slug)),
    selection: 'current',
    status: 'blocked',
    issue: 'http_403',
    ...change,
  }
}
function fixture(
  entries = [entry()],
  change: Partial<Listing> = {},
  filename = key,
) {
  const root = mkdtempSync(join(tmpdir(), 'local-html-test-'))
  roots.push(root)
  const dir = join(root, 'manifest')
  const out = join(root, 'overlay')
  for (const child of ['listings', 'objects', 'observations'])
    mkdirSync(join(dir, child), { recursive: true, mode: 0o700 })
  const listing: Listing = {
    asOfDay: day,
    readerVersion: READER_VERSION,
    sourceSlug: slug,
    parish: source.jurisdictionSlug,
    listingKey: key,
    label: source.name,
    startedAt: day + 'T03:04:00.000Z',
    checkedAt: day + 'T03:04:05.000Z',
    incomplete: true,
    entries,
    ...change,
  }
  const path = join(dir, 'listings', filename + '.json')
  writeFileSync(path, JSON.stringify(listing), { mode: 0o600 })
  return { dir, out, source: slug, path, listing }
}
afterEach(() => {
  run.mockReset()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

test('round trips rawHtml including Unicode and trailing bytes without treating it as an HTTP archive', () => {
  const input = response()
  input.data.metadata.contentType = 'text/html; charset=windows-1252'
  expect(parse(input)).toEqual({
    bytes: Buffer.from(article, 'utf8'),
    provenance: {
      mechanism: 'firecrawl-local:rawHtml',
      httpArchive: false,
      sourceUrl: url,
      finalUrl: url,
      engine: 'local-fetch',
      status: 200,
      reportedContentType: input.data.metadata.contentType,
      contentType: 'text/html; charset=utf-8',
    },
  })
})

test('requires an exact HTTPS host, literal document identity and no redirects', () => {
  for (const bad of [
    url.replace('https:', 'http:'),
    url.replace('.org/', '.org.evil.example/'),
    url.replace('www.', ''),
    url.replace('.org/', '.org:443/'),
    url.replace('.org/', '.org:8443/'),
    url.replace('//', '//abc:def@'),
    url + '#copy',
    url + '\n',
    prefix + '../grant',
    'https://127.0.0.1/a',
    'https://[::1]/',
    'https://localhost/a',
  ]) {
    expect(() => parse(response(bad), bad)).toThrow('wrong_document')
  }
  expect(() => parseLocalHtml(response(), url, ['*.cpsb.org'])).toThrow()
  const original = response()
  for (const field of ['url', 'sourceURL', 'ogUrl', 'og:url']) {
    for (const wrong of [url + '-2', url + '?id=7', 'https://example.org/']) {
      const altered = { ...original.data.metadata, [field]: wrong }
      expect(() =>
        parse({ ...original, data: { ...original.data, metadata: altered } }),
      ).toThrow('wrong_document')
    }
  }
})

test('rejects nonlocal, failed, incomplete or non-HTML responses, even when the envelope says success', () => {
  const { data } = response()
  for (const invalid of [
    null,
    [],
    {},
    { success: false, data },
    { success: true, error: 'private', data },
  ])
    expect(() => parse(invalid)).toThrow('local_scrape_failed')
  for (const change of [
    { source: 'firecrawl-cloud' },
    { source: undefined },
    { blocked: true },
    { warning: 'truncated' },
    { error: 'failed' },
    { rawHtml: undefined, markdown: article },
    { metadata: null },
  ])
    expect(() =>
      parse({ success: true, data: { ...data, ...change } }),
    ).toThrow()
  for (const change of [
    { engine: 'local-browser' },
    { creditsUsed: 1 },
    { statusCode: 206 },
    { statusCode: 301 },
    { statusCode: 403 },
    { statusCode: '200' },
    { url: undefined },
    { sourceURL: undefined },
    { contentType: undefined },
    { contentType: 'application/pdf' },
    { contentType: 'text/htmlx' },
    { contentType: 'text/html\r\nsecret' },
  ])
    expect(() =>
      parse({
        success: true,
        data: { ...data, metadata: { ...data.metadata, ...change } },
      }),
    ).toThrow()
})

test('rejects empty pages, binary data, bot checks and oversized or invalid UTF-8 before saving', () => {
  for (const body of [
    '',
    '<html>Missing body</html>',
    '<body>Truncated',
    '<body> </body>',
    '<body><script>not text</script><div hidden>not text</div></body>',
    '<body>Additional Verification Required</body>',
    '<body><p>Verify you <b>are human</b></p></body>',
    '<body>Checking your browser</body>',
    '<body>Security checkpoint</body>',
    '<body><form id="challenge-form">Check</form></body>',
    '<title>Just a moment...</title>' + article,
    '<meta http-equiv="refresh" content="0">' + article,
    '%PDF-1.7' + article,
    article + '\u0000',
    article + '\ud800',
    article + '\ufffd',
    article + 'é'.repeat(2 * 1024 * 1024),
  ])
    expect(() => parse(response(url, body))).toThrow()
})

test('only listed, selected fetch holds are attempted in manifest order, with a default budget of two', async () => {
  const old = entry('old')
  const options = fixture([
    old,
    entry('pending', { status: 'pending' }),
    entry('partial', { status: 'partial' }),
    entry('read', { status: 'read' }),
    entry('excluded', { selection: 'outside' }),
    entry('wrong-key', { key: hash('other') }),
    entry('cache', { issue: 'cache_mismatch' }),
    entry('limit', { issue: 'size_limit' }),
    entry('retry', { issue: 'download_budget' }),
    entry('missing', { issue: undefined }),
    entry('prior', { pages: 0 }),
    entry('cut', { issue: 'http_206' }),
    entry('reading', { reading: 'packet.json' }),
    entry('board.pdf'),
    entry('item?secret=ref'),
    entry('other', { url: source.rootUrl }),
    entry('file', {
      file: {
        digest: hash('archive'),
        checkedAt: day,
        bytes: 7,
        contentType: 'text/html',
        finalUrl: url,
      },
    }),
    entry(),
    entry('second'),
    entry('third'),
  ])
  const index = join(options.dir, 'observations', hash(old.url) + '.json')
  writeFileSync(index, 'existing')
  vi.stubEnv('FIRECRAWL_API_KEY', 'synthetic')
  vi.stubEnv('HTTPS_PROXY', 'synthetic')
  reply(response())
  reply(response(prefix + 'second'))
  const result = await recoverLocalHtml(options)
  expect(result).toMatchObject({
    eligible: 3,
    attempted: 2,
    recovered: 2,
    failed: 0,
  })
  expect(run).toHaveBeenCalledTimes(2)
  for (const [i, address] of [url, prefix + 'second'].entries()) {
    expect(run).toHaveBeenNthCalledWith(
      i + 1,
      join(homedir(), '.cargo/bin/firecrawl-local'),
      [
        'scrape',
        '--format',
        'rawHtml',
        '--public-only',
        '--browser',
        'never',
        '--timeout',
        '15000',
        address,
      ],
      {
        cwd: options.out,
        env: {
          HOME: options.out,
          TMPDIR: join(homedir(), '.cache/public-parish-v2/tmp'),
          FIRECRAWL_CLOUD: 'off',
        },
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 20_000,
        killSignal: 'SIGKILL',
        maxBuffer: 6 * 1024 * 1024,
      },
    )
  }
  expect(readFileSync(index, 'utf8')).toBe('existing')
  expect(readListings(options.out)[0].entries.map((e) => e.url)).toEqual([
    url,
    prefix + 'second',
  ])
})

test('a private sparse overlay preserves the listing check and reports only current evidence when the hash differs', async () => {
  const options = fixture()
  const before = readFileSync(options.path)
  const linked = article.replace(
    '</article>',
    '<a href="/notice.pdf">Notice</a></article>',
  )
  reply(response(url, linked))
  expect(await recoverLocalHtml(options)).toMatchObject({
    recovered: 1,
    partial: 1,
  })
  const { dir, out, listing } = options
  const [overlay] = readListings(out)
  const [row] = overlay.entries
  expect(overlay).toMatchObject({
    ...listing,
    entries: [
      {
        url,
        key: listing.entries[0].key,
        title,
        postedDay: day,
        selection: 'current',
        status: 'partial',
        issue: 'linked_attachment',
        file: {
          mechanism: 'firecrawl-local:rawHtml',
          httpArchive: false,
          status: 200,
          checkedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          sourceUrl: url,
          finalUrl: url,
          originalIssue: 'http_403',
          digest: hash(linked),
          bytes: Buffer.byteLength(linked),
          listingDigest: hash(before),
        },
      },
    ],
  })
  expect(readFileSync(join(out, 'objects', row.file!.digest))).toEqual(
    Buffer.from(linked),
  )
  expect(readFileSync(options.path)).toEqual(before)
  expect(readdirSync(join(dir, 'objects'))).toEqual([])
  expect(readdirSync(join(dir, 'observations'))).toEqual([])
  expect(existsSync(join(out, 'observations'))).toBe(false)
  for (const p of [out, join(out, 'listings'), join(out, 'objects')])
    expect(statSync(p).mode & 0o777).toBe(0o700)
  for (const p of [
    join(out, 'listings', key + '.json'),
    join(out, 'objects', row.file!.digest),
    join(out, 'objects', row.reading!),
    join(out, 'local-html.json'),
  ])
    expect(statSync(p).mode & 0o777).toBe(0o600)
  const target = {
    id: 'example',
    parish: source.jurisdictionSlug,
    body: source.name,
    url,
    date: day,
    locator: 'Announcement',
    quote,
    action: 'grants',
    stage: 'announcement',
    sha256: hash(article),
  }
  const baseline = {
    comparison: 'single-citation-v2',
    sampleDigest,
    records: [],
  }
  const result = evaluate(
    [target, { ...target, id: 'missing', url: prefix + 'missing' }],
    dir,
    baseline,
    out,
  )
  expect(result.rows[0]).toMatchObject({
    exact: true,
    frozen: false,
    currentOnly: true,
    localHtml: true,
    full: false,
    scores: [
      {
        agencyCheckedAt: listing.checkedAt,
        listingPartial: true,
        readBy: 'local_html',
        evidence: { page: true, primary: true, ready: true, full: false },
      },
    ],
  })
  expect(result.rows[1]).toMatchObject({ discovered: false, scores: [] })
  const sameHash = evaluate(
    [{ ...target, sha256: hash(linked) }],
    dir,
    baseline,
    [out],
  )
  expect(sameHash.rows[0]).toMatchObject({
    currentReady: true,
    localHtml: true,
    frozen: false,
    ready: false,
  })
})

test('never retries a 429 in the manifest or response and stops the rest of the source', async () => {
  const held = fixture([entry(), entry('slow', { issue: 'http_429' })])
  expect(await recoverLocalHtml(held)).toMatchObject({
    attempted: 0,
    rateLimited: true,
  })
  expect(run).not.toHaveBeenCalled()
  const live = fixture([entry(), entry('second')])
  const input = response()
  input.data.metadata.statusCode = 429
  reply(input)
  expect(await recoverLocalHtml(live)).toMatchObject({
    attempted: 1,
    rateLimited: true,
    failed: 1,
    recovered: 0,
  })
  expect(run).toHaveBeenCalledOnce()
  expect(readListings(live.out)[0].entries).toEqual([])
  expect(readdirSync(join(live.out, 'objects'))).toEqual([])
})

test('counts failures toward the attempt cap and never saves diagnostics, wrong articles or incomplete subprocess output', async () => {
  const options = fixture([
    entry(),
    entry('other'),
    entry('unrelated'),
    entry('last'),
    entry('untried'),
  ])
  run.mockReturnValueOnce({
    status: 1,
    stdout: Buffer.from('invalid format synthetic-secret'),
  })
  reply(response(prefix + 'other'), 1)
  reply(response(prefix + 'unrelated', '<body>Different announcement</body>'))
  run.mockReturnValueOnce({
    signal: 'SIGKILL',
    stdout: Buffer.from(JSON.stringify(response(prefix + 'last'))),
  })
  const result = await recoverLocalHtml({ ...options, limit: 4 })
  expect(result).toMatchObject({ attempted: 4, recovered: 0, failed: 4 })
  expect(run).toHaveBeenCalledTimes(4)
  expect(JSON.stringify(result)).not.toContain('synthetic-secret')
  expect(
    readFileSync(join(options.out, 'local-html.json'), 'utf8'),
  ).not.toContain('synthetic-secret')
  expect(readListings(options.out)[0].entries).toEqual([])
  expect(readdirSync(join(options.out, 'objects'))).toEqual([])
})

test('refuses other sources, tampered listing identities, unbounded runs and reused or nested output before network access', async () => {
  for (const change of [
    { sourceSlug: 'bogus' },
    { listingKey: slug + ':1' },
    { parish: 'other' },
    { readerVersion: 'obsolete' },
    { checkedAt: undefined },
    { startedAt: 'bad' },
    { asOfDay: '2026-02-30' },
    { label: 'different' },
    { error: 'listing_failed' },
  ]) {
    const options = fixture([entry()], change)
    await expect(recoverLocalHtml(options)).rejects.toThrow()
    expect(existsSync(options.out)).toBe(false)
  }
  const opts = fixture()
  for (const other of [
    'unknown',
    'calcasieu-budget',
    slug + ':0',
    '../' + slug,
  ])
    await expect(recoverLocalHtml({ ...opts, source: other })).rejects.toThrow()
  for (const limit of [0, 11, NaN, Infinity, 1.5])
    await expect(recoverLocalHtml({ ...opts, limit })).rejects.toThrow()
  const link = opts.out + '-link'
  symlinkSync(opts.dir, link, 'dir')
  mkdirSync(opts.out)
  for (const out of [
    opts.dir,
    opts.out,
    link,
    join(link, 'subdir'),
    join(opts.dir, 'test'),
    process.cwd(),
  ])
    await expect(recoverLocalHtml({ ...opts, out })).rejects.toThrow()
  expect(readdirSync(opts.out)).toEqual([])
  expect(readdirSync(opts.dir).sort()).toEqual([
    'listings',
    'objects',
    'observations',
  ])
  expect(run).not.toHaveBeenCalled()
})

test('keeps each additional announcement path bound to its exact origin and listing index', async () => {
  const bossier = '/police-jury/news-events/news/2026/12/10/update'
  for (const [id, index, articlePath] of [
    ['livingston-school-news', 0, '/l_p_p_s_news/updates'],
    ['calcasieu-jury-releases', 0, '/Home/Components/News/News/123/252?arch=1'],
    ['bossier-jury-updates', 1, bossier],
    ['bossier-water-advisories', 0, bossier],
    ['orleans-school-actions', 0, '/news/press-releases/opsb-votes-today'],
  ] as const) {
    const agency = configuration(id)
    const { listingKey, label } = listingInfo(agency)[index]
    const address = new URL(articlePath, agency.rootUrl).href
    const listed = [agency.rootUrl, url, address + '?id=2', address].map(
      (link) => {
        const doc = { ...entry(), url: link }
        return { ...doc, key: hash(officialKey(doc, agency.slug)) }
      },
    )
    const opts = fixture(
      listed,
      {
        sourceSlug: id,
        parish: agency.jurisdictionSlug,
        listingKey,
        label,
      },
      listingKey,
    )
    reply(response(address))
    expect(await recoverLocalHtml({ ...opts, source: id })).toMatchObject({
      eligible: 1,
      attempted: 1,
      recovered: 1,
    })
    expect(readListings(opts.out)[0].entries[0].url).toBe(address)
  }
  expect(run).toHaveBeenCalledTimes(5)
})

test('recognizes rate limiting in CLI errors and challenge pages without printing them', () => {
  for (const payload of [
    { success: false, error: 'HTTP 429, private diagnostic' },
    { success: false, code: 'RATE_LIMITED' },
    response(url, '<body><h1>429 Too Many Requests</h1></body>'),
  ])
    expect(() => parse(payload)).toThrow(/^http_429$/)
})

test('does not promote a bare headline or a response that points at another canonical article', async () => {
  const options = fixture([entry(), entry('other')])
  reply(response(url, '<body><h1>' + title + '</h1></body>'))
  const wrong = response(prefix + 'other')
  reply({
    ...wrong,
    data: {
      ...wrong.data,
      metadata: { ...wrong.data.metadata, canonical: url },
    },
  })
  expect(await recoverLocalHtml(options)).toMatchObject({
    failed: 2,
    recovered: 0,
  })
  expect(readdirSync(join(options.out, 'objects'))).toEqual([])
})

test('does not publish an overlay listing when a direct observation arrives during the local fetch', async () => {
  const options = fixture()
  run.mockImplementationOnce(() => {
    writeFileSync(
      join(options.dir, 'observations', hash(url) + '.json'),
      'direct',
    )
    return { status: 0, stdout: Buffer.from(JSON.stringify(response())) }
  })
  await expect(recoverLocalHtml(options)).rejects.toThrow('manifest changed')
  expect(readdirSync(join(options.out, 'listings'))).toEqual([])
})
