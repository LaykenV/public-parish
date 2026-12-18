import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../ai/chatCompletions'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReceiptDraft } from '../validators'
import {
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_PROMPT_VERSION,
  EXTRACTION_SYSTEM_PROMPT,
} from './extractionPrompt'
import { draftFromReceipt } from './pipeline'
import { CLAIM_TIMEOUT_MS } from './store'
import { draftStatements } from './statements'
import type { ReviewResult } from './reviewPrompt'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from './testDocument.fixture'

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
  (drafts: ReceiptDraft[], model?: string): Reply =>
  (call) =>
    completion(
      model ?? String(call.body.model ?? 'gemini-4-neon'),
      { receipts: drafts, emptyReason: null },
      { prompt: 2_000, completion: 1_000 },
    )

const reviewReply =
  (review: ReviewResult, model = 'meta/muse-ember-1.1'): Reply =>
  () =>
    completion(model, review, {
      prompt: 3_000,
      completion: 800,
      cost: 0.0005,
    })

const decisionReply =
  (
    lane: 'archive_only' | 'standard' | 'high_heat',
    pImpact: number,
    pRoutine: number,
  ): Reply =>
  () =>
    Response.json({
      answers: {
        has_consequential_impact: { noul: pImpact, confidence: pImpact },
        is_routine_or_ceremonial_only: { noul: pRoutine, confidence: pRoutine },
        lane: { choice: lane, confidence: 0.9 },
      },
      usage: { total_input_tokens: 1_000, total_output_tokens: 0 },
    })

// Routes each stubbed request by endpoint (direct Gemini chat, Gemini
// decisions, or OpenRouter).
function stubModels(replies: {
  google: Reply
  openai: Reply
  decision?: Reply
}) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = {
        url: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      }
      calls.push(call)
      if (call.url === GEMINI_DECISIONS_URL) {
        if (!replies.decision) {
          throw new Error('Unexpected Gemini decision call.')
        }
        return replies.decision(call)
      }
      if (call.url === GEMINI_CHAT_URL) {
        return replies.google(call)
      }
      if (call.url === OPENROUTER_CHAT_URL) {
        return replies.openai(call)
      }
      throw new Error(`Unexpected URL: ${call.url}`)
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
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('MODEL_DECISION_ID', 'off')
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-openrouter-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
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

    // One extraction call to direct Gemini, one review call to OpenRouter Muse Ember.
    expect(
      calls.map((call) => [call.url, call.body.model, call.body.store]),
    ).toEqual([
      [GEMINI_CHAT_URL, 'gemini-4-neon', undefined],
      [OPENROUTER_CHAT_URL, 'meta/muse-ember-1.1', undefined],
    ])
    expect(calls[0].body.reasoning_effort).toBe('low')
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
      extractionModel: 'gemini-4-neon',
      reviewModel: 'meta/muse-ember-1.1',
      jurisdictionSlug: 'rapides-parish',
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
    expect(receipt.reviewNotes).toContain('Heat score 95 was clamped to 79')
    expect(receipt.publishedAt).toBeTypeOf('number')
    expect(receipt.citations.every((c) => c.url === DOCUMENT_URL)).toBe(true)

    // One usage row per call, priced by the model that served it.
    // Gemini Neon: 2,000 x $3 + 1,000 x $15 per million = $0.021.
    // Muse Ember: 3,000 x $0.07 + 800 x $0.35 per million = $0.00049,
    // provider reported $0.0005, and the higher figure is charged.
    const byRole = Object.fromEntries(usage.map((row) => [row.role, row]))
    expect(usage).toHaveLength(2)
    expect(byRole.MODEL_PRIMARY).toMatchObject({
      outcome: 'success',
      route: 'direct_gemini',
      pricedModel: 'google/gemini-4-neon',
      estimatedUsd: 0.021,
      chargedMicros: 21_000,
      purpose: 'receipt_extraction',
    })
    expect(byRole.MODEL_REVIEW).toMatchObject({
      outcome: 'success',
      route: 'openrouter',
      pricedModel: 'meta/muse-ember-1.1',
      estimatedUsd: 0.00049,
      gatewayReportedUsd: 0.0005,
      chargedMicros: 500,
      purpose: 'receipt_review',
    })
    expect(allowance.chargedMicros).toBe(21_500)

    const shown = await t.query(api.receipts.public.bySlug, {
      slug: receipt.slug,
    })
    expect(shown?.headline).toBe(receipt.headline)
    expect(shown?.sourceName).toBe(SOURCE_NAME)
  })

  test('spending items keep their own quotes through publication, Ask and review retries', async () => {
    const draft = cleanDraft()
    const quote =
      'The contract includes $800,000 for paving and more than $200,000 for sidewalks.'
    const citationIndex = draft.citations.push({ quote }) - 1
    const items = [
      { label: 'Paving', amount: '$800,000', citationIndex },
      { label: 'Sidewalks', amount: 'more than $200,000', citationIndex },
    ]
    draft.moneyImpact.items = items
    const { t, run, rows, documentId } = await setup()
    await t.run((ctx) =>
      ctx.db.patch('sourceDocuments', documentId, {
        extractedText: TEST_DOCUMENT_TEXT + '\n' + quote,
      }),
    )
    stubModels({
      google: extractionReply([draft]),
      openai: reviewReply(supportedReview(draft)),
    })
    await run()
    const {
      receipts: [row],
    } = await rows()
    expect(row.reviewState, row.reviewNotes).toBe('verified')
    const slug = row.slug
    expect(row.searchText).toContain('Sidewalks')
    expect(draftFromReceipt(row).moneyImpact.items).toEqual(items)
    const shown = await t.query(api.receipts.public.bySlug, { slug })
    expect(shown?.moneyImpact.items).toEqual(items)
    expect(shown?.citations[citationIndex]).toMatchObject({
      quote,
      url: DOCUMENT_URL,
    })
    const found = await t.query(internal.ask.receiptContext, { slug })
    expect(found?.receipt.spendingItems?.[1]).toEqual({
      sourceKey: `${slug}#quote-4`,
      label: 'Sidewalks',
      amount: 'more than $200,000',
      quote,
    })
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
    // One extraction and one repair that still fails. The reviewer is
    // skipped, so it costs nothing.
    expect(calls.map((call) => call.body.model)).toEqual([
      'gemini-4-neon',
      'gemini-4-neon',
    ])
    const { receipts, usage } = await rows()
    expect(receipts[0].publishedAt).toBeUndefined()
    expect(usage).toHaveLength(2)
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipts[0].slug }),
    ).toBeNull()
  })

  test('a wrong headline figure is flagged by code even when the reviewer approves it', async () => {
    const wrong = cleanDraft({
      headline: 'Parish pays $9.4 million to repave Main Street',
    })
    const calls = stubModels({
      google: extractionReply([wrong]),
      // A reviewer that approves everything, the wrong figure included.
      openai: reviewReply(supportedReview(wrong)),
    })
    const { t, run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0]).toMatchObject({ reviewState: 'flagged' })
    expect(summary.receipts[0].reviewNotes).toContain(
      'Dollar figure "$9.4 million" in the headline does not match any dollar figure in the record.',
    )
    // The repair call returns the same wrong draft, so it is flagged.
    expect(calls).toHaveLength(2)
    const { receipts } = await rows()
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipts[0].slug }),
    ).toBeNull()
  })

  test('a draft that fails code checks is repaired once and then verified', async () => {
    const wrong = cleanDraft({
      headline: 'Parish pays $9.4 million to repave Main Street',
    })
    let google = 0
    const calls = stubModels({
      google: (call) => {
        google += 1
        return extractionReply([google === 1 ? wrong : cleanDraft()])(call)
      },
      openai: reviewReply(supportedReview()),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('verified')
    expect(calls.map((call) => call.body.model)).toEqual([
      'gemini-4-neon',
      'gemini-4-neon',
      'meta/muse-ember-1.1',
    ])
    // The repair call sends the failed draft and its problem, fenced.
    const repair = (calls[1].body.messages as Array<{ content: string }>)[2]
      .content
    expect(repair).toContain('$9.4 million')
    expect(repair).toContain('does not match any dollar figure in the record')
    expect(repair).toMatch(/BEGIN FAILED RECEIPTS [0-9a-f]{16}/)
    const { receipts, usage } = await rows()
    expect(receipts[0]).toMatchObject({
      headline: cleanDraft().headline,
      extractionModel: 'gemini-4-neon',
      reviewModel: 'meta/muse-ember-1.1',
      promptVersions: { extraction: EXTRACTION_PROMPT_VERSION },
    })
    expect(usage.map((row) => row.purpose)).toEqual([
      'receipt_extraction',
      'receipt_extraction',
      'receipt_review',
    ])
  })

  test('a repair with the wrong number of receipts keeps the first draft', async () => {
    const wrong = cleanDraft({
      headline: 'Parish pays $9.4 million to repave Main Street',
    })
    let google = 0
    const calls = stubModels({
      google: (call) => {
        google += 1
        return extractionReply(google === 1 ? [wrong] : [])(call)
      },
      openai: reviewReply(supportedReview()),
    })
    const { run } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('flagged')
    expect(summary.receipts[0].reviewNotes).toContain('"$9.4 million"')
    expect(calls).toHaveLength(2)
  })

  test('a reviewer that skips the wrong headline cannot verify it', async () => {
    // No dollar sign, so the money backstop cannot see it. Only coverage can.
    const wrong = cleanDraft({
      headline: 'Parish pays 1.5 million to repave all of Main Street',
    })
    const review = supportedReview(wrong)
    review.results = review.results.filter((r) => r.id !== 'headline')
    const calls = stubModels({
      google: extractionReply([wrong]),
      openai: reviewReply(review),
    })
    const { t, run, rows } = await setup()
    const summary = await run()
    expect(calls).toHaveLength(2)
    expect(summary.receipts[0]).toMatchObject({ reviewState: 'flagged' })
    expect(summary.receipts[0].reviewNotes).toContain(
      'The reviewer did not check headline.',
    )
    const { receipts } = await rows()
    expect(receipts[0].publishedAt).toBeUndefined()
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipts[0].slug }),
    ).toBeNull()
  })

  test('the reviewer gets an ID for every statement and nothing else', async () => {
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { run } = await setup()
    await run()
    const user = (calls[1].body.messages as Array<{ content: string }>)[1]
      .content
    const statements = JSON.parse(
      user.slice(
        user.indexOf('[', user.indexOf('BEGIN STATEMENTS')),
        user.lastIndexOf(']') + 1,
      ),
    ) as Array<{ id: string; text: string; citedPassage?: string }>
    expect(statements.map((s) => s.id)).toEqual(
      draftStatements(cleanDraft()).map((s) => s.id),
    )
    // The fence is a random code that can contain "65" by chance.
    const fence = /^BEGIN RECORD (\S+)$/m.exec(user)![1]
    const withoutFence = user.replaceAll(fence, '')
    expect(withoutFence).not.toContain('heatReason')
    expect(withoutFence).not.toContain('65')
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

  test('the reviewer honors MUSE_OPENROUTER_MODEL variant overrides like :free', async () => {
    vi.stubEnv('MUSE_OPENROUTER_MODEL', 'meta/muse-ember-1.1:free')
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(
        supportedReview(),
        'meta/muse-ember-1.1-20261208:free',
      ),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('verified')
    expect(calls.map((call) => [call.url, call.body.model])).toEqual([
      [GEMINI_CHAT_URL, 'gemini-4-neon'],
      [OPENROUTER_CHAT_URL, 'meta/muse-ember-1.1:free'],
    ])
    const { usage } = await rows()
    expect(
      usage
        .filter((row) => row.role === 'MODEL_REVIEW')
        .map((row) => [row.route, row.outcome, row.pricedModel ?? null]),
    ).toEqual([['openrouter', 'success', 'meta/muse-ember-1.1']])
  })

  test('a direct Gemini transient failure stops extraction cleanly without falling back', async () => {
    const calls = stubModels({
      google: () =>
        Response.json(
          { error: { message: 'down', code: 'upstream_error' } },
          { status: 503 },
        ),
      openai: reviewReply(supportedReview()),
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

describe('refunds on failed calls', () => {
  test.each([
    // A timeout can arrive after inference started, so it stays charged.
    [408, 'reservation'],
    [500, 'reservation'],
    // A rate limit is refused before inference, so it costs nothing.
    [429, 'nothing'],
  ] as const)('HTTP %i keeps %s', async (status, kept) => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: () => Response.json({ error: { message: 'no' } }, { status }),
    })
    const { run, rows } = await setup()
    await run()
    const review = (await rows()).usage.find(
      (row) => row.role === 'MODEL_REVIEW',
    )!
    expect(review.httpStatus).toBe(status)
    expect(review.chargedMicros).toBe(
      kept === 'reservation' ? review.reservedMicros : 0,
    )
  })
})

describe('served model check', () => {
  test('a review answered by another model is refused after its cost is settled', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      // No rate row and not allowed for MODEL_REVIEW.
      openai: () =>
        completion('meta/muse-ember-1.1-mini', supportedReview(), {
          prompt: 3_000,
          completion: 800,
          cost: 0.0042,
        }),
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('pending')
    expect(summary.receipts[0].reviewNotes).toContain('unexpected_model')
    const { usage } = await rows()
    const review = usage.find((row) => row.role === 'MODEL_REVIEW')!
    // The provider reported a cost, so that is what is charged.
    expect(review).toMatchObject({
      outcome: 'unexpected_model',
      servedModel: 'meta/muse-ember-1.1-mini',
      chargedMicros: 4_200,
    })
    expect(review.settledAt).toBeTypeOf('number')
  })
})

describe('claims and saves', () => {
  test('an expired claim can be taken over, and the old attempt cannot save', async () => {
    const { t, documentId } = await setup()
    expect(
      await t.mutation(internal.receipts.store.claimDocument, {
        documentId,
        attemptId: 'first',
      }),
    ).toBe(true)
    // A live claim blocks a second run.
    expect(
      await t.mutation(internal.receipts.store.claimDocument, {
        documentId,
        attemptId: 'second',
      }),
    ).toBe(false)
    // The first run crashes. Its claim ages past the timeout.
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        claimedAt: Date.now() - CLAIM_TIMEOUT_MS - 1,
      })
    })
    expect(
      await t.mutation(internal.receipts.store.claimDocument, {
        documentId,
        attemptId: 'second',
      }),
    ).toBe(true)
    // The first run comes back late. Its results are refused.
    expect(
      await t.mutation(internal.receipts.store.completeDocument, {
        documentId,
        attemptId: 'first',
        status: 'no_receipts',
        detail: 'late',
        receipts: [],
      }),
    ).toBeNull()
    const document = await t.run(
      async (ctx) => (await ctx.db.get('sourceDocuments', documentId))!,
    )
    expect(document).toMatchObject({
      status: 'extracting',
      attemptId: 'second',
    })
  })

  test('a crashed run is picked up again by the pipeline', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { t, documentId, run } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        status: 'extracting',
        attemptId: 'crashed',
        claimedAt: Date.now() - CLAIM_TIMEOUT_MS - 1,
      })
    })
    const summary = await run()
    expect(summary).toMatchObject({
      status: 'extracted',
      receipts: [{ reviewState: 'verified' }],
    })
  })

  test('saving a batch is all or nothing', async () => {
    const { t, documentId } = await setup()
    await t.mutation(internal.receipts.store.claimDocument, {
      documentId,
      attemptId: 'only',
    })
    const document = (await t.query(internal.receipts.store.loadDocument, {
      documentId,
    }))!
    const { receiptFields } = await import('./pipeline')
    const { decideReviewState } = await import('./validation')
    const draft = cleanDraft()
    const fields = receiptFields(document, draft, 'google/gemini-4-neon', {
      reviewModel: null,
      decision: decideReviewState({
        draft,
        draftProblems: [],
        statements: draftStatements(draft),
        review: { kind: 'skipped' },
        documentText: document.text,
      }),
    })
    await expect(
      t.mutation(internal.receipts.store.completeDocument, {
        documentId,
        attemptId: 'only',
        status: 'extracted',
        receipts: [
          { baseSlug: 'good-slug', receipt: fields },
          { baseSlug: 'Not A Valid Slug', receipt: fields },
        ],
      }),
    ).rejects.toThrow('Invalid slug')
    const state = await t.run(async (ctx) => ({
      receipts: await ctx.db.query('receipts').collect(),
      document: (await ctx.db.get('sourceDocuments', documentId))!,
    }))
    expect(state.receipts).toHaveLength(0)
    expect(state.document.status).toBe('extracting')
  })
})

describe('review retry', () => {
  async function pendingReceipt() {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
    })
    const context = await setup()
    const summary = await context.run()
    expect(summary.receipts[0].reviewState).toBe('pending')
    const pending: Array<Id<'receipts'>> = await context.t.query(
      internal.receipts.store.pendingReviews,
      { limit: 10 },
    )
    expect(pending).toEqual([summary.receipts[0].receiptId])
    vi.unstubAllGlobals()
    return { ...context, receiptId: summary.receipts[0].receiptId }
  }

  test('a pending receipt is reviewed again, without extraction, and verified', async () => {
    const { t, receiptId, rows } = await pendingReceipt()
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.retryReview, { receiptId }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'verified' })
    expect(calls.map((call) => call.body.model)).toEqual([
      'meta/muse-ember-1.1',
    ])
    // S15: pending-review retry passes the document title to the reviewer.
    const reviewUserMessage = (
      calls[0].body.messages as Array<{ role: string; content: string }>
    ).find((m) => m.role === 'user')?.content
    expect(reviewUserMessage).toContain('Document title: ')
    const [receipt] = (await rows()).receipts
    expect(receipt.publishedAt).toBeTypeOf('number')
    expect(receipt.citizenHeatScore).toBe(65)
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipt.slug }),
    ).not.toBeNull()
    // A second retry does nothing.
    expect(
      await t.action(internal.receipts.pipeline.retryReview, { receiptId }),
    ).toEqual({ status: 'skipped' })
  })

  test('a pending receipt can be reviewed again and flagged', async () => {
    const { t, receiptId, rows } = await pendingReceipt()
    const review = supportedReview()
    review.results[0].claims[0] = {
      span: 'Parish pays $1.25 million to repave Main Street',
      status: 'contradicted',
      supportingPassage: null,
      note: 'The record names a contract, not a payment.',
    }
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(review),
    })
    expect(
      await t.action(internal.receipts.pipeline.retryReview, { receiptId }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'flagged' })
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.publishedAt).toBeUndefined()
    expect(
      await t.query(internal.receipts.store.pendingReviews, { limit: 10 }),
    ).toEqual([])
  })
  async function flaggedReceipt() {
    const context = await pendingReceipt()
    const review = supportedReview()
    review.results[0].claims[0] = {
      span: 'Parish pays $1.25 million to repave Main Street',
      status: 'contradicted',
      supportingPassage: null,
      note: 'The record names a contract, not a payment.',
    }
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(review),
    })
    expect(
      await context.t.action(internal.receipts.pipeline.retryReview, {
        receiptId: context.receiptId,
      }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'flagged' })
    vi.unstubAllGlobals()
    return context
  }

  test('a flagged receipt can be previewed without saving anything', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
        dryRun: true,
      }),
    ).toMatchObject({ status: 'previewed', reviewState: 'verified' })
    expect(calls).toHaveLength(1)
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.publishedAt).toBeUndefined()
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipt.slug }),
    ).toBeNull()
  })

  test('a flagged receipt is reviewed again, without extraction, and published', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
      }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'verified' })
    expect(calls.map((call) => call.body.model)).toEqual([
      'meta/muse-ember-1.1',
    ])
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('verified')
    expect(receipt.publishedAt).toBeTypeOf('number')
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipt.slug }),
    ).not.toBeNull()
    // It is no longer flagged, so a second run does nothing and spends
    // nothing.
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
      }),
    ).toEqual({ status: 'skipped' })
    expect(calls).toHaveLength(1)
  })

  test('a flagged receipt the reviewer still rejects stays flagged', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const review = supportedReview()
    review.results[0].claims[0] = {
      span: 'Parish pays $1.25 million to repave Main Street',
      status: 'contradicted',
      supportingPassage: null,
      note: 'The record names a contract, not a payment.',
    }
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(review),
    })
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
      }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'flagged' })
    expect(calls).toHaveLength(1)
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.publishedAt).toBeUndefined()
  })

  test('a flagged receipt left pending by a reviewer failure can be run again', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
    })
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
      }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'pending' })
    expect((await rows()).receipts[0].reviewState).toBe('pending')
    vi.unstubAllGlobals()
    stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.reviewFlaggedAgain, {
        receiptId,
      }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'verified' })
    expect((await rows()).receipts[0].publishedAt).toBeTypeOf('number')
  })

  test('retryReview alone never takes a flagged receipt', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.retryReview, { receiptId }),
    ).toEqual({ status: 'skipped' })
    expect(calls).toHaveLength(0)
    expect((await rows()).receipts[0].reviewState).toBe('flagged')
  })

  test('a flagged receipt is repaired by the extraction model, reviewed, and published', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const before = (await rows()).receipts[0]
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const result = await t.action(internal.receipts.pipeline.repairFlagged, {
      receiptId,
    })
    expect(result).toMatchObject({
      status: 'repaired',
      reviewState: 'verified',
      slug: before.slug,
    })
    expect(calls.map((call) => call.body.model)).toEqual([
      'gemini-4-neon',
      'meta/muse-ember-1.1',
    ])
    // The model gets the old draft and the reviewer's reason.
    const repairMessage = (
      calls[0].body.messages as Array<{ role: string; content: string }>
    ).slice(-1)[0]?.content
    expect(repairMessage).toContain('BEGIN FAILED RECEIPTS')
    expect(repairMessage).toContain('A fact-checker compared this receipt')
    expect(repairMessage).toContain('The record names a contract')
    const [receipt] = (await rows()).receipts
    expect(receipt._id).toBe(receiptId)
    expect(receipt.reviewState).toBe('verified')
    expect(receipt.publishedAt).toBeTypeOf('number')
    expect(receipt.reviewAttemptId).toBeUndefined()
    expect(
      await t.query(api.receipts.public.bySlug, { slug: receipt.slug }),
    ).not.toBeNull()
    // It is no longer flagged, so a second run spends nothing.
    expect(
      await t.action(internal.receipts.pipeline.repairFlagged, { receiptId }),
    ).toEqual({ status: 'skipped' })
    expect(calls).toHaveLength(2)
  })

  test('a repaired receipt takes a new slug when its headline changes, and stays flagged if the reviewer rejects it', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const draft = cleanDraft()
    const headline = 'Parish awards $1.25 million Main Street repaving contract'
    const review = supportedReview()
    review.results[0].claims[0] = {
      span: headline,
      status: 'unsupported',
      supportingPassage: null,
      note: 'The record does not say awards.',
    }
    stubModels({
      google: extractionReply([{ ...draft, headline }]),
      openai: reviewReply(review),
    })
    const result = await t.action(internal.receipts.pipeline.repairFlagged, {
      receiptId,
    })
    expect(result).toMatchObject({
      status: 'repaired',
      reviewState: 'flagged',
      slug: 'parish-awards-1-25-million-main-street-repaving-contract',
    })
    const [receipt] = (await rows()).receipts
    expect(receipt.headline).toBe(headline)
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.publishedAt).toBeUndefined()
    expect(receipt.reviewNotes).toContain('The record does not say awards.')
  })

  test('a repair the model fails leaves the receipt flagged and unchanged', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const before = (await rows()).receipts[0]
    const calls = stubModels({
      google: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.repairFlagged, { receiptId }),
    ).toMatchObject({ status: 'failed' })
    expect(calls.length).toBeGreaterThan(0)
    expect(
      calls.every((call) => String(call.body.model).startsWith('gemini-')),
    ).toBe(true)
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.reviewNotes).toBe(before.reviewNotes)
    expect(receipt.headline).toBe(before.headline)
    expect(receipt.reviewAttemptId).toBeUndefined()
  })

  test('a repair about a different item is refused and the receipt stays flagged', async () => {
    const { t, receiptId, rows } = await flaggedReceipt()
    const before = (await rows()).receipts[0]
    const other = cleanDraft()
    const calls = stubModels({
      google: extractionReply([
        { ...other, citations: [other.citations[other.citations.length - 1]] },
      ]),
      openai: reviewReply(supportedReview()),
    })
    await t.run(async (ctx) => {
      await ctx.db.patch('receipts', receiptId, {
        citations: before.citations.slice(0, 1),
      })
    })
    expect(
      await t.action(internal.receipts.pipeline.repairFlagged, { receiptId }),
    ).toMatchObject({ status: 'failed' })
    // The reviewer never runs on a draft that is refused.
    expect(calls.map((call) => call.body.model)).toEqual(['gemini-4-neon'])
    const [receipt] = (await rows()).receipts
    expect(receipt.reviewState).toBe('flagged')
    expect(receipt.headline).toBe(before.headline)
    expect(receipt.reviewAttemptId).toBeUndefined()
  })

  test('repair never takes a verified or pending receipt', async () => {
    const { t, receiptId, rows } = await pendingReceipt()
    const calls = stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.repairFlagged, { receiptId }),
    ).toEqual({ status: 'skipped' })
    expect(calls).toHaveLength(0)
    expect((await rows()).receipts[0].reviewState).toBe('pending')
  })

  test('round 3 (T2): a stored page is re-derived when a retry publishes', async () => {
    const { t, receiptId, rows } = await pendingReceipt()
    await t.run(async (ctx) => {
      const receipt = (await ctx.db.get('receipts', receiptId))!
      await ctx.db.patch('receipts', receiptId, {
        citations: receipt.citations.map((c) => ({
          ...c,
          pageOrSection: 'Page 99',
        })),
      })
    })
    stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    expect(
      await t.action(internal.receipts.pipeline.retryReview, { receiptId }),
    ).toMatchObject({ status: 'reviewed', reviewState: 'verified' })
    const [receipt] = (await rows()).receipts
    expect(receipt.citations.map((c) => c.pageOrSection)).toEqual([
      'Not stated',
      'Not stated',
      'Not stated',
    ])
  })
})

describe('round 2: locators come from the record (R2)', () => {
  test('the model cannot supply a page, and code reads markers', async () => {
    const extractionSchema = EXTRACTION_JSON_SCHEMA as {
      properties: {
        receipts: {
          items: {
            properties: { citations: { items: { required: string[] } } }
          }
        }
      }
    }
    expect(
      extractionSchema.properties.receipts.items.properties.citations.items
        .required,
    ).toEqual(['quote'])

    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { t, documentId, run, rows } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        // Round 3: a marker counts only alone on its own line.
        extractedText: TEST_DOCUMENT_TEXT.replace(
          'A public hearing',
          '\n[[Page 2]]\nA public hearing',
        ),
      })
    })
    expect((await run()).receipts[0].reviewState).toBe('verified')
    const [receipt] = (await rows()).receipts
    expect(receipt.citations.map((c) => c.pageOrSection)).toEqual([
      'Not stated',
      'Page 2',
      'Not stated',
    ])
  })

  test('a page the model invents never reaches the database', async () => {
    const draft = cleanDraft()
    stubModels({
      google: extractionReply([
        {
          ...draft,
          citations: draft.citations.map((c) => ({
            ...c,
            pageOrSection: 'Page 99',
          })),
        },
      ]),
      openai: reviewReply(supportedReview()),
    })
    const { run, rows } = await setup()
    expect((await run()).receipts[0].reviewState).toBe('verified')
    const [receipt] = (await rows()).receipts
    expect(receipt.citations.map((c) => c.pageOrSection)).toEqual([
      'Not stated',
      'Not stated',
      'Not stated',
    ])
  })
})

describe('round 2: claims and retries (R5)', () => {
  test('completion refuses an expired claim even before another run takes over', async () => {
    const { t, documentId } = await setup()
    await t.mutation(internal.receipts.store.claimDocument, {
      documentId,
      attemptId: 'slow',
    })
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        claimedAt: Date.now() - CLAIM_TIMEOUT_MS - 1,
      })
    })
    expect(
      await t.mutation(internal.receipts.store.completeDocument, {
        documentId,
        attemptId: 'slow',
        status: 'no_receipts',
        detail: 'late',
        receipts: [],
      }),
    ).toBeNull()
  })

  test('the claim outlasts the longest action', () => {
    // Convex stops an action after 10 minutes.
    expect(CLAIM_TIMEOUT_MS).toBeGreaterThanOrEqual(2 * 10 * 60 * 1000)
  })

  test('two retries of one pending receipt spend once', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
    })
    const { t, run } = await setup()
    const receiptId = (await run()).receipts[0].receiptId
    vi.unstubAllGlobals()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview()),
    })
    // Hold the first review call open while the second retry starts.
    const fetchStub = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        await gate
        return await fetchStub(input, init)
      }),
    )
    const first = t.action(internal.receipts.pipeline.retryReview, {
      receiptId,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = await t.action(internal.receipts.pipeline.retryReview, {
      receiptId,
    })
    release()
    expect(second).toEqual({ status: 'skipped' })
    expect(await first).toMatchObject({ status: 'reviewed' })
    expect(calls).toHaveLength(1)
  })
})

describe('round 2: planted claims stay in memory (R4)', () => {
  test('a planted draft is never written, even when the gate would verify it', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { t, run, rows } = await setup()
    const receiptId = (await run()).receipts[0].receiptId
    vi.unstubAllGlobals()
    // A reviewer that approves anything, so the planted sentence passes.
    stubModels({
      google: () => {
        throw new Error('No extraction in a plant run.')
      },
      openai: (call) => {
        const user = (call.body.messages as Array<{ content: string }>)[1]
          .content
        const statements = JSON.parse(
          user.slice(
            user.indexOf('[', user.indexOf('BEGIN STATEMENTS')),
            user.lastIndexOf(']') + 1,
          ),
        ) as Array<{ id: ReviewResult['results'][number]['id']; text: string }>
        const review = supportedReview()
        // It covers every word of whatever it is sent, planted text too.
        review.results = statements.map((s) => {
          const found =
            review.results.find((r) => r.id === s.id) ?? review.results[1]
          return {
            ...found,
            id: s.id,
            claims: [{ ...found.claims[0], span: s.text }],
          }
        })
        return reviewReply(review)(call)
      },
    })
    const before = (await rows()).receipts.map((r) => r._id)
    const result = await t.action(internal.receipts.smoke.plantFalseClaim, {
      receiptId,
      variant: 'claim',
    })
    expect(result).toMatchObject({ reviewState: 'verified', reviewerRan: true })
    expect((await rows()).receipts.map((r) => r._id)).toEqual(before)
    const smoke = await import('./smoke')
    expect('savePlanted' in smoke).toBe(false)
  })

  test('a planted dollar figure is caught by code before any review', async () => {
    stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { t, run, rows } = await setup()
    const receiptId = (await run()).receipts[0].receiptId
    const calls = stubModels({
      google: () => {
        throw new Error('No extraction in a plant run.')
      },
      openai: () => {
        throw new Error('The reviewer must not run.')
      },
    })
    const result = await t.action(internal.receipts.smoke.plantFalseClaim, {
      receiptId,
      variant: 'dollar',
    })
    expect(result).toMatchObject({ reviewState: 'flagged', reviewerRan: false })
    expect(result.reviewNotes).toContain('"$9.4 million"')
    expect(calls).toHaveLength(0)
    expect((await rows()).receipts).toHaveLength(1)
  })
})

describe('public reads show verified receipts only', () => {
  test('flagged and pending receipts never reach a public query', async () => {
    const { t, documentId } = await setup()
    const document = (await t.query(internal.receipts.store.loadDocument, {
      documentId,
    }))!
    const { receiptFields } = await import('./pipeline')
    const { decideReviewState } = await import('./validation')
    const draft = cleanDraft()
    const fields = receiptFields(document, draft, 'google/gemini-4-neon', {
      reviewModel: null,
      decision: decideReviewState({
        draft,
        draftProblems: [],
        statements: draftStatements(draft),
        review: { kind: 'skipped' },
        documentText: document.text,
      }),
    })
    const trackerId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('trackers', {
        slug: 'main-street',
        title: 'Main Street',
        jurisdictionSlug: 'rapides-parish',
        category: 'contracts_spending',
        summaryPlainEnglish: 'Paving on Main Street.',
        totalDollarsLabel: '$1.25 million',
        statusLabel: 'Approved',
        updatedAt: 0,
      })
      for (const state of ['verified', 'flagged', 'pending'] as const) {
        const receiptId = await ctx.db.insert('receipts', {
          ...fields,
          reviewState: state,
          slug: `receipt-${state}`,
          trackerIds: [id],
          filmedStatus: 'unfilmed',
          // Even a stray publishedAt must not leak a flagged or pending row.
          publishedAt: 1,
          citizenHeatScore: 70,
        })
        await ctx.db.insert('trackerReceipts', {
          trackerId: id,
          receiptId,
          publishedAt: 1,
        })
      }
      return id
    })
    expect(trackerId).toBeTruthy()
    const slugs = (rows: Array<{ slug: string }>) => rows.map((r) => r.slug)
    for (const state of ['flagged', 'pending']) {
      expect(
        await t.query(api.receipts.public.bySlug, { slug: `receipt-${state}` }),
      ).toBeNull()
    }
    expect(
      slugs(
        (
          await t.query(api.receipts.public.feed, {
            minHeat: 1,
            paginationOpts: { numItems: 10, cursor: null },
          })
        ).page,
      ),
    ).toEqual(['receipt-verified'])
    expect(
      slugs(await t.query(api.receipts.public.search, { text: 'Main Street' })),
    ).toEqual(['receipt-verified'])
    expect(
      slugs(
        await t.query(api.receipts.public.byTracker, {
          trackerSlug: 'main-street',
        }),
      ),
    ).toEqual(['receipt-verified'])
    expect(
      slugs(
        await t.query(api.receipts.public.latestInJurisdiction, {
          jurisdictionSlug: 'rapides-parish',
          publishedSince: 0,
        }),
      ),
    ).toEqual(['receipt-verified'])
  })
})

describe('round 3: end to end', () => {
  test('(T3) a loss in accounting parentheses verifies when written as the prompt says', async () => {
    const draft = cleanDraft({
      tldrBullets: [
        'The Parish Council hired Gulf Paving LLC for $1,250,000.',
        'The project ended at -$5,000.',
      ],
      moneyImpact: {
        amountUsd: -5_000,
        summary: 'The project ended at -$5,000.',
      },
    })
    stubModels({
      google: extractionReply([draft]),
      openai: reviewReply(supportedReview(draft)),
    })
    const { t, documentId, run, rows } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        extractedText: `${TEST_DOCUMENT_TEXT}\nNet loss on the project ($5,000)`,
      })
    })
    expect((await run()).receipts[0].reviewState).toBe('verified')
    const [receipt] = (await rows()).receipts
    expect(receipt.moneyImpact.amountUsd).toBe(-5_000)
  })

  test('(T2) completeDocument ignores a locator handed to it', async () => {
    const { t, documentId, rows } = await setup()
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        extractedText: `[[Page 4]]\n${TEST_DOCUMENT_TEXT}`,
      })
    })
    await t.mutation(internal.receipts.store.claimDocument, {
      documentId,
      attemptId: 'attempt-1',
    })
    const base = (await rows()).document
    const quote =
      'approved a contract with Gulf Paving LLC in the amount of $1,250,000'
    await t.mutation(internal.receipts.store.completeDocument, {
      documentId,
      attemptId: 'attempt-1',
      status: 'extracted',
      receipts: [
        {
          baseSlug: 'paving',
          receipt: {
            sourceId: base.sourceId,
            documentId,
            jurisdictionSlug: 'rapides-parish',
            category: 'contracts_spending',
            headline: 'Parish pays $1.25 million to repave Main Street',
            tldrBullets: ['A bullet.'],
            moneyImpact: { summary: 'A summary.' },
            status: 'approved',
            nextDeadline: {},
            citizenHeatScore: 65,
            heatSignals: [],
            heatReason: 'A reason.',
            heatModelScore: 65,
            citations: [
              {
                quote,
                pageOrSection: 'Page 99',
                url: 'https://attacker.example/fake.pdf',
              },
            ],
            videoBrief: { hook: 'A hook.', beats: [] },
            reviewState: 'flagged',
            extractionModel: 'google/gemini-4-neon',
            reviewNotes: 'Test row.',
            promptVersions: { extraction: 'x', review: 'y' },
            searchText: 'x',
          },
        },
      ],
    })
    const [receipt] = (await rows()).receipts
    expect(receipt.citations).toEqual([
      { quote, pageOrSection: 'Page 4', url: DOCUMENT_URL },
    ])
  })
})

describe('round 4: a retry reviews what the first attempt would have (U6)', () => {
  // The draft lists contract_over_100k but states no amount, so code drops
  // the signal. The first review fails, so the receipt is saved pending
  // with no signal left.
  const draft = cleanDraft({
    headline: 'Parish hires Gulf Paving to repave Main Street',
    tldrBullets: ['The Parish Council hired Gulf Paving LLC.'],
    moneyImpact: { amountUsd: null, summary: 'The record gives the price.' },
    heatSignals: ['contract_over_100k'],
    citizenHeatScore: 60,
    heatReason: 'A paving contract.',
    videoBrief: {
      hook: 'Your parish hired a paving company.',
      beats: [{ text: 'Gulf Paving LLC got the contract.', citationIndex: 0 }],
      angle: null,
    },
  })

  test("Sol's case: a pending receipt whose only signal was dropped is reviewed on retry", async () => {
    stubModels({
      google: extractionReply([draft]),
      openai: () =>
        Response.json(
          { error: { message: 'Upstream timeout' } },
          { status: 500 },
        ),
    })
    const { t, run, rows } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('pending')
    const pending = (await rows()).receipts[0]
    expect(pending.heatSignals).toEqual([])
    expect(pending.heatModelSignals).toEqual(['contract_over_100k'])

    vi.unstubAllGlobals()
    const calls = stubModels({
      google: () => {
        throw new Error('Extraction must not run again.')
      },
      openai: reviewReply(supportedReview(draft)),
    })
    const retried = await t.action(internal.receipts.pipeline.retryReview, {
      receiptId: summary.receipts[0].receiptId,
    })
    expect(retried).toMatchObject({
      status: 'reviewed',
      reviewState: 'verified',
    })
    expect(retried.reviewNotes).toContain(
      'Dropped heat signal contract_over_100k',
    )
    // The reviewer saw the same statements the first attempt sent.
    const sent = JSON.stringify(calls[0].body)
    expect(sent).toContain('signal_contract_over_100k')
    const [receipt] = (await rows()).receipts
    expect(receipt).toMatchObject({
      reviewState: 'verified',
      heatSignals: [],
      heatModelSignals: ['contract_over_100k'],
      citizenHeatScore: 49,
    })
  })
})

describe('decision triage gate and tiered routing', () => {
  test('archives routine documents without running extraction or review', async () => {
    vi.stubEnv('MODEL_DECISION_ID', 'google/gemini-decision-1')
    const calls = stubModels({
      decision: decisionReply('archive_only', 0.02, 0.97),
      google: () => {
        throw new Error('Extraction must not run for archive_only.')
      },
      openai: () => {
        throw new Error('Review must not run for archive_only.')
      },
    })
    const { run, rows } = await setup()
    const summary = await run()
    expect(summary).toMatchObject({ status: 'no_receipts', receipts: [] })
    expect(summary.detail).toContain('Archived for Ask only')
    expect(calls.map((c) => [c.url, c.body.model])).toEqual([
      [GEMINI_DECISIONS_URL, 'gemini-decision-1'],
    ])
    const { receipts, usage, document } = await rows()
    expect(receipts).toHaveLength(0)
    expect(document.status).toBe('no_receipts')
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({
      role: 'MODEL_DECISION',
      purpose: 'document_triage',
      route: 'direct_gemini',
      pricedModel: 'google/gemini-decision-1',
      chargedMicros: 100,
    })
  })

  test('routes standard documents to MODEL_STANDARD (Hydrogen) and high_heat to MODEL_PRIMARY (Neon)', async () => {
    vi.stubEnv('MODEL_DECISION_ID', 'google/gemini-decision-1')
    const standardCalls = stubModels({
      decision: decisionReply('standard', 0.94, 0.03),
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const standardHarness = await setup()
    const standardSummary = await standardHarness.run()
    expect(standardSummary.receipts[0].reviewState).toBe('verified')
    expect(standardCalls.map((c) => c.body.model)).toEqual([
      'gemini-decision-1',
      'gemini-4-hydrogen',
      'meta/muse-ember-1.1',
    ])

    const hotCalls = stubModels({
      decision: decisionReply('high_heat', 0.98, 0.01),
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const hotHarness = await setup()
    const hotSummary = await hotHarness.run()
    expect(hotSummary.receipts[0].reviewState).toBe('verified')
    expect(hotCalls.map((c) => c.body.model)).toEqual([
      'gemini-decision-1',
      'gemini-4-neon',
      'meta/muse-ember-1.1',
    ])
  })

  test('fails open to MODEL_STANDARD when the decision API has a transient error', async () => {
    vi.stubEnv('MODEL_DECISION_ID', 'google/gemini-decision-1')
    const calls = stubModels({
      decision: () =>
        Response.json({ error: { message: 'busy' } }, { status: 503 }),
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
    })
    const { run } = await setup()
    const summary = await run()
    expect(summary.receipts[0].reviewState).toBe('verified')
    expect(calls.map((c) => c.body.model)).toEqual([
      'gemini-decision-1',
      'gemini-4-hydrogen',
      'meta/muse-ember-1.1',
    ])
  })
})

describe('private payment details in older documents', () => {
  const mockAccount = '97'.repeat(5)
  const sensitive = 'Bank account number: ' + mockAccount
  function providers() {
    return stubModels({
      google: extractionReply([cleanDraft()]),
      openai: reviewReply(supportedReview()),
      decision: decisionReply('standard', 0.95, 0.01),
    })
  }
  test.each(['off', 'google/gemini-decision-1'])(
    'holds the full document before truncation, including when triage is %s',
    async (model) => {
      vi.stubEnv('MODEL_DECISION_ID', model)
      const { t, documentId, rows, run } = await setup()
      const calls = providers()
      await t.run(async (ctx) =>
        ctx.db.patch('sourceDocuments', documentId, {
          extractedText: TEST_DOCUMENT_TEXT + ' '.repeat(120_100) + sensitive,
        }),
      )
      const result = await run()
      expect(result.status).toBe('failed')
      expect(result.detail).toContain('Payment details')
      expect(JSON.stringify(result).includes(mockAccount)).toBe(false)
      expect(calls).toHaveLength(0)
      const stored = await rows()
      expect(stored.receipts).toHaveLength(0)
      expect(stored.usage).toHaveLength(0)
      expect(stored.allowance.chargedMicros).toBe(0)
    },
  )
  test('protects existing drafts during review retries, flagged repair and summary backfill', async () => {
    const { t, run, rows, documentId } = await setup()
    const calls = providers()
    const receiptId = (await run()).receipts[0].receiptId
    const initial = calls.length
    await t.run(async (ctx) => {
      await ctx.db.patch('sourceDocuments', documentId, {
        extractedText: TEST_DOCUMENT_TEXT + '\n' + sensitive,
      })
      await ctx.db.patch('receipts', receiptId, {
        plainEnglishSummary: undefined,
      })
    })
    expect(
      await t.action(internal.receipts.pipeline.backfillPlainSummary, {
        receiptId,
      }),
    ).toMatchObject({
      status: 'rejected',
      detail: expect.stringContaining('Payment details'),
    })
    await t.run(async (ctx) =>
      ctx.db.patch('receipts', receiptId, {
        reviewState: 'pending',
        publishedAt: undefined,
      }),
    )
    const retried = await t.action(internal.receipts.pipeline.retryReview, {
      receiptId,
    })
    expect(retried).toMatchObject({
      status: 'reviewed',
      reviewState: 'flagged',
      reviewNotes: expect.stringContaining('Payment details'),
    })
    const repair = await t.action(internal.receipts.pipeline.repairFlagged, {
      receiptId,
    })
    expect(repair).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining('Payment details'),
    })
    expect(JSON.stringify([retried, repair]).includes(mockAccount)).toBe(false)
    expect(calls.length).toBe(initial)
    expect((await rows()).usage.length).toBe(initial)
  })
  test('a writer cannot pass invented details to another provider or usage log', async () => {
    const { run, rows } = await setup()
    const calls = stubModels({
      google: extractionReply([cleanDraft({ headline: sensitive })]),
      openai: reviewReply(supportedReview()),
    })
    const result = await run()
    expect(result.status).toBe('failed')
    const { usage, receipts } = await rows()
    expect(receipts).toHaveLength(0)
    expect(usage).toHaveLength(1)
    expect(JSON.stringify([result, usage]).includes(mockAccount)).toBe(false)
    expect(calls).toHaveLength(1)
  })
})
