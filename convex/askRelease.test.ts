// @vitest-environment node
import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { completeStructured } from './ai/provider'
import { answerAboutReceipt } from './ask'
import { sha256HexOfText } from './lib/hashing'
import { placeChannel, trackerChannel } from './pipeline/released'
import { invalidateAskArchive } from './pipeline/askArchive'
import { claimStage, storeTextRaw } from './pipeline/testHelpers.fixture'
import schema from './schema'
import { modules } from './test.setup'

vi.mock('./ai/provider')
const model = vi.mocked(completeStructured)
const generation = 'internal-build-name'
const day = '2026-12-17'
const now = Date.parse(day + 'T18:00:00Z')
const slug = 'decision-' + 'a'.repeat(64)
const oldSlug = 'school-roof'
const trackerSlug = 'school-improvements'
const oldLine = 'The board approved a $5,000,000 budget for the school roof.'
const line = 'The board approved a $4,980,000 budget for the school roof.'
const documentUrl = 'https://lpsc.louisiana.gov/docs/roof.txt'
const oldUrl = 'https://lpsc.louisiana.gov/docs/old-roof.txt'
const question = 'How much is the school roof budget?'
const ask = { question, browserToken: 'synthetic-ask-browser' }
const reply = { question, browserHash: 'synthetic-email-hash' }
const pipeline = internal.pipeline

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline only')))
  vi.stubEnv('CONVEX_SITE_URL', 'https://fixture.invalid')
  model.mockReset()
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

function answerWith(
  answer = line,
  whileAnswering?: () => Promise<void>,
  usedSlugs = [slug],
) {
  model.mockImplementation(async ({ request }) => {
    await whileAnswering?.()
    const parsed = {
      answer,
      covered: true,
      ...(request.schemaName === 'ask_record_answer'
        ? { quotes: [answer] }
        : { usedSlugs }),
    }
    return {
      outcome: 'success',
      result: {
        kind: 'success',
        route: 'direct_gemini',
        modelId: 'fixture',
        requestId: null,
        finishReason: 'stop',
        parsed,
        content: JSON.stringify(parsed),
        latencyMs: 1,
        usage: {
          promptTokens: 1,
          completionTokens: 1,
          totalTokens: 2,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          reportedCostUsd: null,
        },
      },
    }
  })
}

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true })
  rateLimiterTest.register(t)
  // Use real IDs for the evidence, draft, publication and legacy receipt.
  // Only the local text reader runs. Model execution is disabled on replay.
  const text = [
    'RESOLUTION NO. 2026-901',
    'School facilities committee.',
    line,
  ].join('\n')
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])))
  const digest = await sha256HexOfText(text)
  await t.mutation(pipeline.queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: ['lpsc'],
    asOfDay: day,
  })
  await t.mutation(pipeline.archive.stage, {
    generation,
    listingKey: 'lpsc:0',
    document: {
      url: documentUrl,
      title: 'School roof minutes',
      meetingDay: day,
      recordKind: 'minutes',
    },
    raw: {
      storageId,
      digest,
      bytes: text.length,
      contentType: 'text/plain',
      finalUrl: documentUrl,
    },
  })
  expect(await t.action(pipeline.worker.step, { generation })).toBe(true)
  const ids = await t.run(async (ctx) => {
    const item = (await ctx.db.query('pipelineItems').first())!
    const reading = (await ctx.db.get('pipelineReadings', item.readingId))!
    const fields = {
      category: 'contracts_spending' as const,
      jurisdictionSlug: 'louisiana' as const,
      status: 'approved' as const,
      nextDeadline: {},
      citizenHeatScore: 64,
      heatSignals: ['budget' as const],
    }
    const facts = (quote: string, url: string, amountUsd: number) => ({
      ...fields,
      headline: quote,
      tldrBullets: [quote],
      moneyImpact: { summary: quote, amountUsd },
      citations: [{ quote, url, pageOrSection: 'Page 1' }],
    })
    const privateFields = {
      heatReason: 'Private review notes',
      heatModelScore: 64,
      heatModelSignals: fields.heatSignals,
      videoBrief: { hook: 'Private hook', beats: [] },
      reviewState: 'verified' as const,
      extractionModel: 'google/gemini-4-neon',
      reviewModel: 'meta/muse-ember-1.1',
      reviewNotes: 'Private review notes',
      promptVersions: { extraction: 'x', review: 'y' },
    }
    const trackerId = await ctx.db.insert('trackers', {
      slug: trackerSlug,
      title: 'Stale tracker title',
      jurisdictionSlug: fields.jurisdictionSlug,
      category: fields.category,
      summaryPlainEnglish: 'Secret Builder gets $70 million.',
      totalDollarsLabel: '$70 million',
      statusLabel: 'The job went to Secret Builder.',
      updatedAt: now,
    })
    const sourceId = await ctx.db.insert('sources', {
      slug: 'lpsc',
      name: 'Test board',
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
      url: oldUrl,
      title: 'Earlier minutes',
      contentHash: 'old',
      extractedText: '[[Page 1]]\n' + oldLine + '\nLegacy packet only.',
      extractedTextTruncated: false,
      fetchedAt: now - 100,
      status: 'extracted',
    })
    const receiptId = await ctx.db.insert('receipts', {
      ...facts(oldLine, oldUrl, 5000000),
      ...privateFields,
      slug: oldSlug,
      documentId,
      sourceId,
      publishedAt: now - 100,
      filmedStatus: 'unfilmed',
      searchText: oldLine,
      trackerIds: [trackerId],
    })
    await ctx.db.insert('trackerReceipts', {
      trackerId,
      receiptId,
      publishedAt: now - 100,
    })
    await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: oldUrl + '?archive',
      title: 'Legacy archive',
      contentHash: 'archive',
      extractedText: 'Legacy archive only. School roof budget.',
      extractedTextTruncated: false,
      fetchedAt: now - 100,
      status: 'no_receipts',
    })
    const reviewed = facts(line, documentUrl, 4980000)
    const matterKey = slug.slice('decision-'.length)
    const eventKey = 'vote'
    const draftId = await ctx.db.insert('pipelineDrafts', {
      generation,
      mode: 'replay',
      itemId: item._id,
      versionId: reading.versionId,
      eventKey,
      matterKey,
      jurisdictionSlug: fields.jurisdictionSlug,
      verifiedAt: now,
      receipt: { ...reviewed, ...privateFields, searchText: line },
      status: 'verified',
      searchText: line,
    })
    const publication = {
      ...reviewed,
      generation,
      question,
      slug,
      eventKey,
      matterKey,
      draftId,
      sourceName: 'Test board',
      sourceSlug: 'lpsc',
      recordText: '[[Page 1]]\n' + line + '\nReleased excerpt only.',
      documentUrl,
      originalDigest: digest,
      publishedAt: now,
      trackerIds: [trackerId],
      trackerSlugs: [trackerSlug],
      decision: {
        question,
        matterKey,
        eventKey,
        asOfDay: day,
        recordKind: 'minutes' as const,
        updatedAt: now,
        archived: false,
      },
    }
    const publicationId = await ctx.db.insert(
      'pipelinePublications',
      publication,
    )
    const hiddenId = await ctx.db.insert('pipelinePublications', {
      ...publication,
      generation: 'private-build',
      headline: 'Unreleased name',
      recordText: 'Unreleased name',
      slug: 'private-slug',
    })
    const placement = {
      generation,
      category: fields.category,
      priority: 1,
      heat: 64,
      publishedAt: now,
      searchText: line + ' U-37882',
      publicationId,
    }
    const channels = [
      'all',
      placeChannel('louisiana'),
      placeChannel('orleans-parish'),
      trackerChannel(trackerSlug),
    ]
    for (const channel of channels) {
      await ctx.db.insert('pipelinePlacements', {
        ...placement,
        channel,
        ...(channel === placeChannel('orleans-parish') && {
          reason: 'The record identifies a site here.',
          citation: reviewed.citations[0],
        }),
      })
      await ctx.db.insert('pipelinePlacements', {
        ...placement,
        channel,
        generation: 'private-build',
        publicationId: hiddenId,
      })
    }
    const releaseId = await ctx.db.insert('pipelineReleases', {
      generation,
      state: 'ready',
      phase: 'done',
      rehearsal: false,
      day,
      startedAt: now - 20,
      finishedAt: now - 10,
      through: now - 15,
      cursor: null,
      problems: [],
      assessed: 1,
      claims: 1,
      unresolved: 0,
      scanned: 1,
      visible: 1,
      archived: 0,
      skipped: 0,
      digest,
      sourceSlugs: ['lpsc'],
      channelCount: channels.length,
      overview: {
        cells: [],
        places: [],
        sources: 1,
        trackers: [],
        capped: false,
      },
    })
    return { releaseId, publicationId, receiptId, documentId }
  })
  async function select(active: boolean) {
    await t.run(async (ctx) => {
      const prior = await ctx.db.query('pipelineSwitch').unique()
      const next = {
        key: 'read' as const,
        generation: active ? generation : undefined,
        epoch: (prior?.epoch ?? 0) + 1,
        sender: 'paused' as const,
        changedAt: now,
      }
      await ctx.db.patch('pipelineReleases', ids.releaseId, {
        state: active ? 'active' : 'rolled_back',
        activatedAt: now,
      })
      if (prior) await ctx.db.replace('pipelineSwitch', prior._id, next)
      else await ctx.db.insert('pipelineSwitch', next)
    })
  }
  const logs = () => t.run((ctx) => ctx.db.query('askLogs').take(10))
  return { t, select, logs, ...ids }
}

test('staging, activation and rollback keep general and tracker evidence separate', async () => {
  const { t, select, publicationId, receiptId } = await setup()
  for (const [index, active] of [false, true, false].entries()) {
    if (index > 0) await select(active)
    const general = await t.query(internal.ask.retrieve, { question })
    const story = await t.query(internal.ask.trackerContext, {
      slug: trackerSlug,
    })
    for (const rows of [general.receipts, story?.receipts])
      expect(rows?.map((row) => row.receiptId)).toEqual([
        active ? publicationId : receiptId,
      ])
    expect(general.archivedDocs).toHaveLength(active ? 0 : 1)
    expect(
      await t.query(internal.ask.receiptContext, { slug: 'private-slug' }),
    ).toBeNull()
    expect(!!(await t.query(internal.ask.receiptContext, { slug }))).toBe(
      active,
    )
    expect(
      (await t.query(internal.ask.receiptContext, { slug: oldSlug }))?.receipt
        .receiptId,
    ).toBe(receiptId)
  }
  expect(model).not.toHaveBeenCalled()
})

test.each(['general', 'tracker', 'receipt', 'reply'])(
  '%s uses released evidence and logs the publication ID',
  async (surface) => {
    const { t, select, publicationId, logs } = await setup()
    await select(true)
    answerWith()
    const result =
      surface === 'tracker'
        ? await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug })
        : surface === 'receipt'
          ? await t.action(api.ask.askAboutReceipt, {
              ...ask,
              receiptSlug: slug,
            })
          : surface === 'reply'
            ? await t.action((ctx) => answerAboutReceipt(ctx, reply, slug))
            : await t.action(api.ask.ask, ask)
    expect(result).toMatchObject({
      outcome: 'answered',
      answer: line,
      citations: [{ slug, quote: line, pdfUrl: documentUrl }],
    })
    expect(model).toHaveBeenCalledTimes(1)
    const prompt = JSON.stringify(model.mock.calls[0][0].request.messages)
    expect(prompt).toContain(line)
    expect(prompt).not.toMatch(
      /Unreleased name|Private review|Legacy packet|Legacy archive|Stale tracker|Secret Builder|\$5,000,000|\$70 million/,
    )
    if (surface === 'receipt' || surface === 'reply')
      expect(prompt).toContain('Released excerpt only')
    expect(await logs()).toMatchObject([
      { outcome: 'answered', receiptIds: [publicationId] },
    ])
    for (const value of [prompt, result, await logs()])
      expect(JSON.stringify(value)).not.toContain(generation)
  },
)

type Fixture = Awaited<ReturnType<typeof setup>>

test('a reply to an existing old link stays on its one published legacy record', async () => {
  const { t, select, receiptId, logs } = await setup()
  await select(true)
  answerWith(oldLine)
  const result = await t.action((ctx) =>
    answerAboutReceipt(ctx, reply, oldSlug),
  )
  expect(result).toMatchObject({
    outcome: 'answered',
    answer: oldLine,
    citations: [{ slug: oldSlug, quote: oldLine, pdfUrl: oldUrl }],
  })
  const prompt = JSON.stringify(model.mock.calls[0][0].request.messages)
  expect(prompt).toContain('Legacy packet only')
  expect(prompt).not.toMatch(
    /Released excerpt|\$4,980,000|Private review|Secret Builder/,
  )
  expect(await logs()).toMatchObject([{ receiptIds: [receiptId] }])
})

test('the current slug takes priority even when its excerpt is unavailable', async () => {
  const { t, select, receiptId, publicationId } = await setup()
  await t.run((ctx) => ctx.db.patch('receipts', receiptId, { slug }))
  await select(true)
  expect(
    (await t.query(internal.ask.receiptContext, { slug }))?.receipt.receiptId,
  ).toBe(publicationId)
  await t.run((ctx) =>
    ctx.db.patch('pipelinePublications', publicationId, {
      recordText: line + '\nBank account number: 000000000000',
    }),
  )
  const rejected = await t.action((ctx) => answerAboutReceipt(ctx, reply, slug))
  expect(rejected).toMatchObject({ outcome: 'refused', citations: [] })
  expect(model).not.toHaveBeenCalled()
  await select(false)
  expect(
    (await t.query(internal.ask.receiptContext, { slug }))?.receipt.receiptId,
  ).toBe(receiptId)
})

test('a verified statewide placement can reach the selected parish without leaking to another', async () => {
  const { t, select, publicationId } = await setup()
  await select(true)
  const inPlace = await t.query(internal.ask.retrieve, {
    question,
    jurisdictionSlug: 'orleans-parish',
  })
  expect(inPlace.receipts.map((row) => row.receiptId)).toEqual([publicationId])
  expect(
    await t.action(api.ask.ask, { ...ask, jurisdictionSlug: 'rapides-parish' }),
  ).toMatchObject({ outcome: 'no_receipts', citations: [] })
  expect(model).not.toHaveBeenCalled()
})

test('an empty released tracker cannot borrow the old links', async () => {
  const { t, select } = await setup()
  await select(true)
  await removeTrackerLink(t)
  expect(
    await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug }),
  ).toMatchObject({ outcome: 'no_receipts', citations: [] })
  expect(model).not.toHaveBeenCalled()
})

async function removeTrackerLink(t: Fixture['t']) {
  await t.run(async (ctx) => {
    const hit = await ctx.db
      .query('pipelinePlacements')
      .withIndex('by_generation_and_channel_and_publishedAt', (q) =>
        q
          .eq('generation', generation)
          .eq('channel', trackerChannel(trackerSlug)),
      )
      .unique()
    await ctx.db.delete('pipelinePlacements', hit!._id)
  })
}

test.each([
  'general',
  'tracker',
  'receipt',
  'old reply',
  'round trip',
  'legacy activation',
])(
  '%s discards the answer and its citations if the reader changes mid-call',
  async (surface) => {
    const { t, select, logs } = await setup()
    const legacy = surface === 'legacy activation'
    if (!legacy) await select(true)
    answerWith(legacy || surface === 'old reply' ? oldLine : line, async () => {
      await select(legacy)
      if (surface === 'round trip') await select(true)
    })
    const result =
      surface === 'tracker'
        ? await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug })
        : surface === 'receipt'
          ? await t.action(api.ask.askAboutReceipt, {
              ...ask,
              receiptSlug: slug,
            })
          : surface === 'old reply' || legacy
            ? await t.action((ctx) => answerAboutReceipt(ctx, reply, oldSlug))
            : await t.action(api.ask.ask, ask)
    expect(model).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ outcome: 'failed', citations: [] })
    const stored = await logs()
    expect(stored).toMatchObject([
      {
        outcome: 'failed',
        receiptIds: [],
        answer: result.answer,
        model: 'fixture',
      },
    ])
    expect(JSON.stringify([result, stored])).not.toMatch(
      /\$[45],|internal-build-name/,
    )
  },
)

test.each(['record', 'tracker', 'general'])(
  'a withdrawn %s input invalidates the result in the same generation',
  async (surface) => {
    const { t, select, logs, publicationId } = await setup()
    await select(true)
    answerWith(line, async () => {
      if (surface === 'tracker') return removeTrackerLink(t)
      await t.run((ctx) =>
        ctx.db.patch(
          'pipelinePublications',
          publicationId,
          surface === 'record'
            ? { recordText: 'A corrected copy.' }
            : { headline: 'A corrected headline.' },
        ),
      )
    })
    const result =
      surface === 'tracker'
        ? await t.action(api.ask.askAboutTracker, { ...ask, trackerSlug })
        : surface === 'record'
          ? await t.action(api.ask.askAboutReceipt, {
              ...ask,
              receiptSlug: slug,
            })
          : await t.action(api.ask.ask, ask)
    expect(result).toMatchObject({ outcome: 'failed', citations: [] })
    expect(await logs()).toMatchObject([
      {
        outcome: 'failed',
        receiptIds: [],
        answer: result.answer,
        model: 'fixture',
      },
    ])
    expect(model).toHaveBeenCalledTimes(1)
  },
)

const review = pipeline.historyLegacyReview
const reviewer = { reviewer: 'fixture', reason: 'Checked the archive.' }
async function reviewOld({ t, receiptId }: Fixture, correct: boolean) {
  if (correct)
    await t.run((ctx) =>
      ctx.db.patch('receipts', receiptId, {
        moneyImpact: { summary: oldLine, amountUsd: 5200000 },
      }),
    )
  const inspected = (await t.query(review.inspect, { receiptId }))!
  const decisions = inspected.claims.map(({ key, text }) => ({
    claimKey: key,
    previous: text,
    source: { reading: 'extracted' as const, citation: inspected.citations[0] },
    ...(correct && key === 'amount'
      ? { kind: 'correction' as const, correctedText: '5000000' }
      : { kind: 'archive' as const }),
  }))
  const address = { ...reviewer, receiptId, expectedDigest: inspected.digest! }
  const [first] = await t.mutation(review.decide, {
    ...address,
    decisions: decisions.slice(0, 1),
  })
  expect((await t.query(review.inspect, { receiptId }))?.notice.state).toBe(
    'review',
  )
  expect(
    await t.query(internal.ask.receiptContext, { slug: oldSlug }),
  ).toBeNull()
  await t.mutation(review.decide, { ...address, decisions: decisions.slice(1) })
  expect((await t.query(review.inspect, { receiptId }))?.notice.state).toBe(
    correct ? 'correction' : 'archive',
  )
  return first
}

test('a reviewed archive remains eligible until revoked, including after a switch', async () => {
  const fixture = await setup()
  const { t, select, receiptId } = fixture
  const decisionId = await reviewOld(fixture, false)
  await select(true)
  expect(
    (await t.query(internal.ask.receiptContext, { slug: oldSlug }))?.receipt
      .receiptId,
  ).toBe(receiptId)
  await t.mutation(review.revoke, { ...reviewer, decisionId })
  expect((await t.query(review.inspect, { receiptId }))?.notice.state).toBe(
    'revoked',
  )
  for (const active of [true, false]) {
    if (!active) await select(false)
    expect(
      await t.query(internal.ask.receiptContext, { slug: oldSlug }),
    ).toBeNull()
    expect(
      await t.action((ctx) => answerAboutReceipt(ctx, reply, oldSlug)),
    ).toMatchObject({ outcome: 'refused', citations: [] })
  }
  expect(model).not.toHaveBeenCalled()
})

test('a corrected amount stays out of receipts, archives, tracker prompts and old replies after rollback', async () => {
  const fixture = await setup()
  const { t, select, documentId } = fixture
  await reviewOld(fixture, true)
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', documentId, { status: 'no_receipts' }),
  )
  for (const active of [true, false]) {
    await select(active)
    expect(
      await t.query(internal.ask.receiptContext, { slug: oldSlug }),
    ).toBeNull()
    expect(
      await t.action((ctx) => answerAboutReceipt(ctx, reply, oldSlug)),
    ).toMatchObject({ outcome: 'refused', citations: [] })
    const general = await t.query(internal.ask.retrieve, { question })
    const story = await t.query(internal.ask.trackerContext, {
      slug: trackerSlug,
    })
    expect(general.receipts.map((row) => row.slug)).toEqual(
      active ? [slug] : [],
    )
    expect(story?.receipts.map((row) => row.slug)).toEqual(active ? [slug] : [])
    expect(JSON.stringify(general.archivedDocs)).not.toContain(oldLine)
  }
  expect(model).not.toHaveBeenCalled()
})

test('a new review during an old reply invalidates the original answer without a second call', async () => {
  const fixture = await setup()
  const { t, select, logs } = fixture
  await select(true)
  answerWith(oldLine, async () => {
    await reviewOld(fixture, true)
  })
  const result = await t.action((ctx) =>
    answerAboutReceipt(ctx, reply, oldSlug),
  )
  expect(model).toHaveBeenCalledTimes(1)
  expect(result).toMatchObject({ outcome: 'failed', citations: [] })
  expect(await logs()).toMatchObject([
    {
      outcome: 'failed',
      receiptIds: [],
      answer: result.answer,
      model: 'fixture',
    },
  ])
})

test('an official number needs a matching passage and a complete identifier, even for the hottest receipt', async () => {
  const { t, select, publicationId } = await setup()
  await select(true)
  const docket = 'What about the unrelated terms in docket U-37882?'
  // A search hit or project membership alone does not connect the docket.
  expect(
    (await t.query(internal.ask.retrieve, { question: docket })).receipts,
  ).toEqual([])
  for (const [printed, matches] of [
    ['U-378820', false],
    ['U-37882', true],
  ] as const) {
    await t.run((ctx) =>
      ctx.db.patch('pipelinePublications', publicationId, {
        citations: [
          {
            quote: 'Docket ' + printed + '. ' + line,
            url: documentUrl,
            pageOrSection: 'Page 1',
          },
        ],
      }),
    )
    const result = await t.query(internal.ask.retrieve, { question: docket })
    expect(result.receipts.map((row) => row.receiptId)).toEqual(
      matches ? [publicationId] : [],
    )
  }
  expect(model).not.toHaveBeenCalled()
})

test('a corrected packet cannot reach the model through another legacy receipt on the same document', async () => {
  const fixture = await setup()
  await reviewOld(fixture, true)
  const { t, receiptId } = fixture
  const sibling = 'different-issue'
  await t.run(async (ctx) => {
    const row = (await ctx.db.get('receipts', receiptId))!
    const { _id, _creationTime, ...base } = row
    await ctx.db.insert('receipts', {
      ...base,
      slug: sibling,
      headline: 'A separate item from the same meeting.',
      moneyImpact: { summary: 'No amount given.' },
      tldrBullets: ['A different item.'],
      citations: [
        { quote: 'Legacy packet only.', url: oldUrl, pageOrSection: 'Page 1' },
      ],
    })
  })
  expect(
    await t.query(internal.ask.receiptContext, { slug: sibling }),
  ).toBeNull()
  expect(
    (await t.action((ctx) => answerAboutReceipt(ctx, reply, sibling))).outcome,
  ).toBe('refused')
  expect(model).not.toHaveBeenCalled()
})

test.each(['release', 'publication'])(
  'a withdrawn %s during a reply cannot expose the old text',
  async (withdrawn) => {
    const { t, select, publicationId, releaseId, logs } = await setup()
    await select(true)
    answerWith(line, async () => {
      if (withdrawn === 'release') {
        await t.run((ctx) =>
          ctx.db.patch('pipelineReleases', releaseId, { state: 'blocked' }),
        )
      } else {
        await t.run((ctx) =>
          ctx.db.delete('pipelinePublications', publicationId),
        )
      }
    })
    const result = await t.action(api.ask.ask, ask)
    expect(result).toMatchObject({ outcome: 'failed', citations: [] })
    expect(result.answer).not.toContain(line)
    expect(await logs()).toMatchObject([
      {
        outcome: 'failed',
        receiptIds: [],
        answer: result.answer,
        model: 'fixture',
      },
    ])
    expect(model).toHaveBeenCalledTimes(1)
  },
)

test('a revoked claim invalidates an in-flight answer even when every receipt field is unchanged', async () => {
  const fixture = await setup()
  const { t, select, logs } = fixture
  const decisionId = await reviewOld(fixture, false)
  await select(true)
  answerWith(oldLine, async () => {
    await t.mutation(review.revoke, { ...reviewer, decisionId })
  })
  const result = await t.action((ctx) =>
    answerAboutReceipt(ctx, reply, oldSlug),
  )
  expect(result).toMatchObject({ outcome: 'failed', citations: [] })
  expect(await logs()).toMatchObject([
    {
      outcome: 'failed',
      receiptIds: [],
      answer: result.answer,
      model: 'fixture',
    },
  ])
  expect(model).toHaveBeenCalledTimes(1)
})

test.each([false, true])(
  'background answers check the full model input even without citations, rollback %s',
  async (rollback) => {
    const { t, select, logs } = await setup()
    await select(true)
    const answer = 'In Louisiana, property taxes help pay for parish schools.'
    answerWith(answer, async () => {
      if (rollback) await select(false)
    }, [])
    const result = await t.action(api.ask.ask, {
      ...ask,
      question: 'What do local property taxes pay for?',
    })
    expect(result).toMatchObject({
      outcome: rollback ? 'failed' : 'answered',
      citations: [],
    })
    expect(result.answer === answer).toBe(!rollback)
    expect(await logs()).toMatchObject([
      {
        outcome: result.outcome,
        receiptIds: [],
        answer: result.answer,
        model: 'fixture',
      },
    ])
    expect(model).toHaveBeenCalledTimes(1)
  },
)

const archiveQuote =
  'The Eastbrook neighborhood sidewalk proposal covers Linden Street near Hollydale School.'
const archiveUrl = 'https://www.bossiercity.org/AgendaCenter/sidewalk.txt'
const archiveGeneration = 'archive-search'
const askArchive = pipeline.askArchive

// Exercise a real undated archive-only backfill through the public Ask action.
// The existing receipt fixture provides an unrelated approved release to
// switch away from. Only the archived source should match these searches.
async function archivedFixture() {
  const { t, select, releaseId, logs, publicationId } = await setup()
  const gen = { generation: archiveGeneration }
  await t.mutation(pipeline.queue.start, {
    ...gen,
    mode: 'backfill',
    sourceSlugs: ['bossier-city'],
    asOfDay: day,
  })
  const raw = await storeTextRaw(
    t,
    [
      'RESOLUTION NO. 2026-808',
      archiveQuote,
      'Private adjacent text.',
      'Maintenance at the east end of Bluebell',
      'Boulevard starts near the playground.',
      'Maintenance at Wardell',
      'Lane contact kit@example.invalid.',
      'The Cedar Junction ITEP program appeared on the agenda.',

      'Dunmore Crossing email test@example.invalid.',
      'Brookside contact (555) 555-5555.',
      'Public hearing for Elmwood Crossing tonight.',
      'Case U-123450 concerns the Merrow Hills utility.',
    ].join('\n'),
    archiveUrl,
  )
  await t.mutation(pipeline.archive.stage, {
    ...gen,
    listingKey: 'bossier-city:0',
    document: {
      url: archiveUrl,
      title: 'Sidewalk agenda',
      recordKind: 'agenda',
    },
  })
  const { ticket } = await claimStage(t, archiveGeneration, 'fetch')
  await t.mutation(pipeline.archive.acceptFetch, { ...ticket, raw })
  await t.action(pipeline.worker.step, gen)
  const args = await t.run(async (ctx) => {
    const item = await ctx.db
      .query('pipelineItems')
      .withIndex('by_generation_and_disposition', (q) =>
        q.eq('generation', archiveGeneration).eq('disposition', 'archived'),
      )
      .first()
    const reading = await ctx.db.get('pipelineReadings', item!.readingId)
    return { itemId: item!._id, versionId: reading!.versionId }
  })
  const lookup = async (text = 'Linden Street') =>
    (await t.query(internal.ask.retrieve, { question: text })).archivedDocs
  const activate = async () => {
    await select(true)
    await t.run(async (ctx) => {
      const run = await ctx.db
        .query('pipelineGenerations')
        .withIndex('by_generation', (q) =>
          q.eq('generation', archiveGeneration),
        )
        .unique()
      const live = await ctx.db.query('pipelineSwitch').unique()
      await ctx.db.patch('pipelineGenerations', run!._id, { state: 'sealed' })
      await ctx.db.patch('pipelineReleases', releaseId, gen)
      await ctx.db.patch('pipelineSwitch', live!._id, gen)
    })
  }
  return { t, select, args, raw, lookup, activate, logs, publicationId }
}

test('only the active sealed inventory can answer a school, street or neighborhood question', async () => {
  const { t, activate, select, lookup } = await archivedFixture()
  expect(await lookup()).toEqual([])
  await activate()
  for (const term of ['Eastbrook', 'Linden Street', 'Hollydale School']) {
    expect(await lookup(term)).toMatchObject([
      {
        title: expect.stringContaining(' · Section 1'),
        excerpt: archiveQuote,
        url: archiveUrl,
      },
    ])
  }
  expect(
    (
      await t.query(internal.ask.retrieve, {
        question: 'Hollydale School',
        jurisdictionSlug: 'orleans-parish',
      })
    ).archivedDocs,
  ).toEqual([])
  expect(await lookup('Linden Street U-12345')).toEqual([])
  expect(await lookup('Merrow Hills U-12345')).toEqual([])
  expect(await lookup('Brookside contact')).toEqual([])
  expect(await lookup('Dunmore Crossing')).toEqual([])
  expect(await lookup('Elmwood Crossing')).toEqual([])
  expect(await lookup('Bluebell Boulevard')).toMatchObject([
    {
      excerpt:
        'Maintenance at the east end of Bluebell\nBoulevard starts near the playground.',
    },
  ])
  expect(await lookup('Wardell Lane')).toEqual([])
  const result = await t.action(api.ask.ask, {
    ...ask,
    question: 'What happened to the Linden Street sidewalk?',
  })
  expect(result).toMatchObject({
    outcome: 'answered',
    citations: [
      {
        quote: archiveQuote,
        pdfUrl: archiveUrl,
        headline: expect.stringContaining(' · Section 1'),
      },
    ],
  })
  expect(result.answer).toContain(archiveQuote)
  expect(result.answer).not.toContain('approved')
  expect(model).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toMatch(/Private adjacent|archive-search/)
  await select(false)
  expect(await lookup()).toEqual([])
})

test('withdrawal after retrieval invalidates the archive answer and log', async () => {
  const { t, args, activate, logs, lookup } = await archivedFixture()
  await activate()
  const text = 'Linden Street'
  const { read, archivedDocs } = await t.query(internal.ask.retrieve, {
    question: text,
  })
  expect(archivedDocs).toHaveLength(1)
  await t.mutation(askArchive.withdraw, {
    versionId: args.versionId,
    ...reviewer,
  })
  expect(
    await t.mutation(internal.ask.log, {
      read,
      question: text,
      receiptIds: [],
      outcome: 'answered',
      answer: archiveQuote,
      browserHash: 'browser',
    }),
  ).toBe(false)
  expect(JSON.stringify(await logs())).not.toContain(archiveQuote)
  const withdrawals = await t.run((ctx) =>
    ctx.db.query('pipelineAskReplacements').take(3),
  )
  expect(withdrawals).toHaveLength(2)
  expect(
    withdrawals.every((r) => r.withdrawal?.reviewer === reviewer.reviewer),
  ).toBe(true)
  expect(await lookup()).toEqual([])
})

test.each([
  'missing original',
  'held item',
  'reader issue',
  'untrusted host',
  'legacy receipt',
  'superseded reading',
  'new edition',
  'changed text',
  'payment details',
])('an archive search drops a %s', async (reason) => {
  const { t, args, activate, raw, lookup } = await archivedFixture()
  await activate()
  expect(await lookup()).toHaveLength(1)
  await t.run(async (ctx) => {
    const item = (await ctx.db.get('pipelineItems', args.itemId))!
    if (reason === 'missing original') return ctx.storage.delete(raw.storageId)
    if (reason === 'held item')
      return ctx.db.patch('pipelineItems', item._id, { status: 'held' })
    if (reason === 'reader issue')
      return ctx.db.patch('pipelineItems', item._id, {
        issues: ['unclear item boundary'],
      })
    if (reason === 'untrusted host')
      return ctx.db.patch('pipelineVersions', args.versionId, {
        finalUrl: 'https://untrusted.invalid/sidewalk.txt',
      })
    if (reason === 'legacy receipt') {
      const old = (await ctx.db.query('receipts').first())!
      await ctx.db.patch('sources', old.sourceId, { slug: 'bossier-city' })
      await ctx.db.patch('sourceDocuments', old.documentId, {
        url: archiveUrl,
        status: 'no_receipts',
      })
      return
    }
    if (reason === 'superseded reading') {
      const version = (await ctx.db.get('pipelineVersions', args.versionId))!
      return ctx.db.patch('pipelineTargets', version.targetId, {
        currentReadingId: undefined,
      })
    }
    if (reason === 'new edition') {
      const reading = (await ctx.db.get('pipelineReadings', item.readingId))!
      const version = (await ctx.db.get('pipelineVersions', reading.versionId))!
      return invalidateAskArchive(ctx, archiveGeneration, version)
    }
    const page = (await ctx.db
      .query('pipelinePages')
      .withIndex('by_readingId_and_number', (q) =>
        q.eq('readingId', item.readingId),
      )
      .first())!
    const text =
      page.text +
      '\n' +
      (reason === 'payment details'
        ? 'Bank account 123456789'
        : 'New statement.')
    await ctx.db.patch('pipelinePages', page._id, {
      text,
      ...(reason === 'payment details' && {
        digest: await sha256HexOfText(text),
      }),
    })
  })
  expect(await lookup()).toEqual([])
})

test('an archive line cannot replace a civic explanation', async () => {
  const { t, activate, lookup } = await archivedFixture()
  await activate()
  expect(await lookup('ITEP')).toHaveLength(1)
  const answer =
    'In Louisiana, ITEP is a local property tax exemption for manufacturers.'
  answerWith(answer, undefined, [])
  expect(
    await t.action(api.ask.ask, { ...ask, question: 'What is ITEP?' }),
  ).toMatchObject({ outcome: 'answered', answer, citations: [] })
  expect(JSON.stringify(model.mock.calls[0][0].request.messages)).not.toContain(
    'Cedar Junction',
  )
})

test.each(['headline', 'bullet', 'tracker'])(
  'verified %s beats a loose archive hit',
  async (field) => {
    const { t, activate, lookup, publicationId } = await archivedFixture()
    await activate()
    expect(await lookup()).toHaveLength(1)
    await t.run(async (ctx) => {
      const pub = (await ctx.db.get('pipelinePublications', publicationId))!
      await ctx.db.patch('pipelinePublications', publicationId, {
        generation: archiveGeneration,
        ...(field === 'headline' && {
          headline: 'Linden Street school budget',
        }),
        ...(field === 'bullet' && {
          tldrBullets: ['Linden Street school budget'],
        }),
      })
      if (field === 'tracker')
        await ctx.db.patch('trackers', pub.trackerIds[0], {
          title: 'Linden Street',
        })
      const placements = await ctx.db
        .query('pipelinePlacements')
        .withIndex('by_generation_and_publicationId', (q) =>
          q.eq('generation', generation).eq('publicationId', publicationId),
        )
        .take(8)
      for (const hit of placements)
        await ctx.db.patch('pipelinePlacements', hit._id, {
          generation: archiveGeneration,
        })
    })
    expect(await lookup()).toEqual([])
  },
)

test('the parish filter applies before the archive hit limit', async () => {
  const { t, args, activate } = await archivedFixture()
  await activate()
  await t.run(async (ctx) => {
    const row = (await ctx.db.get('pipelineItems', args.itemId))!
    const { _id, _creationTime, ...fields } = row
    expect(_id).toBe(args.itemId)
    expect(_creationTime).toBeGreaterThan(0)
    for (let i = 0; i < 6; i++)
      await ctx.db.insert('pipelineItems', {
        ...fields,
        itemText: 'Linden Street',
        jurisdictionSlug: 'orleans-parish',
      })
  })
  const result = await t.query(internal.ask.retrieve, {
    question: 'Linden Street',
    jurisdictionSlug: 'bossier-parish',
  })
  expect(result.archivedDocs).toMatchObject([
    { excerpt: archiveQuote, url: archiveUrl },
  ])
})
