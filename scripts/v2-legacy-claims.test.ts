// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { configuration, listingInfo } from '../convex/pipeline/catalog'
import { claims } from '../convex/pipeline/historyLegacy'
import { authority, officialKey } from '../convex/pipeline/policy'
import { assembleEvidence, READER_VERSION } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import { hash } from './v2-evidence'
import {
  scan,
  comparePasses,
  project,
  validateSnapshot,
} from './v2-legacy-claims-archive'
import type { Citation, Published } from './v2-legacy-claims-archive'
import {
  activeIndex,
  comparedListings,
  openDocument,
  resolveDocument,
  sameReading,
} from './v2-legacy-claims-cache'
import {
  compareReceipt,
  locate,
  scope,
  sampleFor,
} from './v2-legacy-claims-compare'
import { commonPassages } from './v2-legacy-claims-drafts'
import type { Draft } from './v2-legacy-claims-drafts'
import type { Listing } from './v2-manifest'

const asOfDay = '2026-12-17'
const mark = Date.parse(asOfDay + 'T14:00:00Z')
const url = 'https://hammond.org/wp-content/uploads/2026/12/example.pdf'
const sourceSlug = 'hammond-council'
const sourceId = 'source-one',
  documentId = 'document-one'
const subject =
  'Public hearing on rezoning the old freight yard under municipal ordinance number 828.'
const second =
  'The council will consider a separate drainage project near the north river bank.'
const cite = (quote: string, page = 1) => ({
  quote,
  url,
  pageOrSection: 'Page ' + page,
})
const info = {
  sourceId,
  documentId,
  sourceSlug,
  document: {
    url,
    contentHash: hash('archived text'),
    sourceMatches: true,
    fetchedAt: Date.parse('2026-12-05T15:00:00Z'),
    publishedDate: '2026-12-04',
    stored: true,
    truncated: false,
    method: null,
  },
}
function receipt(
  id = 'one',
  citations: Citation[] = [cite(subject)],
): Published {
  return {
    id,
    slug: 'legacy-' + id,
    sourceId,
    documentId,
    jurisdictionSlug: 'tangipahoa-parish',
    category: 'zoning',
    publishedAt: Date.parse('2026-12-06T15:00:00Z'),
    headline: 'Freight terminal zoning hearing',
    plainEnglishSummary: 'The council scheduled a hearing.',
    tldrBullets: [subject, second],
    status: 'upcoming_vote',
    moneyImpact: { summary: 'No amount specified.' },
    nextDeadline: { date: '2026-12-16', action: 'Attend the hearing.' },
    citations,
  }
}
function packet(texts: string[]): PacketReading {
  const pages = texts.map((text, i) => ({
    number: i + 1,
    locator: 'Page ' + (i + 1),
    text,
    digest: hash(text),
    issues: [],
    method: 'native' as const,
  }))
  return {
    readerVersion: READER_VERSION,
    digest: hash(texts.join('\f')),
    complete: true,
    totalPages: pages.length,
    pages,
    issues: [],
    items: pages.map(({ number, text }) => {
      const spans = [
        { role: 'item' as const, page: number, start: 0, end: text.length },
      ]
      const evidence = assembleEvidence(pages, spans)
      return {
        ordinal: number,
        label: 'Motion ' + number,
        kind: 'item',
        status: 'ready',
        spans,
        evidence,
        digest: hash(evidence),
        fingerprint: hash('pt' + number),
        issues: [],
      }
    }),
  }
}
function listing(reading: PacketReading): Listing {
  const config = configuration(sourceSlug)
  const { listingKey, label } = listingInfo(config)[0]
  const data = {
    title: 'Council proceedings',
    url,
    recordKind: 'minutes' as const,
  }
  const key = hash(officialKey(data, authority(sourceSlug, listingKey, data)))
  return {
    listingKey,
    label,
    sourceSlug,
    asOfDay,
    readerVersion: READER_VERSION,
    startedAt: new Date(mark).toISOString(),
    checkedAt: new Date(mark + 1).toISOString(),
    incomplete: false,
    parish: config.jurisdictionSlug,
    entries: [
      {
        ...data,
        key,
        status: 'read',
        selection: 'current',
        pages: reading.totalPages,
        items: reading.items.length,
        file: {
          digest: reading.digest,
          bytes: Buffer.byteLength(reading.pages.map((p) => p.text).join('\f')),
          contentType: 'text/plain',
          checkedAt: new Date(mark).toISOString(),
          finalUrl: url,
        },
        reading:
          [reading.digest, sourceSlug, READER_VERSION].join('-') + '.json',
      },
    ],
  }
}
function loaded(
  p: PacketReading,
  revisedDay?: string,
): Extract<
  Awaited<ReturnType<typeof openDocument>>,
  { packet: PacketReading }
> {
  const l = listing(p)
  const entry = l.entries[0]
  entry.revisedDay = revisedDay
  return {
    packet: p,
    condition: 'same_source',
    kind: 'active',
    hit: { listing: l, entry },
    observations: [],
    textComparison: 'same_text',
    readingSha256: hash(JSON.stringify(p)),
    legacyTextSha256: info.document.contentHash,
  }
}
function draft(ordinal: number, quote: string): Draft {
  return {
    id: 'proposal-' + ordinal,
    capture: 'fixture',
    ordinal,
    label: 'Motion ' + ordinal,
    fields: [
      { key: 'headline', text: 'Revised headline' },
      { key: 'status', text: 'upcoming_vote' },
    ],
    citations: [cite(quote, ordinal)],
    omittedBullets: [],
  }
}
beforeEach(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('offline only')
    }),
  ),
)
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

function archived(data: Published[], now = mark, newer = 0) {
  const queries: string[] = []
  const snapshot = scan((query) => {
    queries.push(query)
    if (queries.length === 1)
      return {
        watermark: mark,
        checkedAt: now,
        rows: [],
        newer,
        isDone: false,
        continueCursor: 'second',
      }
    if (queries.length === 2)
      return {
        watermark: mark,
        checkedAt: now + 1,
        rows: data,
        newer: 0,
        isDone: true,
        continueCursor: '',
      }
    return { checkedAt: now + 2, rows: [info] }
  }, mark)
  return { snapshot, queries }
}
test('one publication inventory includes old shared links, follows empty pages and reads one metadata row per document', () => {
  const a = receipt(),
    b = receipt('two')
  a.publishedAt = 1
  const { snapshot, queries } = archived([b, a])
  expect(queries).toHaveLength(3)
  expect(queries[0]).toContain(
    'by_reviewState_and_jurisdictionSlug_and_publishedAt',
  )
  expect(queries[0]).toContain('q.eq("reviewState","verified")')
  expect(queries[0]).toContain('Number.isFinite(r.publishedAt)')
  expect(queries[0]).toContain('r.publishedAt<=at')
  expect(queries[1]).toContain('cursor:"second"')
  expect(queries[2]).toContain('!published(r,')
  expect(queries[2]).toContain('sourceDocuments')
  expect(queries.join()).not.toMatch(
    /\b(?:patch|insert|delete|replace|runMutation|runAction|reviewNotes|trackerIds|extractedText|reparsedText|subscriber|emailDeliveries)\b/,
  )
  expect(snapshot).toMatchObject({
    queries: 3,
    documents: 1,
    firstLookup: mark,
    lastLookup: mark + 2,
    earliestPublication: 1,
    latestPublication: b.publishedAt,
  })
  expect(snapshot.rows.map((r) => r.id)).toEqual(['one', 'two'])
  expect(
    snapshot.rows[0].claims.map(({ key, text }) => ({ key, text })),
  ).toEqual(claims(a))
  expect(snapshot.rows[0].claims[0].digest).not.toBe(
    snapshot.rows[1].claims[0].digest,
  )
})
test('a dangling document keeps the verified link and all factual claims', () => {
  const row = receipt()
  const snapshot = scan((query) =>
    query.includes('sourceDocuments')
      ? {
          checkedAt: mark,
          rows: [{ sourceId, documentId, sourceSlug: null, document: null }],
        }
      : {
          watermark: mark,
          checkedAt: mark,
          rows: [row],
          newer: 0,
          isDone: true,
        },
  )
  expect(snapshot.rows[0].document).toBeNull()
  expect(snapshot.rows[0].claims.length).toBe(claims(row).length)
  const index = {
    byUrl: new Map(),
    seen: new Map(),
    digest: 'empty',
    files: 0,
    ignored: 0,
  }
  expect(resolveDocument(snapshot.rows[0], index).condition).toBe(
    'metadata_unavailable',
  )
})
test('a repeated watermark distinguishes old edits, later publications and new or removed historical IDs', () => {
  const first = archived([receipt(), receipt('two')]).snapshot
  const stable = archived([receipt('two'), receipt()], mark + 50, 1).snapshot
  expect(comparePasses(first, stable)).toMatchObject({
    stable: true,
    afterWatermark: 1,
  })
  const changed = archived(
    [{ ...receipt(), headline: 'Updated' }, receipt('three')],
    mark + 100,
  ).snapshot
  expect(comparePasses(first, changed)).toMatchObject({
    stable: false,
    removed: ['two'],
    changed: ['one'],
    added: ['three'],
  })
  expect(() =>
    comparePasses(first, { ...stable, watermark: mark + 1 }),
  ).toThrow('different_watermark')
  changed.rows[0].claims.pop()
  expect(() => validateSnapshot(changed)).toThrow('snapshot_changed')
  expect(() => archived([receipt(), receipt()])).toThrow('invalid_publication')
  expect(() => archived([{ ...receipt(), publishedAt: mark + 100 }])).toThrow(
    'invalid_publication',
  )
  expect(() =>
    scan(() => ({
      rows: [],
      checkedAt: mark,
      watermark: mark,
      newer: 0,
      isDone: false,
      continueCursor: 'same',
    })),
  ).toThrow('incomplete_pagination')
})
test('a digest binds the exact field to its ID, publication, locator, source reading and spending pointer', () => {
  const row = receipt('spent', [
    cite('$700 for staff'),
    cite('$700 for materials'),
  ])
  row.moneyImpact = {
    summary: '$700',
    amountUsd: 700,
    items: [{ label: 'Materials', amount: '$700', citationIndex: 1 }],
  }
  const first = project(row, info)
  const value = first.claims.find((c) => c.key === 'money.0')!
  expect(value).toMatchObject({ citationIndex: 1, text: '$700 Materials' })
  row.moneyImpact.items![0].citationIndex = 0
  expect(
    project(row, info).claims.find((c) => c.key === value.key)?.digest,
  ).not.toBe(value.digest)
  const alternate = project(row, {
    ...info,
    document: { ...info.document, contentHash: hash('changed') },
  })
  expect(alternate.claims[0].digest).not.toBe(first.claims[0].digest)
  row.citations[0].pageOrSection = 'Page 2'
  expect(project(row, info).claims[0].digest).not.toBe(first.claims[0].digest)
})

test('a printed page stays distinct from a lead, a moved quote, an obscured page or duplication', () => {
  const p = packet(['Opening session.', subject, second + ' ' + second])
  const s = scope(p)
  const exact = locate(cite(subject, 2), 0, url, s)
  expect(exact).toMatchObject({
    state: 'exact',
    occurrences: 1,
    matches: [
      {
        locator: 'Page 2',
        pageSha256: hash(subject),
        foldedStart: 0,
        primaryItems: [2],
      },
    ],
  })
  expect(locate(cite(subject), 0, url, s).state).toBe('other_page')
  expect(locate(cite(subject, 4), 0, url, s).state).toBe('locator_absent')
  expect(locate(cite(second, 3), 0, url, s).state).toBe('ambiguous')
  expect(
    locate({ ...cite(subject), pageOrSection: 'Not stated' }, 0, url, s).state,
  ).toBe('page_lead')
  expect(locate(cite(subject), 0, url + '?other', s).state).toBe('foreign_url')
  p.complete = false
  p.pages[1].method = 'blocked'
  expect(locate(cite(subject, 2), 0, url, scope(p)).state).toBe('unknown')
  const long = scope(packet(Array.from({ length: 20 }, () => subject)))
  expect(locate(cite(subject, 19), 0, url, long).state).toBe('exact')
})
test('word boundaries and page boundaries prevent a false amount or compound quote', () => {
  const p = packet([
    'Council approved the -$1,200,000 figure.',
    'Then closed the meeting.',
  ])
  expect(locate(cite('$1,200,000'), 0, url, scope(p)).state).toBe('not_found')
  expect(locate(cite('figure. Then closed'), 0, url, scope(p)).state).toBe(
    'not_found',
  )
  const bank = packet(['Routing number 123456789. ' + subject])
  expect(scope(bank).complete).toBe(false)
  expect(locate(cite(subject), 0, url, scope(bank)).state).toBe('unknown')
})
test('a unique table cell supplies a lead while the full original quote still fails', () => {
  const prior = {
    ...cite('| Exhibit 7 | ' + subject + ' | Section A |'),
    pageOrSection: 'Not stated',
  }
  const located = locate(prior, 0, url, scope(packet([subject])))
  expect(located).toMatchObject({
    state: 'not_found',
    occurrences: 0,
    cells: [{ cell: subject, locator: 'Page 1' }],
  })
  expect(
    locate(prior, 0, url, scope(packet([subject, subject]))).cells,
  ).toBeUndefined()
})
test('source changes, unresolved original coverage, missing fields and unsupported links remain separate', () => {
  const p = packet([subject])
  const row = project(receipt(), info)
  const original = loaded(p)
  const checked = (source: typeof original, drafts: Draft[] = []) =>
    compareReceipt(row, source, drafts, [], asOfDay, scope(p))
  expect(checked(original).claims[0].state).toBe('needs_review')
  expect(
    checked({ ...original, textComparison: 'changed_text' }).claims[0].state,
  ).toBe('changed')
  expect(
    checked({ ...original, condition: 'other_source' }, [draft(1, subject)])
      .candidates,
  ).toHaveLength(0)
  expect(
    checked({ ...original, condition: 'other_source' }).claims[0].state,
  ).toBe('mismatch')
  expect(
    checked({ ...original, condition: 'not_listed' }).claims[0].state,
  ).toBe('missing')
  expect(
    checked({ ...original, condition: 'listing_unknown' }).claims[0].state,
  ).toBe('unknown')
  const checkedDraft = checked(original, [draft(1, subject)])
  expect(checkedDraft.claims.find((c) => c.key === 'headline')).toMatchObject({
    state: 'changed',
    comparisons: [{ comparison: 'different_text' }],
  })
  expect(checkedDraft.claims.find((c) => c.key === 'amount')).toBeUndefined()
  expect(checkedDraft.claims.find((c) => c.key === 'date')).toMatchObject({
    state: 'missing',
    comparisons: [{ comparison: 'field_missing' }],
  })
  expect(checkedDraft.claims.find((c) => c.key === 'status')).toMatchObject({
    state: 'needs_review',
    comparisons: [{ comparison: 'same_text' }],
  })
  expect(checkedDraft.approved).toBe(false)
})

test('a later revision must explicitly change the old date in the same anchored motion', () => {
  const row = project(receipt(), info)
  const notice =
    'The public hearing previously scheduled for December 16, 2026 has been postponed.'
  const check = (texts: string[], revision = '2026-12-09') => {
    const p = packet(texts)
    const result = compareReceipt(
      row,
      loaded(p, revision),
      [],
      [],
      asOfDay,
      scope(p),
    )
    expect(result.checkOutcome).toBe(true)
    expect(result.approved).toBe(false)
    return result.claims.find((c) => c.key === 'date')
  }
  expect(check([subject + ' ' + notice])).toMatchObject({
    state: 'superseded',
    schedule: { locator: 'Page 1', ordinal: 1 },
  })
  expect(check([subject, notice])?.state).not.toBe('superseded')
  expect(check([subject + ' ' + notice], '2026-12-04')?.state).not.toBe(
    'superseded',
  )
  expect(check([subject + ' ' + notice.replace('16', '15')])?.state).not.toBe(
    'superseded',
  )
  expect(
    check([subject + ' ' + notice.replace('postponed', 'not postponed')])
      ?.state,
  ).not.toBe('superseded')
  expect(check([subject])?.state).not.toBe('superseded')
})

test('a shared vote, same docket caption or a different motion cannot stand in for a shared passage', () => {
  const caption =
    'U-37882 - Utility Company, LLC, ex parte. In re: Application for certification of generation.'
  const ayes = 'AYES: Member One, Member Two and Member Three.'
  const row = project(
    receipt('example', [cite(caption), cite(ayes), cite(subject)]),
    info,
  )
  const p = packet([[caption, ayes, subject].join('\n'), second])
  expect(commonPassages(row, p, draft(1, caption))).toEqual([])
  expect(commonPassages(row, p, draft(1, ayes))).toEqual([])
  expect(commonPassages(row, p, draft(2, second))).toEqual([])
  expect(
    commonPassages(row, packet([subject, subject]), draft(1, subject)),
  ).toEqual([])
  const onlyContext = packet([subject])
  onlyContext.items[0].spans[0].role = 'context'
  expect(commonPassages(row, onlyContext, draft(1, subject))).toEqual([])
  expect(commonPassages(row, p, draft(1, subject))).toHaveLength(1)
})
test('two motions on one old link preserve its claims once and require explicit assignment', () => {
  const p = packet([subject, second])
  const row = project(
    receipt('combined', [cite(subject), cite(second, 2)]),
    info,
  )
  const result = compareReceipt(
    row,
    loaded(p),
    [draft(1, subject), draft(2, second)],
    [],
    asOfDay,
    scope(p),
  )
  expect(result.candidates.map((d) => d.shared[0].oldIndex)).toEqual([0, 1])
  expect(result.claims).toHaveLength(row.claims.length)
  expect(
    result.claims.every(
      (c) => c.reason === 'multiple_motions' && !c.comparisons.length,
    ),
  ).toBe(true)
  expect(result.approved).toBe(false)
})

test('the independent check requires the actual parish, URL, quotation and locator and reports changed bytes', () => {
  const p = packet([subject])
  const row = project(receipt(), info)
  const example = {
    id: 'fixture',
    parish: row.jurisdictionSlug,
    url,
    date: asOfDay,
    body: 'Council',
    locator: 'Page 1, item 1',
    quote: subject,
    action: 'Test hearing.',
    stage: 'hearing',
    sha256: p.digest,
  }
  const matched = sampleFor(
    row,
    [
      example,
      { ...example, parish: 'other' },
      { ...example, url: url + '/other' },
    ],
    p,
  )
  expect(matched).toHaveLength(1)
  expect(matched[0]).toMatchObject({
    exact: [0],
    byteMatch: true,
    current: { ready: true },
  })
  expect(
    sampleFor(row, [{ ...example, locator: 'Page 2' }], p)[0].exact,
  ).toEqual([])
  expect(
    sampleFor(row, [{ ...example, sha256: hash('other') }], p)[0].byteMatch,
  ).toBe(false)
})

test('a local read checks active listing identity, original bytes, page hashes, item spans and concurrent edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'legacy-test-'))
  try {
    const p = packet([subject])
    const l = listing(p)
    const row = project(receipt(), info)
    await mkdir(join(dir, 'listings'))
    await mkdir(join(dir, 'objects'))
    const listFile = join(dir, 'listings', l.listingKey + '.json')
    const raw = join(dir, 'objects', p.digest)
    const reading = join(dir, 'objects', l.entries[0].reading!)
    await writeFile(listFile, JSON.stringify(l))
    await writeFile(raw, subject)
    await writeFile(reading, JSON.stringify(p))
    const index = activeIndex(dir, asOfDay)
    const result = await openDocument(row, index, dir)
    expect(result).toMatchObject({
      condition: 'same_source',
      textComparison: 'unknown_method',
      kind: 'active',
    })
    if (!result.hit) throw new Error('missing_test_hit')
    expect(sameReading(result.hit, dir, result.readingSha256)).toBe(true)
    l.incomplete = true
    await writeFile(listFile, JSON.stringify(l))
    expect(comparedListings(activeIndex(dir, asOfDay), [row])).not.toBe(
      comparedListings(index, [row]),
    )
    p.items[0].spans[0].end--
    await writeFile(reading, JSON.stringify(p))
    expect((await openDocument(row, index, dir)).condition).toBe(
      'invalid_reading',
    )
    p.items[0].spans[0].end++
    p.pages[0].text = 'Different text'
    await writeFile(reading, JSON.stringify(p))
    expect(sameReading(result.hit, dir, result.readingSha256)).toBe(false)
    await writeFile(reading, JSON.stringify(packet([subject])))
    await writeFile(raw, 'altered')
    expect((await openDocument(row, index, dir)).condition).toBe(
      'invalid_reading',
    )
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('deadline checks follow Chicago days and distinguish a late publication from a later outcome check', () => {
  const row = receipt()
  // 05:59 UTC is still the previous day in Louisiana in December.
  row.publishedAt = Date.parse('2026-12-17T05:59:00Z')
  const p = packet([subject])
  const check = () =>
    compareReceipt(project(row, info), loaded(p), [], [], asOfDay, scope(p))
  expect(check()).toMatchObject({
    upcoming: true,
    checkOutcome: true,
    deadlineBeforePublication: false,
  })
  row.publishedAt += 60000
  expect(check()).toMatchObject({
    upcoming: true,
    checkOutcome: true,
    deadlineBeforePublication: true,
  })
  row.status = 'approved'
  expect(check()).toMatchObject({
    upcoming: false,
    checkOutcome: false,
    deadlineBeforePublication: false,
  })
})
