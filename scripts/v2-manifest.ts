// An operator can inspect exactly which public files the backfill will see
// without creating a generation, loading a model key or touching subscribers.
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import { discoverListing } from '../convex/pipeline/discovery'
import {
  authority,
  normalizeBackfillWindowDays,
  officialKey,
  selectForBackfill,
  validDay,
} from '../convex/pipeline/policy'
import type { Discovery } from '../convex/pipeline/policy'
import {
  createOcrArchive,
  ocrFromArchive,
  readPacket,
  READER_VERSION,
} from '../convex/pipeline/reading'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import {
  hostAllowed,
  isPdfBytes,
  MAX_PDF_BYTES,
  PayloadTooLargeError,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../convex/sources/http'
import { chicagoDay } from '../src/lib/chicago-day'
import {
  hash,
  isHexSha256,
  matchesPacketCounts,
  packetCounts,
  PRIVATE_DIR,
  PRIVATE_FILE,
  snapshotName,
  validatePacket,
} from './v2-evidence'
import { localOcr, localOcrEngine } from './v2-read-ocr'

type Observation = {
  mechanism?: 'firecrawl-local:rawHtml'
  httpArchive?: boolean
  sourceUrl?: string
  digest: string
  contentType: string
  bytes: number
  checkedAt: string
  finalUrl: string
}
export type Entry = Discovery & {
  key: string
  selection: ReturnType<typeof selectForBackfill>
  status: 'excluded' | 'pending' | 'read' | 'partial' | 'blocked'
  issue?: string
  file?: Observation
  items?: number
  ready?: number
  ocr?: number
  blockedPages?: number
  pages?: number
  reading?: string
}
export type Listing = {
  asOfDay: string
  readerVersion: string
  backfillWindowDays?: number
  sourceSlug: string
  parish: string
  listingKey: string
  label: string
  startedAt: string
  checkedAt?: string
  incomplete: boolean
  error?: string
  previousCheck?: string
  problems?: Record<string, number>
  entries: Entry[]
}

// Discovery can fail or return an empty page after a good check. Keep the
// old observation separately. It must never pass as a new listing result.
export async function retainObservation(dir: string, old: Listing) {
  const root = join(dir, 'checks')
  await mkdir(root, { recursive: true, ...PRIVATE_DIR })
  const value = JSON.stringify(old) + '\n'
  const id = hash(value)
  const path = join(root, id + '.json')
  try {
    await writeFile(path, value, PRIVATE_FILE)
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
      hash(await readFile(path)) !== id
    )
      throw error
  }
  return id
}

type Descriptor = Pick<
  Listing,
  'asOfDay' | 'listingKey' | 'parish' | 'label' | 'sourceSlug'
>
export function sameListing(a: Descriptor, b: Descriptor) {
  return (
    a.asOfDay === b.asOfDay &&
    a.listingKey === b.listingKey &&
    a.sourceSlug === b.sourceSlug &&
    a.parish === b.parish &&
    a.label === b.label
  )
}

// Only carry forward a read of these exact bytes. Dates and selection
// come from the current discovery. A stale file cannot earn a fresh check.
export async function carryRead(
  dir: string,
  source: { slug: string; allowedHosts: string[] },
  next: Entry,
  previous?: Entry,
) {
  const file = previous?.file
  if (
    !previous ||
    !file ||
    !previous.reading ||
    (previous.status !== 'read' && previous.status !== 'partial') ||
    next.status !== 'pending' ||
    previous.key !== next.key ||
    previous.url !== next.url ||
    previous.title !== next.title ||
    previous.recordKind !== next.recordKind ||
    file.mechanism ||
    !isHexSha256(file.digest)
  )
    return
  try {
    if (
      !hostAllowed(file.finalUrl, source.allowedHosts) ||
      !hostAllowed(next.url, source.allowedHosts)
    )
      return
    const name = snapshotName(
      file.digest,
      source.slug,
      next.title,
      file.contentType,
    )
    if (name !== previous.reading) return
    const last: typeof file = JSON.parse(
      await readFile(
        join(dir, 'observations', hash(next.url) + '.json'),
        'utf8',
      ),
    )
    if (
      last.digest !== file.digest ||
      last.checkedAt !== file.checkedAt ||
      last.bytes !== file.bytes ||
      last.finalUrl !== file.finalUrl ||
      last.contentType !== file.contentType
    )
      return
    const bytes = await readFile(join(dir, 'objects', file.digest))
    if (bytes.length !== file.bytes || hash(bytes) !== file.digest) return
    const packet: PacketReading = JSON.parse(
      await readFile(join(dir, 'objects', name), 'utf8'),
    )
    validatePacket(packet, file.digest, source.slug)
    if (!matchesPacketCounts(previous, packet)) return
    const { status, issue, items, ready, ocr, blockedPages, pages, reading } =
      previous
    Object.assign(next, {
      file,
      status,
      issue,
      items,
      ready,
      ocr,
      blockedPages,
      pages,
      reading,
    })
  } catch {
    // A missing or altered prior result earns no credit. inspect() reads
    // the original file again if this run has enough budget.
    return
  }
}

// Some adapters include a returned URL or text in a warning. Persist only
// fixed codes in the audit. The raw response stays out of the report.
export function problemCode(message: string) {
  if (/no matching documents/i.test(message)) return 'empty'
  if (
    /(?:too many|truncat|page limit|pagination|exceed|cut short|only the first|limit reached)/i.test(
      message,
    )
  )
    return 'truncated'
  if (
    /(?:no dated records from|could not read) the \d{4} archive/i.test(message)
  )
    return 'year_missing'
  if (/no recent|out of date|stale/i.test(message)) return 'stale'
  if (
    /invalid listing record|unsupported (?:link|url)|invalid url/i.test(message)
  )
    return 'invalid_record'
  if (/(?:date|day|calendar)/i.test(message)) return 'dates'
  if (/(?:timeout|timed out|aborted)/i.test(message)) return 'timeout'
  const code = /\b(4\d\d|5\d\d)\b/.exec(message)?.[1]
  return code ? 'http_' + code : 'partial'
}

function summarize(entry: Entry, reading: PacketReading, name: string) {
  Object.assign(entry, { reading: name, ...packetCounts(reading) })
  if (reading.issues.length) entry.issue = reading.issues.join(', ')
}

function countOpt(
  value: string | undefined,
  otherwise: number,
  maximum: number,
) {
  const n = Number(value ?? otherwise)
  if (!Number.isSafeInteger(n) || n < 0 || n > maximum)
    throw new Error('Invalid limit.')
  return n
}

function totals(rows: Entry[]) {
  const out = {
    entries: rows.length,
    unprocessed: 0,
    selected: 0,
    undated: 0,
    fetched: 0,
    read: 0,
    partial: 0,
    blocked: 0,
    pages: 0,
    ocr: 0,
    unreadable: 0,
    items: 0,
    ready: 0,
  }
  for (const e of rows) {
    if (e.status === 'pending') out.unprocessed++
    if (e.status !== 'excluded') out.selected++
    if (e.selection === 'undated') out.undated++
    if (e.file) out.fetched++
    if (e.status === 'read') out.read++
    else if (e.status === 'partial') out.partial++
    else if (e.status === 'blocked') out.blocked++
    out.pages += e.pages ?? 0
    out.ocr += e.ocr ?? 0
    out.unreadable += e.blockedPages ?? 0
    out.items += e.items ?? 0
    out.ready += e.ready ?? 0
  }
  return out
}

async function runCli() {
  const { values: opts } = parseArgs({
    options: {
      day: { type: 'string' },
      dir: { type: 'string' },
      source: { type: 'string', multiple: true },
      'per-listing': { type: 'string' },
      'all-selected': { type: 'boolean' },
      'ocr-pages': { type: 'string' },
      'ocr-total': { type: 'string' },
      'ocr-repair': { type: 'string' },
      'max-mib': { type: 'string' },
      refresh: { type: 'boolean' },
      reread: { type: 'boolean' },
      'from-listings': { type: 'boolean' },
      offline: { type: 'boolean' },
      include: { type: 'string' },
      'window-days': { type: 'string' },
    },
  })
  if (opts.offline && opts.refresh)
    throw new Error('Offline mode cannot refresh remote files.')
  if (
    opts['ocr-repair'] &&
    (!opts.offline || !opts.reread || Number(opts['ocr-pages'] ?? 0) !== 0)
  )
    throw new Error('OCR repairs require --offline --reread with no new OCR.')
  const asOfDay = opts.day ?? chicagoDay()
  if (!validDay(asOfDay)) throw new Error('Use YYYY-MM-DD.')
  const dir = resolve(
    opts.dir ??
      join(homedir(), '.cache', 'public-parish-v2', 'manifest', asOfDay),
  )
  const perListing = opts['all-selected']
    ? Infinity
    : countOpt(opts['per-listing'], 0, 1000)
  const engineBudget = countOpt(opts['ocr-pages'], 0, MAX_PACKET_PAGES)
  const engine = engineBudget ? localOcrEngine() : ''
  let totalOcr = 0
  const ocrLimit = countOpt(opts['ocr-total'], 10_000, 100_000)
  const downloadLimit = countOpt(opts['max-mib'], 1024, 16_384) * 1024 * 1024
  const selected = candidateSources.filter(
    (s) => !opts.source || opts.source.includes(s.slug),
  )
  if (
    !selected.length ||
    opts.source?.some((slug) => !selected.some((s) => s.slug === slug))
  )
    throw new Error('Unknown source.')
  const include = new Set<string>(
    opts.include ? JSON.parse(await readFile(opts.include, 'utf8')) : [],
  )
  const backfillWindowDays =
    opts['window-days'] !== undefined
      ? normalizeBackfillWindowDays(Number(opts['window-days']))
      : undefined
  const generation = {
    asOfDay,
    readerVersion: READER_VERSION,
    ...(backfillWindowDays !== undefined && { backfillWindowDays }),
  }
  const objects = join(dir, 'objects')
  const listings = join(dir, 'listings')
  const index = join(dir, 'observations')
  for (const path of [objects, listings, index])
    await mkdir(path, { recursive: true, ...PRIVATE_DIR })

  async function save(path: string, value: unknown) {
    const temp = path + '.' + process.pid + '.tmp'
    await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
    await rename(temp, path)
  }

  let downloaded = 0
  async function load(
    entry: Entry,
    source: (typeof selected)[number],
  ): Promise<{ bytes: Uint8Array; file: Observation }> {
    const path = join(index, hash(entry.url) + '.json')
    const existing: Observation | null = existsSync(path)
      ? JSON.parse(await readFile(path, 'utf8'))
      : null
    if (
      !opts.refresh &&
      existing &&
      existsSync(join(objects, existing.digest))
    ) {
      if (
        !isHexSha256(existing.digest) ||
        !hostAllowed(existing.finalUrl, source.allowedHosts)
      )
        throw new Error('cache_mismatch')
      const raw = await readFile(join(objects, existing.digest))
      if (hash(raw) !== existing.digest || raw.length !== existing.bytes)
        throw new Error('cache_mismatch')
      return { bytes: Uint8Array.from(raw), file: existing }
    }
    if (opts.offline) throw new Error('not_cached')
    if (downloaded >= downloadLimit) throw new Error('download_budget')
    const { response, finalUrl } = await fetchAllowed(
      entry.url,
      { headers: { 'User-Agent': USER_AGENT } },
      source.allowedHosts,
      45_000,
    )
    if (!response.ok || response.status === 206) {
      await response.body?.cancel()
      throw new Error('http_' + response.status)
    }
    const maxBytes = Math.min(MAX_PDF_BYTES, downloadLimit - downloaded)
    const bytes = await readBoundedBytes(response, entry.url, maxBytes).catch(
      (error) => {
        if (error instanceof PayloadTooLargeError) {
          downloaded += maxBytes
          if (maxBytes < MAX_PDF_BYTES) throw new Error('download_budget')
        }
        throw error
      },
    )
    downloaded += bytes.length
    const pdf = isPdfBytes(bytes)
    const file = {
      digest: hash(bytes),
      bytes: bytes.length,
      checkedAt: new Date().toISOString(),
      finalUrl,
      contentType: pdf
        ? 'application/pdf'
        : (response.headers.get('content-type') ?? '').slice(0, 160),
    }
    if (
      !bytes.length ||
      (!pdf &&
        (/\.pdf(?:$|[?#])/i.test(entry.url) ||
          /application\/pdf/i.test(file.contentType)))
    )
      throw new Error('missing_or_blocked_record')
    const blobPath = join(objects, file.digest)
    if (!existsSync(blobPath)) await writeFile(blobPath, bytes, PRIVATE_FILE)
    await save(path, file)
    return { bytes, file }
  }

  async function inspect(entry: Entry, source: (typeof selected)[number]) {
    try {
      const { bytes, file } = await load(entry, source)
      entry.file = file
      entry.issue = undefined
      const name = snapshotName(
        file.digest,
        source.slug,
        entry.title,
        file.contentType,
      )
      const snapshot = join(objects, name)
      const transcript = join(objects, file.digest + '-ocr.json')
      if (!opts.reread && existsSync(snapshot)) {
        const cached = JSON.parse(
          await readFile(snapshot, 'utf8'),
        ) as PacketReading
        validatePacket(cached, file.digest, source.slug)
        if (
          cached.complete ||
          !engineBudget ||
          !cached.pages.some((p) => p.method === 'blocked')
        ) {
          summarize(entry, cached, name)
          return
        }
      }
      const checkpoint = transcript + '.working'
      const resume =
        !opts['ocr-repair'] && existsSync(checkpoint) ? checkpoint : transcript
      const original = existsSync(resume)
        ? JSON.parse(await readFile(resume, 'utf8'))
        : null
      const archive = opts['ocr-repair']
        ? await (
            await import('./v2-ocr-repair')
          ).loadOcrRepair(opts['ocr-repair'], bytes, original)
        : original
      const previous = archive ? ocrFromArchive(bytes, archive) : null
      const pages: Array<{
        number: number
        text: Awaited<ReturnType<typeof localOcr>>
      }> = []
      let attempts = 0
      async function transcribe(number: number) {
        const known = previous
          ? await previous(number).catch(() => undefined)
          : undefined
        if (known !== undefined) {
          pages.push({ number, text: known })
          return known
        }
        if (attempts >= engineBudget || totalOcr >= ocrLimit)
          throw new Error('ocr_budget')
        attempts++
        totalOcr++
        const text = await localOcr(bytes, number)
        pages.push({ number, text })
        if (attempts % 20 === 0 && !previous) {
          try {
            await save(checkpoint, createOcrArchive(bytes, engine, pages))
          } catch {
            // The reader must check blank-page markers before a final write.
          }
        }
        return text
      }
      const reading = await readPacket(bytes, {
        title: entry.title,
        sourceSlug: source.slug,
        contentType: file.contentType,
        ...(engineBudget || previous
          ? {
              ocr: transcribe,
              maxOcrPages: previous ? MAX_PACKET_PAGES : engineBudget,
            }
          : {}),
      })
      if (!opts['ocr-repair'] && (attempts || existsSync(checkpoint))) {
        const accepted = pages.filter(
          (p) => reading.pages[p.number - 1]?.method === 'ocr',
        )
        if (accepted.length)
          await save(
            transcript,
            createOcrArchive(bytes, engine || localOcrEngine(), accepted),
          )
        await rm(checkpoint, { force: true })
      }
      await save(snapshot, reading)
      summarize(entry, reading, name)
    } catch (error) {
      entry.reading = undefined
      entry.items = undefined
      entry.ready = undefined
      entry.blockedPages = undefined
      entry.pages = undefined
      entry.ocr = undefined
      if (opts.refresh) entry.file = undefined
      entry.status = 'blocked'
      entry.issue =
        error instanceof PayloadTooLargeError
          ? 'size_limit'
          : error instanceof Error &&
              /^(?:http_\d+|cache_mismatch|download_budget|missing_or_blocked_record)$/.test(
                error.message,
              )
            ? error.message
            : 'retrieval_or_read_failed'
    }
  }

  function recent(rows: Entry[]) {
    const inScope = rows.filter((r) => r.selection !== 'outside')
    const byDay = (e: Entry) => e.meetingDay ?? e.publishedDate ?? ''
    const rank = (e: Entry) =>
      include.has(e.url)
        ? 0
        : e.selection === 'current'
          ? 1
          : e.selection === 'upcoming'
            ? 2
            : e.selection === 'context'
              ? 3
              : 4
    inScope.sort(
      (a, b) => rank(a) - rank(b) || byDay(b).localeCompare(byDay(a)),
    )
    const seen = new Set<string>()
    const first: Entry[] = []
    const remaining: Entry[] = []
    for (const row of inScope) {
      const date = byDay(row)
      if (!include.has(row.url) && date && seen.has(date)) remaining.push(row)
      else first.push(row)
      if (date) seen.add(date)
    }
    return [...first, ...remaining]
  }

  const results: Listing[] = []
  for (const source of selected) {
    for (const [i, info] of listingInfo(source).entries()) {
      const path = join(listings, info.listingKey + '.json')
      let earlier: Listing | undefined
      if (existsSync(path)) {
        earlier = JSON.parse(await readFile(path, 'utf8')) as Listing
        if (earlier.asOfDay !== asOfDay)
          throw new Error('Use a separate directory per local day.')
      }
      const cachedListing = opts['from-listings'] || opts.offline
      if (cachedListing && !earlier)
        throw new Error('No local listing for ' + info.listingKey)
      const descriptor = {
        asOfDay,
        listingKey: info.listingKey,
        label: info.label,
        sourceSlug: source.slug,
        parish: source.jurisdictionSlug,
      }
      if (cachedListing && earlier && !sameListing(earlier, descriptor))
        throw new Error('Refresh changed listing ' + info.listingKey)
      const result: Listing =
        cachedListing && earlier
          ? { ...earlier, readerVersion: READER_VERSION }
          : {
              ...generation,
              ...descriptor,
              startedAt: new Date().toISOString(),
              incomplete: true,
              entries: [],
            }
      if (!cachedListing) {
        if (earlier)
          result.previousCheck = await retainObservation(dir, earlier)
        const problems: Record<string, number> = {}
        const report = (message: string) => {
          const code = problemCode(message)
          problems[code] = (problems[code] ?? 0) + 1
        }
        try {
          const { documents, incomplete } = await discoverListing(
            source,
            i,
            asOfDay,
            report,
          )
          result.incomplete = incomplete
          result.checkedAt = new Date().toISOString()
          result.entries = documents.map((doc) => {
            const body = authority(source.slug, info.listingKey, doc)
            const key = hash(officialKey(doc, body))
            const selection = selectForBackfill(
              doc,
              asOfDay,
              include.has(doc.url),
              { windowDays: backfillWindowDays },
            )
            return {
              ...doc,
              key,
              selection,
              status: selection === 'outside' ? 'excluded' : 'pending',
            }
          })
        } catch (error) {
          result.error = 'listing_failed'
          report(error instanceof Error ? error.message : 'unknown')
        }
        if (Object.keys(problems).length) result.problems = problems
        if (
          earlier &&
          sameListing(result, earlier) &&
          earlier.readerVersion === READER_VERSION
        ) {
          const prior = new Map(earlier.entries.map((e) => [e.url, e]))
          for (const entry of result.entries)
            await carryRead(dir, source, entry, prior.get(entry.url))
        }
      }
      for (const e of result.entries) {
        if (include.has(e.url) && e.selection === 'outside') {
          e.selection = 'unresolved'
          e.status = 'pending'
        }
      }
      await save(path, result)
      let n = 0
      for (const entry of recent(result.entries)) {
        if (n >= perListing && !include.has(entry.url)) continue
        if (opts.offline && !existsSync(join(index, hash(entry.url) + '.json')))
          continue
        await inspect(entry, source)
        n++
        if (n % 5 === 0) await save(path, result)
      }
      await save(path, result)
      results.push(result)
      console.log(
        info.listingKey,
        result.incomplete ? 'listing incomplete' : 'listing returned files',
        JSON.stringify(totals(result.entries)),
      )
    }
  }
  const all = results.flatMap((r) => r.entries)
  const summary = {
    ...generation,
    listings: results.length,
    incompleteListings: results.filter((r) => r.incomplete).length,
    ...totals(all),
    downloadedBytes: downloaded,
    newOcrPages: totalOcr,
    uniqueFiles: new Set(all.flatMap((e) => (e.file ? [e.file.digest] : [])))
      .size,
  }
  const manifestPath = join(
    dir,
    'manifest-' +
      hash(JSON.stringify(selected.map((s) => s.slug))).slice(0, 12) +
      '.json',
  )
  await save(manifestPath, { summary, results })
  console.log(manifestPath, JSON.stringify(summary))
  if (
    !(await stat(manifestPath)).size ||
    summary.incompleteListings ||
    summary.blocked ||
    summary.partial ||
    (Boolean(opts['all-selected']) && summary.unprocessed)
  )
    process.exitCode = 2
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runCli()
}
