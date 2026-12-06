import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import {
  overrideGatewayTokenMinterForTests,
  resetGatewayTokenMinterForTests,
} from '../ai/chatCompletions'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReceiptDraft } from '../validators'
import { EXTRACTION_SYSTEM_PROMPT } from './extractionPrompt'
import type { ReviewResult } from './reviewPrompt'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from './testDocument.fixture'

const GATEWAY_URL = 'https://ai-gateway.convex.dev/v1/chat/completions'
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'
const DOCUMENT_URL = 'https://example.gov/minutes/resolution-2026-114.pdf'
const SOURCE_NAME = 'Example Parish Council'

type Call = { url: string; body: Record<string, unknown> }
type Reply = (call: Call) => Response

function completion(
  model: string,
  parsed: unknown,
  usage: {
    prompt: number
    completion: number
    written?: number
    cost?: number
  },
): Response {
  return Response.json({
    id: `gen-${model}`,
    model,
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify(parsed) } },
    ],
    usage: {
      prompt_tokens: usage.prompt,
      completion_tokens: usage.completion,
      total_tokens: usage.prompt + usage.completion,
      prompt_tokens_details: {
        cached_tokens: 0,
        cache_write_tokens: usage.written ?? 0,
      },
      ...(usage.cost === undefined ? {} : { cost: usage.cost }),
    },
  })
}

const extractionReply =
  (drafts: ReceiptDraft[]): Reply =>
  () =>
    completion(
      'google/gemini-4-neon',
      { receipts: drafts, emptyReason: null },
      { prompt: 2_000, completion: 1_000 },
    )

const reviewReply =
  (review: ReviewResult): Reply =>
  () =>
    completion('openai/gpt-6.1-terra', review, {
      prompt: 3_000,
      completion: 800,
      written: 2_000,
      cost: 0.0076,
    })

// Routes each stubbed request by the model it asks for.
function stubModels(replies: { google: Reply; openai: Reply; direct?: Reply }) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = {
        url: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      }
      calls.push(call)
      if (call.url === OPENAI_URL) {
        if (!replies.direct) throw new Error('Unexpected direct OpenAI call.')
        return replies.direct(call)
      }
      const model = String(call.body.model)
      return model.startsWith('google/')
        ? replies.google(call)
        : replies.openai(call)
    }),
  )
  return calls
}

async function setup() {
  const t = convexTest(schema, modules)
  const documentId = await t.run(async (ctx) => {
    const sourceId = await ctx.db.insert('sources', {
      slug: 'example-parish-council',
      name: SOURCE_NAME,
      jurisdictionSlug: 'rapides-parish',
      category: 'parish',
      rootUrl: 'https://example.gov',
      allowedHosts: ['example.gov'],
      adapterType: 'test',
      cadenceHours: 24,
      status: 'active',
    })
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'sources',
      allowanceMicros: 5_000_000,
      chargedMicros: 0,
      enabled: true,
      expiresAt: Date.now() + 86_400_000,
      updatedAt: 0,
    })
    return await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: DOCUMENT_URL,
      title: 'Resolution 2026-114',
      contentHash: 'hash',
      extractedText: TEST_DOCUMENT_TEXT,
      extractedTextTruncated: false,
      publishedDate: '2026-12-01',
      fetchedAt: Date.now(),
      status: 'fetched',
    })
  })
  const run = () =>
    t.action(internal.receipts.pipeline.processDocument, { documentId })
  const rows = () =>
    t.run(async (ctx) => ({
      receipts: await ctx.db.query('receipts').collect(),
      usage: await ctx.db.query('aiUsageLogs').collect(),
      allowance: (await ctx.db.query('aiSpendingAllowances').unique())!,
      document: (await ctx.db.get('sourceDocuments', documentId))!,
    }))
  return { t, documentId, run, rows }
}

beforeEach(() => {
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_REVIEW_ID', 'openai/gpt-6.1-terra')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  overrideGatewayTokenMinterForTests(async () => 'test-gateway-token')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetGatewayTokenMinterForTests()
})

describe('receipt pipeline', () => {
  test('a clean draft with a clean review is verified and published', async () => {
    const calls = stubModels({
      google: extractionReply([cleanDraft({ citizenHeatScore: 95 })]),
      openai: reviewReply(supportedReview()),
    })
    const { t, run, rows } = await setup()
    const summary = await run()
    expect(summary).toMatchObject({
      status: 'extracted',
      receipts: [{ reviewState: 'verified' }],
    })

    // One extraction call to Gemini, one review call to Terra.
    expect(
      calls.map((call) => [call.url, call.body.model, call.body.store]),
    ).toEqual([
      [GATEWAY_URL, 'google/gemini-4-neon', undefined],
      [GATEWAY_URL, 'openai/gpt-6.1-terra', false],
    ])
    expect(calls[0].body.reasoning_effort).toBe('medium')
    expect(calls[1].body.reasoning_effort).toBe('high')

    // The reviewer sees the record and the reader-facing draft, nothing else.
    const reviewPrompt = JSON.stringify(calls[1].body.messages)
    expect(reviewPrompt).toContain('Gulf Paving LLC')
    expect(reviewPrompt).not.toContain('heatReason')
    expect(reviewPrompt).not.toContain('citizenHeatScore')
    expect(reviewPrompt).not.toContain(SOURCE_NAME)
    expect(reviewPrompt).not.toContain(EXTRACTION_SYSTEM_PROMPT.slice(0, 60))

    const { receipts, usage, allowance, document } = await rows()
    expect(document.status).toBe('extracted')
    expect(receipts).toHaveLength(1)
    const [receipt] = receipts
    expect(receipt).toMatchObject({
      reviewState: 'verified',
      // The model said 95, but a contract sits in the 50 to 79 band.
      citizenHeatScore: 79,
      heatModelScore: 95,
      heatSignals: ['contract_over_100k', 'infrastructure_project'],
      extractionModel: 'google/gemini-4-neon',
      reviewModel: 'openai/gpt-6.1-terra',
      jurisdictionSlug: 'rapides-parish',
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
    expect(receipt.reviewNotes).toContain('Heat score 95 was clamped to 79')
    expect(receipt.publishedAt).toBeTypeOf('number')
    expect(receipt.citations.every((c) => c.url === DOCUMENT_URL)).toBe(true)

    // One usage row per call, priced by the model that served it.
    // Gemini: 2,000 x $3 + 1,000 x $15 per million = $0.021.
    // Terra: 1,000 x $1 + 2,000 cache writes x $1.25 + 800 x $5 per million
    // = $0.0075, but the gateway reported $0.0076, and the higher figure is
    // charged.
    const byRole = Object.fromEntries(usage.map((row) => [row.role, row]))
    expect(usage).toHaveLength(2)
    expect(byRole.MODEL_PRIMARY).toMatchObject({
      outcome: 'success',
      route: 'ai_gateway',
      pricedModel: 'google/gemini-4-neon',
      estimatedUsd: 0.021,
      chargedMicros: 21_000,
      purpose: 'receipt_extraction',
    })
    expect(byRole.MODEL_REVIEW).toMatchObject({
      outcome: 'success',
      pricedModel: 'openai/gpt-6.1-terra',
      estimatedUsd: 0.0075,
      gatewayReportedUsd: 0.0076,
      cacheWritePromptTokens: 2_000,
      chargedMicros: 7_600,
      purpose: 'receipt_review',
    })
    expect(allowance.chargedMicros).toBe(28_600)

    const shown = await t.query(api.receipts.public.bySlug, {
      slug: receipt.slug,
    })
    expect(shown?.headline).toBe(receipt.headline)
  })

  test('an amount the document never states is flagged before review', async () => {
    const calls = stubModels({
      google: extractionReply([
        cleanDraft({
          moneyImpact: {
            amountUsd: 9_400_000,
            summary: 'The parish pays more.',
          },
        }),
      ]),
      openai: reviewReply(supportedReview()),
    })
    const { t, run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('flagged')
    expect(summary.receipts[0].reviewNotes).toContain(
      'moneyImpact.amountUsd 9400000 does not match',
    )
    // The reviewer is skipped, so it costs nothing.
    expect(calls).toHaveLength(1)
    const { receipts, usage } = await rows()
    expect(receipts[0].publishedAt).toBeUndefined()
    expect(usage).toHaveLength(1)
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipts[0].slug }),
    ).toBeNull()
  })

  test('a false figure in the headline is flagged when the reviewer catches it', async () => {
    const review = supportedReview()
    review.checks.push({
      field: 'headline',
      claimType: 'dollar_amount',
      claim: '$9.4 million paving contract',
      status: 'contradicted',
      supportingQuote: null,
      note: 'The record says $1,250,000.',
    })
    review.verdict = 'flagged'
    review.discrepancyNote = 'The headline amount is not in the record.'
    stubModels({
      google: extractionReply([
        cleanDraft({
          headline: 'Parish pays $9.4 million to repave Main Street',
        }),
      ]),
      openai: reviewReply(review),
    })
    const { run } = await setup()
    const summary = await run()
    expect(summary.receipts[0]).toMatchObject({ reviewState: 'flagged' })
    expect(summary.receipts[0].reviewNotes).toContain(
      'Contradicted (headline): $9.4 million paving contract',
    )
  })

  test('a reviewer quote that is not in the document flags the receipt', async () => {
    const review = supportedReview()
    review.checks[0].supportingQuote =
      'a contract in the amount of $1,250,000.00'
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(review),
    })
    const { run } = await setup()
    const summary = await run()
    expect(summary.receipts[0]).toMatchObject({ reviewState: 'flagged' })
    expect(summary.receipts[0].reviewNotes).toContain('is not in the document')
  })

  test('a reviewer failure leaves the receipt pending', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0]).toMatchObject({ reviewState: 'pending' })
    expect(summary.receipts[0].reviewNotes).toContain('Upstream timeout')
    const { receipts, usage } = await rows()
    expect(receipts[0].publishedAt).toBeUndefined()
    const review = usage.find((row) => row.role === 'MODEL_REVIEW')!
    // The provider may have run the model, so the reservation stays charged.
    expect(review).toMatchObject({ outcome: 'http_transient', httpStatus: 500 })
    expect(review.chargedMicros).toBe(review.reservedMicros)
  })

  test('the reviewer falls back to direct OpenAI when the gateway is down', async () => {
    vi.stubEnv('DIRECT_OPENAI_FALLBACK_ENABLED', 'true')
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: () =>
        Response.json(
          { error: { message: 'down', code: 'upstream_error' } },
          { status: 503 },
        ),
      direct: () =>
        completion('gpt-6.1-terra-2026-11-01', supportedReview(), {
          prompt: 3_000,
          completion: 800,
        }),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('verified')
    expect(
      calls.map((call) => [call.url, call.body.model, call.body.store]),
    ).toEqual([
      [GATEWAY_URL, 'google/gemini-4-neon', undefined],
      [GATEWAY_URL, 'openai/gpt-6.1-terra', false],
      [OPENAI_URL, 'gpt-6.1-terra', false],
    ])
    const { usage } = await rows()
    expect(
      usage
        .filter((row) => row.role === 'MODEL_REVIEW')
        .map((row) => [row.route, row.outcome, row.pricedModel ?? null]),
    ).toEqual([
      ['ai_gateway', 'gateway_unavailable', null],
      ['direct_openai', 'success', 'openai/gpt-6.1-terra'],
    ])
  })

  test('Gemini never falls back to OpenAI', async () => {
    vi.stubEnv('DIRECT_OPENAI_FALLBACK_ENABLED', 'true')
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')
    const calls = stubModels({
      google: () =>
        Response.json(
          { error: { message: 'down', code: 'upstream_error' } },
          { status: 503 },
        ),
      openai: reviewReply(supportedReview()),
      direct: reviewReply(supportedReview()),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.status).toBe('failed')
    expect(calls).toHaveLength(1)
    const { receipts, document } = await rows()
    expect(receipts).toHaveLength(0)
    expect(document.status).toBe('failed')
  })

  test.each([
    ['missing model IDs', { MODEL_PRIMARY_ID: '' }, /MODEL_PRIMARY_ID/],
    [
      'two models from one provider',
      { MODEL_REVIEW_ID: 'google/gemini-4-neon' },
      /cannot run/,
    ],
    [
      'the spending guard off',
      { AI_SPENDING_GUARD_ENABLED: 'false' },
      /guard is off/,
    ],
  ])('fails closed with %s, before any request', async (_, env, detail) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.status).toBe('failed')
    expect(summary.detail).toMatch(detail)
    expect(calls).toHaveLength(0)
    expect((await rows()).usage).toHaveLength(0)
  })

  test('a document runs once', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { run } = await setup()
    await run()
    expect(await run()).toMatchObject({ status: 'skipped' })
  })

  test('an empty extraction records why', async () => {
    stubModels({
      google: () =>
        completion(
          'google/gemini-4-neon',
          { receipts: [], emptyReason: 'Only a meeting roster.' },
          { prompt: 100, completion: 20 },
        ),
      openai: reviewReply(supportedReview()),
    })
    const { run, rows } = await setup()
    expect(await run()).toEqual({
      status: 'no_receipts',
      detail: 'Only a meeting roster.',
      receipts: [],
    })
    expect((await rows()).document.statusDetail).toBe('Only a meeting roster.')
  })
})
