// @vitest-environment node
import { afterEach, expect, test } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPacket, READER_VERSION } from '../convex/pipeline/reading'
import type { Entry, Listing } from './v2-manifest'
import {
  carryRead,
  problemCode,
  retainObservation,
  sameListing,
} from './v2-manifest-index'
import type { Baseline, Target } from './v2-evidence'
import {
  baselineFor,
  evaluate,
  hash,
  primaryMatch,
  relation,
  sampleDigest,
  validatePacket,
} from './v2-evidence'

const day = '2026-12-17'
const slug = 'example'
const source = { slug, allowedHosts: ['records.example.gov'] }
const at = day + 'T13:00:00Z'
const key = 'witness'
const title = 'Meeting minutes'
const contentType = 'text/plain'
const text =
  'The council approved the drainage agreement for Maple Avenue with a recorded vote of four to one.'
const body = 'Meeting convened. Public comment closed at 8 p.m.\f' + text
const url = 'https://records.example.gov/meeting/37'
const digest = hash(body)
const target: Target = {
  id: 'vote',
  parish: 'bossier-parish',
  date: day,
  body: 'Council',
  url,
  locator: 'Section 2, decision',
  quote: text,
  action: 'Approved',
  stage: 'approved',
  sha256: digest,
}
const baseline: Baseline = {
  comparison: 'single-citation-v2',
  sampleDigest,
  records: [],
}
const roots: string[] = []
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  )
})
function baseEntry(): Entry {
  return {
    url,
    key,
    recordKind: 'minutes',
    title,
    status: 'pending',
    selection: 'current',
    meetingDay: day,
  }
}
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'pp-v2-evidence-'))
  roots.push(dir)
  for (const name of ['objects', 'listings', 'observations'])
    await mkdir(join(dir, name))
  const bytes = Buffer.from(body)
  const packet = await readPacket(bytes, {
    title,
    contentType,
    sourceSlug: slug,
  })
  const reading =
    digest +
    '-' +
    hash(JSON.stringify([slug, title, contentType])) +
    '-' +
    READER_VERSION +
    '.json'
  const file = {
    digest,
    bytes: bytes.length,
    contentType,
    finalUrl: url,
    checkedAt: at,
  }
  const entry: Entry = {
    ...baseEntry(),
    status: packet.complete ? 'read' : 'partial',
    file,
    reading,
    pages: packet.pages.length,
    items: packet.items.length,
    ready: packet.items.filter((i) => i.status === 'ready').length,
    ocr: 0,
    blockedPages: 0,
  }
  const listing: Listing = {
    sourceSlug: slug,
    parish: target.parish,
    label: 'Meetings',
    listingKey: 'example:0',
    asOfDay: day,
    startedAt: at,
    checkedAt: at,
    readerVersion: READER_VERSION,
    incomplete: false,
    entries: [entry],
  }
  const save = () =>
    writeFile(
      join(dir, 'listings', listing.listingKey + '.json'),
      JSON.stringify(listing),
    )
  await save()
  await writeFile(join(dir, 'objects', reading), JSON.stringify(packet))
  await writeFile(join(dir, 'objects', digest), bytes)
  await writeFile(
    join(dir, 'observations', hash(url) + '.json'),
    JSON.stringify(file),
  )
  return { entry, file, listing, packet, reading, save, dir }
}
test('the original must match both digest and cited section, with one unchanged item inventory', async () => {
  const { dir, packet } = await fixture()
  expect(evaluate([target], dir, baseline).totals).toMatchObject({
    targets: 1,
    exact: 1,
    ready: 1,
    frozen: 1,
    currentOnly: 0,
  })
  expect(
    primaryMatch({ ...target, locator: 'Section 1' }, packet),
  ).toMatchObject({ page: false, primary: false, ready: false })
  expect(primaryMatch({ ...target, locator: 'Page 2' }, packet).page).toBe(
    false,
  )
  expect(
    primaryMatch(
      { ...target, quote: 'closed at 8 p.m. The council approved' },
      packet,
    ).page,
  ).toBe(false)
  expect(
    primaryMatch({ ...target, quote: 'The final result is unknown.' }, packet)
      .ready,
  ).toBe(false)
})
test('a cross reference in a context span does not establish an action', async () => {
  const { packet } = await fixture()
  const item = packet.items.find((i) => i.spans.some((s) => s.page === 2))!
  const first = packet.pages[0]
  const context = {
    page: 1,
    start: 0,
    end: first.text.length,
    role: 'context' as const,
  }
  const evidence = '[[Section 1]]\n' + first.text + '\n\n' + item.evidence
  const view = {
    ...packet,
    items: [{ ...item, evidence, spans: [context, ...item.spans] }],
  }
  // Remove the original first section from the comparison when the reader
  // puts both pages in a single unstructured item.
  const core = view.items[0].spans.filter((s) => s.page === 2)
  view.items[0].spans = [context, ...core]
  view.items[0].evidence =
    '[[Section 1]]\n' +
    first.text +
    '\n\n[[Section 2]]\n' +
    packet.pages[1].text
  expect(
    primaryMatch({ ...target, quote: first.text, locator: 'Section 1' }, view),
  ).toMatchObject({ page: true, primary: false, ready: false })
})
test('a held item preserves the text but cannot become evidence for publication', async () => {
  const { packet } = await fixture()
  const held = {
    ...packet,
    complete: false,
    items: packet.items.map((i) => ({
      ...i,
      status: 'held' as const,
      issues: ['signature_review'],
    })),
    issues: ['held_items'],
  }
  expect(primaryMatch(target, held)).toMatchObject({
    page: true,
    primary: true,
    ready: false,
    full: false,
  })
  expect(() => validatePacket(held, digest, slug)).toThrow(/boundaries/)
})
test('a secondary link is a lead until the exact bytes are independently confirmed', () => {
  const alias = 'https://www.records.example.gov/meeting/37#p2'
  expect(relation(target, { parish: target.parish }, { url: alias })).toBe(
    'possible_alias',
  )
  expect(
    relation(target, { parish: 'orleans-parish' }, { url }),
  ).toBeUndefined()
  expect(
    relation(
      target,
      { parish: target.parish },
      {
        url: alias,
        file: {
          digest,
          bytes: 123,
          contentType,
          checkedAt: at,
          finalUrl: alias,
        },
      },
    ),
  ).toBe('same_bytes')
  expect(
    relation(target, { parish: target.parish }, { url: url + '?revision=2' }),
  ).toBeUndefined()
})
test('baseline citations require the same parish and a public timestamp', () => {
  const d = {
    url,
    place: 'orleans-parish',
    matches: ['vote'],
    receipts: [
      {
        slug: 'r',
        matches: ['vote'],
        precise: true,
        publishedAt: 12 as number | null,
      },
    ],
  }
  const old = { ...baseline, records: [d] }
  expect(baselineFor(target, old)).toMatchObject({
    archiveText: false,
    preciseCitation: false,
  })
  d.place = target.parish
  d.receipts[0].publishedAt = null
  expect(baselineFor(target, old)).toMatchObject({
    archiveText: true,
    preciseCitation: false,
  })
  d.receipts[0].publishedAt = 12
  expect(baselineFor(target, old).preciseCitation).toBe(true)
  expect(() =>
    evaluate([target], '/unused', { ...old, sampleDigest: hash('changed') }),
  ).toThrow(/baseline/)
})
test.each([
  'date',
  'identity',
  'time',
  'label',
  'parish',
  'source',
  'title',
  'url',
  'revision',
  'kind',
])(
  'a %s mismatch cannot supply a missing reading from a replay',
  async (which) => {
    const base = await fixture(),
      second = await fixture()
    base.listing.entries = [baseEntry()]
    await base.save()
    const inspect = () =>
      evaluate([target], base.dir, baseline, second.dir).totals.ready
    expect(inspect()).toBe(1)
    if (which === 'date') second.entry.meetingDay = '2026-11-17'
    if (which === 'identity') second.entry.key = 'other'
    if (which === 'time') second.listing.checkedAt = day + 'T14:00:00Z'
    if (which === 'label') second.listing.label = 'Other'
    if (which === 'parish') second.listing.parish = 'orleans-parish'
    if (which === 'source') second.listing.sourceSlug = 'district'
    if (which === 'title') second.entry.title = 'Committee'
    if (which === 'url') second.entry.url += '?old'
    if (which === 'revision') second.entry.revisedDay = day
    if (which === 'kind') second.entry.recordKind = 'agenda'
    await second.save()
    expect(inspect()).toBe(0)
  },
)
test.each([
  'file',
  'metadata',
  'page',
  'locator',
  'item',
  'boundaries',
  'status',
  'spans',
])('fails a changed %s instead of scoring a tampered record', async (which) => {
  const { dir, reading, entry, packet, save } = await fixture()
  if (which === 'file')
    await writeFile(join(dir, 'objects', digest), 'incomplete')
  if (which === 'metadata') entry.ready = 404
  if (which === 'page') packet.pages[1].text = 'edited'
  if (which === 'locator') packet.pages[1].locator = 'Page 4'
  if (which === 'item') packet.items[0].evidence = 'edited'
  if (which === 'boundaries') packet.items[0].label = 'Another motion'
  if (which === 'status') packet.items[0].status = 'held'
  if (which === 'spans') packet.items[0].spans[0].role = 'context'
  await save()
  await writeFile(join(dir, 'objects', reading), JSON.stringify(packet))
  expect(() => evaluate([target], dir, baseline)).toThrow()
})
test('a failed check retains the last observation under a stable hash without claiming its discovery', async () => {
  const { dir, listing, save } = await fixture()
  const id = await retainObservation(dir, listing)
  expect(await retainObservation(dir, listing)).toBe(id)
  listing.entries = []
  listing.incomplete = true
  listing.previousCheck = id
  await save()
  expect(evaluate([target], dir, baseline).totals.discovered).toBe(0)
  const old = await readFile(join(dir, 'checks', id + '.json'))
  expect(hash(old)).toBe(id)
  expect(JSON.parse(old.toString()).entries).toHaveLength(1)
})
test('rechecking a listing carries proved readings only while preserving new dates and selection', async () => {
  const { dir, listing, entry } = await fixture()
  expect(sameListing(listing, { ...listing, label: 'Committee' })).toBe(false)
  const next = {
    ...baseEntry(),
    postedDay: day,
    meetingDay: '2026-12-18',
    selection: 'upcoming' as const,
  }
  await carryRead(dir, source, next, entry)
  expect(next).toMatchObject({
    reading: entry.reading,
    postedDay: day,
    meetingDay: '2026-12-18',
    selection: 'upcoming',
  })
  for (const change of [
    { key: 'changed' },
    { title: 'new' },
    { url: url + '?v2' },
    { status: 'excluded' as const },
  ]) {
    const other: Entry = { ...baseEntry(), ...change }
    await carryRead(dir, source, other, entry)
    expect(other.file).toBeUndefined()
  }
  await writeFile(join(dir, 'objects', digest), 'changed')
  const nextCheck = baseEntry()
  await carryRead(dir, source, nextCheck, entry)
  expect(nextCheck.status).toBe('pending')
})
test('the saved problem is a reason code without response text or a URL', () => {
  expect(problemCode('failed https://example.gov/doc?code=secret [403]')).toBe(
    'http_403',
  )
  expect(problemCode('bad page - secret')).toBe('partial')
  expect(problemCode('No dated records from the 2027 archive.')).toBe(
    'year_missing',
  )
  expect(problemCode('No matching documents.')).toBe('empty')
})
