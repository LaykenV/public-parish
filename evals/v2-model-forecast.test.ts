// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { inventoryItems, READER_VERSION } from '../convex/pipeline/segments'
import { EXTRACTION_PROMPT_VERSION } from '../convex/receipts/extractionPrompt'
import { REVIEW_PROMPT_VERSION } from '../convex/receipts/reviewPrompt'
import { snapshotName } from '../scripts/v2-evidence'
import { digest, LIMITS, ROLES } from './v2-model-budget'
import {
  launchListings,
  launchPlan,
  forecast,
  observedPrices,
} from './v2-model-forecast'
import type { PriorRun } from './v2-model-journal'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function journal(secondary = false): PriorRun {
  const packet = secondary ? 'followup' : 'normal'
  const events: PriorRun['events'] = [
    {
      event: 'start',
      limits: LIMITS,
      roles: ROLES,
      experiment: secondary ? 'psc-forced-primary-8000' : 'comparison',
      extraction: {
        version: EXTRACTION_PROMPT_VERSION,
        effort: 'low',
        tokens: secondary ? 8000 : 24000,
      },
      review: { version: REVIEW_PROMPT_VERSION, effort: 'high', tokens: 16000 },
    },
    { event: 'packet', packet, sha: 'ok' },
  ]
  const costs = secondary
    ? ([
        ['MODEL_PRIMARY', 200],
        ['MODEL_REVIEW', 20],
      ] as const)
    : ([
        ['MODEL_DECISION', 3],
        ['MODEL_STANDARD', 100],
        ['MODEL_REVIEW', 10],
      ] as const)
  let total = 0
  for (const [role, charge] of costs) {
    const remote = packet + role
    const model = ROLES[(role + '_ID') as keyof typeof ROLES]
    const data = {
      packet,
      arm: 'item',
      target: 'control',
      scope: 'sources',
      role,
      micros: 300,
      requestedModel: model,
      pricedModel: model,
    }
    events.push(
      { event: 'intent', ...data },
      { event: 'reserved', remote },
      { event: 'sent', remote },
      {
        event: 'settling',
        remote,
        ...data,
        chargedMicros: charge,
        outcome: 'success',
      },
      { event: 'settled', remote },
    )
    total += charge
  }
  events.push({
    event: 'finished',
    totals: {
      item: { billedMicros: total, calls: costs.length },
      document: { billedMicros: 0, calls: 0 },
    },
  })
  return { name: packet, events }
}

const dated = { postedDay: '2026-12-11' }
const unknown = { meetingDay: '2026-12-16', publishedDate: '2026-12-16' }
function manifest(
  entries: Record<string, unknown>[],
  day = '2026-12-17',
  partial = false,
) {
  const dir = mkdtempSync(join(tmpdir(), 'model-forecast-'))
  dirs.push(dir)
  for (const part of ['objects', 'listings']) mkdirSync(join(dir, part))
  const title = 'Public meeting'
  const sourceSlug = 'source'
  const file = {
    digest: digest('bytes'),
    bytes: 5,
    contentType: 'application/pdf',
  }
  const reading = snapshotName(file.digest, sourceSlug, title, file.contentType)
  const text =
    'The city council voted on the bike path. The motion passed by a vote of five to zero.'
  const pages = [
    {
      number: 1,
      locator: 'Page 1',
      text,
      digest: digest(text),
      method: 'ocr' as const,
      issues: [],
    },
  ]
  const { items } = inventoryItems(pages, sourceSlug, digest)
  writeFileSync(join(dir, 'objects', file.digest), 'bytes')
  writeFileSync(
    join(dir, 'objects', reading),
    JSON.stringify({
      readerVersion: READER_VERSION,
      digest: file.digest,
      complete: !partial,
      totalPages: 1,
      pages,
      items,
      issues: partial ? ['linked_attachment'] : [],
    }),
  )
  const listing = {
    asOfDay: day,
    readerVersion: READER_VERSION,
    sourceSlug,
    parish: 'orleans-parish',
    listingKey: 'source-1',
    label: 'Council',
    incomplete: true,
    entries: entries.map((e) => ({
      url: 'https://example.gov/a',
      title,
      reading,
      file,
      items: 1,
      pages: 1,
      ready: 1,
      ocr: 1,
      blockedPages: 0,
      selection: 'current',
      status: partial ? 'partial' : 'read',
      ...e,
    })),
  }
  writeFileSync(join(dir, 'listings', 'source-1.json'), JSON.stringify(listing))
  return dir
}

test('separates normal and 8k calls, counts one decision and one review, and leaves missing live routes unpriced', () => {
  const result = forecast(
    manifest([
      dated,
      dated,
      { ...unknown, url: 'https://example.gov/b' },
      { status: 'blocked' },
      { status: 'pending' },
      { status: 'excluded' },
    ]),
    [journal(), journal(true)],
  )
  expect(result.prices.itemMicros).toBe(333)
  expect(result.total).toMatchObject({
    listings: 1,
    incompleteListings: 1,
    selected: 5,
    pending: 1,
    blocked: 1,
    read: 3,
    readyItems: 3,
    heldItems: 0,
    ocrPages: 3,
    uniqueReadyItems: 2,
    explicitlyDatedItems: 1,
    sevenDays: 1,
    thirtyDays: 1,
    changedSincePrior: null,
    allReady: {
      items: 2,
      triageOnlyMicros: 6,
      standardPlusReviewMicros: 236,
      primaryPlusReviewMicros: null,
      experiment8000PlusReviewMicros: 436,
    },
  })
  expect(result.parishes[0].allReady).toEqual(result.sources[0].allReady)
})

test('uses seven and thirty inclusive Chicago days and leaves undated or future rows unprojected', () => {
  const entries = [
    { ...unknown },
    { postedDay: '2026-12-18' },
    { postedDay: '2026-11-17' },
    { revisedDay: '2026-11-18' },
    { postedDay: '2026-12-10' },
    dated,
  ]
  const result = forecast(
    manifest(
      entries.map((e, i) => ({ ...e, url: 'https://example.gov/' + i })),
    ),
    [journal()],
  )
  expect(result.total).toMatchObject({
    uniqueReadyItems: 6,
    explicitlyDatedItems: 4,
    sevenDays: 1,
    thirtyDays: 3,
  })
  const missing = forecast(manifest([unknown]), [])
  expect(missing.total.postedOrRevisedLast30).toBeNull()
  expect(missing.total.allReady?.triageOnlyMicros).toBeNull()
})

test('compares observed identities without treating a prior inventory as paid cache hits', () => {
  const previous = manifest([dated], '2026-12-16')
  const result = forecast(
    manifest([dated, { ...dated, selection: 'unresolved' }]),
    [journal()],
    previous,
  )
  expect(result.total.changedSincePrior?.items).toBe(1)
  expect(result.total.allReady?.items).toBe(2)
  expect(() => forecast(previous, [], previous)).toThrow(/earlier day/)
})

test('rejects stale snapshots, truncated journals and unrecognized prices', () => {
  expect(() => forecast(manifest([{ ready: 2 }]), [])).toThrow(/Inconsistent/)
  expect(() =>
    forecast(manifest([{ reading: '../untrusted.json' }]), []),
  ).toThrow(/Inconsistent/)
  const unfinished = journal()
  unfinished.events.pop()
  expect(() => observedPrices([unfinished])).toThrow(/Reconcile/)
  const altered = journal()
  altered.events.find((e) => e.event === 'settling')!.pricedModel = 'other'
  expect(() => observedPrices([altered])).toThrow(/Unrecognized/)
})

test('rolling inventory can count stale summaries separately without pricing the stale files', () => {
  const result = forecast(
    manifest([{ ready: 2 }, dated]),
    [journal()],
    undefined,
    true,
  )
  expect(result.total).toMatchObject({
    staleSnapshots: 1,
    read: 1,
    selected: 2,
    uniqueReadyItems: 1,
    changedItems: null,
  })
  expect(() =>
    forecast(manifest([{ reading: '../untrusted.json' }]), [], undefined, true),
  ).toThrow(/Inconsistent/)
})

test('the same whitelist drives the printed plan and the backfill worksheet', () => {
  const plan = launchPlan()
  expect(plan.sourceCount).toBe(188)
  expect(plan.listingCount).toBe(237)
  expect(plan.jurisdictions).toHaveLength(14)
  expect(
    plan.sources.flatMap((s) => s.checks.map((c) => c.listingKey)),
  ).toEqual([...launchListings().keys()])
  expect(plan.scopeHash).toMatch(/^[a-f0-9]{64}$/)
})
test('omits retired files, flags renamed listings and charges nothing on a partial read', () => {
  const dir = manifest([dated], '2026-12-17', true)
  const data = {
    listingKey: 'source-1',
    sourceSlug: 'source',
    label: 'Council',
    parish: 'orleans-parish' as const,
    intervalMs: 21600000,
  }
  const scope = new Map([
    ['source-1', data],
    ['moved', { ...data, listingKey: 'moved' }],
  ])
  writeFileSync(
    join(dir, 'listings', 'moved.json'),
    JSON.stringify({ ...data, listingKey: 'moved', label: 'A new committee' }),
  )
  writeFileSync(
    join(dir, 'listings', 'retired.json'),
    'An obsolete file must not be opened',
  )
  const r = forecast(dir, [journal()], undefined, false, scope)
  expect(r.missingListings).toEqual(['moved'])
  expect(r.total).toMatchObject({
    listings: 1,
    partial: 1,
    readyItems: 1,
    waitingForCompleteRead: 1,
    uniqueReadyItems: 0,
    allReady: null,
  })
})
test('a replaced original cannot earn evidence or a price', () => {
  const dir = manifest([dated])
  writeFileSync(join(dir, 'objects', digest('bytes')), 'wrong')
  expect(() => forecast(dir, [journal()])).toThrow(/Inconsistent/)
  expect(forecast(dir, [journal()], undefined, true).total).toMatchObject({
    staleSnapshots: 1,
    read: 0,
    uniqueReadyItems: 0,
  })
})

test('undated and context archives stay archive_only in forecast unless explicitly opted in', () => {
  const dir = manifest([
    dated,
    { selection: 'undated', url: 'https://example.gov/archive-1' },
    { selection: 'context', url: 'https://example.gov/context-1' },
  ])
  const tightened = forecast(dir, [journal()])
  expect(tightened.total).toMatchObject({
    read: 3,
    undated: 1,
    readyItems: 3,
    archiveOnlyItems: 2,
    uniqueReadyItems: 1,
    allReady: { items: 1, triageOnlyMicros: 3 },
  })
  const withUndated = forecast(dir, [journal()], undefined, false, undefined, {
    includeUndated: true,
  })
  expect(withUndated.total).toMatchObject({
    archiveOnlyItems: 1,
    uniqueReadyItems: 2,
    allReady: { items: 2, triageOnlyMicros: 6 },
  })
  const withBoth = forecast(dir, [journal()], undefined, false, undefined, {
    includeUndated: true,
    includeContext: true,
  })
  expect(withBoth.total).toMatchObject({
    archiveOnlyItems: 0,
    uniqueReadyItems: 3,
    allReady: { items: 3, triageOnlyMicros: 9 },
  })
})
