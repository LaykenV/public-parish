import { convexTest } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReviewState } from '../validators'
import { illustrationSubject } from './illustration'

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

async function setup(
  response = Response.json(reply),
  reviewState: ReviewState = 'verified',
  allowance = 5,
) {
  vi.useFakeTimers()
  vi.stubEnv('GEMINI_API_KEY', 'test-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  const request = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(response),
  )
  vi.stubGlobal('fetch', request)
  const t = convexTest(schema, modules)
  await t.mutation(internal.ai.spendingLedger.renewFromCli, {
    scope: 'sources',
    addUsd: allowance,
  })
  const receipt = await t.run(async (ctx) => {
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
      status: 'extracting',
      attemptId: 'extract',
      claimedAt: Date.now(),
    })
    return {
      sourceId,
      documentId,
      jurisdictionSlug: 'lafayette-parish' as const,
      category: 'contracts_spending' as const,
      headline: 'Parish may repave Main Street',
      tldrBullets: ['A road contract is up for a vote.'],
      moneyImpact: { summary: 'A paving contract.' },
      status: 'proposed' as const,
      nextDeadline: {},
      citizenHeatScore: 70,
      heatSignals: ['infrastructure_project' as const],
      heatReason: 'private reason',
      heatModelScore: 88,
      citations: [],
      videoBrief: { hook: 'private hook', beats: [] },
      reviewState,
      extractionModel: 'test',
      promptVersions: { extraction: 'x', review: 'y' },
      searchText: slug,
    }
  })
  const saved = await t.mutation(internal.receipts.store.completeDocument, {
    documentId: receipt.documentId,
    attemptId: 'extract',
    status: 'extracted',
    receipts: [{ receipt, baseSlug: slug }],
  })
  const id = saved![0].receiptId
  const row = () => t.run(async (ctx) => (await ctx.db.get('receipts', id))!)
  const finish = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())
  const imageId = async () => {
    const image = (await row()).illustration
    if (typeof image !== 'object') throw new Error('Missing image.')
    return image.storageId
  }
  const log = () =>
    t.run(async (ctx) => await ctx.db.query('aiUsageLogs').unique())
  return { t, id, request, row, finish, imageId, log, receipt }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

test('publication schedules one detail illustration without sharing any receipt text', async () => {
  const { t, id, request, finish, imageId, log } = await setup()
  const before = await t.query(api.receipts.public.bySlug, { slug })
  expect(before).not.toBeNull()
  expect(before).not.toHaveProperty('illustration')
  expect(request).not.toHaveBeenCalled()
  await t.run(async (ctx) =>
    ctx.scheduler.runAfter(0, internal.receipts.illustration.generate, {
      receiptId: id,
    }),
  )
  await finish()
  const storageId = await imageId()
  expect(request).toHaveBeenCalledOnce()
  const [url, init] = request.mock.calls[0]
  expect(url).toBe(
    'https://generativelanguage.googleapis.com/v1/models/gemini-nano-banana-3:generateContent',
  )
  expect(init.body).toContain('watercolor')
  expect(init.body).toContain('road roller')
  expect(init.body).toContain('16:9')
  expect(init.body).not.toMatch(
    /Main Street|road contract|private|test-key|maxOutputTokens|background/,
  )
  const file = await t.run(async (ctx) => {
    const blob = await ctx.storage.get(storageId)
    return { type: blob?.type, size: blob?.size }
  })
  expect(file).toMatchObject({ type: 'image/jpeg', size: 6 })
  const shown = await t.query(api.receipts.public.bySlug, { slug })
  expect(shown).toEqual({ ...before, illustrationUrl: expect.any(String) })
  const feed = await t.query(api.receipts.public.feed, {
    paginationOpts: { numItems: 1, cursor: null },
  })
  expect(feed.page).toEqual([before])
  await t.run((ctx) => ctx.db.patch('receipts', id, { citizenHeatScore: 40 }))
  expect(
    await t.query(api.receipts.public.bySlug, { slug }),
  ).not.toHaveProperty('illustrationUrl')
  await t.run((ctx) => ctx.db.patch('receipts', id, { reviewState: 'flagged' }))
  expect(await t.query(api.receipts.public.bySlug, { slug })).toBeNull()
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

test.each(['pending', 'flagged', 'repair'] as const)(
  'schedules after %s review publishes',
  async (path) => {
    const { t, id, receipt, finish, request, imageId } = await setup(
      Response.json(reply),
      path === 'pending' ? 'pending' : 'flagged',
    )
    await finish()
    expect(request).not.toHaveBeenCalled()
    const attempt = { receiptId: id, attemptId: 'retry' }
    await t.mutation(internal.receipts.store.claimPendingReview, {
      ...attempt,
      includeFlagged: true,
      flaggedOnly: path === 'repair',
    })
    if (path === 'repair') {
      await t.mutation(internal.receipts.store.applyRepairedDraft, {
        ...attempt,
        baseSlug: slug,
        receipt: {
          ...receipt,
          reviewState: 'verified',
          headline: 'Replace a water main',
        },
      })
    } else {
      await t.mutation(internal.receipts.store.applyRetriedReview, {
        ...attempt,
        reviewState: 'verified',
        reviewNotes: 'OK',
        citizenHeatScore: 72,
        heatSignals: ['infrastructure_project'],
        reviewPromptVersion: '2',
      })
    }
    await finish()
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][1].body).toContain(
      path === 'repair' ? 'water pipe' : 'road roller',
    )
    expect(await imageId()).toBeTruthy()
  },
)

test('only high-heat physical projects qualify, with no dollar requirement', async () => {
  const { row } = await setup()
  const r = await row()
  expect(illustrationSubject({ ...r, citizenHeatScore: 69 })).toBeNull()
  expect(illustrationSubject({ ...r, status: 'audit_finding' })).toBeNull()
  expect(
    illustrationSubject({
      ...r,
      heatSignals: ['auditor_finding', 'infrastructure_project'],
    }),
  ).toBeNull()
  expect(illustrationSubject({ ...r, heatSignals: ['budget'] })).toBeNull()
  expect(
    illustrationSubject({
      ...r,
      headline: 'Investigation of drainage contracts',
    }),
  ).toBeNull()
  expect(
    illustrationSubject({ ...r, headline: 'Capital budget adopted' }),
  ).toBeNull()
  expect(illustrationSubject({ ...r, headline: 'Culvert work' })).toContain(
    'culvert',
  )
  expect(
    illustrationSubject({
      ...r,
      headline: 'Signal work',
      plainEnglishSummary: 'An old traffic light will be replaced.',
    }),
  ).toContain('traffic signal')
  expect(
    illustrationSubject({ ...r, headline: 'Restore a wetland' }),
  ).toContain('marsh grass')
})

test.each(['flagged', 'unpublished', 'paused', 'headroom', 'old'] as const)(
  'stops before spending when %s',
  async (why) => {
    const { t, id, request, log, finish } = await setup(
      Response.json(reply),
      'verified',
      why === 'headroom' ? 3 : 5,
    )
    if (why === 'paused') vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'false')
    if (why === 'flagged')
      await t.run(async (ctx) =>
        ctx.db.patch('receipts', id, { reviewState: 'flagged' }),
      )
    if (why === 'unpublished')
      await t.run(async (ctx) =>
        ctx.db.patch('receipts', id, { publishedAt: undefined }),
      )
    if (why === 'old')
      await t.run(async (ctx) =>
        ctx.db.patch('receipts', id, { illustration: undefined }),
      )
    await finish()
    expect(request).not.toHaveBeenCalled()
    expect(await log()).toBeNull()
  },
)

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
  const { t, finish, imageId, log } = await setup(
    Response.json({
      modelVersion: reply.modelVersion,
      ...candidate({ ...part, thought: true }, png),
    }),
  )
  await finish()
  const id = await imageId()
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
    const { t, finish, log } = await setup(
      Response.json({ ...reply, ...override }),
    )
    await finish()
    expect(await log()).toMatchObject({
      outcome,
      settledAt: expect.any(Number),
    })
    expect(
      await t.run(async (ctx) => ctx.db.system.query('_storage').first()),
    ).toBeNull()
  },
)

test('an eligibility change during generation discards the orphan file', async () => {
  const { t, id, request, finish } = await setup()
  request.mockImplementationOnce(async () => {
    await t.run(async (ctx) =>
      ctx.db.patch('receipts', id, { reviewState: 'flagged' }),
    )
    return Response.json(reply)
  })
  await finish()
  expect(request).toHaveBeenCalledOnce()
  expect(
    await t.run(async (ctx) => ctx.db.system.query('_storage').first()),
  ).toBeNull()
})

test('a pre-inference refusal releases the reservation without logging the provider body', async () => {
  const { t, id, finish, log, request } = await setup(
    new Response('private details', { status: 403 }),
  )
  await finish()
  await t.action(internal.receipts.illustration.generate, { receiptId: id })
  expect(request).toHaveBeenCalledOnce()
  expect(await t.query(api.receipts.public.bySlug, { slug })).not.toBeNull()
  const usage = await log()
  expect(usage).toMatchObject({ outcome: 'http_permanent', chargedMicros: 0 })
  expect(usage!.errorDetail).not.toContain('private')
})
