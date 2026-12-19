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
        {
          quote:
            'Residential bills rise by $5 a month starting January 1, 2027.',
          pageOrSection: 'Page 1',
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
        'Entergy seeks a $57,037,500 first-year tax break in St. Charles Parish.',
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
      citations: [
        {
          quote:
            'Entergy Louisiana requests a $57,037,500 tax exemption for year one.',
          pageOrSection: 'Page 2',
          url: 'https://example.org/request',
        },
      ],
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
        quote: 'Residential bills rise by $5 a month starting January 1, 2027.',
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

  test('a tracker the question names selects receipts without sending its copy', async () => {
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
    expect(sent).toContain('entergy-meta-power-plants')
    expect(sent).not.toMatch(
      /BEGIN TRACKERS|Meta’s Richland Parish data center|Holly Ridge/,
    )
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
    status: 'proposed',
    citations: [
      {
        quote:
          'Entergy Louisiana requests approval for three gas plants to serve Meta Platforms.',
        pageOrSection: 'Page 3',
        url: 'https://example.org/application.pdf',
      },
    ],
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
      slug: 'meta-richland-parish-data-center',
      category: 'industry_land',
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
    expect(found.trackers.map((tracker) => tracker.slug)).not.toContain(
      'meta-richland-parish-data-center',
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

  test('a quote that is not in the record cannot borrow a receipt citation', async () => {
    stubModel({
      answer: 'The Commission approved the rate increase.',
      covered: true,
      quotes: ['Entergy receives a performance bonus.'],
    })
    const t = await setup()
    const result = await ask(t, 'What did the Commission decide?')
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    expect(result.answer).not.toContain('approved')
  })

  test('keeps an estimated figure and the exact table row that supports it', async () => {
    const calls = stubModel({
      answer:
        'Entergy seeks an estimated $57,037,500 first-year tax break. The record lists $14,259,375 in taxes it would still pay.',
      covered: true,
      quotes: [
        '| Entergy Louisiana, LLC | 20260133-ITE | $57,037,500 | $14,259,375 |',
      ],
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
        quote:
          '| Entergy Louisiana, LLC | 20260133-ITE | $57,037,500 | $14,259,375 |',
      }),
    ])
    const sent = JSON.stringify(calls[0].messages)
    expect(sent).toContain('BEGIN CIVIC CONTEXT')
    expect(sent).toContain('Industrial Tax Exemption Program')
  })

  test('a civic answer stays separate from receipt citations', async () => {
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
    expect(result.citations).toEqual([])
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
    const prompt = JSON.stringify(calls[0].messages)
    expect(prompt).toContain('BEGIN RECEIPTS')
    expect(prompt).not.toMatch(
      /Louisiana Utility & Electric Bill Hikes|Utility bills\./,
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
    expect(sent).not.toContain('BEGIN TRACKER')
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

describe('agenda evidence and tracker amounts', () => {
  const slug = 'entergy-rate-increase'
  const trackerSlug = 'louisiana-utility-bill-hikes'
  const agenda =
    'Exhibit 8. Discussion and possible vote on the Entergy settlement on December 16, 2026.'
  const separateVote = 'The commission approved the subpoena 3-1.'
  const url = 'https://example.org/agenda.pdf#page=2'
  const question = 'Did the Entergy settlement pass?'

  async function withAgenda(date: string | undefined = '2026-12-16') {
    const t = await setup()
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('receipts').unique())!
      await ctx.db.patch('sourceDocuments', row.documentId, {
        url,
        title: 'Agenda',
        extractedText: [separateVote, agenda].join('\n'),
      })
      await ctx.db.patch('receipts', row._id, {
        headline: 'Entergy settlement on the commission agenda',
        searchText: 'Entergy settlement on the commission agenda',
        tldrBullets: ['The settlement is listed as Exhibit 8.'],
        moneyImpact: { summary: 'The agenda gives no household amount.' },
        nextDeadline: {
          ...(date ? { date } : {}),
          action: 'Sign up to speak tonight',
        },
        status: 'upcoming_vote',
        publishedAt: Date.parse('2026-12-17T06:00:00Z'),
        citations: [{ quote: agenda, pageOrSection: 'Page 2', url }],
      })
      await ctx.db.patch('trackers', row.trackerIds[0], {
        statusLabel: 'Latest: Vote coming',
        nextMilestone: 'Sign up to speak tonight',
        totalDollarsLabel: '$92M across 2 receipts',
      })
    })
    return t
  }

  const args = { question, browserToken: BROWSER }
  afterEach(() => {
    vi.useRealTimers()
  })

  test.each(['general', 'tracker', 'receipt'])(
    '%s Ask ignores the unrelated vote even if the model asserts a tally',
    async (scope) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-12-17T06:01:00Z'))
      const t = await withAgenda()
      const calls = stubModel({
        covered: true,
        answer:
          'The commission approved the settlement 3-1. Sign up to speak tonight.',
        ...(scope === 'receipt'
          ? { quotes: [separateVote] }
          : { usedSlugs: [slug] }),
      })
      const result =
        scope === 'receipt'
          ? await t.action(api.ask.askAboutReceipt, {
              ...args,
              receiptSlug: slug,
            })
          : scope === 'tracker'
            ? await t.action(api.ask.askAboutTracker, { ...args, trackerSlug })
            : await t.action(api.ask.ask, args)
      const prompt = JSON.stringify(calls[0].messages)
      expect(prompt).toContain('CHICAGO DAY')
      expect(prompt).toContain('2026-12-17')
      expect(prompt).toContain('Was scheduled for Dec. 16, 2026')
      expect(prompt).not.toMatch(
        /\$92M|totalDollarsLabel|Vote coming|Sign up to speak tonight|nextMilestone/,
      )
      expect(result.answer).toContain('Historical notice')
      expect(result.answer).toContain("We haven't verified the result.")
      expect(result.citations).toMatchObject([
        { slug, pdfUrl: url, quote: agenda },
      ])
      expect(JSON.stringify(result)).not.toMatch(
        /3-1|approved|subpoena|Sign up to speak/,
      )
      expect((await logs(t))[0].answer).toBe(result.answer)
    },
  )

  test.each(['general', 'tracker', 'receipt'])(
    '%s Ask can still give a documented cost from an expired agenda',
    async (scope) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-12-17T06:01:00Z'))
      const t = await withAgenda()
      const cost = 'The proposed Entergy settlement costs $12 million.'
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('receipts').unique())!
        await ctx.db.patch('sourceDocuments', row.documentId, {
          extractedText: [separateVote, agenda, cost].join('\n'),
        })
        await ctx.db.patch('receipts', row._id, {
          moneyImpact: { summary: cost, amountUsd: 12_000_000 },
          citations: [
            ...row.citations,
            {
              quote: cost,
              pageOrSection: 'Page 3',
              url: url.replace('page=2', 'page=3'),
            },
          ],
        })
      })
      stubModel({
        covered: true,
        answer: cost + ' The commission approved the settlement 3-1.',
        ...(scope === 'receipt' ? { quotes: [cost] } : { usedSlugs: [slug] }),
      })
      const ask = {
        ...args,
        question: 'How much would the Entergy settlement cost?',
      }
      const result =
        scope === 'receipt'
          ? await t.action(api.ask.askAboutReceipt, {
              ...ask,
              receiptSlug: slug,
            })
          : scope === 'tracker'
            ? await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug })
            : await t.action(api.ask.ask, ask)
      expect(result.answer).toContain(cost)
      expect(result.answer).toContain("We haven't verified the result.")
      expect(result.citations).toMatchObject([
        { quote: cost, pdfUrl: url.replace('page=2', 'page=3') },
      ])
      expect(result.answer).not.toMatch(
        /3-1|approved|subpoena|Sign up to speak/,
      )
    },
  )

  test('a clipped sentence cannot turn a conditional into a verified decision', async () => {
    const t = await setup()
    const line = 'the commission approved the Entergy settlement.'
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('receipts').unique())!
      await ctx.db.patch('sourceDocuments', row.documentId, {
        extractedText: 'The board has not determined whether ' + line,
      })
    })
    stubModel({ answer: line, covered: true, quotes: [line] })
    const result = await t.action(api.ask.askAboutReceipt, {
      ...args,
      receiptSlug: slug,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
  })

  test('an uncited result cannot masquerade as civic background', async () => {
    const t = await setup()
    stubModel({
      answer: 'In Louisiana, the Entergy settlement is now binding.',
      covered: true,
      usedSlugs: [],
    })
    const result = await t.action(api.ask.ask, args)
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
  })

  test('a different decision about the same company cannot stand in for the requested vote', async () => {
    const t = await setup()
    const line =
      'The Commission approved the rate increase for Entergy Louisiana customers.'
    stubModel({ answer: line, covered: true, quotes: [line] })
    const result = await t.action(api.ask.askAboutReceipt, {
      ...args,
      receiptSlug: slug,
    })
    expect(result).toMatchObject({ outcome: 'refused', citations: [] })
  })

  test('a matching decision and its full sentence are still usable', async () => {
    const t = await setup()
    const line =
      'The Commission approved the rate increase for Entergy Louisiana customers.'
    stubModel({ answer: line, covered: true, quotes: [line] })
    const result = await t.action(api.ask.askAboutReceipt, {
      ...args,
      receiptSlug: slug,
      question: 'Did the Entergy rate increase pass?',
    })
    expect(result).toMatchObject({
      outcome: 'answered',
      answer: line,
      citations: [{ quote: line }],
    })
  })

  test.each([
    ['2026-12-16', 'Vote coming'],
    ['2026-12-17', 'Vote coming'],
    ['', 'Date unknown'],
    ['2026-02-30', 'Date unknown'],
  ])(
    'receipt Ask uses the current Chicago day for date "%s"',
    async (date, expected) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-12-17T05:59:59.999Z'))
      const t = await withAgenda(date)
      stubModel({
        answer: 'The board decided to accept it.',
        covered: true,
        quotes: [agenda],
      })
      const result = await t.action(api.ask.askAboutReceipt, {
        ...args,
        receiptSlug: slug,
      })
      expect(result.answer).toContain(expected)
      expect(result.answer).not.toMatch(/accepted|decided/)
    },
  )

  test.each(['general', 'tracker'])(
    '%s Ask refuses a model-generated tracker total even with a valid slug',
    async (scope) => {
      const t = await setup()
      await t.run(async (ctx) => {
        const tracker = (await ctx.db.query('trackers').first())!
        await ctx.db.patch('trackers', tracker._id, {
          totalDollarsLabel: '$92M across 2 receipts',
        })
      })
      const calls = stubModel({
        answer:
          'Entergy bills rise $5 a month. These receipts total $92 million.',
        covered: true,
        usedSlugs: [slug],
      })
      const ask = {
        ...args,
        question: 'How much is the total for utility bills?',
      }
      const result =
        scope === 'tracker'
          ? await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug })
          : await t.action(api.ask.ask, ask)
      expect(result).toMatchObject({ outcome: 'refused', citations: [] })
      expect(JSON.stringify(calls[0].messages)).not.toMatch(
        /totalDollarsLabel|\$92M/,
      )
      expect(result.answer).not.toContain('$92')
    },
  )

  test.each([
    [
      'The commission approved the settlement 3-1.',
      ['approved the rate increase'],
    ],
    [
      'The commission approved the settlement.',
      ['Entergy must file a compliance report by March 1, 2027.'],
    ],
    [
      'Residential bills rise $5 a month.',
      ['LOUISIANA PUBLIC SERVICE COMMISSION'],
    ],
    ['The commission approved the settlement.', []],
    ['In Louisiana, the commission approved it.', []],
  ] as const)(
    'rejects a real but unrelated passage or an uncited claim for %s',
    async (answer, quotes) => {
      const t = await setup()
      stubModel({ answer, covered: true, quotes })
      const result = await t.action(api.ask.askAboutReceipt, {
        ...args,
        receiptSlug: slug,
      })
      expect(result).toMatchObject({ outcome: 'refused', citations: [] })
    },
  )
})

describe('payment details stay out of model context and logs', () => {
  test('checks the entire record before selecting an excerpt', async () => {
    const t = await setup()
    const calls = stubModel({})
    const text =
      RECORD +
      '\n' +
      'This page contains a bank form. '.repeat(1500) +
      '\nBank account number: 000000000000'
    expect(recordExcerpt(text, ['rate increase'], 200)).toBe('')
    await t.run(async (ctx) => {
      const doc = await ctx.db.query('sourceDocuments').first()
      await ctx.db.patch('sourceDocuments', doc!._id, { reparsedText: text })
    })
    const result = await t.action(api.ask.askAboutReceipt, {
      question: 'How much did electric bills rise?',
      receiptSlug: 'entergy-rate-increase',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('no_receipts')
    expect(calls).toHaveLength(0)
  })
  test('does not send or record a question containing an account number', async () => {
    const t = await setup()
    const calls = stubModel({})
    const result = await t.action(api.ask.askAboutReceipt, {
      question: 'Did the commission print Bank account number 000000000000?',
      receiptSlug: 'entergy-rate-increase',
      browserToken: BROWSER,
    })
    expect(result.outcome).toBe('failed')
    expect(calls).toHaveLength(0)
    const log = await t.run((ctx) => ctx.db.query('askLogs').first())
    expect(log?.question).toEqual('[Payment details omitted]')
  })
  test('a returned payment instruction cannot reach the reader', async () => {
    const t = await setup()
    const calls = stubModel({
      answer: 'Routing number 000000000',
      covered: true,
      usedSlugs: ['entergy-rate-increase'],
    })
    const response = await t.action(api.ask.ask, {
      question: 'What did Entergy propose?',
      browserToken: BROWSER,
    })
    expect(calls).toHaveLength(1)
    expect(response.outcome).toBe('failed')
    expect(JSON.stringify(response)).not.toContain('000000000')
  })
})

describe('v3 ask cutover and matter-scoped Q&A', () => {
  async function setReaderMode(t: Harness, readerMode: 'v2' | 'v3') {
    await t.run(async (ctx) => {
      const existing = await ctx.db
        .query('v3CutoverConfig')
        .withIndex('by_key', (q) => q.eq('key', 'default'))
        .unique()
      if (existing) {
        await ctx.db.patch('v3CutoverConfig', existing._id, {
          readerMode,
          updatedAt: Date.now(),
        })
      } else {
        await ctx.db.insert('v3CutoverConfig', {
          key: 'default',
          readerMode,
          alertsMode: 'paused',
          updatedAt: Date.now(),
        })
      }
    })
  }

  async function seedV3Matter(
    t: Harness,
    input: {
      slug: string
      title: string
      plainSummary: string
      state:
        | 'upcoming'
        | 'awaiting_record'
        | 'outcome_verified'
        | 'deferred'
        | 'withdrawn'
        | 'in_committee'
        | 'record_missing'
      jurisdictionSlug?: 'lafayette-parish' | 'louisiana'
      category?: 'coastal_infra' | 'utilities' | 'tax_breaks'
      scheduledDay?: string
      trackerSlugs?: Array<string>
      docText: string
      docUrl: string
      quote: string
      locator?: string
    },
  ) {
    await t.run(async (ctx) => {
      const seed = (await ctx.db.query('receipts').first())!
      const jurisdictionSlug = input.jurisdictionSlug ?? 'lafayette-parish'
      const bodySlug =
        jurisdictionSlug === 'louisiana' ? 'lpsc' : 'lafayette-parish'
      const existingBody = await ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', bodySlug))
        .unique()
      if (!existingBody) {
        await ctx.db.insert('v3Bodies', {
          slug: bodySlug,
          name:
            bodySlug === 'lpsc'
              ? 'Louisiana Public Service Commission'
              : 'Lafayette Parish Council',
          jurisdictionSlug,
          category: bodySlug === 'lpsc' ? 'utility' : 'parish',
          urls: [input.docUrl],
          outcomeSources: [],
          checkIntervalHours: 24,
          expectedMinutesLagDays: 7,
          graceDays: 3,
          status: 'active',
        })
      }
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: seed.sourceId,
        url: input.docUrl,
        title: input.title,
        contentHash: `hash-${input.slug}`,
        extractedText: input.docText,
        extractedTextTruncated: false,
        fetchedAt: Date.now(),
        status: 'extracted',
      })
      const attestationId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: `p-${input.slug}`,
        evidenceHash: `e-${input.slug}`,
        verdict: 'approved',
        reviewerProvider: 'openrouter',
        reviewerModel: 'meta/muse-ember-1.1',
        matterLinkConfirmed: true,
        notes: 'Verified',
        harnessVersion: 'v3-test',
        createdAt: Date.now(),
      })
      const matterKey = `${bodySlug}:${input.slug}`
      const matterId = await ctx.db.insert('v3Matters', {
        matterKey,
        slug: input.slug,
        bodySlug,
        jurisdictionSlug,
        category: input.category ?? 'coastal_infra',
        title: input.title,
        plainSummary: input.plainSummary,
        state: input.state,
        anchorType: 'ordinance',
        anchorValue: 'ORD-2026-99',
        ...(input.scheduledDay ? { scheduledDay: input.scheduledDay } : {}),
        latestEventDay: '2026-12-18',
        sourceBasis: 'official_record',
        priorityScore: 90,
        priorityRationale: 'High resident impact',
        alertEligible: true,
        checkedSources: [{ name: 'Official portal', url: input.docUrl, checkedAt: 1 }],
        lastCheckedAt: Date.now(),
        trackerSlugs: input.trackerSlugs ?? [],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3-test',
        updatedAt: Date.now(),
        searchText: `${input.title} ${input.plainSummary} ${input.quote}`,
      })
      const eventId = await ctx.db.insert('v3MatterEvents', {
        matterId,
        matterKey,
        eventKind:
          input.state === 'outcome_verified' ? 'adopted' : 'hearing_scheduled',
        eventDay: '2026-12-18',
        headline: input.title,
        plainSummary: input.plainSummary,
        evidenceDocIds: [docId],
        citations: [
          {
            id: 'c1',
            sourceDocumentId: docId,
            contentHash: `hash-${input.slug}`,
            quote: input.quote,
            locator: input.locator ?? 'Page 1',
            url: input.docUrl,
            docKind: input.state === 'outcome_verified' ? 'minutes' : 'agenda',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'google/gemini-4-neon',
        writerProvider: 'google',
        reviewerModel: 'meta/muse-ember-1.1',
        reviewerProvider: 'openrouter',
        payloadHash: `p-${input.slug}`,
        evidenceHash: `e-${input.slug}`,
        reviewAttestationId: attestationId,
        harnessVersion: 'v3-test',
        publishedAt: Date.now(),
      })
      await ctx.db.patch('v3Matters', matterId, { latestEventId: eventId })
    })
  }

  test('general V3 Ask query returns /matter/$slug citation grounded in v3MatterEvents', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const quote =
      'The Lafayette Parish Council adopted a $6,500,000 drainage bond on December 15, 2026.'
    const docUrl = 'https://www.lafayettela.gov/minutes/dec-15-2026.pdf'
    await seedV3Matter(t, {
      slug: 'lafayette-drainage-bond-2026',
      title: 'Lafayette approves $6.5 million drainage bond',
      plainSummary: 'Council adopted a $6.5 million drainage bond.',
      state: 'outcome_verified',
      docText: `[[Page 1]]\nLAFAYETTE PARISH COUNCIL\n${quote}`,
      docUrl,
      quote,
    })

    const calls = stubModel({
      answer: quote,
      covered: true,
      usedSlugs: ['lafayette-drainage-bond-2026'],
    })

    const result = await t.action(api.ask.ask, {
      question: 'Did Lafayette approve the drainage bond?',
      browserToken: BROWSER,
      jurisdictionSlug: 'lafayette-parish',
    })

    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0].messages)).toContain('outcome_verified')
    expect(result.outcome).toBe('answered')
    expect(result.answer).toContain('$6,500,000')
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]).toMatchObject({
      slug: 'lafayette-drainage-bond-2026',
      receiptUrl:
        'https://test-deployment.convex.site/matter/lafayette-drainage-bond-2026',
      pdfUrl: docUrl,
      quote,
    })
  })

  test('single-matter matterSlug Ask on an awaiting_record agenda never claims a vote happened', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const agendaQuote =
      'Agenda item 7 schedules a vote on the $3,000,000 pump station contract for December 10, 2026.'
    const docUrl = 'https://www.lafayettela.gov/agendas/dec-10-2026.pdf'
    await seedV3Matter(t, {
      slug: 'lafayette-pump-station-agenda',
      title: 'Lafayette considers $3 million pump station contract',
      plainSummary:
        'The agenda proposes a $3 million pump station contract for December 10, 2026.',
      state: 'awaiting_record',
      scheduledDay: '2026-12-10',
      docText: `[[Page 1]]\nLAFAYETTE PARISH COUNCIL AGENDA\n${agendaQuote}`,
      docUrl,
      quote: agendaQuote,
    })

    // Even if the model hallucinates a vote passage, V3 Ask must strip it and
    // state clearly that the result has not been verified.
    stubModel({
      answer:
        'Yes, the council approved the $3,000,000 pump station contract 5-0.',
      covered: true,
      quotes: [agendaQuote],
    })

    const result = await t.action(api.ask.ask, {
      question: 'Did the pump station contract pass?',
      matterSlug: 'lafayette-pump-station-agenda',
      browserToken: BROWSER,
    })

    expect(result.outcome).toBe('answered')
    expect(result.answer).toContain('Awaiting official record')
    expect(result.answer).toContain("We haven't verified the result.")
    expect(result.answer).not.toMatch(/approved|passed|5-0/i)
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]).toMatchObject({
      slug: 'lafayette-pump-station-agenda',
      receiptUrl:
        'https://test-deployment.convex.site/matter/lafayette-pump-station-agenda',
      pdfUrl: docUrl,
    })
  })

  test('tracker-scoped V3 Ask queries matters matching trackerSlugs and returns /matter/$slug', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const quote =
      'The Commission approved a $7 monthly utility rider for grid hardening.'
    const docUrl = 'https://lpsc.louisiana.gov/orders/grid-2026.pdf'
    await seedV3Matter(t, {
      slug: 'lpsc-grid-hardening-rider',
      title: 'LPSC approves $7 monthly grid hardening rider',
      plainSummary: 'Utility customers see a $7 monthly rider.',
      state: 'outcome_verified',
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      trackerSlugs: ['louisiana-utility-bill-hikes'],
      docText: `[[Page 1]]\n${quote}`,
      docUrl,
      quote,
    })

    stubModel({
      answer: quote,
      covered: true,
      usedSlugs: ['lpsc-grid-hardening-rider'],
    })

    const result = await t.action(api.ask.askAboutTracker, {
      trackerSlug: 'louisiana-utility-bill-hikes',
      question: 'Did the commission approve the grid hardening rider?',
      browserToken: BROWSER,
    })

    expect(result.outcome).toBe('answered')
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]).toMatchObject({
      slug: 'lpsc-grid-hardening-rider',
      receiptUrl:
        'https://test-deployment.convex.site/matter/lpsc-grid-hardening-rider',
      pdfUrl: docUrl,
      quote,
    })
  })

  test('V2 fallback stays 100% intact when readerMode is v2', async () => {
    const t = await setup()
    await setReaderMode(t, 'v2')
    const v3Quote = 'The Lafayette Parish Council adopted a $9 million bond.'
    await seedV3Matter(t, {
      slug: 'lafayette-v3-only-bond',
      title: 'Lafayette approves $9 million bond',
      plainSummary: 'Adopted a $9 million bond.',
      state: 'outcome_verified',
      docText: `[[Page 1]]\n${v3Quote}`,
      docUrl: 'https://www.lafayettela.gov/minutes/v3.pdf',
      quote: v3Quote,
    })

    const calls = stubModel({
      answer: 'Residential bills rise by $5 a month starting January 1, 2027.',
      covered: true,
      usedSlugs: ['entergy-rate-increase'],
    })

    const result = await t.action(api.ask.ask, {
      question: 'How much will Entergy bills rise?',
      browserToken: BROWSER,
    })

    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0].messages)).not.toContain(
      'lafayette-v3-only-bond',
    )
    expect(result.outcome).toBe('answered')
    expect(result.citations[0]).toMatchObject({
      slug: 'entergy-rate-increase',
      receiptUrl:
        'https://test-deployment.convex.site/receipt/entergy-rate-increase',
    })
  })

  test.each([
    [
      'idiomatic approval with agenda quote',
      'The council gave the drainage bond the green light.',
      ['Consideration of the drainage bond.'],
    ],
    [
      'In Louisiana prefix with zero quotes (civicOnly bypass attempt)',
      'In Louisiana, the council gave the drainage bond the green light.',
      [],
    ],
  ])(
    'single-matter Ask on an in_committee matter enforces deterministic notice guard against %s',
    async (_label, modelReply, quotes) => {
      const t = await setup()
      await setReaderMode(t, 'v3')
      const docUrl = 'https://www.lafayettela.gov/agendas/drainage-committee.pdf'
      await seedV3Matter(t, {
        slug: 'lafayette-drainage-bond-committee',
        title: 'Lafayette drainage bond referred to committee',
        plainSummary: 'Consideration of the drainage bond.',
        state: 'in_committee',
        docText: '[[Page 2]]\nConsideration of the drainage bond.',
        docUrl,
        quote: 'Consideration of the drainage bond.',
        locator: 'Page 2',
      })

      stubModel({
        answer: modelReply,
        covered: true,
        quotes,
      })

      const result = await t.action(api.ask.ask, {
        question: 'What is happening with the drainage bond?',
        matterSlug: 'lafayette-drainage-bond-committee',
        browserToken: BROWSER,
      })

      expect(result.outcome).toBe('answered')
      expect(result.answer).toContain('In committee')
      expect(result.answer).toContain('No final vote has been verified.')
      expect(result.answer).not.toMatch(/green light|approved|passed/i)
      expect(result.citations).toHaveLength(1)
      expect(result.citations[0]).toMatchObject({
        slug: 'lafayette-drainage-bond-committee',
        pdfUrl: docUrl,
        locator: 'Page 2',
      })
    },
  )

  test('general V3 Ask blocks idiomatic approval paraphrases and civicOnly bypasses', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    await seedV3Matter(t, {
      slug: 'drainage-bond-consideration',
      title: 'Lafayette drainage bond',
      plainSummary: 'Consideration of the drainage bond.',
      state: 'outcome_verified',
      docText: '[[Page 1]]\nConsideration of the drainage bond.',
      docUrl: 'https://www.lafayettela.gov/records/bond-note.pdf',
      quote: 'Consideration of the drainage bond.',
    })

    // 1. Unsupported idiomatic approval against non-outcome quote is refused.
    stubModel({
      answer: 'The council gave the drainage bond the green light.',
      covered: true,
      usedSlugs: ['drainage-bond-consideration'],
    })
    const direct = await t.action(api.ask.ask, {
      question: 'What is happening with the drainage bond?',
      browserToken: BROWSER,
      jurisdictionSlug: 'lafayette-parish',
    })
    expect(direct).toMatchObject({ outcome: 'refused', citations: [] })
    expect(direct.answer).not.toMatch(/green light/i)

    // 2. Prefixing "In Louisiana" with zero citations cannot bypass civicOnly.
    stubModel({
      answer:
        'In Louisiana, the council gave the drainage bond the green light.',
      covered: true,
      usedSlugs: [],
    })
    const bypassed = await t.action(api.ask.ask, {
      question: 'What is happening with the drainage bond?',
      browserToken: BROWSER,
      jurisdictionSlug: 'lafayette-parish',
    })
    expect(bypassed).toMatchObject({ outcome: 'refused', citations: [] })
    expect(bypassed.answer).not.toMatch(/green light/i)
  })

  test('general V3 Ask preserves verified matter citations when mixed with a notice-state matter', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const verifiedQuote =
      'The Lafayette Parish Council adopted a $6,500,000 drainage bond on December 15, 2026.'
    const verifiedUrl = 'https://www.lafayettela.gov/minutes/dec-15-2026.pdf'
    await seedV3Matter(t, {
      slug: 'lafayette-drainage-bond-adopted',
      title: 'Lafayette approves $6.5 million drainage bond',
      plainSummary: 'Council adopted a $6.5 million drainage bond.',
      state: 'outcome_verified',
      docText: `[[Page 3]]\n${verifiedQuote}`,
      docUrl: verifiedUrl,
      quote: verifiedQuote,
      locator: 'Page 3',
    })
    const committeeUrl =
      'https://www.lafayettela.gov/agendas/culvert-committee.pdf'
    await seedV3Matter(t, {
      slug: 'lafayette-culvert-committee',
      title: 'Lafayette culvert study in committee',
      plainSummary: 'Consideration of the culvert study.',
      state: 'in_committee',
      docText: '[[Page 2]]\nConsideration of the culvert study.',
      docUrl: committeeUrl,
      quote: 'Consideration of the culvert study.',
      locator: 'Page 2',
    })

    stubModel({
      answer: `${verifiedQuote} The council also gave the culvert study the green light.`,
      covered: true,
      usedSlugs: [
        'lafayette-drainage-bond-adopted',
        'lafayette-culvert-committee',
      ],
    })

    const result = await t.action(api.ask.ask, {
      question: 'What is happening with Lafayette drainage and culverts?',
      browserToken: BROWSER,
      jurisdictionSlug: 'lafayette-parish',
    })

    expect(result.outcome).toBe('answered')
    expect(result.answer).toContain(verifiedQuote)
    expect(result.answer).toContain('In committee')
    expect(result.answer).toContain('No final vote has been verified.')
    expect(result.answer).not.toMatch(/green light/i)
    expect(result.citations).toHaveLength(2)
    expect(result.citations[0]).toMatchObject({
      slug: 'lafayette-drainage-bond-adopted',
      pdfUrl: verifiedUrl,
      locator: 'Page 3',
    })
    expect(result.citations[1]).toMatchObject({
      slug: 'lafayette-culvert-committee',
      pdfUrl: committeeUrl,
      locator: 'Page 2',
    })
  })

  test('single-matter Ask attributes a quote from document #2 to document #2 URL and preserves locator and timestampSec', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const agendaUrl = 'https://www.lafayettela.gov/agendas/bond-agenda.pdf'
    const minutesUrl = 'https://www.lafayettela.gov/minutes/bond-minutes.pdf'
    const videoUrl = 'https://www.lafayettela.gov/video/council-dec-15.mp4'
    const agendaQuote = 'Item 5: Consideration of the $6,500,000 drainage bond.'
    const minutesQuote =
      'The Lafayette Parish Council adopted the $6,500,000 drainage bond by a 5-0 vote.'
    const transcriptQuote =
      'Clerk announced the drainage bond ordinance passed unanimously.'

    await t.run(async (ctx) => {
      const seed = (await ctx.db.query('receipts').first())!
      await ctx.db.insert('v3Bodies', {
        slug: 'lafayette-parish',
        name: 'Lafayette Parish Council',
        jurisdictionSlug: 'lafayette-parish',
        category: 'parish',
        urls: [agendaUrl, minutesUrl],
        outcomeSources: [],
        checkIntervalHours: 24,
        expectedMinutesLagDays: 7,
        graceDays: 3,
        status: 'active',
      })
      const doc1Id = await ctx.db.insert('sourceDocuments', {
        sourceId: seed.sourceId,
        url: agendaUrl,
        title: 'December 10 Agenda',
        contentHash: 'hash-doc-1',
        extractedText: `[[Page 1]]\nLAFAYETTE AGENDA\n${agendaQuote}`,
        extractedTextTruncated: false,
        fetchedAt: Date.now() - 10_000,
        status: 'extracted',
      })
      const doc2Id = await ctx.db.insert('sourceDocuments', {
        sourceId: seed.sourceId,
        url: minutesUrl,
        title: 'December 15 Minutes',
        contentHash: 'hash-doc-2',
        extractedText: `[[Page 1]]\nCall to order.\n[[Page 4]]\n${minutesQuote}`,
        extractedTextTruncated: false,
        fetchedAt: Date.now(),
        status: 'extracted',
      })
      const doc3Id = await ctx.db.insert('v3WorkerDocuments', {
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        url: videoUrl,
        title: 'December 15 Video Transcript',
        contentHash: 'hash-doc-3',
        extractedText: `[[Section 00:14:25]]\n${transcriptQuote}`,
        docKind: 'video_transcript',
        archivedAt: Date.now(),
      })
      const attestationId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: 'p-multi-doc',
        evidenceHash: 'e-multi-doc',
        verdict: 'approved',
        reviewerProvider: 'openrouter',
        reviewerModel: 'meta/muse-ember-1.1',
        matterLinkConfirmed: true,
        notes: 'Verified',
        harnessVersion: 'v3-test',
        createdAt: Date.now(),
      })
      const matterId = await ctx.db.insert('v3Matters', {
        matterKey: 'lafayette-parish:multi-doc-bond',
        slug: 'lafayette-multi-doc-bond',
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        category: 'coastal_infra',
        title: 'Lafayette approves $6.5 million drainage bond',
        plainSummary: 'Adopted $6.5 million drainage bond.',
        state: 'outcome_verified',
        anchorType: 'ordinance',
        anchorValue: 'ORD-2026-88',
        latestEventDay: '2026-12-15',
        sourceBasis: 'official_record',
        priorityScore: 92,
        priorityRationale: 'High impact',
        alertEligible: true,
        checkedSources: [{ name: 'Portal', url: agendaUrl, checkedAt: 1 }],
        lastCheckedAt: Date.now(),
        trackerSlugs: [],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3-test',
        updatedAt: Date.now(),
        searchText: 'Lafayette drainage bond adopted 6.5 million',
      })
      const eventId = await ctx.db.insert('v3MatterEvents', {
        matterId,
        matterKey: 'lafayette-parish:multi-doc-bond',
        eventKind: 'adopted',
        eventDay: '2026-12-15',
        headline: 'Lafayette approves $6.5 million drainage bond',
        plainSummary: 'Adopted $6.5 million drainage bond.',
        evidenceDocIds: [doc1Id, doc2Id, doc3Id],
        citations: [
          {
            id: 'c-agenda',
            sourceDocumentId: doc1Id,
            contentHash: 'hash-doc-1',
            quote: agendaQuote,
            locator: 'Page 1',
            url: agendaUrl,
            docKind: 'agenda',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'google/gemini-4-neon',
        writerProvider: 'google',
        reviewerModel: 'meta/muse-ember-1.1',
        reviewerProvider: 'openrouter',
        payloadHash: 'p-multi-doc',
        evidenceHash: 'e-multi-doc',
        reviewAttestationId: attestationId,
        harnessVersion: 'v3-test',
        publishedAt: Date.now(),
      })
      await ctx.db.patch('v3Matters', matterId, { latestEventId: eventId })
    })

    // Quote from document #2 (minutes) must link to minutesUrl with Page 4,
    // NOT document #1 (agendaUrl).
    stubModel({
      answer: minutesQuote,
      covered: true,
      quotes: [minutesQuote],
    })
    const minutesResult = await t.action(api.ask.ask, {
      question: 'Did the drainage bond pass?',
      matterSlug: 'lafayette-multi-doc-bond',
      browserToken: BROWSER,
    })
    expect(minutesResult.outcome).toBe('answered')
    expect(minutesResult.citations).toHaveLength(1)
    expect(minutesResult.citations[0]).toMatchObject({
      slug: 'lafayette-multi-doc-bond',
      pdfUrl: minutesUrl,
      quote: minutesQuote,
      locator: 'Page 4',
    })
    expect(minutesResult.citations[0].pdfUrl).not.toBe(agendaUrl)

    // Quote from document #3 (video transcript) resolves Section 00:14:25 and
    // timestampSec = 865.
    stubModel({
      answer: transcriptQuote,
      covered: true,
      quotes: [transcriptQuote],
    })
    const videoResult = await t.action(api.ask.ask, {
      question: 'What did the clerk announce about the drainage bond?',
      matterSlug: 'lafayette-multi-doc-bond',
      browserToken: BROWSER,
    })
    expect(videoResult.outcome).toBe('answered')
    expect(videoResult.citations).toHaveLength(1)
    expect(videoResult.citations[0]).toMatchObject({
      slug: 'lafayette-multi-doc-bond',
      pdfUrl: videoUrl,
      quote: transcriptQuote,
      locator: 'Section 00:14:25',
      timestampSec: 865,
    })
  })

  test('direct matterSlug Ask in V2 mode returns no_receipts/RECEIPT_MISSING with zero model calls', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const quote = 'The council adopted a $5 million drainage project.'
    await seedV3Matter(t, {
      slug: 'lafayette-v2-gated-matter',
      title: 'Lafayette approves $5 million drainage project',
      plainSummary: 'Adopted $5 million drainage project.',
      state: 'outcome_verified',
      docText: `[[Page 1]]\n${quote}`,
      docUrl: 'https://www.lafayettela.gov/minutes/gated.pdf',
      quote,
    })
    await setReaderMode(t, 'v2')

    const calls = stubModel({
      answer: quote,
      covered: true,
      quotes: [quote],
    })

    const result = await t.action(api.ask.ask, {
      question: 'Did Lafayette approve the drainage project?',
      matterSlug: 'lafayette-v2-gated-matter',
      browserToken: BROWSER,
    })

    expect(calls).toHaveLength(0)
    expect(result).toEqual({
      outcome: 'no_receipts',
      answer:
        'Ask can’t use this receipt right now. Check the receipt for updates or corrections.',
      citations: [],
    })
  })

  test('mid-flight V3 to V2 rollback during single-matter Ask blocks publishing the V3 answer', async () => {
    const t = await setup()
    await setReaderMode(t, 'v3')
    const quote = 'The council adopted a $7 million levee repair.'
    await seedV3Matter(t, {
      slug: 'lafayette-midflight-rollback',
      title: 'Lafayette approves $7 million levee repair',
      plainSummary: 'Adopted $7 million levee repair.',
      state: 'outcome_verified',
      docText: `[[Page 1]]\n${quote}`,
      docUrl: 'https://www.lafayettela.gov/minutes/levee.pdf',
      quote,
    })

    // Flip readerMode from v3 -> v2 while the model call is in flight.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        await setReaderMode(t, 'v2')
        const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>
        return Response.json({
          id: 'gen-midflight',
          model: String(parsed.model ?? 'gemini-4-hydrogen'),
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  answer: quote,
                  covered: true,
                  quotes: [quote],
                }),
              },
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

    const result = await t.action(api.ask.ask, {
      question: 'Did Lafayette approve the levee repair?',
      matterSlug: 'lafayette-midflight-rollback',
      browserToken: BROWSER,
    })

    expect(result).toEqual({
      outcome: 'no_receipts',
      answer:
        'Ask can’t use this receipt right now. Check the receipt for updates or corrections.',
      citations: [],
    })
    const logged = await logs(t)
    expect(logged).toHaveLength(1)
    expect(logged[0].outcome).toBe('no_receipts')
    expect(logged[0].answer).not.toContain('$7 million')
  })
})
