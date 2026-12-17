// @vitest-environment node
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { modules } from '../test.setup'
import schema from '../schema'
import {
  candidateSources,
  launchParishes,
  listingInfo,
  MAX_LISTINGS,
} from './catalog'

const generation = 'check-board'
const now = Date.parse('2026-12-17T18:00:00Z')
const { queue, archive, worker, backfill } = internal.pipeline
const { monitor, preview } = api.pipeline
const args = { generation }
const health = { ...args, now }
const feed = { ...args, asOf: now }
const start = { ...args, sourceSlugs: ['lpsc'] }
const sourceUrl = 'https://lpsc.louisiana.gov/docs/record.pdf'
function setup() {
  const t = convexTest(schema, modules)
  const signIn = async (email: string) => {
    const subject = await t.run((ctx) =>
      ctx.db.insert('users', {
        email,
        googleAccountId: email,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        lastSignedInAt: now,
      }),
    )
    return t.withIdentity({ subject })
  }
  return { t, signIn, owner: () => signIn('owner@example.invalid') }
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubEnv('ADMIN_EMAIL', 'owner@example.invalid')
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'false')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('every configured source has its own stable listing in one of the launch jurisdictions', () => {
  const slugs = candidateSources.map((s) => s.slug)
  const listings = candidateSources.flatMap(listingInfo)
  expect(new Set(slugs).size).toBe(slugs.length)
  expect(new Set(listings.map((l) => l.listingKey)).size).toBe(listings.length)
  expect(listings.length).toBeLessThanOrEqual(MAX_LISTINGS)
  expect(launchParishes).toHaveLength(13)
  for (const s of candidateSources) {
    expect(listingInfo(s).length, s.slug).toBeGreaterThan(0)
    if (s.discover) expect(s.listings, s.slug).toHaveLength(0)
  }
  for (const s of candidateSources)
    expect([...launchParishes, 'louisiana']).toContain(s.jurisdictionSlug)
  for (const parish of launchParishes) {
    expect(
      candidateSources.some(
        (s) => s.jurisdictionSlug === parish && s.category !== 'audit',
      ),
      parish,
    ).toBe(true)
  }
})

test('the full private inventory fits one start, is off by default and exposes nothing to signed-out or non-owner readers', async () => {
  const { t, signIn, owner } = setup()
  const mode = 'backfill'
  const count = candidateSources.flatMap(listingInfo).length
  const blocked = {
    generation,
    mode,
    automatic: true,
    allSources: true,
  } as const
  await expect(t.mutation(queue.start, blocked)).rejects.toThrow(/disabled/)
  await expect(
    t.mutation(queue.start, { ...blocked, automatic: false }),
  ).resolves.toEqual({
    generation,
    sources: candidateSources.length,
    listings: count,
  })
  for (const session of [t, await signIn('reader@example.invalid')]) {
    await expect(session.query(monitor.runs, {})).rejects.toThrow(
      /Sign in|Owner access/,
    )
    await expect(session.query(monitor.health, health)).rejects.toThrow(
      /Sign in|Owner access/,
    )
    await expect(session.query(preview.feed, feed)).rejects.toThrow(
      /Sign in|Owner access/,
    )
  }
  const operator = await owner()
  expect(await operator.query(monitor.runs, {})).toMatchObject([
    { generation, allowPaid: false, automatic: false, mode: 'backfill' },
  ])
  const report = await operator.query(monitor.health, health)
  expect(report.listings).toHaveLength(count)
  expect(report.listings.every((l) => l.status === 'waiting')).toBe(true)
  expect(report.oldestQueuedAt).toBeUndefined()
  expect(report.budget).toBeNull()
  expect(await operator.query(preview.feed, feed)).toEqual({
    cards: [],
    truncated: false,
    held: 0,
  })
  await expect(
    operator.query(preview.feed, { ...feed, search: 'q'.repeat(141) }),
  ).rejects.toThrow(/short search/)
  expect(await t.run((ctx) => ctx.db.query('sources').first())).toBeNull()
  expect(await t.run((ctx) => ctx.db.query('receipts').first())).toBeNull()
  expect(
    await t.run((ctx) => ctx.db.query('emailSubscribers').first()),
  ).toBeNull()
}, 20_000)

test('only a checked and settled listing can turn complete and it goes stale on its own cadence', async () => {
  const { t, owner } = setup()
  await t.mutation(queue.start, { ...start, mode: 'shadow' })
  const operator = await owner()
  await t.mutation(queue.planDue, args)
  const ticket = await t.mutation(queue.claimNext, args)
  expect(ticket).toBeTruthy()
  const current = async (at = now) =>
    (await operator.query(monitor.health, { generation, now: at })).listings[0]
  expect((await current()).status).toBe('working')
  await t.mutation(archive.discoverBatch, {
    ...ticket!,
    documents: [
      { title: 'September notice', url: sourceUrl, meetingDay: '2026-09-01' },
    ],
    last: true,
    incomplete: false,
  })
  const done = await current()
  expect(done).toMatchObject({
    status: 'complete',
    lastSuccessAt: now,
    lastCompleteAt: now,
    scan: { found: 1, excluded: 1 },
  })
  expect((await current(now + done.intervalMs)).status).toBe('stale')
  await t.mutation(queue.refresh, { ...args, sourceSlug: 'lpsc' })
  const next = await t.mutation(queue.claimNext, args)
  await t.mutation(archive.discoverBatch, {
    ...next!,
    documents: [],
    last: true,
    incomplete: true,
  })
  const partial = await current()
  expect(partial).toMatchObject({
    status: 'partial',
    problem: 'empty_listing',
    lastCompleteAt: now,
  })
  const check = { generation, scanId: partial.scan!._id }
  await expect(t.query(monitor.holds, check)).rejects.toThrow(/Sign in/)
  expect(await operator.query(monitor.holds, check)).toMatchObject({
    more: false,
    rows: [{ reason: 'empty_listing' }],
  })
  await expect(
    operator.query(monitor.holds, { ...check, generation: 'other' }),
  ).rejects.toThrow(/Unknown check/)
})

test('a replay shows its staged file without advancing the live check clock or using the network', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Network disabled')
    }),
  )
  const { t, owner } = setup()
  await t.mutation(queue.start, { ...start, mode: 'replay' })
  const article =
    'Commission meeting minutes. The commission discussed the service area. No decision was recorded. '.repeat(
      3,
    )
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([article])))
  const id = await t.mutation(archive.stage, {
    generation,
    listingKey: 'lpsc:0',
    document: { url: sourceUrl, title: 'Minutes', meetingDay: '2026-12-01' },
    raw: {
      storageId,
      bytes: Buffer.byteLength(article),
      contentType: 'text/plain',
      digest: createHash('sha256').update(article).digest('hex'),
      finalUrl: sourceUrl,
    },
  })
  await t.action(worker.step, args)
  const report = await (await owner()).query(monitor.health, health)
  const row = report.listings[0]
  expect(row.scan?._id).toEqual(id)
  expect(row.status).not.toBe('complete')
  expect(row.status).not.toBe('waiting')
  expect(row.lastCompleteAt).toBeUndefined()
  expect(row.lastSuccessAt).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})

test('a backfill cannot seal before a completed pass, even when all sources have checked in', async () => {
  const { t } = setup()
  await t.mutation(queue.start, { ...start, mode: 'backfill' })
  await t.mutation(queue.planDue, args)
  const ticket = await t.mutation(queue.claimNext, args)
  await t.mutation(archive.discoverBatch, {
    ...ticket!,
    last: true,
    incomplete: false,
    documents: [
      { title: 'Old minutes', url: sourceUrl, meetingDay: '2026-08-23' },
    ],
  })
  const seal = () => t.mutation(queue.setState, { generation, state: 'sealed' })
  await expect(seal()).rejects.toThrow(/archive inventory/)
  const pass = await t.mutation(backfill.begin, args)
  await expect(seal()).rejects.toThrow(/archive inventory/)
  await t.mutation(backfill.advance, { generation, pass: pass.pass })
  await expect(seal()).resolves.toBeNull()
})
