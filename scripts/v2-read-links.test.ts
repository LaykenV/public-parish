// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { sha256 } from '../convex/pipeline/readingOcr'
import {
  downloadLinks,
  inspectBytes,
  inspectLinks,
  verifyLinks,
  MAX_LINK_BYTES,
} from './v2-read-links-lib'

const host = 'council.test'
const page = 'https://' + host + '/meeting/'
const origin = (html: string) => ({
  sourceSlug: 'test-board',
  url: page,
  digest: sha256(html),
})
const refs = (html: string) =>
  inspectLinks(origin(html), Buffer.from(html), [host])
const image =
  '<img src="/FileStorage/assets/stamp.png" width="704" height="176" style="position:absolute" alt="">'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const link = (href = 'exhibit.pdf') =>
  '<a href="/wp-content/uploads/records/' + href + '">Attachment</a>'
const noop = async () => {}

test('two files share one source paragraph without copying its contents', () => {
  const p =
    '<p>A private phrase. ' +
    link('one.pdf#page=2') +
    '<span>' +
    link('two.pdf') +
    '</span></p>'
  const src =
    '<nav><p>' +
    link() +
    '</p></nav><div>' +
    link() +
    '</div><p hidden>' +
    link() +
    '</p>' +
    p
  const found = refs(src)
  expect(found).toHaveLength(2)
  expect(found.map((r) => r.paragraph)).toEqual([3, 3])
  expect(found.map((r) => r.url.split('/').pop())).toEqual([
    'one.pdf',
    'two.pdf',
  ])
  for (const row of found) {
    expect(row.paragraphDigest).toBe(sha256(p))
    expect(src.slice(row.start, row.end)).toBe(p)
    expect(src.slice(row.tagStart, row.tagStart + 2)).toBe('<a')
  }
  expect(JSON.stringify(found)).not.toContain('private phrase')
})

test('refuses mismatched or ambiguous HTML before doing any network work', () => {
  const html = '<p>' + image + '</p>'
  const input = origin(html)
  expect(() => inspectLinks(input, Buffer.from(html + ' '), [host])).toThrow(
    'digest',
  )
  for (const url of [
    'http://council.test/',
    'https://council.test:8147/',
    'https://user@council.test/',
    'https://other.test/',
  ]) {
    expect(() =>
      inspectLinks({ ...input, url }, Buffer.from(html), [host]),
    ).toThrow('host')
  }
  expect(() => inspectLinks(input, Buffer.from(html), ['*.test'])).toThrow(
    'host',
  )
  expect(() => refs('<base href="https://other.test/">' + html)).toThrow('base')
  expect(() => refs('Verify you are human' + html)).toThrow('Blocked')
})

test('never fetches credentials, external files, signed URLs or inline signatures', async () => {
  const html =
    '<p>' +
    [
      'https://outsider.test/wp-content/uploads/agenda.pdf',
      'https://council.test:3456/wp-content/uploads/agenda.pdf',
      'https://other@council.test/wp-content/uploads/agenda.pdf',
      '/wp-content/uploads/agenda.pdf?token=secret',
      '/wp-content/uploads/%2Fsecret.pdf',
      '/wrong-path/agenda.pdf',
    ]
      .map((href) => '<a href="' + href + '">PDF</a>')
      .join('') +
    '<img alt="signature" src="data:image/png;base64,secret"></p>'
  const rows = refs(html)
  expect(rows).toHaveLength(7)
  expect(JSON.stringify(rows)).not.toContain('secret')
  const request = vi.fn<typeof fetch>()
  const report = await downloadLinks(rows, noop, request)
  expect(request).not.toHaveBeenCalled()
  expect(report.results.every((row) => row.state === 'held')).toBe(true)
})

test('a byte pin and its exact parent replay offline with no automatic release', async () => {
  const html = '<p>' + image + '</p><p>' + image + '</p>'
  const listing = {
    sources: [origin(html)],
    refs: refs(html),
    reviewRequired: true as const,
  }
  const store = vi.fn(noop)
  const request = vi.fn<typeof fetch>(async (_url, opts) => {
    expect(opts?.redirect).toBe('manual')
    expect(opts?.credentials).toBe('omit')
    return new Response(opts?.method === 'HEAD' ? null : png, {
      headers: { 'content-length': String(png.length) },
    })
  })
  const captured = await downloadLinks(listing.refs, store, request)
  expect(store).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledTimes(2)
  expect(captured.reserved).toBe(png.length)
  const body = Buffer.from(JSON.stringify({ listing, ...captured }))
  const digest = sha256(body)
  const load = async () => png
  const recovered = await verifyLinks(body, digest, listing, load)
  expect(recovered).toHaveLength(2)
  expect(recovered[0]).toEqual({
    state: 'captured',
    facts: { digest: sha256(png), bytes: png.length, width: 1, height: 1 },
  })
  await expect(
    verifyLinks(body, '0'.repeat(64), listing, load),
  ).rejects.toThrow('audit digest')
  await expect(
    verifyLinks(
      body,
      digest,
      { ...listing, refs: [...listing.refs].reverse() },
      load,
    ),
  ).rejects.toThrow('links changed')
  const broken = Buffer.from(png)
  broken[42] ^= 1
  await expect(
    verifyLinks(body, digest, listing, async () => broken),
  ).rejects.toThrow('Corrupt')
  await expect(inspectBytes('pdf', png)).rejects.toThrow('Expected PDF')
})

test('refuses unknown lengths, redirects, changed bodies and over-budget responses', async () => {
  const rows = refs(
    '<p>' +
      Array.from({ length: 7 }, (_, i) => link(i + '.pdf')).join('') +
      '</p>',
  )
  const sizes = [69_305_503, 0, 123, 24_000_000, 24_000_000, 24_000_000, 20]
  const seen: number[] = []
  const request = vi.fn<typeof fetch>(async (url, opts) => {
    const i = Number(String(url).split('/').pop()!.split('.')[0])
    if (opts?.method === 'HEAD')
      return new Response(null, {
        status: i === 2 ? 302 : 200,
        headers: { 'content-length': String(sizes[i]) },
      })
    seen.push(i)
    return new Response(
      i === 6 ? 'way too many bytes for the advertised body' : null,
      { headers: { 'content-length': i === 6 ? '20' : '1' } },
    )
  })
  const report = await downloadLinks(rows, noop, request)
  expect(seen).toEqual([3, 4, 6])
  expect(report.reserved).toBeLessThan(MAX_LINK_BYTES)
  expect(report.results.map((r) => r.state === 'held' && r.issue)).toEqual([
    'attachment_limit',
    'size_unknown',
    'head_status_302',
    'response_changed',
    'response_changed',
    'download_budget',
    'unreadable_attachment',
  ])
})
