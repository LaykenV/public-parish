import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api } from './_generated/api'
import {
  overrideGatewayTokenMinterForTests,
  resetGatewayTokenMinterForTests,
} from './ai/chatCompletions'
import schema from './schema'
import { modules } from './test.setup'

const BROWSER = 'browser-token-0123456789'

function stubModel(answer: { answer: string; usedSlugs: string[] }) {
  const calls: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return Response.json({
        id: 'gen-1',
        model: 'google/gemini-4-neon',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(answer) },
          },
        ],
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 200,
          total_tokens: 1_200,
        },
      })
    }),
  )
  return calls
}

async function setup() {
  const t = convexTest(schema, modules)
  rateLimiterTest.register(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'ask',
      allowanceMicros: 2_000_000,
      chargedMicros: 0,
      enabled: true,
      expiresAt: Date.now() + 86_400_000,
      updatedAt: 0,
    })
    const sourceId = await ctx.db.insert('sources', {
      slug: 'lpsc',
      name: 'LPSC',
      jurisdictionSlug: 'louisiana',
      category: 'utility',
      rootUrl: 'https://lpsc.louisiana.gov',
      allowedHosts: ['lpsc.louisiana.gov'],
      adapterType: 'html',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://lpsc.louisiana.gov/docs/minutes/oct.pdf',
      title: 'Minutes',
      contentHash: 'h',
      extractedText: 'text',
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    await ctx.db.insert('receipts', {
      slug: 'entergy-rate-increase',
      sourceId,
      documentId,
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      headline: 'Entergy bills go up $5 a month',
      tldrBullets: ['The commission approved a rate increase.'],
      moneyImpact: { amountUsd: 5, summary: 'About $5 more a month.' },
      status: 'approved',
      nextDeadline: {},
      citizenHeatScore: 90,
      heatSignals: ['utility_rate_hike'],
      heatReason: 'Rate hike.',
      heatModelScore: 90,
      citations: [
        {
          quote: 'approved the rate increase',
          pageOrSection: 'Not stated',
          url: 'https://lpsc.louisiana.gov/docs/minutes/oct.pdf',
        },
      ],
      trackerIds: [],
      videoBrief: { hook: 'h', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'google/gemini-4-neon',
      promptVersions: { extraction: 'x', review: 'y' },
      publishedAt: Date.now(),
      searchText: 'Entergy bills go up rate increase electric',
    })
  })
  return t
}

const logs = (t: Awaited<ReturnType<typeof setup>>) =>
  t.run(async (ctx) => await ctx.db.query('askLogs').collect())

beforeEach(() => {
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_REVIEW_ID', 'openai/gpt-6.1-terra')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  vi.stubEnv('CONVEX_SITE_URL', 'https://test-deployment.convex.site')
  overrideGatewayTokenMinterForTests(async () => 'test-gateway-token')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetGatewayTokenMinterForTests()
})

describe('ask', () => {
  test('no matching receipts means no model call', async () => {
    const calls = stubModel({ answer: 'x', usedSlugs: [] })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'What about the zoo budget?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'no_receipts', citations: [] })
    expect(calls).toHaveLength(0)
    expect((await logs(t)).map((row) => row.outcome)).toEqual(['no_receipts'])
  })

  test('an invented citation is dropped and the real one is kept', async () => {
    const calls = stubModel({
      answer: 'Entergy bills go up about $5 a month.',
      usedSlugs: ['entergy-rate-increase', 'made-up-receipt'],
    })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'Why are Entergy bills going up?',
      browserToken: BROWSER,
    })
    expect(calls).toHaveLength(1)
    expect(result.outcome).toBe('answered')
    expect(result.citations).toEqual([
      {
        slug: 'entergy-rate-increase',
        headline: 'Entergy bills go up $5 a month',
        receiptUrl:
          'https://test-deployment.convex.site/receipt/entergy-rate-increase',
        pdfUrl: 'https://lpsc.louisiana.gov/docs/minutes/oct.pdf',
        quote: 'approved the rate increase',
      },
    ])
    const [row] = await logs(t)
    expect(row).toMatchObject({
      outcome: 'answered',
      model: 'google/gemini-4-neon',
    })
  })

  test('an answer whose only citation is invented is refused', async () => {
    stubModel({ answer: 'Bills went up $90.', usedSlugs: ['made-up-receipt'] })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'Why are Entergy bills going up?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    expect(result.answer).not.toContain('$90')
  })
})
