import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { modules } from './test.setup'
import type { Candidate, Proposal } from './trackerLifecycle'
import { ARCHIVE_AFTER_MS, validateProposal } from './trackerLifecycle'
import { trackerLabels } from './trackerLinks'

const DAY = 24 * 60 * 60 * 1000

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    receiptId: 'r1' as Id<'receipts'>,
    slug: 'a',
    headline: 'Port of Iberia dredging contract',
    plainEnglishSummary: null,
    category: 'coastal_infra',
    jurisdictionSlug: 'louisiana',
    citizenHeatScore: 70,
    text: 'The Port of Iberia board hired a dredging company.',
    ...overrides,
  }
}

const PROPOSAL: Proposal = {
  slug: 'port-of-iberia-channel',
  title: 'Port of Iberia Channel Work',
  jurisdictionSlug: 'louisiana',
  category: 'coastal_infra',
  summaryPlainEnglish:
    'This tracker follows public records about dredging and channel work at the Port of Iberia.',
  phrases: ['Port of Iberia'],
}

describe('validateProposal', () => {
  const two = [candidate(), candidate({ slug: 'b' })]

  test('a clear story with two matching receipts passes', () => {
    const checked = validateProposal(PROPOSAL, two, new Set())
    expect(checked.ok).toBe(true)
    if (checked.ok) expect(checked.matched).toHaveLength(2)
  })

  test('a parish label stands only when every matched receipt shares it', () => {
    const rapides = two.map((receipt) => ({
      ...receipt,
      jurisdictionSlug: 'rapides-parish' as const,
    }))
    const place = (
      proposed: Proposal['jurisdictionSlug'],
      receipts: Candidate[],
    ) => {
      const checked = validateProposal(
        { ...PROPOSAL, jurisdictionSlug: proposed },
        receipts,
        new Set(),
      )
      return checked.ok ? checked.proposal.jurisdictionSlug : null
    }
    expect(place('rapides-parish', rapides)).toBe('rapides-parish')
    // The model named a parish no receipt came from.
    expect(place('iberia-parish', two)).toBe('louisiana')
    expect(place('rapides-parish', [rapides[0], two[1]])).toBe('louisiana')
  })

  test('one receipt passes only when it is major', () => {
    expect(validateProposal(PROPOSAL, [candidate()], new Set()).ok).toBe(false)
    expect(
      validateProposal(
        PROPOSAL,
        [candidate({ citizenHeatScore: 90 })],
        new Set(),
      ).ok,
    ).toBe(true)
  })

  test.each([
    ['a taken slug', { slug: 'port-of-iberia-channel' }, 'is taken'],
    ['a bad slug', { slug: 'Port Of Iberia' }, 'not a valid slug'],
    [
      'a figure in the title',
      { title: '$40M Port of Iberia Dredge' },
      'figure',
    ],
    [
      'a slanted title',
      { title: 'The Port of Iberia Boondoggle' },
      'takes a side',
    ],
    [
      'a summary off the template',
      { summaryPlainEnglish: 'The port wastes money.' },
      'template',
    ],
    ['a generic phrase', { phrases: ['Louisiana'] }, 'too generic'],
    ['a phrase in no receipt', { phrases: ['Port Fourchon'] }, 'not enough'],
  ])('rejects %s', (_name, change, reason) => {
    const checked = validateProposal(
      { ...PROPOSAL, ...change },
      two,
      new Set(['port-of-iberia-channel'].filter(() => 'slug' in change)),
    )
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.reason).toContain(reason)
  })
})

describe('trackerLabels', () => {
  const receipt = (
    amountUsd: number | undefined,
    status: 'approved' | 'proposed' | 'upcoming_vote',
    date?: string,
    action?: string,
  ) => ({
    moneyImpact: { summary: 's', ...(amountUsd ? { amountUsd } : {}) },
    status,
    nextDeadline: { ...(date ? { date } : {}), ...(action ? { action } : {}) },
  })

  test('omits mixed totals and names the nearest valid deadline', () => {
    const labels = trackerLabels(
      [
        receipt(57_000_000, 'upcoming_vote', '2027-01-20', 'Board vote'),
        receipt(57_000_000, 'proposed', '2027-01-10', 'Comments due'),
        receipt(3_000_000, 'proposed', '2026-11-01', 'Old hearing'),
      ],
      '2026-12-06',
    )
    expect(labels).toMatchObject({
      totalDollarsLabel: 'No running total yet',
      statusLabel: 'Latest receipt: Vote coming',
      nextMilestone: 'Jan. 10, 2027: Comments due',
    })
  })

  test('no receipts and no dollars read plainly', () => {
    expect(trackerLabels([], '2026-12-06')).toMatchObject({
      totalDollarsLabel: 'No running total yet',
      statusLabel: 'No receipts yet',
      nextMilestone: undefined,
    })
    expect(
      trackerLabels([receipt(57_000_000, 'approved')], '2026-12-06')
        .totalDollarsLabel,
    ).toBe('No running total yet')
  })
})

// Integration: the weekly run against convex-test.

function stubModel(reply: unknown) {
  const calls: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>
      calls.push(parsed)
      return Response.json({
        id: 'gen-1',
        model: String(parsed.model ?? 'gemini-4-neon'),
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(reply) },
          },
        ],
        usage: {
          prompt_tokens: 2_000,
          completion_tokens: 200,
          total_tokens: 2_200,
        },
      })
    }),
  )
  return calls
}

async function setup() {
  const t = convexTest(schema, modules)
  await t.mutation(internal.trackerLinks.seed, {})
  await t.mutation(internal.sources.store.seed, {})
  const now = Date.now()
  await t.run(async (ctx) => {
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'sources',
      allowanceMicros: 2_000_000,
      chargedMicros: 0,
      enabled: true,
      expiresAt: now + DAY,
      updatedAt: 0,
    })
    const source = (await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', 'jlcb'))
      .unique())!
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId: source._id,
      url: 'https://example.gov/a.pdf',
      title: 'Minutes',
      contentHash: 'h',
      extractedText: 'text',
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    const add = async (
      slug: string,
      heat: number,
      text: string,
      amountUsd?: number,
    ) =>
      await ctx.db.insert('receipts', {
        slug,
        sourceId: source._id,
        documentId,
        jurisdictionSlug: 'louisiana',
        category: 'coastal_infra',
        headline: text,
        tldrBullets: [text],
        moneyImpact: { summary: text, ...(amountUsd ? { amountUsd } : {}) },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: heat,
        heatSignals: ['infrastructure_project'],
        heatReason: 'r',
        heatModelScore: heat,
        citations: [],
        trackerIds: [],
        videoBrief: { hook: 'h', beats: [] },
        filmedStatus: 'unfilmed',
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt: now - DAY,
        searchText: text,
      })
    await add('port-1', 70, 'Port of Iberia hires a dredging firm.', 4_000_000)
    await add('port-2', 65, 'Port of Iberia widens the channel.', 4_000_000)
    // Old and cool receipts are not candidates, but a match still links.
    await add('port-3', 30, 'Port of Iberia board minutes.')
  })
  return t
}

beforeEach(() => {
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-openrouter-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('maintainTrackers', () => {
  test('publishes a checked story, links its receipts, and puts it on the strip', async () => {
    const calls = stubModel({ create: PROPOSAL, reason: 'Two port receipts.' })
    const t = await setup()
    const result = await t.action(internal.trackerLifecycle.maintainTrackers, {
      create: true,
    })
    expect(result).toMatchObject({
      created: 'port-of-iberia-channel',
      archived: [],
      note: 'Published with 3 receipts.',
    })
    expect(calls).toHaveLength(1)

    const tracker = await t.query(api.trackers.bySlug, {
      slug: 'port-of-iberia-channel',
    })
    expect(tracker).toMatchObject({
      managedBy: 'auto',
      rules: [{ phrases: ['Port of Iberia'] }],
    })
    expect(tracker).not.toHaveProperty('totalDollarsLabel')
    expect(tracker).not.toHaveProperty('statusLabel')
    const onTracker = await t.query(api.receipts.public.byTracker, {
      trackerSlug: 'port-of-iberia-channel',
    })
    expect(onTracker).toHaveLength(3)

    // Six on the strip: five seeded, then the new one.
    const strip = await t.query(api.trackers.featured, {})
    expect(strip).toHaveLength(6)
    expect(strip[strip.length - 1]?.slug).toBe('port-of-iberia-channel')

    // A later receipt that names the port joins the new tracker on its own.
    const later = await t.run(async (ctx) => {
      const base = (await ctx.db.query('receipts').first())!
      const { _id: _ignore, _creationTime: _time, ...fields } = base
      return await ctx.db.insert('receipts', {
        ...fields,
        slug: 'port-4',
        trackerIds: [],
        searchText: 'The Port of Iberia sets a new hearing.',
      })
    })
    expect(
      await t.mutation(internal.trackerLinks.linkReceipt, { receiptId: later }),
    ).toContain('port-of-iberia-channel')
  })

  test('a rejected proposal publishes nothing', async () => {
    stubModel({
      create: { ...PROPOSAL, phrases: ['Louisiana'] },
      reason: 'Generic.',
    })
    const t = await setup()
    const result = await t.action(internal.trackerLifecycle.maintainTrackers, {
      create: true,
    })
    expect(result.created).toBeNull()
    expect(result.note).toContain('too generic')
    expect(
      await t.query(api.trackers.bySlug, { slug: 'port-of-iberia-channel' }),
    ).toBeNull()
  })

  test('with making trackers off, it only refreshes and spends nothing', async () => {
    const calls = stubModel({ create: PROPOSAL, reason: 'x' })
    const t = await setup()
    const result = await t.action(
      internal.trackerLifecycle.maintainTrackers,
      {},
    )
    expect(result).toMatchObject({ refreshed: 6, created: null })
    expect(calls).toHaveLength(0)
  })

  test('a quiet automatic tracker is archived, leaves the strip, and keeps its page', async () => {
    stubModel({ create: PROPOSAL, reason: 'x' })
    const t = await setup()
    await t.action(internal.trackerLifecycle.maintainTrackers, { create: true })
    const archived = await t.mutation(internal.trackerLifecycle.archiveStale, {
      now: Date.now() + ARCHIVE_AFTER_MS + DAY,
    })
    expect(archived).toEqual(['port-of-iberia-channel'])
    const strip = await t.query(api.trackers.featured, {})
    expect(strip.map((tracker) => tracker.slug)).not.toContain(
      'port-of-iberia-channel',
    )
    expect(strip).toHaveLength(6)
    const page = await t.query(api.trackers.bySlug, {
      slug: 'port-of-iberia-channel',
    })
    expect(page?.archivedAt).toBeTypeOf('number')
    // Seeded trackers are never archived.
    expect(
      (await t.query(api.trackers.bySlug, { slug: 'spacex-vermilion-parish' }))
        ?.archivedAt,
    ).toBeUndefined()
  })
})
