// Research inputs only. A verified quotation is neither a reviewed receipt
// nor an observation of what the feed, Ask or a reader actually saw.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_OCR_ARCHIVE_BYTES,
  ocrFromArchive,
  readPacket,
  READER_VERSION,
} from '../convex/pipeline/reading'
import type { PacketReading } from '../convex/pipeline/reading'
import { MAX_PDF_BYTES } from '../convex/sources/http'
import fixture from '../evals/state-effects.json'
import { hash, validatePacket } from './v2-evidence'
import type { Citation, Target } from './v2-service-ledger'

export const fixtureDigest =
  'c1b4da4098e2d5be848d3f88723956ce62f86daebac38334007acef5fbccf9a1'
export const { asOfDay, unknownPostingTimes } = fixture
const documents = new Map(Object.entries(fixture.documents))
type Reference = (typeof fixture.targets)[number]['decision']

function source(name: string) {
  const doc = documents.get(name)
  if (!doc) throw new Error('Unknown state record: ' + name)
  return doc
}

function cite(ref: Reference) {
  const { url, sha256 } = source(ref.source)
  return { ...ref, url, sha256 }
}

// A parish is an expected placement. The same project can occur in two
// parish tests without becoming two events or two sums of money.
export function stateEffectTargets() {
  if (hash(JSON.stringify(fixture, null, 2) + '\n') !== fixtureDigest)
    throw new Error('Changed state effects sample.')
  return fixture.targets.map((row) => {
    const { parish, caseId, matter, stage, action, unverified } = row
    const { date, body, kind } = source(row.decision.source)
    const event = [matter, date, stage].join('-')
    const topics: Target['topics'] = ['stateEffect']
    const recordKind: Target['kind'] =
      kind === 'tabulation' ? 'other' : 'result'
    return {
      id: event + '-' + parish,
      event,
      parish,
      caseId,
      matter,
      body,
      date,
      stage,
      kind: recordKind,
      topics,
      ...cite(row.decision),
      action,
      unverified,
      stateEffect: { parish, role: row.effect.role, ...cite(row.effect) },
      support: row.support.map(cite),
    }
  })
}

export type StateEffectTarget = ReturnType<typeof stateEffectTargets>[number]

// The service scorer also compares the effect locator. Keep the full second
// source in stateEffect when the vote and the application are separate files.
export function expectedCitation(t: StateEffectTarget): Citation {
  const { parish, matter, stage, sha256, locator } = t
  return {
    parish,
    matter,
    stage,
    sha256,
    locator,
    effectLocator: t.stateEffect.locator,
  }
}

async function original(
  dirs: string[],
  name: string,
  digest: string,
  limit: number,
) {
  for (const dir of dirs) {
    const path = join(dir, name)
    const file = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!file) continue
    if (!file.isFile() || file.size > limit)
      throw new Error('Invalid file: ' + name)
    const bytes = await readFile(path)
    if (bytes.length !== file.size || hash(bytes) !== digest)
      throw new Error('Changed state record: ' + name)
    return bytes
  }
  throw new Error('Missing state record: ' + name)
}

// Match exactly once on the stated page, allowing only whitespace changes.
// Keep the offsets into the uncollapsed text used by the packet reader.
export function locateStateQuote(packet: PacketReading, ref: Reference) {
  const doc = source(ref.source)
  if (packet.digest !== doc.sha256)
    throw new Error('Wrong state record: ' + ref.source)
  const page = /^(Page|Section) ([1-9]\d*), /.exec(ref.locator)
  const p = page && packet.pages[Number(page[2]) - 1]
  if (
    !page ||
    !p ||
    p.locator !== page[1] + ' ' + page[2] ||
    p.method === 'blocked'
  )
    throw new Error('Missing page: ' + ref.locator)
  const pattern = ref.quote
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll(' ', '\\s+')
  // A clipped number can change a vote or a dollar amount. For example,
  // don't match "3." inside "13." or "$20,000" inside "$20,000,000".
  const endNumber = /\d$/.test(ref.quote) ? '(?![,.]\\d)' : ''
  const exact = new RegExp('(?<!\\w)' + pattern + '(?!\\w)' + endNumber, 'gu')
  const matches = [...p.text.matchAll(exact)]
  if (matches.length !== 1 || !ref.quote.trim())
    throw new Error('Missing or ambiguous passage: ' + ref.locator)
  const start = matches[0].index
  const end = start + matches[0][0].length
  const items = packet.items.filter((item) =>
    item.spans.some(
      (s) =>
        s.role === 'item' &&
        s.page === p.number &&
        s.start <= start &&
        s.end >= end,
    ),
  )
  const item = items[0]
  const number = /, item (\d+)\b/.exec(ref.locator)?.[1]
  if (
    items.length !== 1 ||
    item.status !== 'ready' ||
    (doc.kind === 'agenda' && (!number || item.label !== number))
  )
    throw new Error('No matching primary item: ' + ref.locator)
  return {
    source: ref.source,
    pageOrSection: p.locator,
    pageDigest: p.digest,
    start,
    end,
    ordinal: item.ordinal,
    itemFingerprint: item.fingerprint,
  }
}

function checkDate(packet: PacketReading, name: string) {
  const doc = source(name)
  const [year, month, day] = doc.date.split('-')
  const printed =
    doc.kind === 'tabulation'
      ? 'Bid Tabulations for the Letting of ' + [month, day, year].join('/')
      : new Intl.DateTimeFormat('en-US', {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(doc.date))
  const header =
    packet.pages[name === 'novRescission' || doc.kind === 'tabulation' ? 1 : 0]
  if (!header.text.includes(printed))
    throw new Error('Missing record date: ' + name)
}

export async function verifyStateEffects(dirs: string[]) {
  const extra = stateEffectTargets()
  const records = []
  const references = []
  // Read each source only once, including when several local questions
  // share a meeting or a vote. Never use a cached reading as the original.
  for (const [name, doc] of documents) {
    const bytes = await original(dirs, doc.sha256, doc.sha256, MAX_PDF_BYTES)
    let ocr
    if ('ocrSha256' in doc) {
      const archive = await original(
        dirs,
        doc.sha256 + '-ocr.json',
        doc.ocrSha256,
        MAX_OCR_ARCHIVE_BYTES,
      )
      ocr = ocrFromArchive(bytes, JSON.parse(archive.toString('utf8')))
    }
    const html = doc.kind === 'tabulation'
    const packet = await readPacket(bytes, {
      sourceSlug: html ? 'dotd-lettings' : 'state-bond-commission',
      contentType: html ? 'text/html' : 'application/pdf',
      title: doc.body + ' ' + doc.date,
      ...(ocr && { ocr, maxOcrPages: doc.units }),
    })
    validatePacket(packet, doc.sha256)
    if (!packet.complete || packet.totalPages !== doc.units)
      throw new Error('Incomplete state record: ' + name)
    checkDate(packet, name)
    records.push({
      name,
      sha256: doc.sha256,
      bytes: bytes.length,
      pages: html ? 0 : doc.units,
      sections: html ? doc.units : 0,
      ocr: packet.pages.filter((p) => p.method === 'ocr').length,
    })
    for (const t of extra) {
      const refs = [t, t.stateEffect, ...t.support]
      for (const [index, ref] of refs.entries()) {
        if (ref.source !== name) continue
        references.push({
          id: t.id,
          index,
          ...locateStateQuote(packet, ref),
        })
      }
    }
  }
  const current = extra.filter(
    (t) => t.date >= '2026-11-18' && t.date <= asOfDay,
  )
  return {
    fixtureDigest,
    asOfDay,
    readerVersion: READER_VERSION,
    unknownPostingTimes,
    summary: {
      files: records.length,
      bytes: records.reduce((n, r) => n + r.bytes, 0),
      pages: records.reduce((n, r) => n + r.pages, 0),
      sections: records.reduce((n, r) => n + r.sections, 0),
      ocr: records.reduce((n, r) => n + r.ocr, 0),
      references: references.length,
      targets: extra.length,
      events: new Set(extra.map((t) => t.event)).size,
      matters: new Set(extra.map((t) => t.matter)).size,
      parishes: new Set(extra.map((t) => t.parish)).size,
      currentTargets: current.length,
      currentParishes: new Set(current.map((t) => t.parish)).size,
    },
    records,
    extra,
    references,
  }
}
