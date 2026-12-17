import { spawnSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import {
  authority,
  officialKey,
  selectForBackfill,
  validDay,
} from '../convex/pipeline/policy'
import { readPacket, READER_VERSION } from '../convex/pipeline/reading'
import { appearsInRecord } from '../convex/receipts/locators'
import { hash, validatePacket } from './v2-evidence'
import { officialHttps, parseLocalHtml } from './v2-local-html-parser'
import type { Entry, Listing } from './v2-manifest'

export { parseLocalHtml }

// A listing served as HTML may advertise PDFs, API endpoints or forms.
// Allow only known announcement paths relative to the configured origin.
const juryNews =
  /^\/police-jury\/news-events\/news\/20\d\d\/\d\d\/\d\d\/[a-z0-9_-]+\/?$/i
const articles = new Map([
  [
    'calcasieu-school-news:0',
    /^\/news-page\/news-details\/~board\/cpsb-news-feed\/post\/[a-z0-9_-]+\/?$/i,
  ],
  ['livingston-school-news:0', /^\/l_p_p_s_news\/[a-z0-9_-]+\/?$/i],
  [
    'calcasieu-jury-releases:0',
    /^\/Home\/Components\/News\/News\/\d+\/252(?:\?arch=1)?$/i,
  ],
  ['bossier-jury-updates:1', juryNews],
  ['bossier-water-advisories:0', juryNews],
  [
    'orleans-school-actions:0',
    /^\/news\/press-releases\/opsb-(?:approves|votes|adopts|authorizes|renews|rejects)-[a-z0-9_-]+\/?$/i,
  ],
])

type Options = { dir: string; source: string; out: string; limit?: number }
const privateDir = { mode: 0o700 }
const privateFile = { flag: 'wx', mode: 0o600 }

function save(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value) + '\n', privateFile)
}

function paths(options: Options) {
  const repo = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
  const dir = realpathSync(options.dir)
  const desired = resolve(options.out)
  const out = join(realpathSync(dirname(desired)), basename(desired))
  const inside = (path: string, parent: string) =>
    path === parent || path.startsWith(parent + sep)
  if (
    !options.dir ||
    !options.out ||
    inside(dir, repo) ||
    inside(out, repo) ||
    inside(out, dir) ||
    !lstatSync(join(dir, 'listings')).isDirectory() ||
    !lstatSync(join(dir, 'observations')).isDirectory()
  )
    throw new Error('Use a private manifest and a separate new directory.')
  return { dir, out }
}

function isoTime(stamp: unknown): stamp is string {
  return (
    typeof stamp === 'string' &&
    Number.isFinite(Date.parse(stamp)) &&
    new Date(stamp).toISOString() === stamp
  )
}

function hasObservation(dir: string, url: string) {
  return !!lstatSync(join(dir, 'observations', hash(url) + '.json'), {
    throwIfNoEntry: false,
  })
}

function candidates(dir: string, slug: string) {
  const source = configuration(slug)
  const info = listingInfo(source).find((l) => articles.has(l.listingKey))
  if (!info) throw new Error('No supported announcement listing.')
  const path = join(dir, 'listings', info.listingKey + '.json')
  const stat = lstatSync(path)
  const privateInput = [stat, lstatSync(dirname(path)), lstatSync(dir)].some(
    (s) => (s.mode & 0o077) === 0,
  )
  if (!privateInput || !stat.isFile() || stat.size > 2 * 1024 * 1024)
    throw new Error('Invalid listing file.')
  const input = readFileSync(path)
  const listing: Listing = JSON.parse(input.toString('utf8'))
  if (
    listing.sourceSlug !== source.slug ||
    listing.parish !== source.jurisdictionSlug ||
    listing.listingKey !== info.listingKey ||
    listing.label !== info.label ||
    listing.readerVersion !== READER_VERSION ||
    !validDay(listing.asOfDay) ||
    !isoTime(listing.checkedAt) ||
    !isoTime(listing.startedAt) ||
    listing.startedAt > listing.checkedAt ||
    listing.error ||
    typeof listing.incomplete !== 'boolean' ||
    !Array.isArray(listing.entries) ||
    new Set(listing.entries.map((e) => e.url)).size !== listing.entries.length
  )
    throw new Error('Invalid announcement listing.')
  const rateLimited = listing.entries.some((e) => e.issue === 'http_429')
  const pattern = articles.get(info.listingKey)!
  const origin = new URL(source.rootUrl).origin
  const entries = listing.entries.filter((e) => {
    if (
      e.status !== 'blocked' ||
      !/^(?:http_(?:403|408|500|502|503|504)|retrieval_or_read_failed|missing_or_blocked_record)$/.test(
        e.issue ?? '',
      ) ||
      e.recordKind !== 'other' ||
      e.officialId !== undefined ||
      e.selection === 'outside' ||
      e.selection !==
        selectForBackfill(e, listing.asOfDay, e.selection === 'unresolved') ||
      [
        e.file,
        e.reading,
        e.pages,
        e.ready,
        e.items,
        e.ocr,
        e.blockedPages,
      ].some((v) => v !== undefined) ||
      typeof e.title !== 'string' ||
      !e.title.trim() ||
      e.title.length > 1024 ||
      !officialHttps(e.url, source.allowedHosts) ||
      new URL(e.url).origin !== origin ||
      !pattern.test(e.url.slice(origin.length)) ||
      e.key !== hash(officialKey(e, authority(slug, listing.listingKey, e)))
    )
      return false
    // A failed refresh can leave an older original in the observation index.
    return !hasObservation(dir, e.url)
  })
  return {
    source,
    listing,
    entries,
    rateLimited,
    path,
    listingDigest: hash(input),
  }
}

function scrape(url: string, hosts: string[], out: string) {
  const binary = join(homedir(), '.cargo', 'bin', 'firecrawl-local')
  // An empty home keeps the CLI away from saved logins. Never inherit keys,
  // proxy variables, a custom user agent, or a cloud fallback setting.
  const result = spawnSync(
    binary,
    [
      'scrape',
      '--format',
      'rawHtml',
      '--public-only',
      '--browser',
      'never',
      '--timeout',
      '15000',
      url,
    ],
    {
      cwd: out,
      env: {
        HOME: out,
        TMPDIR: join(homedir(), '.cache', 'public-parish-v2', 'tmp'),
        FIRECRAWL_CLOUD: 'off',
      },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 20_000,
      killSignal: 'SIGKILL',
      maxBuffer: 6 * 1024 * 1024,
    },
  )
  if (result.error || result.signal) throw new Error('local_command_failed')
  const payload: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(result.stdout),
  )
  const parsed = parseLocalHtml(payload, url, hosts)
  if (result.status !== 0) throw new Error('local_command_failed')
  return parsed
}

export async function recoverLocalHtml(options: Options) {
  const limit = options.limit ?? 2
  if (!Number.isInteger(limit) || limit < 1 || limit > 10)
    throw new Error('Use a limit from 1 to 10.')
  const { dir, out } = paths(options)
  const plan = candidates(dir, options.source)
  const { listing, source, entries, listingDigest } = plan
  // No recursive mkdir, reuse, links to originals, or HTTP observation cache.
  mkdirSync(out, privateDir)
  mkdirSync(join(out, 'listings'), privateDir)
  const objects = join(out, 'objects')
  mkdirSync(objects, privateDir)
  const recovered: Entry[] = []
  const failures: string[] = []
  let rateLimited = plan.rateLimited
  const saved = new Set<string>()
  for (const entry of entries.slice(0, limit)) {
    if (rateLimited) break
    if (hasObservation(dir, entry.url)) continue
    let capture
    try {
      capture = scrape(entry.url, source.allowedHosts, out)
    } catch (error) {
      // Neither CLI stderr nor JSON diagnostics are safe to print.
      rateLimited = error instanceof Error && error.message === 'http_429'
      failures.push(entry.key)
      continue
    }
    const { bytes, provenance } = capture
    const file = {
      ...provenance,
      checkedAt: new Date().toISOString(),
      digest: hash(bytes),
      bytes: bytes.length,
      listingDigest,
      originalIssue: entry.issue,
    }
    const packet = await readPacket(bytes, {
      title: entry.title,
      sourceSlug: source.slug,
      contentType: file.contentType,
    })
    validatePacket(packet, file.digest)
    const visible = packet.pages.filter((p) => p.method === 'html')
    if (
      !visible.some((p) => appearsInRecord(entry.title, p.text)) ||
      visible.every((p) => p.text.trim() === entry.title.trim())
    ) {
      failures.push(entry.key)
      continue
    }
    const context = hash(
      JSON.stringify([source.slug, entry.title, file.contentType]),
    )
    const reading = [file.digest, context, READER_VERSION].join('-') + '.json'
    if (!saved.has(file.digest)) {
      writeFileSync(join(objects, file.digest), bytes, privateFile)
      saved.add(file.digest)
    }
    if (!saved.has(reading)) {
      save(join(objects, reading), packet)
      saved.add(reading)
    }
    recovered.push({
      ...entry,
      file,
      reading,
      pages: packet.pages.length,
      items: packet.items.length,
      ready: packet.items.filter((i) => i.status === 'ready').length,
      ocr: 0,
      blockedPages: packet.pages.filter((p) => p.method === 'blocked').length,
      status: packet.complete ? 'read' : 'partial',
      issue: packet.issues.join(', ') || undefined,
    })
  }
  if (
    hash(readFileSync(plan.path)) !== listingDigest ||
    recovered.some((e) => hasObservation(dir, e.url))
  )
    throw new Error('The manifest changed during recovery.')
  // Sparse overlay. A missing or rejected row always falls back to the base.
  save(join(out, 'listings', listing.listingKey + '.json'), {
    ...listing,
    entries: recovered,
  })
  const summary = {
    source: source.slug,
    eligible: entries.length,
    attempted: recovered.length + failures.length,
    recovered: recovered.length,
    partial: recovered.filter((e) => e.status === 'partial').length,
    failed: failures.length,
    rateLimited,
  }
  save(join(out, 'local-html.json'), { ...summary, listingDigest, failures })
  return summary
}
