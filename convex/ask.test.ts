import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { MAX_RECORD_CHARS, MAX_RESULTS, limitWords, recordExcerpt } from './ask'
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
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>
      calls.push(parsed)
      return Response.json({
        id: 'gen-1',
        model: String(parsed.model ?? 'gemini-4-hydrogen'),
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

const ITEP_RECORD = [
  '[[Page 1]]',
  'BOARD OF COMMERCE AND INDUSTRY',
  '| COMPANY | APPLICATION | FIRST YEAR OF EXEMPTION (ESTIMATE) | TAXES PAID |',
  '| --- | --- | --- | --- |',
  '| Entergy Louisiana, LLC | 20260133-ITE | $57,037,500 | $14,259,375 |',
].join('\n')

// An ITEP receipt on its own record, a Firecrawl table whose column header
// says the figure is an estimate.
async function addItepReceipt(t: Harness) {
  await t.run(async (ctx) => {
    const seed = (await ctx.db.query('receipts').first())!
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId: seed.sourceId,
      url: 'https://www.opportunitylouisiana.gov/itep/dec.pdf',
      title: 'Board agenda',
      contentHash: 'itep',
      extractedText: ITEP_RECORD,
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    const { _id: _seedId, _creationTime: _seedTime, ...base } = seed
    await ctx.db.insert('receipts', {
      ...base,
      documentId,
      slug: 'entergy-st-charles-itep',
      headline: 'Entergy seeks $57,037,500 first-year tax break',
      category: 'tax_breaks',
      status: 'proposed',
      moneyImpact: {
        amountUsd: 57_037_500,
        summary: 'An estimated $57,037,500 in the first year.',
      },
      citations: [
        {
          quote: 'FIRST YEAR OF EXEMPTION (ESTIMATE)',
          pageOrSection: 'Page 1',
          url: 'https://www.opportunitylouisiana.gov/itep/dec.pdf',
        },
      ],
      trackerIds: [],
      searchText: 'Entergy ITEP St. Charles',
    })
  })
}

const logs = (t: Harness) =>
  t.run(async (ctx) => await ctx.db.query('askLogs').collect())

beforeEach(() => {
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-openrouter-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  vi.stubEnv('CONVEX_SITE_URL', 'https://test-deployment.convex.site')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('ask', () => {
  test('a place with no receipts on file means no model call', async () => {
    const calls = stubModel({ answer: 'x', covered: true, usedSlugs: [] })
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
      covered: true,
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
  test.each([
    ['global', false],
    ['tracker', false],
    ['global', true],
    ['tracker', true],
  ] as const)(
    '%s Ask keeps one link for selected quotes (include total %s)',
    async (surface, includeTotal) => {
      const slug = 'entergy-rate-increase'
      const quote = 'The plan includes $200,000 for transformers.'
      const total = 'The approved plan totals $900,000.'
      const key = `${slug}#quote-3`
      const calls = stubModel({
        answer: includeTotal ? total + ' ' + quote : quote,
        covered: true,
        usedSlugs: [
          key,
          ...(includeTotal ? [slug] : []),
          key,
          `${slug}#quote-99`,
        ],
      })
      const t = await setup()
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('receipts').unique())!
        const source = row.citations[0]
        await ctx.db.patch('receipts', row._id, {
          citations: [
            { ...source, quote: total },
            { ...source, quote: 'The plan includes $300,000 for poles.' },
            { ...source, quote },
          ],
          moneyImpact: {
            summary: 'Entergy plans upgrades.',
            amountUsd: 900_000,
            items: [
              { label: 'Poles', amount: '$300,000', citationIndex: 1 },
              { label: 'Transformers', amount: '$200,000', citationIndex: 2 },
            ],
          },
        })
      })
      const question = {
        question: 'What will Entergy spend on transformers?',
        browserToken: BROWSER,
      }
      const result =
        surface === 'tracker'
          ? await t.action(api.ask.askAboutTracker, {
              ...question,
              trackerSlug: 'louisiana-utility-bill-hikes',
            })
          : await t.action(api.ask.ask, question)
      const prompt = JSON.stringify(calls[0].messages)
      expect(prompt).toContain(key)
      expect(prompt).toContain('Never add the items')
      expect(result.citations).toMatchObject([
        { slug, quote: includeTotal ? `${total} … ${quote}` : quote },
      ])
    },
  )

  test('an invented citation is dropped and the real one is kept', async () => {
    const calls = stubModel({
      answer: 'Entergy bills go up about $5 a month.',
      covered: true,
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
      model: 'gemini-4-hydrogen',
    })
  })

  test('an answer whose only citation is invented is refused', async () => {
    stubModel({
      answer: 'Bills went up $90.',
      covered: true,
      usedSlugs: ['made-up-receipt'],
    })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'Why are Entergy bills going up?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    expect(result.answer).not.toContain('$90')
  })

  test('a civic question is answered from the notes with no receipt cited', async () => {
    const calls = stubModel({
      answer:
        'In Louisiana, ITEP lets a manufacturer skip part of its local property tax for a set number of years. Property taxes pay for parish schools, the sheriff, and parish government, so that money is not collected.',
      covered: true,
      usedSlugs: [],
    })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'What is ITEP and how does it affect local schools?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations).toEqual([])
    expect(result.answer).toContain('parish schools')
    const sent = JSON.stringify(calls[0].messages)
    expect(sent).toContain('BEGIN CIVIC CONTEXT')
    expect(sent).toContain('Industrial Tax Exemption Program')
    const [row] = await logs(t)
    expect(row).toMatchObject({ outcome: 'answered', receiptIds: [] })
  })

  test('the meeting question gets the Open Meetings note', async () => {
    const calls = stubModel({
      answer:
        'In Louisiana, a parish council must let the public comment before it votes on an agenda item.',
      covered: true,
      usedSlugs: [],
    })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'How do I speak at a parish council meeting?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(JSON.stringify(calls[0].messages)).toContain(
      'Speaking at public meetings',
    )
  })

  test('an off-topic question the model marks not covered is refused', async () => {
    stubModel({
      answer: 'It will be sunny and 75 degrees.',
      covered: false,
      usedSlugs: [],
    })
    const t = await setup()
    const result = await t.action(api.ask.ask, {
      question: 'What is the weather tomorrow?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    expect(result.answer).not.toContain('sunny')
  })

  test('a tracker the question names goes to the model with its receipts', async () => {
    const calls = stubModel({
      answer:
        'In this filing, Entergy Louisiana asks the LPSC to approve three gas plants to power the Meta data center.',
      covered: true,
      usedSlugs: ['entergy-meta-power-plants'],
    })
    const t = await setup()
    await addMetaTracker(t)
    const result = await t.action(api.ask.ask, {
      question: 'Tell me about the Meta data center in Richland Parish',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations.map((citation) => citation.slug)).toEqual([
      'entergy-meta-power-plants',
    ])
    const sent = JSON.stringify(calls[0].messages)
    expect(sent).toContain('BEGIN TRACKERS')
    expect(sent).toContain('Meta’s Richland Parish data center')
  })
})

// Seeds the Meta tracker and the LPSC receipt linked to it. The receipt is
// a utilities receipt that never says "Richland" or "data center", and a
// hotter SpaceX land receipt is the decoy.
async function addMetaTracker(t: Harness) {
  await addReceipt(t, {
    slug: 'entergy-meta-power-plants',
    headline: 'Entergy asks to build three gas plants for Meta Platforms',
    jurisdictionSlug: 'louisiana',
    category: 'utilities',
    citizenHeatScore: 60,
    searchText: 'Entergy Louisiana Meta Platforms gas plants LPSC docket',
  })
  await addReceipt(t, {
    slug: 'spacex-land-deal',
    headline: 'SpaceX gets a land lease near the port',
    jurisdictionSlug: 'louisiana',
    category: 'industry_land',
    citizenHeatScore: 99,
    searchText: 'SpaceX land lease industrial center',
  })
  await t.run(async (ctx) => {
    const trackerId = await ctx.db.insert('trackers', {
      slug: 'meta-richland-parish-data-center',
      title: 'Meta’s Richland Parish data center',
      jurisdictionSlug: 'louisiana',
      category: 'industry_land',
      summaryPlainEnglish:
        'Meta is building a large data center near Holly Ridge. Entergy wants new gas plants to power it.',
      totalDollarsLabel: '$3.2 billion in power plants',
      statusLabel: 'Approved by the LPSC',
      nextMilestone: 'Plants due online in 2028',
      featuredRank: 1,
      updatedAt: 0,
    })
    const receipt = (await ctx.db
      .query('receipts')
      .withIndex('by_slug', (q) => q.eq('slug', 'entergy-meta-power-plants'))
      .unique())!
    await ctx.db.insert('trackerReceipts', {
      trackerId,
      receiptId: receipt._id,
      publishedAt: receipt.publishedAt!,
    })
  })
}

describe('retrieve', () => {
  const retrieve = async (
    t: Harness,
    question: string,
    jurisdictionSlug?: Doc<'receipts'>['jurisdictionSlug'],
  ) =>
    (
      await t.query(internal.ask.retrieve, {
        question,
        ...(jurisdictionSlug ? { jurisdictionSlug } : {}),
      })
    ).receipts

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

  test('a tracker the question names pulls its receipts first', async () => {
    const t = await setup()
    await addMetaTracker(t)
    const found = await t.query(internal.ask.retrieve, {
      question: 'Tell me about the Meta data center in Richland Parish',
    })
    expect(found.receipts[0].slug).toBe('entergy-meta-power-plants')
    expect(found.trackers[0]).toEqual({
      title: 'Meta’s Richland Parish data center',
      category: 'industry_land',
      summaryPlainEnglish:
        'Meta is building a large data center near Holly Ridge. Entergy wants new gas plants to power it.',
      totalDollarsLabel: '$3.2 billion in power plants',
      statusLabel: 'Approved by the LPSC',
      nextMilestone: 'Plants due online in 2028',
    })
  })

  test('an archived or out-of-scope tracker is not matched', async () => {
    const t = await setup()
    await addMetaTracker(t)
    await t.run(async (ctx) => {
      const tracker = (await ctx.db
        .query('trackers')
        .withIndex('by_slug', (q) =>
          q.eq('slug', 'meta-richland-parish-data-center'),
        )
        .unique())!
      await ctx.db.patch('trackers', tracker._id, { archivedAt: 1 })
    })
    const found = await t.query(internal.ask.retrieve, {
      question: 'Tell me about the Meta data center in Richland Parish',
    })
    expect(found.trackers.map((tracker) => tracker.title)).not.toContain(
      'Meta’s Richland Parish data center',
    )
    const scoped = await t.query(internal.ask.retrieve, {
      question: 'What is happening with electric bills?',
      jurisdictionSlug: 'rapides-parish',
    })
    expect(scoped.trackers).toEqual([])
  })

  test('a receipt that has more of the question’s words ranks first', async () => {
    const t = await setup()
    await addReceipt(t, {
      slug: 'vermilion-solar',
      headline: 'Solar farm asks for a tax break in Vermilion Parish',
      jurisdictionSlug: 'louisiana',
      category: 'other',
      citizenHeatScore: 20,
      searchText: 'solar farm Vermilion Parish property',
    })
    await addReceipt(t, {
      slug: 'caddo-solar',
      headline: 'Caddo Parish solar panels for the courthouse',
      jurisdictionSlug: 'louisiana',
      category: 'other',
      citizenHeatScore: 95,
      searchText: 'solar panels courthouse Caddo',
    })
    const found = await retrieve(
      t,
      'Tell me about the solar farm going in Vermilion',
    )
    expect(found.slice(0, 2).map((receipt) => receipt.slug)).toEqual([
      'vermilion-solar',
      'caddo-solar',
    ])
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

  test('a quote that is not in the record falls back to the receipt citation', async () => {
    stubModel({
      answer: 'The Commission approved the rate increase.',
      covered: true,
      quotes: ['Entergy receives a performance bonus.'],
    })
    const t = await setup()
    const result = await ask(t, 'What did the Commission decide?')
    expect(result.outcome).toBe('answered')
    expect(result.citations).toHaveLength(1)
    // The receipt's own checked quote, never the made-up one.
    expect(result.citations[0].quote).toBe('approved the rate increase')
  })

  test('keeps an estimated figure and a table row copied without its pipes', async () => {
    const calls = stubModel({
      answer:
        'Entergy seeks an estimated $57,037,500 first-year tax break. The record lists $14,259,375 in taxes it would still pay.',
      covered: true,
      quotes: ['Entergy Louisiana LLC 20260133-ITE $57,037,500 $14,259,375'],
    })
    const t = await setup()
    await addItepReceipt(t)
    const result = await t.action(api.ask.askAboutReceipt, {
      receiptSlug: 'entergy-st-charles-itep',
      question: 'What are the exact dollar numbers?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.answer).toContain('estimated $57,037,500')
    expect(result.citations).toEqual([
      expect.objectContaining({
        slug: 'entergy-st-charles-itep',
        quote: 'FIRST YEAR OF EXEMPTION (ESTIMATE)',
      }),
    ])
    const sent = JSON.stringify(calls[0].messages)
    expect(sent).toContain('BEGIN CIVIC CONTEXT')
    expect(sent).toContain('Industrial Tax Exemption Program')
  })

  test('a civic question about the receipt cites the receipt', async () => {
    stubModel({
      answer:
        'In Louisiana, property taxes pay for parish schools, the sheriff, and parish government. An exemption means that money is not collected.',
      covered: true,
      quotes: [],
    })
    const t = await setup()
    await addItepReceipt(t)
    const result = await t.action(api.ask.askAboutReceipt, {
      receiptSlug: 'entergy-st-charles-itep',
      question: 'Who pays for this?',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations.map((citation) => citation.slug)).toEqual([
      'entergy-st-charles-itep',
    ])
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
      covered: true,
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

  test('a civic answer on a tracker stands with no receipt cited', async () => {
    const calls = stubModel({
      answer:
        'In Louisiana, a utility asks the Public Service Commission for a rate change. The Commission can approve it, change it, or turn it down.',
      covered: true,
      usedSlugs: [],
    })
    const t = await setup()
    const result = await t.action(api.ask.askAboutTracker, {
      trackerSlug: 'louisiana-utility-bill-hikes',
      question: 'How do utility rate hikes work?',
      browserToken: BROWSER,
    })
    expect(result).toMatchObject({ outcome: 'answered', citations: [] })
    const sent = JSON.stringify(calls[0].messages)
    expect(sent).toContain('BEGIN TRACKER')
    expect(sent).toContain('Utility rates (LPSC)')
  })

  test('an answer resting only on a made-up receipt is refused', async () => {
    stubModel({
      answer: 'Bills went up $90 a month.',
      covered: true,
      usedSlugs: ['made-up-receipt'],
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
    const calls = stubModel({ answer: 'x', covered: true, usedSlugs: [] })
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

  test('keeps the top and centers on a quote past the window', () => {
    const text = `${'a'.repeat(1_000)} the key passage ${'b'.repeat(1_000)}`
    const excerpt = recordExcerpt(text, ['the key passage'], 200)
    expect(excerpt).toContain('the key passage')
    expect(excerpt.startsWith('a'.repeat(50))).toBe(true)
    expect(excerpt.length).toBeLessThanOrEqual(200 + 14)
  })

  test('a long PDF keeps its header and a table row past 18,000 characters', () => {
    const header =
      'BOARD OF COMMERCE AND INDUSTRY\nMeeting of December 3, 2026\nLaSalle Building, Baton Rouge\nPost Office Box 94185\n'
    const row = '| Entergy Louisiana, LLC | 20260133-ITE | $57,037,500 |'
    const filler = (length: number) =>
      Array.from({ length: Math.ceil(length / 50) }, (_, index) =>
        `| Other company ${String(index).padStart(5, '0')} | renewal row |`.padEnd(
          49,
        ),
      )
        .join('\n')
        .slice(0, length)
    const before = `${header}${filler(18_200 - header.length)}\n`
    const text = `${before}${row}\n${filler(30_000 - before.length - row.length)}`
    expect(text.length).toBeGreaterThan(29_000)
    expect(text.indexOf(row)).toBeGreaterThan(18_000)
    // The first citation is only the cover page address.
    const excerpt = recordExcerpt(text, [
      'Post Office Box 94185',
      'Entergy Louisiana, LLC | 20260133-ITE | $57,037,500',
    ])
    expect(excerpt).toContain('BOARD OF COMMERCE AND INDUSTRY')
    expect(excerpt).toContain('Meeting of December 3, 2026')
    expect(excerpt).toContain(row)
    expect(excerpt.length).toBeLessThanOrEqual(MAX_RECORD_CHARS + 20)
  })

  test('the header and the window join into one span when they meet', () => {
    const text = `${'h'.repeat(60)}${'x'.repeat(30)} deep quote here ${'y'.repeat(400)}`
    const excerpt = recordExcerpt(text, ['deep quote here'], 240)
    expect(excerpt).toBe(`${text.slice(0, 240)}\n[...]`)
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

describe('archived records and curated reference links', () => {
  test('answers from an archived no_receipts document and cites its official PDF', async () => {
    const calls = stubModel({
      answer:
        'Vermilion Parish Fire Protection District No. 7 reported $142,310 in revenues and zero audit findings for 2025.',
      covered: true,
      usedSlugs: ['archive:1'],
    })
    const t = await setup()
    await t.run(async (ctx) => {
      const sourceId = await ctx.db.insert('sources', {
        slug: 'lla-test',
        name: 'Louisiana Legislative Auditor',
        jurisdictionSlug: 'vermilion-parish',
        category: 'audit',
        rootUrl: 'https://www.lla.la.gov',
        allowedHosts: ['www.lla.la.gov'],
        adapterType: 'lla_json',
        cadenceHours: 24,
        status: 'active',
      })
      await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.lla.la.gov/fire-district-7.pdf',
        title: 'Vermilion Parish Fire Protection District No. 7 Annual Report',
        contentHash: 'fire-hash',
        extractedText:
          'Vermilion Parish Fire Protection District No. 7 had total revenues of $142,310 and zero compliance findings for 2025.',
        extractedTextTruncated: false,
        publishedDate: '2026-06-15',
        fetchedAt: 1,
        status: 'no_receipts',
        statusDetail: 'Archived for Ask only.',
      })
    })

    const result = await t.action(api.ask.ask, {
      question:
        'Did Vermilion Parish Fire Protection District 7 have audit findings?',
      browserToken: BROWSER,
      jurisdictionSlug: 'vermilion-parish',
    })
    expect(result.outcome).toBe('answered')
    expect(result.citations).toEqual([
      {
        slug: '',
        headline:
          'Vermilion Parish Fire Protection District No. 7 Annual Report',
        receiptUrl: 'https://www.lla.la.gov/fire-district-7.pdf',
        pdfUrl: 'https://www.lla.la.gov/fire-district-7.pdf',
        quote:
          'Vermilion Parish Fire Protection District No. 7 had total revenues of $142,310 and zero compliance findings for 2025.',
      },
    ])
    expect(JSON.stringify(calls[0].messages)).toContain('ARCHIVED RECORDS')
    expect(calls[0].model).toBe('gemini-4-hydrogen')
  })

  test('injects curated official portal links only when the question asks about meetings or speaking', async () => {
    const calls = stubModel({
      answer: 'Under Louisiana Open Meetings Law, you can speak before a vote.',
      covered: true,
      usedSlugs: [],
    })
    const t = await setup()
    await t.action(api.ask.ask, {
      question: 'How do I speak at an LPSC meeting?',
      browserToken: BROWSER,
    })
    expect(JSON.stringify(calls[0].messages)).toContain('BEGIN REFERENCE LINKS')
    expect(JSON.stringify(calls[0].messages)).toContain('lpsc.louisiana.gov')

    await t.action(api.ask.ask, {
      question: 'How much did Entergy bills go up?',
      browserToken: BROWSER,
    })
    expect(JSON.stringify(calls[1].messages)).not.toContain(
      'BEGIN REFERENCE LINKS',
    )
  })
})
