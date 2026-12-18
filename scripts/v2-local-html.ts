// Optional operator command. Only the requested source's existing listing
// supplies document URLs. See docs/coverage/local-html.md.
import { spawnSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import {
  authority,
  officialKey,
  selectForBackfill,
  validDay,
} from '../convex/pipeline/policy'
import { readPacket, READER_VERSION } from '../convex/pipeline/reading'
import { htmlSections } from '../convex/pipeline/readingHtml'
import { appearsInRecord } from '../convex/receipts/locators'
import { BLOCKED_PAGE, isPdfBytes } from '../convex/sources/http'
import {
  hash,
  isInsideDir,
  packetCounts,
  PRIVATE_DIR,
  PRIVATE_FILE,
  snapshotName,
  validatePacket,
} from './v2-evidence'
import type { Entry, Listing } from './v2-manifest'

const MAX_HTML = 4 * 1024 * 1024
const challenge =
  /access denied|you have been blocked|403 forbidden|verify (?:that )?you(?:'re| are) (?:a )?human|(?:check|verify)ing your browser|(?:browser|security) (?:check(?:point)?|verification)|enable javascript and cookies|are you a robot|pardon our interruption|unusual traffic|just a moment(?:\.|…)|\b(?:h|re)?captcha\b/i

// URL normalisation can hide a port, userinfo, dot segment or whitespace.
// Only a literal catalog host is eligible. A wildcard never admits a target.
export function officialHttps(url: string, hosts: readonly string[]) {
  if (typeof url !== 'string' || url.length > 4096 || !URL.canParse(url))
    return false
  const u = new URL(url)
  return (
    u.href === url &&
    u.protocol === 'https:' &&
    !u.port &&
    !u.username &&
    !u.password &&
    !url.includes('#') &&
    hosts.includes(u.hostname) &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) &&
    !/\.(?:local|localhost|internal|lan|home|invalid)$/i.test(u.hostname)
  )
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// No I/O, clock, logs or retries. Firecrawl's rawHtml is already a decoded
// string. Its UTF-8 representation may differ from the bytes on the wire.
export function parseLocalHtml(
  payload: unknown,
  requestedUrl: string,
  allowedHosts: readonly string[],
) {
  const result = fields(payload)
  const data = fields(result.data)
  const meta = fields(data.metadata)
  if (
    [result, data, meta].some(
      (part) =>
        [part.statusCode, part.status, part.code].some(
          (status) =>
            status === 429 || status === '429' || status === 'RATE_LIMITED',
        ) ||
        (typeof part.error === 'string' &&
          /\b429\b|too many requests/i.test(part.error)),
    ) ||
    (typeof meta.title === 'string' && /too many requests/i.test(meta.title))
  )
    throw new Error('http_429')
  if (
    result.success !== true ||
    result.error ||
    data.source !== 'local' ||
    meta.engine !== 'local-fetch' ||
    meta.creditsUsed !== 0 ||
    meta.statusCode !== 200 ||
    data.blocked ||
    data.warning ||
    data.error
  )
    throw new Error('local_scrape_failed')
  if (
    !officialHttps(requestedUrl, allowedHosts) ||
    meta.sourceURL !== requestedUrl ||
    meta.url !== requestedUrl ||
    meta.redirected ||
    [meta.ogUrl, meta['og:url'], meta.finalUrl, meta.canonical].some(
      (url) => url !== undefined && url !== requestedUrl,
    )
  )
    throw new Error('wrong_document')
  const type = meta.contentType
  if (
    typeof type !== 'string' ||
    type.length > 160 ||
    !/^text\/html(?:[ \t]*;[ \t]*charset=(?:"[\w.-]+"|[\w.-]+))?$/i.test(type)
  )
    throw new Error('wrong_content_type')
  const html = data.rawHtml
  if (
    typeof html !== 'string' ||
    Buffer.byteLength(html) > MAX_HTML ||
    html.includes('\u0000') ||
    /[\uFFFD\uD800-\uDFFF]/u.test(html) ||
    !/<body[\s>]/i.test(html) ||
    !/<\/body\s*>/i.test(html)
  )
    throw new Error('invalid_html')
  const bytes = Buffer.from(html, 'utf8')
  if (
    isPdfBytes(bytes) ||
    BLOCKED_PAGE.test(html) ||
    /__cf_chl|cf-chl-|challenge-form|<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/i.test(
      html,
    )
  )
    throw new Error('blocked_response')
  const { sections, issues } = htmlSections(html)
  const visible = sections.join(' ').replace(/\s+/g, ' ')
  if (/\b(?:http )?429 too many requests\b/i.test(visible))
    throw new Error('http_429')
  if (
    !sections.length ||
    issues.includes('html_limit') ||
    challenge.test(visible) ||
    challenge.test(typeof meta.title === 'string' ? meta.title : '')
  )
    throw new Error('blocked_response')
  return {
    bytes,
    provenance: {
      mechanism: 'firecrawl-local:rawHtml',
      httpArchive: false,
      engine: meta.engine,
      sourceUrl: requestedUrl,
      finalUrl: meta.url,
      status: meta.statusCode,
      reportedContentType: type,
      contentType: 'text/html; charset=utf-8',
    } as const,
  }
}

// Allow only known announcement paths relative to the configured origin.
const juryNews =
  /^\/police-jury\/news-events\/news\/20\d\d\/\d\d\/\d\d\/[a-z0-9_-]+\/?$/i
const articles = new Map([
  [
    'calcasieu-school-news:0',
    /^\/news-page\/news-details\/~board\/cpsb-news-feed\/post\/[a-z0-9_-]+\/?$/i,
  ],
  ['livingston-school-news:0', /^\/l_p_p_s_news\/[a-z0-9_-]+\/?$/i],
  ['bossier-jury-updates:1', juryNews],
  [
    'orleans-school-actions:0',
    /^\/news\/press-releases\/opsb-(?:approves|votes|adopts|authorizes|renews|rejects)-[a-z0-9_-]+\/?$/i,
  ],
])

type Options = { dir: string; source: string; out: string; limit?: number }

const save = (path: string, value: unknown) =>
  writeFileSync(path, JSON.stringify(value) + '\n', PRIVATE_FILE)

function paths(options: Options) {
  const repo = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
  const dir = realpathSync(options.dir)
  const desired = resolve(options.out)
  const out = join(realpathSync(dirname(desired)), basename(desired))
  if (
    !options.dir ||
    !options.out ||
    isInsideDir(dir, repo) ||
    isInsideDir(out, repo) ||
    isInsideDir(out, dir) ||
    !lstatSync(join(dir, 'listings')).isDirectory() ||
    !lstatSync(join(dir, 'observations')).isDirectory()
  )
    throw new Error('Use a private manifest and a separate new directory.')
  return { dir, out }
}

const isoTime = (stamp: unknown): stamp is string =>
  typeof stamp === 'string' &&
  Number.isFinite(Date.parse(stamp)) &&
  new Date(stamp).toISOString() === stamp

const hasObservation = (dir: string, url: string) =>
  !!lstatSync(join(dir, 'observations', hash(url) + '.json'), {
    throwIfNoEntry: false,
  })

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
  mkdirSync(out, PRIVATE_DIR)
  mkdirSync(join(out, 'listings'), PRIVATE_DIR)
  const objects = join(out, 'objects')
  mkdirSync(objects, PRIVATE_DIR)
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
    const reading = snapshotName(
      file.digest,
      source.slug,
      entry.title,
      file.contentType,
    )
    if (!saved.has(file.digest)) {
      writeFileSync(join(objects, file.digest), bytes, PRIVATE_FILE)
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
      ...packetCounts(packet),
      ocr: 0,
      issue: packet.issues.join(', ') || undefined,
    })
  }
  if (
    hash(readFileSync(plan.path)) !== listingDigest ||
    recovered.some((e) => hasObservation(dir, e.url))
  )
    throw new Error('The manifest changed during recovery.')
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { values, tokens } = parseArgs({
      options: {
        dir: { type: 'string' },
        source: { type: 'string' },
        out: { type: 'string' },
        limit: { type: 'string' },
      },
      tokens: true,
    })
    const { dir, source, out, limit } = values
    if (
      !dir ||
      !source ||
      !out ||
      tokens.length !== Object.keys(values).length ||
      (limit !== undefined && !/^(?:[1-9]|10)$/.test(limit))
    )
      throw new Error('Invalid options.')
    const result = await recoverLocalHtml({
      dir,
      source,
      out,
      limit: limit === undefined ? undefined : Number(limit),
    })
    console.log(JSON.stringify(result))
    if (result.failed || result.partial || result.rateLimited)
      process.exitCode = 2
  } catch {
    console.error(
      'Local HTML recovery failed. Use --dir <private manifest> --source <announcement slug> --out <new private directory> [--limit 1-10].',
    )
    process.exitCode = 1
  }
}
