import { convexTest } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'

const slug = 'main-street'
const part = {
  inlineData: {
    mimeType: 'image/jpeg',
    data: btoa('\xff\xd8\xff\xe0\xff\xd9'),
  },
}
const reply = {
  modelVersion: 'gemini-nano-banana-3',
  responseId: 'image-1',
  candidates: [{ finishReason: 'STOP', content: { parts: [part] } }],
  usageMetadata: {
    promptTokenCount: 200,
    candidatesTokenCount: 1120,
    thoughtsTokenCount: 100,
    totalTokenCount: 1420,
  },
}

async function setup(response = Response.json(reply)) {
  vi.stubEnv('GEMINI_API_KEY', 'test-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(response),
  )
  vi.stubGlobal('fetch', request)
  const t = convexTest(schema, modules)
  await t.mutation(internal.ai.spendingLedger.renewFromCli, {
    scope: 'sources',
    addUsd: 3,
  })
  const id = await t.run(async (ctx) => {
    const sourceId = await ctx.db.insert('sources', {
      slug: 'example',
      name: 'Example Council',
      jurisdictionSlug: 'lafayette-parish',
      category: 'parish',
      rootUrl: 'https://example.gov',
      allowedHosts: ['example.gov'],
      adapterType: 'test',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://example.gov/a',
      title: 'Minutes',
      contentHash: 'hash',
      extractedText: 'private record',
      extractedTextTruncated: false,
      fetchedAt: 1,
      status: 'extracted',
    })
    return await ctx.db.insert('receipts', {
      slug,
      sourceId,
      documentId,
      jurisdictionSlug: 'lafayette-parish',
      category: 'contracts_spending',
      headline: 'Parish may repave Main Street',
      tldrBullets: ['A road contract is up for a vote.'],
      moneyImpact: { summary: 'A paving contract.' },
      status: 'proposed',
      nextDeadline: {},
      citizenHeatScore: 88,
      heatSignals: [],
      heatReason: 'private reason',
      heatModelScore: 88,
      citations: [],
      trackerIds: [],
      videoBrief: { hook: 'private hook', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'test',
      promptVersions: { extraction: 'x', review: 'y' },
      publishedAt: 1,
      searchText: slug,
    })
  })
  const draft = () => t.action(internal.receipts.illustration.draft, { slug })
  const log = () =>
    t.run(async (ctx) => await ctx.db.query('aiUsageLogs').unique())
  return { t, id, request, draft, log }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

test('one private draft uses public facts, leaves the receipt alone and settles the sources charge', async () => {
  const { t, request, draft, log } = await setup()
  const before = await t.query(api.receipts.public.bySlug, { slug })
  const storageId = await draft()
  expect(request).toHaveBeenCalledOnce()
  const [url, init] = request.mock.calls[0]
  expect(url).toBe(
    'https://generativelanguage.googleapis.com/v1/models/gemini-nano-banana-3:generateContent',
  )
  expect(init.body).toContain('watercolor')
  expect(init.body).toContain('Main Street')
  expect(init.body).toContain('A road contract is up for a vote.')
  expect(init.body).not.toMatch(/private|test-key|maxOutputTokens|background/)
  const file = await t.run(async (ctx) => {
    const blob = await ctx.storage.get(storageId)
    return { type: blob?.type, size: blob?.size }
  })
  expect(file).toMatchObject({ type: 'image/jpeg', size: 6 })
  expect(await t.query(api.receipts.public.bySlug, { slug })).toEqual(before)
  const usage = await log()
  expect(usage).toMatchObject({
    scope: 'sources',
    role: 'MODEL_ILLUSTRATION',
    purpose: 'receipt_illustration',
    outcome: 'success',
    requestId: 'image-1',
    completionTokens: 1220,
    reasoningTokens: 100,
    chargedMicros: 34650,
  })
  expect(usage!.reservedMicros).toBeGreaterThan(65536 * 30)
})

test('a flagged or unpublished receipt and a disabled guard stop before spending', async () => {
  const { t, id, request, draft, log } = await setup()
  await t.run(async (ctx) =>
    ctx.db.patch('receipts', id, { reviewState: 'flagged' }),
  )
  await expect(draft()).rejects.toThrow('published receipt')
  await t.run(async (ctx) =>
    ctx.db.patch('receipts', id, {
      reviewState: 'verified',
      publishedAt: undefined,
    }),
  )
  await expect(draft()).rejects.toThrow('published receipt')
  await t.run(async (ctx) => ctx.db.patch('receipts', id, { publishedAt: 1 }))
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'false')
  await expect(draft()).rejects.toThrow('spending guard')
  expect(request).not.toHaveBeenCalled()
  expect(await log()).toBeNull()
})

function candidate(...parts: (typeof part & { thought?: boolean })[]) {
  return { candidates: [{ finishReason: 'STOP', content: { parts } }] }
}

test('a final PNG with no usage keeps the full reservation', async () => {
  const png = {
    inlineData: {
      mimeType: 'image/png',
      data: btoa('\x89PNG\r\n\x1a\nIEND\xaeB\x60\x82'),
    },
  }
  const { t, draft, log } = await setup(
    Response.json({
      modelVersion: reply.modelVersion,
      ...candidate({ ...part, thought: true }, png),
    }),
  )
  const id = await draft()
  expect(await t.run(async (ctx) => (await ctx.storage.get(id))?.type)).toBe(
    'image/png',
  )
  const usage = await log()
  expect(usage!.chargedMicros).toBe(usage!.reservedMicros)
})

test.each([
  [{ modelVersion: 'unknown' }, 'unexpected_model'],
  [{ candidates: [{ finishReason: 'SAFETY' }] }, 'missing_content'],
  [candidate({ ...part, thought: true }), 'missing_content'],
  [candidate(part, part), 'missing_content'],
  [
    candidate({
      inlineData: { mimeType: 'image/jpeg', data: btoa('not an image') },
    }),
    'missing_content',
  ],
])(
  'invalid result is logged without storing an image (%o)',
  async (override, outcome) => {
    const { t, draft, log } = await setup(
      Response.json({ ...reply, ...override }),
    )
    await expect(draft()).rejects.toThrow()
    expect(await log()).toMatchObject({
      outcome,
      settledAt: expect.any(Number),
    })
    expect(
      await t.run(async (ctx) => ctx.db.system.query('_storage').first()),
    ).toBeNull()
  },
)

test('a pre-inference refusal releases the reservation without logging the provider body', async () => {
  const { draft, log } = await setup(
    new Response('private details', { status: 403 }),
  )
  await expect(draft()).rejects.toThrow('HTTP 403')
  const usage = await log()
  expect(usage).toMatchObject({ outcome: 'http_permanent', chargedMicros: 0 })
  expect(usage!.errorDetail).not.toContain('private')
})
