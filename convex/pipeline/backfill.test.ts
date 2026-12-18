// @vitest-environment node
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { MutationCtx } from '../_generated/server'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import {
  cleanDraft,
  TEST_DOCUMENT_TEXT,
} from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { legacyListing } from './backfill'
import { configuration } from './catalog'

const { queue, archive, backfill } = internal.pipeline
const generation = 'restore-pilot'
const args = { generation }
const now = Date.parse('2026-12-17T17:00:00Z')
const url = 'https://lpsc.louisiana.gov/docs/record-'
const sourceSlug = 'lpsc'
const start = { ...args, mode: 'backfill' as const, sourceSlugs: [sourceSlug] }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
})
afterEach(() => vi.useRealTimers())
async function addDocument(
  ctx: MutationCtx,
  n: number,
  day?: string,
  notice = false,
  offSite = false,
) {
  const cfg = configuration(sourceSlug)
  const {
    slug,
    name,
    jurisdictionSlug,
    category,
    rootUrl,
    allowedHosts,
    cadenceHours,
  } = cfg
  const row = await ctx.db
    .query('sources')
    .withIndex('by_slug', (q) => q.eq('slug', sourceSlug))
    .unique()
  const sourceId = row
    ? row._id
    : await ctx.db.insert('sources', {
        slug,
        name,
        jurisdictionSlug,
        category,
        rootUrl,
        allowedHosts,
        cadenceHours,
        status: 'active',
        adapterType: 'html',
      })
  const doc = {
    url: (offSite ? 'https://example.org/' : url) + n + '.pdf',
    title: 'Official agenda',
    publishedDate: day,
  }
  const documentId = await ctx.db.insert('sourceDocuments', {
    ...doc,
    sourceId,
    status: 'extracted',
    fetchedAt: now,
    extractedText: TEST_DOCUMENT_TEXT,
    extractedTextTruncated: true,
    contentHash: 'old-text-' + n,
  })
  if (notice) {
    const receipt = reviewedFields(
      { ...doc, text: TEST_DOCUMENT_TEXT, sourceName: name, jurisdictionSlug },
      cleanDraft({
        status: 'upcoming_vote',
        nextDeadline: { action: 'Test hearing', date: '2026-02-01' },
      }),
      'google/gemini-4-neon',
      {
        reviewModel: 'meta/muse-ember-1.1',
        decision: {
          reviewState: 'verified',
          reviewNotes: 'Fixture',
          heat: enforceHeatBand(30, []),
        },
      },
    )
    await ctx.db.insert('receipts', {
      ...receipt,
      slug: 'receipt-' + n,
      sourceId,
      documentId,
      publishedAt: now,
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
  }
  return doc
}

test('catch-up includes an intervening notice, retains legacy evidence and queues each unresolved URL once', async () => {
  const t = convexTest(schema, modules)
  const docs = await t.run(async (ctx) => [
    await addDocument(ctx, 1, '2026-12-16'),
    await addDocument(ctx, 2, '2026-02-01', true),
    await addDocument(ctx, 3, '2026-02-01'),
    await addDocument(ctx, 4),
    await addDocument(ctx, 5, '2026-10-30'),
    await addDocument(ctx, 6, '2026-12-22'),
    await addDocument(ctx, 7, undefined, false, true),
  ])
  vi.setSystemTime(now + 1000)
  await t.mutation(queue.start, start)
  await t.mutation(queue.planDue, args)
  const ticket = (await t.mutation(queue.claimNext, args))!
  await t.mutation(archive.discoverBatch, {
    ...ticket,
    documents: docs.slice(0, 3),
    last: true,
    incomplete: false,
  })
  const mark = await t.mutation(backfill.begin, args)
  expect(mark).toMatchObject({ scanned: 0, pass: 1, through: now + 1000 })
  const first = { ...args, pass: 1 }
  expect((await t.mutation(backfill.advance, first)).scanned).toBe(5)
  vi.setSystemTime(now + 2000)
  await t.run((ctx) => addDocument(ctx, 8, '2026-12-17'))
  expect(
    (await t.mutation(backfill.begin, { ...args, catchUp: true })).scanned,
  ).toBe(5)
  const finished = await t.mutation(backfill.advance, first)
  expect(finished).toMatchObject({
    scanned: 7,
    matched: 1,
    queued: 4,
    held: 1,
    missingOriginal: 7,
    outside: 1,
    undated: 2,
  })
  expect(await t.mutation(backfill.advance, first)).toEqual(finished)
  const next = await t.mutation(backfill.begin, { ...args, catchUp: true })
  expect(next.pass).toBe(2)
  await expect(t.mutation(backfill.advance, first)).rejects.toThrow(/pass/)
  const second = { ...args, pass: 2 }
  await t.mutation(backfill.advance, second)
  expect(await t.mutation(backfill.advance, second)).toMatchObject({
    scanned: 8,
    matched: 5,
    queued: 1,
    held: 1,
    outside: 1,
  })
  const readings = await t.query(backfill.inventory, {
    generation,
    paginationOpts: { numItems: 30, cursor: null },
  })
  expect(readings.page).toHaveLength(8)
  expect(readings.page.find((e) => e.unresolved)?.selection).toBe('unresolved')
  expect(readings.page.find((e) => e.status === 'held')?.reason).toBe(
    'unsupported_legacy_url',
  )
  const check = await t.run(async (ctx) => ({
    jobs: await ctx.db.query('pipelineJobs').take(30),
    receipts: await ctx.db.query('receipts').take(10),
    documents: await ctx.db.query('sourceDocuments').take(10),
    mail: await ctx.db.query('emailDeliveries').first(),
  }))
  expect(check.jobs.filter((j) => j.stage === 'fetch')).toHaveLength(6)
  expect(check.receipts.map((r) => r.slug)).toEqual(['receipt-2'])
  expect(check.documents).toHaveLength(8)
  expect(
    check.documents.every((d) => d.extractedText === TEST_DOCUMENT_TEXT),
  ).toBe(true)
  expect(check.mail).toBeNull()
})
test('only active shadow and backfill runs can import from an existing archive', async () => {
  const t = convexTest(schema, modules)
  await t.mutation(queue.start, { ...start, mode: 'replay' })
  await expect(t.mutation(backfill.begin, args)).rejects.toThrow(/running/)
  await expect(
    t.mutation(queue.setState, { generation, state: 'sealed' }),
  ).rejects.toThrow(/empty inventory/)
})
test('resolve only unambiguous legacy bodies on shared source slugs', () => {
  const assign = (slug: string, href: string, title: string) =>
    legacyListing(configuration(slug), { url: href, title })
  expect(assign('rapides-parish', 'https://rppj.com/abc', 'test')).toBe(
    'rapides-parish:1',
  )
  expect(
    assign('rapides-parish', 'https://cityofalexandriala.com/a', 'test'),
  ).toBe('rapides-parish:0')
  expect(
    assign('east-baton-rouge-parish', 'https://www.brla.gov/a', 'New agenda'),
  ).toBeNull()
  expect(
    assign(
      'east-baton-rouge-parish',
      'https://www.brla.gov/a',
      'Planning Commission',
    ),
  ).toBe('east-baton-rouge-parish:1')
  expect(
    assign(
      'lafayette-parish',
      'https://apps.lafayettela.gov/obcouncil/api/Document/1/',
      'item',
    ),
  ).toBe('lafayette-parish:0')
})

test('a multi-day backfill refreshes both cutoffs and cannot seal on yesterday’s listing', async () => {
  const t = convexTest(schema, modules)
  vi.setSystemTime(now)
  await t.mutation(queue.start, start)
  const initial = await t.mutation(backfill.begin, args)
  await t.mutation(backfill.advance, { ...args, pass: initial.pass })
  await t.run(async (ctx) => {
    const rows = await ctx.db.query('pipelineListings').collect()
    for (const row of rows)
      await ctx.db.patch('pipelineListings', row._id, {
        lastAttemptAt: now,
        lastCompleteAt: now,
        lastSuccessAt: now,
        nextAt: Number.MAX_SAFE_INTEGER,
      })
  })
  const request = {
    ...args,
    expectedDay: '2026-12-17',
    expectedPass: initial.pass,
  }
  vi.setSystemTime(Date.parse('2026-12-18T06:01:00Z'))
  const next = await t.mutation(backfill.refreshWindow, request)
  expect(next.pass).toBe(2)
  expect(next.through).toBeGreaterThan(initial.through)
  expect(next.completedAt).toBeUndefined()
  await t.mutation(backfill.advance, { ...args, pass: 2 })
  await expect(t.mutation(backfill.refreshWindow, request)).rejects.toThrow(
    /latest completed/,
  )
  await expect(
    t.mutation(queue.setState, { ...args, state: 'sealed' }),
  ).rejects.toThrow()
  const run = await t.run((ctx) => ctx.db.query('pipelineGenerations').unique())
  expect(run).toMatchObject({
    asOfDay: '2026-12-18',
    automatic: false,
    allowPaid: false,
  })
  const due = await t.mutation(queue.planDue, args)
  expect(due.scheduled).toBeGreaterThan(0)
  expect((await t.mutation(queue.planDue, args)).scheduled).toBe(0)
  await expect(
    t.mutation(backfill.refreshWindow, {
      ...request,
      expectedPass: 2,
      expectedDay: '2026-12-18',
    }),
  ).rejects.toThrow(/Drain/)
  expect(
    await t.run((ctx) => ctx.db.query('pipelineWatermarks').unique()),
  ).toMatchObject({ pass: 2 })
})
test('an archive refresh cannot change a replay or shadow or interrupt a partial import', async () => {
  for (const mode of ['replay', 'shadow', 'backfill'] as const) {
    const t = convexTest(schema, modules)
    vi.setSystemTime(now)
    await t.mutation(queue.start, { ...start, mode })
    if (mode !== 'replay') await t.mutation(backfill.begin, args)
    await expect(
      t.mutation(backfill.refreshWindow, {
        ...args,
        expectedDay: '2026-12-17',
        expectedPass: 1,
      }),
    ).rejects.toThrow()
    expect(
      await t.run((ctx) => ctx.db.query('pipelineGenerations').unique()),
    ).toMatchObject({ asOfDay: '2026-12-17' })
  }
})

test('bounded inventory batches resume, reject stale passes and stop at the watermark', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (let i = 0; i < 14; i++) await addDocument(ctx, i, '2026-01-01')
  })
  vi.setSystemTime(now + 1000)
  await t.mutation(queue.start, start)
  const first = await t.mutation(backfill.begin, args)
  const progress = (limit?: number) =>
    t.action(internal.pipeline.progress.inventory, {
      generation,
      pass: first.pass,
      limit,
    })
  for (const limit of [0, 0.5, 21])
    await expect(progress(limit)).rejects.toThrow('1 and 20')
  expect((await t.mutation(backfill.begin, args)).scanned).toBe(0)
  expect(await progress(2)).toMatchObject({ scanned: 10, pass: 1 })
  const finished = await progress()
  expect(finished).toMatchObject({ scanned: 14, pass: 1, outside: 14 })
  expect(finished.completedAt).toBeDefined()
  expect(await progress()).toEqual(finished)
  expect(
    (await t.mutation(backfill.begin, { ...args, catchUp: true })).pass,
  ).toBe(2)
  await expect(progress()).rejects.toThrow(/pass/)
  expect((await t.mutation(backfill.begin, args)).scanned).toBe(0)
})
