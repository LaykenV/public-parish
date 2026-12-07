import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import {
  overrideGatewayTokenMinterForTests,
  resetGatewayTokenMinterForTests,
} from '../ai/chatCompletions'
import schema from '../schema'
import { modules } from '../test.setup'
import { EXTRACTION_JSON_SCHEMA } from './extractionPrompt'
import type { ReviewResult } from './reviewPrompt'
import { draftStatements } from './statements'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from './testDocument.fixture'
import {
  checkDraft,
  checkPlainSummary,
  decideReviewState,
  EMPTY_SUMMARY_PROBLEM,
} from './validation'

describe('plain-English summary checks', () => {
  test('a summary with a dollar figure the record never states is flagged', () => {
    const draft = cleanDraft({
      plainEnglishSummary: 'The parish will pay Gulf Paving $9.4 million.',
    })
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([
      'Dollar figure "$9.4 million" in the plain-English summary does not match any dollar figure in the record.',
    ])
  })

  test('an empty or long summary is flagged', () => {
    expect(
      checkDraft(cleanDraft({ plainEnglishSummary: ' ' }), TEST_DOCUMENT_TEXT),
    ).toEqual([EMPTY_SUMMARY_PROBLEM])
    expect(
      checkDraft(
        cleanDraft({ plainEnglishSummary: 'Main Street. '.repeat(50) }),
        TEST_DOCUMENT_TEXT,
      ),
    ).toEqual(['Plain-English summary is 650 characters; the cap is 550.'])
  })

  test('four bullets are allowed and each is its own statement', () => {
    const draft = cleanDraft({
      tldrBullets: [
        'The Parish Council hired Gulf Paving LLC for $1,250,000.',
        'The work covers Main Street from First to Fifth Avenue.',
        'Work begins February 1, 2027.',
        'A public hearing on the second phase is set for January 15, 2027.',
      ],
    })
    expect(checkDraft(draft, TEST_DOCUMENT_TEXT)).toEqual([])
    const ids = draftStatements(draft).map((statement) => statement.id)
    expect(ids).toContain('plain_summary')
    expect(ids).toContain('bullet_4')
  })

  test('the reviewer must support the summary for the receipt to verify', () => {
    const draft = cleanDraft()
    const review = supportedReview(draft)
    const entry = review.results.find((r) => r.id === 'plain_summary')!
    entry.claims[0].status = 'unsupported'
    entry.claims[0].supportingPassage = null
    entry.claims[0].note = 'The record does not say when work begins.'
    entry.verdict = 'unsupported'
    const decision = decideReviewState({
      draft,
      draftProblems: [],
      statements: draftStatements(draft),
      review: { kind: 'finished', result: review },
      documentText: TEST_DOCUMENT_TEXT,
    })
    expect(decision.reviewState).toBe('flagged')
    expect(decision.reviewNotes).toContain('Unsupported (plain_summary)')
  })

  test('a rebuilt draft with no summary sends no summary statement', () => {
    const draft = cleanDraft({ plainEnglishSummary: '' })
    expect(draftStatements(draft).map((s) => s.id)).not.toContain(
      'plain_summary',
    )
  })

  test('checkPlainSummary runs the length and money checks alone', () => {
    expect(
      checkPlainSummary(
        'The parish hired Gulf Paving LLC for $1.25 million.',
        TEST_DOCUMENT_TEXT,
      ),
    ).toEqual([])
    expect(
      checkPlainSummary('It costs $2 million.', TEST_DOCUMENT_TEXT),
    ).toEqual([
      'Dollar figure "$2 million" in the plain-English summary does not match any dollar figure in the record.',
    ])
  })

  test('the extraction schema asks for the summary and up to four bullets', () => {
    const receipt = (
      EXTRACTION_JSON_SCHEMA as {
        properties: {
          receipts: {
            items: {
              required: string[]
              properties: { tldrBullets: { maxItems: number } }
            }
          }
        }
      }
    ).properties.receipts.items
    expect(receipt.required).toContain('plainEnglishSummary')
    expect(receipt.properties.tldrBullets.maxItems).toBe(4)
  })
})

// The backfill for receipts saved before summaries existed.

const SUMMARY =
  'The Parish Council hired Gulf Paving LLC for $1,250,000 to repave Main Street. The work runs from First to Fifth Avenue.'

function reply(model: string, parsed: unknown): Response {
  return Response.json({
    id: `gen-${model}`,
    model,
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify(parsed) } },
    ],
    usage: {
      prompt_tokens: 2_000,
      completion_tokens: 300,
      total_tokens: 2_300,
    },
  })
}

function summaryReview(verdict: 'supported' | 'unsupported'): ReviewResult {
  return {
    results: [
      {
        id: 'plain_summary',
        claims: [
          {
            span: SUMMARY,
            status: verdict,
            supportingPassage:
              verdict === 'supported'
                ? 'approved a contract with Gulf Paving LLC in the amount'
                : null,
            note: verdict === 'supported' ? null : 'Not in the record.',
          },
        ],
        verdict,
        verdictNote: null,
      },
    ],
  }
}

function stubModels(summary: string, review: ReviewResult) {
  const models: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      models.push(body.model)
      return body.model.startsWith('google/')
        ? reply(body.model, { plainEnglishSummary: summary })
        : reply(body.model, review)
    }),
  )
  return models
}

async function setupLegacyReceipt() {
  const t = convexTest(schema, modules)
  const receiptId = await t.run(async (ctx) => {
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'sources',
      allowanceMicros: 5_000_000,
      chargedMicros: 0,
      enabled: true,
      expiresAt: Date.now() + 86_400_000,
      updatedAt: 0,
    })
    const sourceId = await ctx.db.insert('sources', {
      slug: 'example-parish-council',
      name: 'Example Parish Council',
      jurisdictionSlug: 'rapides-parish',
      category: 'parish',
      rootUrl: 'https://example.gov',
      allowedHosts: ['example.gov'],
      adapterType: 'test',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://example.gov/minutes.pdf',
      title: 'Resolution 2026-114',
      contentHash: 'hash',
      extractedText: TEST_DOCUMENT_TEXT,
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    const draft = cleanDraft()
    return await ctx.db.insert('receipts', {
      slug: 'parish-pays-125-million-to-repave-main-street',
      sourceId,
      documentId,
      jurisdictionSlug: 'rapides-parish',
      category: draft.category,
      headline: draft.headline,
      tldrBullets: draft.tldrBullets,
      moneyImpact: { amountUsd: 1_250_000, summary: draft.moneyImpact.summary },
      status: 'approved',
      nextDeadline: {},
      citizenHeatScore: 65,
      heatSignals: ['contract_over_100k'],
      heatReason: 'A contract.',
      heatModelScore: 65,
      citations: [
        {
          quote: draft.citations[0].quote,
          pageOrSection: 'Not stated',
          url: 'https://example.gov/minutes.pdf',
        },
      ],
      trackerIds: [],
      videoBrief: { hook: 'h', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'google/gemini-4-neon',
      promptVersions: { extraction: 'x', review: 'y' },
      publishedAt: 1,
      searchText: draft.headline,
    })
  })
  return { t, receiptId }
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

describe('summary backfill', () => {
  test('a reviewed summary is saved and the slug stays the same', async () => {
    const models = stubModels(SUMMARY, summaryReview('supported'))
    const { t, receiptId } = await setupLegacyReceipt()
    const result = await t.action(
      internal.receipts.pipeline.backfillPlainSummary,
      { receiptId },
    )
    expect(result).toEqual({ status: 'updated', detail: SUMMARY })
    // The writer and the reviewer are different models.
    expect(models).toEqual(['google/gemini-4-neon', 'openai/gpt-6.1-terra'])
    const shown = await t.query(api.receipts.public.bySlug, {
      slug: 'parish-pays-125-million-to-repave-main-street',
    })
    expect(shown?.plainEnglishSummary).toBe(SUMMARY)
    const row = await t.run(async (ctx) => await ctx.db.get(receiptId))
    expect(row?.searchText).toContain('First to Fifth Avenue')

    // A second run does nothing and spends nothing.
    const again = await t.action(
      internal.receipts.pipeline.backfillPlainSummary,
      { receiptId },
    )
    expect(again.status).toBe('skipped')
    expect(models).toHaveLength(2)
  })

  test('a summary the reviewer rejects is not saved', async () => {
    stubModels(SUMMARY, summaryReview('unsupported'))
    const { t, receiptId } = await setupLegacyReceipt()
    const result = await t.action(
      internal.receipts.pipeline.backfillPlainSummary,
      { receiptId },
    )
    expect(result.status).toBe('rejected')
    const row = await t.run(async (ctx) => await ctx.db.get(receiptId))
    expect(row?.plainEnglishSummary).toBeUndefined()
  })

  test('a summary with a made-up dollar figure never reaches the reviewer', async () => {
    const models = stubModels(
      'The parish pays $9 million for the road.',
      summaryReview('supported'),
    )
    const { t, receiptId } = await setupLegacyReceipt()
    const result = await t.action(
      internal.receipts.pipeline.backfillPlainSummaries,
      { limit: 5 },
    )
    expect(result).toEqual({ updated: 0, rejected: 1, failed: 0, skipped: 0 })
    expect(models).toEqual(['google/gemini-4-neon'])
    const row = await t.run(async (ctx) => await ctx.db.get(receiptId))
    expect(row?.plainEnglishSummary).toBeUndefined()
  })
})
