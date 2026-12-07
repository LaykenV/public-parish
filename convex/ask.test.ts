import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { MAX_RESULTS, limitWords, recordExcerpt } from './ask'
import {
  overrideGatewayTokenMinterForTests,
  resetGatewayTokenMinterForTests,
} from './ai/chatCompletions'
import schema from './schema'
import { modules } from './test.setup'

const BROWSER = 'browser-token-0123456789'

const RECORD = [
  '[[Page 1]]',
  'LOUISIANA PUBLIC SERVICE COMMISSION',
  'The Commission approved the rate increase for Entergy Louisiana customers.',
  'Residential bills rise by $5 a month starting January 1, 2027.',
  'Entergy must file a compliance report by March 1, 2027.',
].join('\n')

function stubModel(answer: Record<string, unknown>) {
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
      extractedText: RECORD,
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
    const trackerId = await ctx.db.insert('trackers', {
      slug: 'louisiana-utility-bill-hikes',
      title: 'Louisiana Utility & Electric Bill Hikes (LPSC)',
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      summaryPlainEnglish: 'Utility bills.',
      totalDollarsLabel: 'No running total yet',
      statusLabel: 'Watching for new records',
      updatedAt: 0,
    })
    await ctx.db.insert('trackers', {
      slug: 'empty-story',
      title: 'Empty story',
      jurisdictionSlug: 'louisiana',
      category: 'other',
      summaryPlainEnglish: 'Nothing yet.',
      totalDollarsLabel: 'No running total yet',
      statusLabel: 'Watching for new records',
      updatedAt: 0,
    })
    const receipt = (await ctx.db.query('receipts').first())!
    await ctx.db.patch('receipts', receipt._id, { trackerIds: [trackerId] })
    await ctx.db.insert('trackerReceipts', {
      trackerId,
      receiptId: receipt._id,
      publishedAt: receipt.publishedAt!,
    })
  })
  return t
}

type Harness = Awaited<ReturnType<typeof setup>>

// Adds a verified receipt that reuses the seeded source and document.
async function addReceipt(
  t: Harness,
  fields: Pick<
    Doc<'receipts'>,
    'slug' | 'headline' | 'jurisdictionSlug' | 'category' | 'searchText'
  > &
    Partial<Doc<'receipts'>>,
) {
  await t.run(async (ctx) => {
    const seed = (await ctx.db.query('receipts').first())!
    const { _id: _seedId, _creationTime: _seedTime, ...base } = seed
    await ctx.db.insert('receipts', {
      ...base,
      trackerIds: [],
      citizenHeatScore: 50,
      ...fields,
    })
  })
}

const logs = (t: Harness) =>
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
  test('a place with no receipts on file means no model call', async () => {
    const calls = stubModel({ answer: 'x', usedSlugs: [] })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'What about the zoo budget?',
      browserToken: BROWSER,
      jurisdictionSlug: 'rapides-parish',
    })
    expect(result).toMatchObject({ outcome: 'no_receipts', citations: [] })
    expect(calls).toHaveLength(0)
    expect((await logs(t)).map((row) => row.outcome)).toEqual(['no_receipts'])
  })

  test('the ITEP starter reads tax break receipts that never say ITEP', async () => {
    const calls = stubModel({
      answer:
        'Entergy seeks a $57,037,500 first-year tax break in St. Charles Parish. The state board has not voted yet.',
      usedSlugs: ['entergy-st-charles-tax-break'],
    })
    const t = await setup()
    await addReceipt(t, {
      slug: 'entergy-st-charles-tax-break',
      headline:
        'Entergy seeks $57,037,500 first-year tax break in St. Charles Parish',
      jurisdictionSlug: 'louisiana',
      category: 'tax_breaks',
      status: 'proposed',
      searchText:
        'Entergy 80% ad valorem tax relief 20260133-ITE St. Charles first year',
    })
    const result = await t.action(api.ask.ask, {
      question: 'Who got the biggest ITEP tax breaks recently?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations.map((citation) => citation.slug)).toEqual([
      'entergy-st-charles-tax-break',
    ])
    // The tax break leads what the model reads.
    const sent = JSON.stringify(calls[0].messages)
    expect(sent.indexOf('entergy-st-charles-tax-break')).toBeLessThan(
      sent.indexOf('entergy-rate-increase'),
    )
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

describe('retrieve', () => {
  const retrieve = (
    t: Harness,
    question: string,
    jurisdictionSlug?: Doc<'receipts'>['jurisdictionSlug'],
  ) =>
    t.query(internal.ask.retrieve, {
      question,
      ...(jurisdictionSlug ? { jurisdictionSlug } : {}),
    })

  test('a place named in the question pulls its receipts first', async () => {
    const t = await setup()
    await addReceipt(t, {
      slug: 'lafayette-drainage',
      headline: 'Lafayette dedicates $29 million for drainage',
      jurisdictionSlug: 'lafayette-parish',
      category: 'coastal_infra',
      citizenHeatScore: 40,
      searchText: 'drainage flood projects capital budget',
    })
    const found = await retrieve(
      t,
      "What's happening in Lafayette Parish this month?",
    )
    expect(found.map((receipt) => receipt.slug)).toEqual([
      'lafayette-drainage',
      // Only two receipts exist, so the hottest one fills in after it.
      'entergy-rate-increase',
    ])
  })

  test('a broad question still gets the hottest receipts', async () => {
    const t = await setup()
    const found = await retrieve(t, "What's the biggest thing happening now?")
    expect(found.map((receipt) => receipt.slug)).toEqual([
      'entergy-rate-increase',
    ])
  })

  test('a place the caller passes limits every read', async () => {
    const t = await setup()
    await addReceipt(t, {
      slug: 'rapides-budget',
      headline: 'Rapides Parish 2027 operating budget on the agenda',
      jurisdictionSlug: 'rapides-parish',
      category: 'contracts_spending',
      searchText: 'Rapides operating budget 2027',
    })
    // The question is about electric bills statewide, but the page asks
    // only about Rapides.
    const found = await retrieve(
      t,
      'Why are Entergy electric bills going up?',
      'rapides-parish',
    )
    expect(found.map((receipt) => receipt.slug)).toEqual(['rapides-budget'])
  })

  test('category matches outrank hotter receipts and the list stays bounded', async () => {
    const t = await setup()
    for (let index = 0; index < 14; index += 1) {
      await addReceipt(t, {
        slug: `audit-${index}`,
        headline: `Audit finding number ${index}`,
        jurisdictionSlug: 'louisiana',
        category: 'audit_waste',
        citizenHeatScore: 10 + index,
        searchText: `report number ${index}`,
      })
    }
    const found = await retrieve(t, 'Latest parish audit findings?')
    expect(found).toHaveLength(MAX_RESULTS)
    expect(found.map((receipt) => receipt.slug)).not.toContain(
      'entergy-rate-increase',
    )
    // Hottest audit first.
    expect(found[0].slug).toBe('audit-13')
  })

  test('receipts that are not verified never come back', async () => {
    const t = await setup()
    await addReceipt(t, {
      slug: 'pending-tax-break',
      headline: 'Pending tax break',
      jurisdictionSlug: 'louisiana',
      category: 'tax_breaks',
      reviewState: 'pending',
      searchText: 'tax break exemption',
    })
    const found = await retrieve(t, 'Any tax breaks?')
    expect(found.map((receipt) => receipt.slug)).toEqual([
      'entergy-rate-increase',
    ])
  })
})

describe('askAboutReceipt', () => {
  const ask = (t: Awaited<ReturnType<typeof setup>>, question: string) =>
    t.action(api.ask.askAboutReceipt, {
      receiptSlug: 'entergy-rate-increase',
      question,
      browserToken: BROWSER,
    })

  test('answers from the record and cites the passage it copied', async () => {
    const calls = stubModel({
      answer: 'Residential bills rise by $5 a month starting January 1, 2027.',
      covered: true,
      quotes: [
        'Residential bills rise by $5 a month starting January 1, 2027.',
      ],
    })
    const t = await setup()
    const result = await ask(t, 'When does the increase start?')
    expect(result).toEqual({
      outcome: 'answered',
      answer: 'Residential bills rise by $5 a month starting January 1, 2027.',
      citations: [
        {
          slug: 'entergy-rate-increase',
          headline: 'Entergy bills go up $5 a month',
          receiptUrl:
            'https://test-deployment.convex.site/receipt/entergy-rate-increase',
          pdfUrl: 'https://lpsc.louisiana.gov/docs/minutes/oct.pdf',
          quote:
            'Residential bills rise by $5 a month starting January 1, 2027.',
        },
      ],
    })
    // The model reads the record itself, inside the fence.
    expect(JSON.stringify(calls[0].messages)).toContain(
      'Entergy must file a compliance report',
    )
    const [row] = await logs(t)
    expect(row).toMatchObject({ outcome: 'answered' })
    expect(row.receiptIds).toHaveLength(1)
  })

  test('a quote that is not in the record is refused', async () => {
    stubModel({
      answer: 'Entergy gets a bonus.',
      covered: true,
      quotes: ['Entergy receives a performance bonus.'],
    })
    const t = await setup()
    const result = await ask(t, 'Does Entergy get a bonus?')
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    expect(result.answer).not.toContain('bonus')
  })

  test('a dollar figure the record never states is refused', async () => {
    stubModel({
      answer: 'Bills rise by $9 a month.',
      covered: true,
      quotes: ['Residential bills rise by $5 a month'],
    })
    const t = await setup()
    const result = await ask(t, 'How much do bills rise?')
    expect(result.outcome).toBe('refused')
  })

  test('a question the record does not cover is refused', async () => {
    stubModel({ answer: 'Not in the record.', covered: false, quotes: [] })
    const t = await setup()
    expect((await ask(t, 'Who voted no?')).outcome).toBe('refused')
  })

  test('an unknown receipt costs no model call', async () => {
    const calls = stubModel({ answer: 'x', covered: true, quotes: [] })
    const t = await setup()
    const result = await t.action(api.ask.askAboutReceipt, {
      receiptSlug: 'no-such-receipt',
      question: 'What is this?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('no_receipts')
    expect(calls).toHaveLength(0)
  })

  test('shares the per-browser rate limit with Ask', async () => {
    stubModel({ answer: 'Not in the record.', covered: false, quotes: [] })
    const t = await setup()
    for (let index = 0; index < 5; index += 1) {
      await ask(t, `Question number ${index}?`)
    }
    await expect(
      t.action(api.ask.ask, {
        question: 'One more question?',
        browserToken: BROWSER,
      }),
    ).rejects.toThrow(/Too many questions/)
  })
})

describe('askAboutTracker', () => {
  test('answers across the tracker and keeps only receipts it handed over', async () => {
    const calls = stubModel({
      answer: 'Entergy bills go up $5 a month.',
      usedSlugs: ['entergy-rate-increase', 'made-up-receipt'],
    })
    const t = await setup()
    const result = await t.action(api.ask.askAboutTracker, {
      trackerSlug: 'louisiana-utility-bill-hikes',
      question: 'How much are bills going up?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations.map((citation) => citation.slug)).toEqual([
      'entergy-rate-increase',
    ])
    expect(JSON.stringify(calls[0].messages)).toContain(
      'Louisiana Utility & Electric Bill Hikes',
    )
  })

  test('a figure that is in no receipt is refused', async () => {
    stubModel({
      answer: 'Bills went up $90 a month.',
      usedSlugs: ['entergy-rate-increase'],
    })
    const t = await setup()
    const result = await t.action(api.ask.askAboutTracker, {
      trackerSlug: 'louisiana-utility-bill-hikes',
      question: 'How much are bills going up?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
  })

  test('a tracker with no receipts costs no model call', async () => {
    const calls = stubModel({ answer: 'x', usedSlugs: [] })
    const t = await setup()
    const result = await t.action(api.ask.askAboutTracker, {
      trackerSlug: 'empty-story',
      question: 'What is going on?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('no_receipts')
    expect(calls).toHaveLength(0)
  })
})

describe('recordExcerpt', () => {
  test('sends a short record whole', () => {
    expect(recordExcerpt('short record', ['short'], 100)).toBe('short record')
  })

  test('starts at the top when the quote is near it', () => {
    const text = `quote here ${'x'.repeat(500)}`
    const excerpt = recordExcerpt(text, ['quote here'], 100)
    expect(excerpt.startsWith('quote here')).toBe(true)
    expect(excerpt.endsWith('[...]')).toBe(true)
  })

  test('centers on a quote past the window', () => {
    const text = `${'a'.repeat(1_000)} the key passage ${'b'.repeat(1_000)}`
    const excerpt = recordExcerpt(text, ['the key passage'], 200)
    expect(excerpt).toContain('the key passage')
    expect(excerpt.startsWith('[...]')).toBe(true)
    expect(excerpt.length).toBeLessThanOrEqual(200 + 12)
  })
})

describe('limitWords', () => {
  test('keeps whole sentences under the cap', () => {
    expect(limitWords('One two three. Four five six. Seven eight.', 6)).toBe(
      'One two three. Four five six.',
    )
    expect(limitWords('Short answer.', 6)).toBe('Short answer.')
  })
})
