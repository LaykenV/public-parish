import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hash, validatePacket } from './v2-evidence'
import type { Entry, Listing } from './v2-manifest'
import type { PacketReading } from '../convex/pipeline/segments'
import { READER_VERSION } from '../convex/pipeline/segments'
import { hostAllowed } from '../convex/sources/http'

// Discovery can fail or return an empty page after a good check. Keep the
// old observation separately. It must never pass as a new listing result.
export async function retainObservation(dir: string, old: Listing) {
  const root = join(dir, 'checks')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const value = JSON.stringify(old) + '\n'
  const id = hash(value)
  const path = join(root, id + '.json')
  try {
    await writeFile(path, value, { flag: 'wx', mode: 0o600 })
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
    !['read', 'partial'].includes(previous.status) ||
    next.status !== 'pending' ||
    previous.key !== next.key ||
    previous.url !== next.url ||
    previous.title !== next.title ||
    previous.recordKind !== next.recordKind ||
    file.mechanism ||
    !/^[a-f0-9]{64}$/.test(file.digest)
  )
    return
  try {
    if (
      !hostAllowed(file.finalUrl, source.allowedHosts) ||
      !hostAllowed(next.url, source.allowedHosts)
    )
      return
    const ctx = hash(
      JSON.stringify([source.slug, next.title, file.contentType]),
    )
    const name = file.digest + '-' + ctx + '-' + READER_VERSION + '.json'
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
    if (
      (previous.status === 'read') !== packet.complete ||
      previous.pages !== packet.pages.length ||
      previous.items !== packet.items.length ||
      previous.ready !==
        packet.items.filter((i) => i.status === 'ready').length ||
      previous.ocr !== packet.pages.filter((p) => p.method === 'ocr').length ||
      previous.blockedPages !==
        packet.pages.filter((p) => p.method === 'blocked').length
    )
      return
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
  if (code) return 'http_' + code
  return 'partial'
}
