// @vitest-environment node
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { previewFeed } from './preview'
import { placeChannel } from './released'
import {
  acceptNextModelItem,
  claimStage,
  storeTextRaw,
  seedTestUser,
} from './testHelpers.fixture'

const { queue, archive, worker, releaseBuild } = internal.pipeline
const generation = 'local-auto'
const now = Date.parse('2026-12-17T18:00:00Z')
const day = '2026-12-16'
const site = 'The commission approved a power plant in Richland Parish.'
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Offline only')
    }),
  )
  vi.stubEnv('ADMIN_EMAIL', 'owner@example.invalid')
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})
async function fixture(quote = site, tail = '') {
  const t = convexTest(schema, modules)
  await t.mutation(queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  const document = {
    url: 'https://lpsc.louisiana.gov/docs/fictional/minutes.txt',
    title: 'Fictional minutes',
    recordKind: 'minutes' as const,
    meetingDay: day,
  }
  const raw = await storeTextRaw(
    t,
    'Minutes of December 16, 2026\n' + quote + tail,
    document.url,
  )
  await t.mutation(archive.stage, {
    generation,
    listingKey: 'lpsc:0',
    document,
    raw,
  })
  await t.action(
    worker.process,
    (await claimStage(t, generation, 'read')).ticket,
  )
  const row = await acceptNextModelItem(t, generation, document, {
    headline: quote,
    plainEnglishSummary: quote,
    tldrBullets: [quote],
    status: 'approved',
    category: 'utilities',
    whoIsAffected: null,
    moneyImpact: { amountUsd: null, summary: 'No amount stated.' },
    nextDeadline: { date: null, action: null },
    citations: [{ quote }],
  })
  const feed = async () =>
    (
      await t.run((ctx) =>
        previewFeed(ctx, { generation, asOf: now, parish: 'richland-parish' }),
      )
    ).cards
  return { t, row, feed, raw }
}
test.each([site, 'The commission approved a grant to Richland Parish.'])(
  'automatic placement preserves the state decision and its citation: %s',
  async (quote) => {
    const { t, feed, row } = await fixture(quote)
    expect(await feed()).toMatchObject([
      {
        jurisdictionSlug: 'louisiana',
        eventKey: row.eventKey,
        localProof: [{ quote }],
      },
    ])
    expect(
      await t.run((ctx) => ctx.db.query('historyReviews').first()),
    ).toBeNull()
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:8081')
    vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
    vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
    for (const key of ['PIPELINE_SHADOW_ENABLED', 'SOURCE_MONITORING_ENABLED'])
      vi.stubEnv(key, 'false')
    for (const key of [
      'GEMINI_API_KEY',
      'OPENROUTER_API_KEY',
      'OPENAI_API_KEY',
    ])
      vi.stubEnv(key, undefined)
    await t.mutation(queue.setState, { generation, state: 'sealed' })
    const { digest } = await t.mutation(releaseBuild.begin, {
      generation,
      rehearsal: true,
    })
    expect(
      await t.mutation(releaseBuild.advance, { generation, digest }),
    ).toMatchObject({ visible: 1, problems: [] })
    const placements = await t.run((ctx) =>
      ctx.db.query('pipelinePlacements').take(5),
    )
    expect(
      placements.find((p) => p.channel === placeChannel('richland-parish')),
    ).toMatchObject({ citation: { quote } })
  },
)
test.each([
  [
    'The commission approved a power plant to serve residents of Richland Parish.',
    '',
  ],
  ['The commission approved a permit in Richland Parish.', ''],
  ['The commission approved a grant to Richland Parish Council.', ''],
  [site, ' The vote was subject to a financing commitment.'],
  [site, ' The commission approved another plant in Orleans Parish.'],
])('keeps other language out of the feed %s%s', async (quote, tail) => {
  const { feed } = await fixture(quote, tail)
  expect(await feed()).toEqual([])
})
test('withdrawn owner placement cannot come back from a candidate', async () => {
  const { t, row, feed } = await fixture()
  const { session } = await seedTestUser(t, 'owner@example.invalid', now)
  const decision = { evidenceId: row.evidenceId, citationIndex: 0 }
  const selection = {
    generation,
    parish: 'richland-parish',
    role: 'site',
    match: { kind: 'direct' },
    decision,
    effect: decision,
  } as const
  const review = api.pipeline.historyReview
  const current = await session.query(review.inspectLocal, selection)
  const reason = 'Checked the plant site.'
  const linkId = await session.mutation(review.confirmLocal, {
    ...selection,
    expectedDigest: current!.digest,
    reason,
  })
  expect(await feed()).toHaveLength(1)
  await session.mutation(review.withdrawLocal, { generation, reason, linkId })
  expect(await feed()).toEqual([])
})
test('missing original blocks automatic placement', async () => {
  const { t, raw, feed } = await fixture()
  await t.run((ctx) => ctx.storage.delete(raw.storageId))
  expect(await feed()).toEqual([])
})
