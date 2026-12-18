import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { linkArchive } from '../../evals/v2-model-seed'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../ai/chatCompletions'
import { sha256HexOfText } from '../lib/hashing'
import {
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_SYSTEM_PROMPT,
} from '../receipts/extractionPrompt'
import {
  REVIEW_JSON_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
} from '../receipts/reviewPrompt'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from '../receipts/testDocument.fixture'
import { TRIAGE_QUESTIONS } from '../receipts/triageGate'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReceiptDraft } from '../validators'
import {
  checkedItemRoute,
  modelIdentity,
  modelIdentityAtLimit,
} from './modelCalls'
import { bindingDigest } from './modelCharges'
import type { ModelInput, ModelIntent } from './modelSchema'
import {
  chatResponse as chat,
  decisionResponse as decision,
} from './testHelpers.fixture'

const generation = 'fixture'
const text = '[[Page 21]]\n' + TEST_DOCUMENT_TEXT
const ledger = internal.pipeline.modelLedger

type RequestBody = {
  model: string
  messages?: Array<{ role: string; content: string }>
  questions?: unknown
  response_format?: { json_schema: { schema: unknown } }
}
type Call = { url: string; body: RequestBody }
type Reply = (call: Call) => Response | Promise<Response>
const extracted =
  (receipts: ReceiptDraft[] = [cleanDraft()]): Reply =>
  ({ body }) =>
    chat(body.model, {
      receipts,
      emptyReason: receipts.length ? null : 'No relevant item',
    })

function stub(
  options: { triage?: Reply; writer?: Reply; review?: Reply } = {},
) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call = { url, body: JSON.parse(String(init.body)) as RequestBody }
      calls.push(call)
      if (!init.signal) throw new Error('Expected a timeout signal.')
      if (url === GEMINI_DECISIONS_URL)
        return options.triage ? options.triage(call) : decision()
      if (url === GEMINI_CHAT_URL) return (options.writer ?? extracted())(call)
      if (url === OPENROUTER_CHAT_URL)
        return options.review
          ? options.review(call)
          : chat(call.body.model, supportedReview())
      throw new Error('Unexpected provider')
    }),
  )
  return calls
}

async function setup(
  options: {
    allowance?: number
    authorize?: boolean
    mode?: 'shadow' | 'backfill' | 'replay'
    allowPaid?: boolean
  } = {},
) {
  const t = convexTest(schema, modules)
  const now = Date.now()
  const sourceSlug = 'test-council'
  const claimToken = 'fixture-token'
  const ids = await t.run(async (ctx) => {
    const runId = await ctx.db.insert('pipelineGenerations', {
      generation,
      mode: options.mode ?? 'shadow',
      state: 'running',
      sourceSlugs: [sourceSlug],
      asOfDay: '2026-12-17',
      startedAt: now,
      updatedAt: now,
      allowPaid: options.allowPaid ?? true,
      automatic: false,
      cursor: 0,
    })
    const scanId = await ctx.db.insert('pipelineScans', {
      generation,
      sourceSlug,
      listingKey: 'test-council:0',
      startedAt: now,
      found: 1,
      excluded: 0,
      unchanged: 0,
      versions: 1,
      pages: 21,
      items: 1,
      verified: 0,
      archived: 0,
      pending: 1,
      held: 0,
      failed: 0,
    })
    const jobId = await ctx.db.insert('pipelineJobs', {
      generation,
      sourceSlug,
      scanId,
      stage: 'model',
      lane: 'history',
      state: 'running',
      dueAt: now,
      createdAt: now,
      updatedAt: now,
      attempts: 1,
      claimToken,
      expiresAt: now + 12 * 60_000,
    })
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'sources',
      enabled: true,
      chargedMicros: 0,
      allowanceMicros: options.allowance ?? 10_000_000,
      expiresAt: now + 86_400_000,
      updatedAt: now,
    })
    return { runId, jobId }
  })
  const { runId, jobId } = ids
  const input: ModelInput = {
    generation,
    jobId,
    claimToken,
    itemKey: 'resolution-114',
    versionKey: 'pdf1',
    sourceSlug,
    sourceName: 'Example Parish Council',
    sourceCategory: 'parish',
    jurisdictionSlug: 'rapides-parish',
    title: 'Council minutes',
    url: 'https://example.gov/meetings/114.pdf',
    publishedDate: '2026-12-01',
    readerVersion: 'v1',
    text,
    allowPaid: true,
  }
  if (options.authorize !== false)
    await t.mutation(ledger.authorize, { generation, enabled: true })
  await linkArchive(t, input)
  const raw = (updates: Partial<ModelInput> = {}) =>
    t.action(internal.pipeline.models.run, { ...input, ...updates })
  const run = async (updates: Partial<ModelInput> = {}) => {
    await linkArchive(t, { ...input, ...updates })
    return raw(updates)
  }
  const rows = () =>
    t.run(async (ctx) => ({
      receipts: await ctx.db.query('receipts').take(1),
      documents: await ctx.db.query('sourceDocuments').take(1),
      deliveries: await ctx.db.query('emailDeliveries').take(1),
      attempts: await ctx.db.query('pipelineModelAttempts').take(32),
      usage: await ctx.db.query('aiUsageLogs').take(32),
      budget: await ctx.db.query('pipelineModelBudgets').unique(),
      buckets: await ctx.db.query('pipelineModelSpend').take(32),
      allowance: (await ctx.db.query('aiSpendingAllowances').unique())!,
    }))
  const patchRun = (fields: Record<string, unknown>) =>
    t.run((ctx) => ctx.db.patch('pipelineGenerations', runId, fields as never))
  const patchJob = (fields: Record<string, unknown>) =>
    t.run((ctx) => ctx.db.patch('pipelineJobs', jobId, fields as never))
  const cloneRun = (
    target: string,
    opts?: { mode?: 'replay'; allowPaid?: boolean; cloneScan?: boolean },
  ) =>
    t.run(async (ctx) => {
      const [source, original] = await Promise.all([
        ctx.db.get('pipelineGenerations', runId),
        ctx.db.get('pipelineJobs', jobId),
      ])
      if (!source || !original) throw new Error('Missing fixture')
      const { _id: _r, _creationTime: _rt, ...runFields } = source
      const { _id: _j, _creationTime: _jt, ...jobFields } = original
      await ctx.db.insert('pipelineGenerations', {
        ...runFields,
        generation: target,
        ...(opts?.mode ? { mode: opts.mode } : {}),
        ...(opts?.allowPaid !== undefined ? { allowPaid: opts.allowPaid } : {}),
      })
      let scanId = jobFields.scanId
      if (opts?.cloneScan) {
        const scan = await ctx.db.get('pipelineScans', original.scanId)
        if (!scan) throw new Error('Missing scan')
        const { _id: _s, _creationTime: _st, ...scanFields } = scan
        scanId = await ctx.db.insert('pipelineScans', {
          ...scanFields,
          generation: target,
        })
      }
      return ctx.db.insert('pipelineJobs', {
        ...jobFields,
        generation: target,
        scanId,
      })
    })
  return {
    t,
    run,
    raw,
    rows,
    input,
    jobId,
    runId,
    patchRun,
    patchJob,
    cloneRun,
  }
}

beforeEach(() => {
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('MODEL_DECISION_ID', 'google/gemini-decision-1')
  vi.stubEnv('MUSE_OPENROUTER_MODEL', 'meta/muse-ember-1.1:free')
  vi.stubEnv('GEMINI_API_KEY', 'fixture-key')
  vi.stubEnv('OPENROUTER_API_KEY', 'fixture-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unexpected call')
    }),
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('shadow item processing', () => {
  test('reuses the prompt pair, model roles, verified receipt shape and spending ledger, without publishing', async () => {
    const calls = stub()
    const { run, rows, input, t } = await setup()
    const result = await run()
    expect(result).toMatchObject({
      disposition: 'verified',
      flagged: [],
      verified: [
        {
          extractionModel: 'gemini-4-hydrogen',
          reviewModel: 'meta/muse-ember-1.1:free',
          reviewState: 'verified',
          promptVersions: {
            extraction: 'extraction-2026-12-16.1',
            review: 'review-2026-12-16.1',
          },
        },
      ],
    })
    expect(result.verified[0].citations).toEqual(
      cleanDraft().citations.map((c) => ({
        ...c,
        pageOrSection: 'Page 21',
        url: input.url,
      })),
    )
    expect(calls.map((c) => c.url)).toEqual([
      GEMINI_DECISIONS_URL,
      GEMINI_CHAT_URL,
      OPENROUTER_CHAT_URL,
    ])
    expect(calls[0].body.questions).toEqual(TRIAGE_QUESTIONS)
    expect(calls[1].body).toMatchObject({
      reasoning_effort: 'low',
      max_completion_tokens: 24000,
    })
    expect(calls[1].body.messages![0].content).toBe(EXTRACTION_SYSTEM_PROMPT)
    expect(calls[1].body.response_format!.json_schema.schema).toEqual(
      EXTRACTION_JSON_SCHEMA,
    )
    expect(calls[2].body).toMatchObject({
      reasoning_effort: 'high',
      max_completion_tokens: 16000,
    })
    expect(calls[2].body.messages![0].content).toBe(REVIEW_SYSTEM_PROMPT)
    expect(calls[2].body.response_format!.json_schema.schema).toEqual(
      REVIEW_JSON_SCHEMA,
    )
    const replay = await run({
      allowPaid: false,
      versionKey: 'metadata-revision',
      itemKey: 'v2',
    })
    expect(replay).toEqual(result)
    expect(await run()).toEqual(result)
    expect(calls).toHaveLength(3)
    const db = await rows()
    expect(db).toMatchObject({ receipts: [], documents: [], deliveries: [] })
    expect(db.usage.map((row) => row.outcome)).toEqual([
      'success',
      'success',
      'success',
    ])
    const charge = 100 + 9000 + 420
    expect(db.allowance.chargedMicros).toBe(charge)
    expect(db.budget?.chargedMicros).toBe(charge)
    expect(
      db.buckets.filter((b) => b.kind !== 'stage').map((b) => b.chargedMicros),
    ).toEqual([charge, charge])
    expect(db.attempts.map((a) => a.logId)).toEqual(db.usage.map((a) => a._id))
    expect(new Set(db.attempts.map((a) => a.fingerprint))).toEqual(
      new Set([result.fingerprint]),
    )
    expect(
      db.attempts.every(
        (a) => a.wireDigest.length === 64 && a.responseDigest?.length === 64,
      ),
    ).toBe(true)
    const status = await t.query(ledger.status, {
      generation,
      state: 'cached',
      limit: 2,
    })
    expect(status.more).toBe(true)
    expect(status.attempts).toHaveLength(2)
    const rest = await t.query(ledger.status, {
      generation,
      state: 'cached',
      limit: 2,
      cursor: status.cursor!,
    })
    expect(rest.attempts).toHaveLength(1)
    expect(rest.more).toBe(false)
    expect(rest.cursor).toBeNull()
    expect(
      new Set([...status.attempts, ...rest.attempts].map((a) => a._id)).size,
    ).toBe(3)
    expect(status.replay).toBeNull()
    expect(
      status.stages.map((s) => [
        s.key,
        s.calls,
        s.cacheReuses,
        s.chargedMicros,
      ]),
    ).toEqual([
      ['extraction', 1, 1, 9000],
      ['review', 1, 1, 420],
      ['triage', 1, 1, 100],
    ])
    expect(JSON.stringify(status)).not.toMatch(/fixture-token|Gulf Paving/)
  })

  test('evidence, locator, current wire model, context, and reader revisions invalidate the cache', async () => {
    const calls = stub()
    const { run } = await setup()
    const a = await run()
    for (const update of [
      { text: text + ' correction' },
      { text: text.replace('21', '22') },
      { readerVersion: 'v2' },
      { title: 'Revised minutes' },
      { itemFingerprint: 'new' },
    ]) {
      const result = await run({ ...update, allowPaid: false })
      expect(result.disposition).toBe('blocked')
      expect(result.fingerprint).not.toBe(a.fingerprint)
    }
    expect(calls).toHaveLength(3)
    const moved = await run({ text: text.replace('21', '22') })
    expect(moved.verified[0].citations[0].pageOrSection).toBe('Page 22')
    expect(calls).toHaveLength(6)
    vi.stubEnv('MUSE_OPENROUTER_MODEL', 'meta/muse-ember-1.1')
    expect((await run({ allowPaid: false })).disposition).toBe('blocked')
    vi.stubEnv('MUSE_OPENROUTER_MODEL', 'google/gemini-4-neon')
    expect((await run()).disposition).toBe('blocked')
    expect(calls).toHaveLength(6)
  })

  test('an archive recommendation cannot hide a hearing or a followed outcome', async () => {
    const calls = stub({ triage: () => decision('archive_only') })
    const { run } = await setup()
    const result = await run()
    expect(result).toMatchObject({
      disposition: 'verified',
      reason: expect.stringContaining('archive'),
    })
    expect(calls).toHaveLength(3)
    const routine = '[[Page 3]]\nPresentation of service awards.'
    const regular = await run({ text: routine })
    expect(regular.disposition).toBe('archived')
    const forced = await run({ text: routine, forceExtract: true })
    expect(forced.disposition).toBe('held')
    expect(calls.length).toBeGreaterThan(4)
  })

  test('procedural boilerplate archives for $0 and routine approvals do not bypass archive_only', async () => {
    const calls = stub({ triage: () => decision('archive_only') })
    const { run } = await setup()
    const minutes =
      '[[Page 1]]\n3. Approval of Minutes — Motion to approve the previous minutes. Motion carried 5-0.'
    const archivedMinutes = await run({ text: minutes })
    expect(archivedMinutes).toMatchObject({
      disposition: 'archived',
      reason: expect.stringContaining('Procedural boilerplate'),
    })
    expect(calls).toHaveLength(0)

    const minorApproval =
      '[[Page 2]]\nItem 4: Minor picnic permit approved by council vote (5-0, $250).'
    const archivedMinor = await run({ text: minorApproval })
    expect(archivedMinor.disposition).toBe('archived')
    // Called triage once, did not force extraction or review.
    expect(calls).toHaveLength(1)

    // Substantive items that start with housekeeping headings must NEVER be
    // dropped by the $0 boilerplate filter (must at least reach triage).
    for (const [idx, substantive] of [
      '[[Page 1]]\nRoll call vote: The board voted 5-2 to close North Elementary.',
      '[[Page 1]]\nAnnouncements: Public hearings on higher water rates are scheduled for Friday.',
      '[[Page 1]]\nApproval of agenda as amended to cancel the December 28 public meeting.',
    ].entries()) {
      const before = calls.length
      await run({ text: substantive, itemFingerprint: `sub-${idx}` })
      expect(calls.length).toBeGreaterThan(before)
    }

    // Hearing notices, written comment deadlines, and cancellations/reschedulings
    // still override archive_only.
    for (const [idx, notice] of [
      '[[Page 2]]\nNotice of hearing on December 22 at 6:00 p.m.',
      '[[Page 2]]\nThe board voted 5-2 to close North Elementary.',
      '[[Page 2]]\nMotion to approve $450,000 drainage contract. Passed 5-0.',
      '[[Page 2]]\nDeadline for written comments: Friday at 5:00 p.m.',
      '[[Page 2]]\nMeeting cancelled.',
      '[[Page 2]]\nMeeting cancellation.',
      '[[Page 2]]\nMeeting is hereby cancelled.',
      '[[Page 2]]\nMeeting is rescheduled for Friday.',
      '[[Page 2]]\nThe hearing has been canceled.',
    ].entries()) {
      const before = calls.length
      await run({ text: notice, itemFingerprint: `notice-${idx}` })
      // Triage + extraction (forced past archive_only).
      expect(calls.length).toBeGreaterThanOrEqual(before + 2)
    }
  })

  test('a formal decision without a dollar amount still reaches extraction', async () => {
    const calls = stub({ triage: () => decision('archive_only') })
    const { run } = await setup()
    for (const outcome of [
      '[[Page 2]]\nThe following Ordinance offered and adopted: ORDINANCE NO. 158 OF 2026. Camera access agreements with businesses.',
      '[[Page 3]]\nResolution 25-10\nYEAS: Smith\nNAYS: Jones',
      '[[Page 4]]\nThe council denied the rezoning request.',
    ]) {
      const start = calls.length
      await run({ text: outcome })
      expect(calls[start + 1]?.url).toBe(GEMINI_CHAT_URL)
    }
    const archived = await run({
      text: '[[Page 5]]\nThe clerk read the title of Ordinance 20.',
    })
    expect(archived.disposition).toBe('archived')
  })

  test('item routing accepts only finite scores in the Gemini 0–4 range', () => {
    const route = (score?: number) =>
      checkedItemRoute({
        has_consequential_impact: { noul: 0.78 },
        is_routine_or_ceremonial_only: { noul: 0.05 },
        lane: { choice: 'high_heat' },
        ...(score === undefined ? {} : { resident_impact: { score } }),
      }).lane
    for (const score of [0, 0.99, 2.999]) expect(route(score)).toBe('standard')
    for (const score of [undefined, 3, 3.45, 4])
      expect(route(score)).toBe('high_heat')
    for (const score of [-0.01, 4.01, 5, NaN, Infinity])
      expect(() => route(score)).toThrow(/invalid probabilities/)
  })

  test.each([
    [0.99, 'gemini-4-hydrogen'],
    [3.4509013466436267, 'gemini-4-neon'],
  ] as const)(
    'a cached score of %s preserves extraction on %s',
    async (score, extractionModel) => {
      const calls = stub({
        triage: () =>
          Response.json({
            answers: {
              has_consequential_impact: { noul: 0.92 },
              is_routine_or_ceremonial_only: { noul: 0.01 },
              lane: { choice: 'high_heat' },
              resident_impact: { score },
            },
            usage: { total_input_tokens: 1000 },
          }),
      })
      const { run } = await setup()
      const first = await run()
      expect(first).toMatchObject({
        disposition: 'verified',
        verified: [{ extractionModel }],
      })
      expect(calls).toHaveLength(3)
      const cached = await run({ allowPaid: false })
      expect(cached).toEqual(first)
      expect(calls).toHaveLength(3)
    },
  )

  test('primary extraction repairs once, then independent review still checks the corrected draft', async () => {
    const invalid = cleanDraft({
      citations: [{ quote: 'There is no such quote here.' }],
    })
    const calls = stub({
      triage: () => decision('high_heat'),
      writer: (c) =>
        extracted(c.body.messages?.length === 3 ? [cleanDraft()] : [invalid])(
          c,
        ),
    })
    const { run, rows } = await setup()
    const result = await run()
    expect(result).toMatchObject({
      disposition: 'verified',
      verified: [{ extractionModel: 'gemini-4-neon' }],
    })
    expect((await rows()).attempts.map((a) => a.stage)).toEqual([
      'triage',
      'extraction',
      'repair',
      'review',
    ])
    expect(calls[2].body.messages![2].content).toContain('FAILED RECEIPTS')
    expect(await run()).toEqual(result)
    expect(calls).toHaveLength(4)
  })

  test('missing, overflow, duplicated and unsupported candidates remain accounted for', async () => {
    const { run } = await setup()
    stub({ writer: extracted([]) })
    expect(await run()).toMatchObject({
      disposition: 'held',
      verified: [],
      reason: expect.stringContaining('No draft'),
    })
    stub({ writer: extracted(Array.from({ length: 4 }, () => cleanDraft())) })
    expect(await run({ title: 'Overflow' })).toMatchObject({
      disposition: 'held',
      verified: [],
    })
    stub({ writer: extracted([cleanDraft(), cleanDraft()]) })
    expect(await run({ title: 'Duplicate' })).toMatchObject({
      disposition: 'held',
      verified: [{ reviewState: 'verified' }],
      flagged: [{ reviewState: 'flagged' }],
    })
    const review = supportedReview()
    review.results.shift()
    const calls = stub({ review: ({ body }) => chat(body.model, review) })
    const result = await run({ title: 'Missing support' })
    expect(result).toMatchObject({
      disposition: 'held',
      verified: [],
      flagged: [{ reviewState: 'flagged' }],
    })
    expect(await run({ title: 'Missing support' })).toEqual(result)
    expect(calls).toHaveLength(3)
  })

  test('missing page boundaries, cross-item evidence, ambiguous quotes and presumed approvals never verify', async () => {
    const { run } = await setup()
    const calls = stub()
    expect((await run({ text: TEST_DOCUMENT_TEXT })).disposition).toBe('held')
    expect(
      (await run({ itemText: '[[Page 21]]\nOther item' })).disposition,
    ).toBe('held')
    expect(calls).toHaveLength(0)
    const unrelated = '[[Page 22]]\nStreet changes affect nearby homes.'
    const adjacent = await run({
      text: text + '\n\n' + unrelated,
      itemText: unrelated,
    })
    expect(adjacent.flagged[0].reviewNotes).toContain('primary item')
    const repeated = await run({ text: text + '\n\n' + text })
    expect(repeated.flagged[0].reviewNotes).toContain('unique source passage')
    const agenda = await run({ recordKind: 'agenda' })
    expect(agenda.flagged[0].reviewNotes).toContain('agenda')
    expect(calls.some((c) => c.url === OPENROUTER_CHAT_URL)).toBe(false)
  })

  test('a cached reviewer response is re-validated and cannot change its own locator', async () => {
    const { t, run, rows } = await setup()
    const calls = stub()
    await run()
    const review = (await rows()).attempts.find((a) => a.stage === 'review')!
    const bad = supportedReview()
    bad.results[0].claims[0].supportingPassage =
      'A different, unsupported motion.'
    const responseJson = JSON.stringify(bad)
    await t.run(async (ctx) =>
      ctx.db.patch('pipelineModelAttempts', review._id, { responseJson }),
    )
    expect(await run()).toMatchObject({
      disposition: 'held',
      reason: expect.stringContaining('digest mismatch'),
    })
    const responseDigest = await sha256HexOfText(responseJson)
    await t.run(async (ctx) =>
      ctx.db.patch('pipelineModelAttempts', review._id, { responseDigest }),
    )
    expect(await run()).toMatchObject({
      disposition: 'held',
      verified: [],
      flagged: [{ reviewState: 'flagged' }],
    })
    expect(calls).toHaveLength(3)
  })
})

describe('reservation and recovery', () => {
  test('the call, generation, allowance, private budget and current worker must all approve', async () => {
    const calls = stub()
    const { run, t, rows, patchRun, patchJob } = await setup({
      authorize: false,
    })
    expect(await run()).toMatchObject({
      disposition: 'blocked',
      reason: expect.stringContaining('No model budget'),
    })
    await t.mutation(ledger.authorize, { generation, enabled: true })
    expect((await run({ allowPaid: false })).disposition).toBe('blocked')
    expect((await run({ claimToken: 'old-worker' })).disposition).toBe(
      'blocked',
    )
    await patchRun({ allowPaid: false })
    expect((await run()).disposition).toBe('blocked')
    await patchRun({ allowPaid: true, state: 'paused' })
    expect((await run()).disposition).toBe('blocked')
    await patchRun({ state: 'running' })
    await patchJob({ expiresAt: Date.now() - 1 })
    expect((await run()).disposition).toBe('blocked')
    await patchJob({ expiresAt: Date.now() + 60_000 })
    vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'false')
    expect((await run()).disposition).toBe('blocked')
    expect(calls).toHaveLength(0)
    expect(await rows()).toMatchObject({
      usage: [],
      attempts: [],
      buckets: [],
      allowance: { chargedMicros: 0 },
      budget: { chargedMicros: 0 },
    })
  })

  test('a running monitor has explicit funding and preserves previous charges', async () => {
    const { t, run, rows } = await setup()
    stub()
    await run()
    const before = await rows()
    const limits = {
      generation,
      mode: 'monitor' as const,
      enabled: true,
      expiresAt: Date.now() + 28 * 86_400_000,
      totalMicros: 18_000_000,
      packetMicros: 500_000,
      parishMicros: 3_000_000,
      liveReserveMicros: 1_000_000,
    }
    for (const invalid of [
      { totalMicros: 100_000_001 },
      { expiresAt: Date.now() + 91 * 86_400_000 },
      { parishMicros: undefined },
      { mode: 'backfill' as const },
    ])
      await expect(
        t.mutation(ledger.authorize, { ...limits, ...invalid }),
      ).rejects.toThrow()
    await t.mutation(ledger.authorize, limits)
    const after = await rows()
    expect(after.budget).toMatchObject({
      ...limits,
      chargedMicros: before.budget?.chargedMicros,
    })
    expect(after.allowance).toEqual(before.allowance)
  })

  test('replays cannot be authorized, larger runs need an explicit, bounded, expiring allowance', async () => {
    const replay = await setup({ authorize: false, mode: 'replay' })
    await expect(
      replay.t.mutation(ledger.authorize, { generation, enabled: true }),
    ).rejects.toThrow(/unsealed shadow or backfill/)
    expect((await replay.run()).disposition).toBe('blocked')
    const { t, run, rows } = await setup({ mode: 'backfill' })
    for (const [extra, err] of [
      [{ totalMicros: 5_000_001 }, /budget/],
      [{ packetMicros: 500_001 }, /budget/],
      [{ mode: 'backfill' as const }, /explicit limits/],
      [{ expiresAt: Date.now() - 1 }, /expiration/],
    ] as const) {
      await expect(
        t.mutation(ledger.authorize, { generation, enabled: true, ...extra }),
      ).rejects.toThrow(err)
    }
    stub()
    await run()
    const before = await rows()
    await t.mutation(ledger.authorize, {
      generation,
      mode: 'backfill',
      enabled: true,
      expiresAt: Date.now() + 86_400_000,
      totalMicros: 9_000_000,
      packetMicros: 1_500_000,
      parishMicros: 3_000_000,
      liveReserveMicros: 1_000_000,
    })
    const after = await rows()
    expect(after.budget).toMatchObject({
      totalMicros: 9_000_000,
      chargedMicros: before.budget?.chargedMicros,
    })
    expect(after.allowance).toEqual(before.allowance)
    await t.mutation(ledger.authorize, { generation, enabled: false })
    expect((await run({ title: 'Another record' })).disposition).toBe('blocked')
  })

  test.each([
    ['packetMicros', 'Packet model limit'],
    ['parishMicros', 'Parish model limit'],
    ['totalMicros', 'Generation model limit'],
  ] as const)(
    'a %s stop rolls back the ordinary allowance and resumes from the cached step',
    async (key, detail) => {
      const calls = stub()
      const { t, run, rows } = await setup()
      await t.mutation(ledger.authorize, {
        generation,
        enabled: true,
        [key]: 10_000,
      })
      expect(await run()).toMatchObject({
        disposition: 'blocked',
        reason: expect.stringContaining(detail),
      })
      expect(calls).toHaveLength(1)
      const held = await rows()
      expect(held.usage).toHaveLength(1)
      expect(held.attempts).toHaveLength(1)
      expect(held.allowance.chargedMicros).toBe(100)
      expect(held.budget?.chargedMicros).toBe(100)
      await t.mutation(ledger.authorize, { generation, enabled: true })
      expect((await run()).disposition).toBe('verified')
      expect(calls.map((c) => c.url)).toEqual([
        GEMINI_DECISIONS_URL,
        GEMINI_CHAT_URL,
        OPENROUTER_CHAT_URL,
      ])
    },
  )

  test('keeps headroom for ordinary monitoring and stops when the source allowance is empty', async () => {
    const calls = stub()
    const reserved = await setup({ allowance: 500_000 })
    expect(await reserved.run()).toMatchObject({
      disposition: 'blocked',
      reason: expect.stringContaining('routine monitoring'),
    })
    const absent = await setup({ allowance: 0 })
    expect(await absent.run()).toMatchObject({
      disposition: 'blocked',
      reason: expect.stringContaining('source allowance'),
    })
    expect(calls).toHaveLength(0)
    expect((await reserved.rows()).usage).toHaveLength(0)
    expect((await absent.rows()).usage).toHaveLength(0)
  })

  test('a review timeout holds the full charge. Only explicit reconciliation can release the retry', async () => {
    const calls = stub({
      review: () => {
        throw new Error('network lost: private request contents')
      },
    })
    const { run, rows, t } = await setup()
    expect(await run()).toMatchObject({
      disposition: 'blocked',
      verified: [],
      reason: expect.stringContaining('reconciliation'),
    })
    expect((await run()).disposition).toBe('blocked')
    expect(calls).toHaveLength(3)
    const db = await rows()
    const lost = db.attempts[2]
    expect(lost).toMatchObject({
      state: 'uncertain',
      stage: 'review',
      chargedMicros: lost.reservedMicros,
    })
    expect(db.usage[2]).toMatchObject({
      chargedMicros: lost.reservedMicros,
      outcome: 'network_error',
    })
    expect(JSON.stringify(db.usage)).not.toContain('private request')
    expect(db.budget?.chargedMicros).toBe(db.allowance.chargedMicros)
    expect(db.allowance.chargedMicros).toBe(9100 + lost.reservedMicros)
    await expect(
      t.mutation(ledger.resolve, {
        attemptId: lost._id,
        reference: 'invoice-1',
        decision: 'retry',
      }),
    ).rejects.toThrow(/confirmed charge/)
    await expect(
      t.mutation(ledger.resolve, {
        attemptId: lost._id,
        reference: 'invoice-1',
        decision: 'use_reply',
        confirmedMicros: 50,
      }),
    ).rejects.toThrow(/No response/)
    const resolution = {
      attemptId: lost._id,
      reference: 'invoice-1',
      decision: 'retry' as const,
      confirmedMicros: 50,
    }
    await t.mutation(ledger.resolve, resolution)
    await expect(t.mutation(ledger.resolve, resolution)).rejects.toThrow(
      /pending hold/,
    )
    await t.mutation(internal.ai.spendingLedger.settle, {
      logId: lost.logId,
      outcome: 'success',
      chargedMicros: 0,
      latencyMs: 12,
      pipelineReply: null,
    })
    expect((await rows()).allowance.chargedMicros).toBe(9150)
    const resumed = stub()
    expect((await run()).disposition).toBe('verified')
    expect(resumed.map((c) => c.url)).toEqual([OPENROUTER_CHAT_URL])
    const settled = await rows()
    expect(settled.allowance.chargedMicros).toBe(9570)
    expect(settled.budget?.chargedMicros).toBe(9570)
    expect(
      settled.buckets
        .filter((b) => b.kind !== 'stage')
        .map((b) => b.chargedMicros),
    ).toEqual([9570, 9570])
    expect(settled.usage).toHaveLength(4)
  })

  test('the same reply without usage is usable only after an invoice check, without another call', async () => {
    const calls = stub({ triage: () => decision('standard', false) })
    const { run, t, rows } = await setup()
    expect((await run()).disposition).toBe('blocked')
    const {
      attempts: [missing],
    } = await rows()
    expect(missing.state).toBe('uncertain')
    expect(missing.chargedMicros).toBe(missing.reservedMicros)
    expect(calls).toHaveLength(1)
    await t.mutation(ledger.resolve, {
      attemptId: missing._id,
      reference: 'invoice-8',
      decision: 'use_reply',
      confirmedMicros: 90,
    })
    expect((await run()).disposition).toBe('verified')
    expect(calls).toHaveLength(3)
    expect((await rows()).allowance.chargedMicros).toBe(9510)
  })

  test('a provider rejection before inference retries only that stage, three times at most', async () => {
    const calls = stub({
      review: () =>
        Response.json(
          { error: { message: 'throttled' } },
          { status: 429, headers: { 'Retry-After': '45' } },
        ),
    })
    const { run, t, rows } = await setup()
    expect(await run()).toMatchObject({
      disposition: 'retry',
      retryAfterMs: 45_000,
      verified: [],
    })
    expect((await run()).disposition).toBe('retry')
    expect((await run()).disposition).toBe('blocked')
    expect((await run()).disposition).toBe('blocked')
    expect(calls).toHaveLength(5)
    const db = await rows()
    expect(db.allowance.chargedMicros).toBe(9100)
    expect(db.attempts.slice(2).map((a) => a.attempt)).toEqual([1, 2, 3])
    await t.mutation(ledger.resolve, {
      attemptId: db.attempts[4]._id,
      reference: 'service-restored',
      decision: 'retry',
    })
    const resumed = stub()
    expect((await run()).disposition).toBe('verified')
    expect(resumed.map((c) => c.url)).toEqual([OPENROUTER_CHAT_URL])
  })

  test('a 503 and an unknown model require a hold even when the caller repeats the job', async () => {
    const { run, rows } = await setup()
    const gateway = stub({ writer: () => new Response(null, { status: 503 }) })
    expect((await run()).disposition).toBe('blocked')
    expect((await run()).disposition).toBe('blocked')
    expect(gateway).toHaveLength(2)
    expect((await rows()).attempts[1].state).toBe('uncertain')
    const wrong = stub({
      review: () => chat('google/gemini-4-hydrogen', supportedReview()),
    })
    const res = await run({ url: 'https://example.gov/other.pdf' })
    expect(res.disposition).toBe('blocked')
    expect(res.verified).toEqual([])
    expect(wrong).toHaveLength(3)
    expect((await rows()).usage.at(-1)?.outcome).toBe('unexpected_model')
  })

  test('billing survives a mid-flight claim loss but the response cannot authorize another stage', async () => {
    const { run, rows, t, jobId } = await setup()
    const calls = stub({
      writer: async (c) => {
        await t.run(async (ctx) =>
          ctx.db.patch('pipelineJobs', jobId, { claimToken: 'replacement' }),
        )
        return await extracted()(c)
      },
    })
    expect(await run()).toMatchObject({
      disposition: 'blocked',
      verified: [],
      reason: expect.stringContaining('lost its claim'),
    })
    const db = await rows()
    expect(calls).toHaveLength(2)
    expect(db.attempts[1].state).toBe('held')
    expect(db.attempts[1].responseJson).toBeUndefined()
    expect(db.allowance.chargedMicros).toBe(9100)
    expect(db.budget?.chargedMicros).toBe(9100)
    expect((await run({ claimToken: 'replacement' })).disposition).toBe(
      'blocked',
    )
    expect(calls).toHaveLength(2)
  })

  test('a duplicate worker sees the same open charge and cannot infer again', async () => {
    const { run } = await setup()
    let enter!: () => void
    let leave!: () => void
    const started = new Promise<void>((resolve) => {
      enter = resolve
    })
    const release = new Promise<void>((resolve) => {
      leave = resolve
    })
    const calls = stub({
      triage: async () => {
        enter()
        await release
        return decision()
      },
    })
    const first = run()
    await started
    try {
      expect((await run()).disposition).toBe('retry')
      expect(calls).toHaveLength(1)
    } finally {
      leave()
    }
    expect((await first).disposition).toBe('verified')
    expect(calls).toHaveLength(3)
  })

  test('a crash before settlement gets swept, never auto-refunded or reissued', async () => {
    const { t, input, rows } = await setup()
    const intent: ModelIntent = {
      generation,
      jobId: input.jobId,
      claimToken: input.claimToken,
      itemKey: input.itemKey,
      versionKey: input.versionKey,
      sourceSlug: input.sourceSlug,
      readerVersion: input.readerVersion,
      jurisdictionSlug: input.jurisdictionSlug,
      packetKey: await sha256HexOfText(
        JSON.stringify([input.sourceSlug, input.url]),
      ),
      bindingDigest: await bindingDigest(input),
      fingerprint: 'item',
      evidenceDigest: await sha256HexOfText(text),
      promptDigest: 'prompt',
      wireDigest: 'wire',
      wireModel: 'gemini-decision-1',
      callKey: 'test-call',
      stage: 'triage',
    }
    const reserve = () =>
      t.mutation(internal.ai.spendingLedger.reserve, {
        scope: 'sources',
        role: 'MODEL_DECISION',
        purpose: 'document_triage',
        route: 'direct_gemini',
        requestedModel: 'google/gemini-decision-1',
        micros: 800,
        pipeline: intent,
      })
    const logId = await reserve()
    expect(logId).toBeTruthy()
    await expect(reserve()).rejects.toThrow(/reservation/)
    const attempt = (await rows()).attempts[0]
    expect(await t.mutation(ledger.holdExpired, {})).toBe(0)
    await t.run(async (ctx) =>
      ctx.db.patch('pipelineModelAttempts', attempt._id, {
        expiresAt: Date.now() - 1,
      }),
    )
    expect(await t.mutation(ledger.holdExpired, {})).toBe(1)
    expect(await t.mutation(ledger.holdExpired, {})).toBe(0)
    expect((await rows()).allowance.chargedMicros).toBe(800)
    await expect(reserve()).rejects.toThrow(/reservation/)
    await t.mutation(ledger.resolve, {
      attemptId: attempt._id,
      reference: 'invoice-9',
      decision: 'retry',
      confirmedMicros: 123,
    })
    await t.mutation(internal.ai.spendingLedger.settle, {
      logId: logId!,
      outcome: 'success',
      chargedMicros: 0,
      latencyMs: 10,
      pipelineReply: '{}',
    })
    const settled = await rows()
    expect(settled.allowance.chargedMicros).toBe(123)
    expect(settled.budget?.chargedMicros).toBe(123)
    expect(settled.usage[0].chargedMicros).toBe(123)
    expect(settled.attempts[0].state).toBe('released')
  })
})

test('binds an offline comparison to settled replies, records reuse once and never borrows a later revision', async () => {
  const { t, run, input, patchRun, cloneRun } = await setup()
  const calls = stub()
  const baseline = await run()
  const target = 'frozen'
  const replay = await cloneRun(target, { mode: 'replay', allowPaid: false })
  const bind = () =>
    t.mutation(ledger.bindReplay, {
      generation: target,
      sourceGeneration: generation,
    })
  await expect(bind()).rejects.toThrow(/paused or sealed/)
  await patchRun({ state: 'paused' })
  const cutoff = await bind()
  expect(await bind()).toBe(cutoff)
  const frozen = () =>
    run({ jobId: replay, generation: target, allowPaid: false })
  expect(await frozen()).toEqual(baseline)
  expect(await frozen()).toEqual(baseline)
  const summary = await t.query(ledger.status, {
    generation: target,
    state: 'cached',
  })
  expect(summary.budget).toBeNull()
  expect(summary.replay).toMatchObject({
    sourceGeneration: generation,
    through: cutoff,
  })
  expect(summary.attempts).toEqual([])
  expect(
    summary.stages.map((s) => [s.key, s.calls, s.cacheReuses, s.chargedMicros]),
  ).toEqual([
    ['extraction', 0, 1, 0],
    ['review', 0, 1, 0],
    ['triage', 0, 1, 0],
  ])
  expect(calls).toHaveLength(3)
  await patchRun({ state: 'running' })
  const changed = input.text + '\nNew context.'
  expect((await run({ text: changed })).disposition).toBe('verified')
  expect(
    (
      await run({
        jobId: replay,
        generation: target,
        text: changed,
        allowPaid: false,
      })
    ).disposition,
  ).toBe('blocked')
  expect(calls).toHaveLength(6)
})

test('a malformed probability stays off the cache and can be retried explicitly after reconciliation', async () => {
  const { t, run, rows } = await setup()
  const calls = stub({
    triage: () =>
      Response.json({
        answers: {
          has_consequential_impact: { noul: 1.3 },
          is_routine_or_ceremonial_only: { noul: 0.12 },
          lane: { choice: 'standard' },
        },
        usage: { total_input_tokens: 1000 },
      }),
  })
  expect((await run()).disposition).toBe('blocked')
  expect((await run()).disposition).toBe('blocked')
  expect(calls).toHaveLength(1)
  const { attempts, usage } = await rows()
  expect(usage[0].outcome).toBe('schema_invalid')
  expect(attempts[0]).toMatchObject({ state: 'held', chargedMicros: 100 })
  expect(attempts[0].responseJson).toBeUndefined()
  await t.mutation(ledger.resolve, {
    attemptId: attempts[0]._id,
    reference: 'provider-42',
    decision: 'retry',
  })
  const fresh = stub()
  expect((await run()).disposition).toBe('verified')
  expect(fresh).toHaveLength(3)
  expect((await rows()).allowance.chargedMicros).toBe(9620)
})

test('stops a changed extraction role before spending and holds even an allowed writer if a different one answers', async () => {
  const { run, rows } = await setup()
  const calls = stub({
    writer: () =>
      chat('gemini-4-neon', { receipts: [cleanDraft()], emptyReason: null }),
  })
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-neon')
  expect((await run()).disposition).toBe('blocked')
  expect(calls).toHaveLength(0)
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  expect((await run()).disposition).toBe('blocked')
  expect(calls).toHaveLength(2)
  expect((await rows()).usage[1].outcome).toBe('unexpected_model')
})

test('bound jobs reject missing links, a stale reader, mismatched metadata, unsealed evidence and a lost lease on cache reuse', async () => {
  const { t, raw: run, input, rows, patchJob } = await setup()
  const { url } = input
  const calls = stub()
  await patchJob({
    versionId: undefined,
    itemId: undefined,
    targetId: undefined,
  })
  expect((await run()).disposition).toBe('blocked')
  const { readingId: reading } = await linkArchive(t, input)
  const patchReading = (sealedAt: number | undefined) =>
    t.run((ctx) => ctx.db.patch('pipelineReadings', reading, { sealedAt }))
  await patchReading(undefined)
  expect((await run()).disposition).toBe('blocked')
  await patchReading(Date.now())
  for (const update of [
    { readerVersion: 'stale' },
    { title: 'Other title' },
    { itemFingerprint: 'other' },
    { recordKind: 'order' as const },
    { forceExtract: true },
    { url: url + '?different-packet' },
  ])
    expect((await run(update)).disposition).toBe('blocked')
  expect((await rows()).allowance.chargedMicros).toBe(0)
  expect(calls).toHaveLength(0)
  expect((await run()).disposition).toBe('verified')
  await patchJob({ claimToken: 'another-lease' })
  expect((await run()).disposition).toBe('blocked')
  expect((await run({ claimToken: 'another-lease' })).disposition).toBe(
    'verified',
  )
  await patchReading(undefined)
  expect((await run({ claimToken: 'another-lease' })).disposition).toBe(
    'blocked',
  )
  expect(calls).toHaveLength(3)
})

test('a dedicated withdrawal heading can support a pending proposal status but never its subject, amount or approval', async () => {
  const { run } = await setup()
  const header = 'The following items were withdrawn:'
  const member = '[[Page 21]]\n• 9a1, ' + TEST_DOCUMENT_TEXT
  const evidence = '[[Page 21]]\n' + header + '\n\n' + member
  const withHeader = async (
    id: string,
    status: 'proposed' | 'approved',
    prefix = '',
  ) => {
    const draft = cleanDraft({ status })
    const review = supportedReview(draft)
    review.results.find((row) => row.id === id)!.claims[0].supportingPassage =
      header
    stub({
      writer: extracted([draft]),
      review: (c) => chat(c.body.model, review),
    })
    return (
      await run({
        itemText: member,
        text: prefix + evidence,
        title: id + status + prefix,
      })
    ).disposition
  }
  expect(await withHeader('status', 'proposed')).toBe('verified')
  expect(await withHeader('status', 'approved')).toBe('held')
  expect(await withHeader('headline', 'proposed')).toBe('held')
  expect(await withHeader('money_amount', 'proposed')).toBe('held')
})

test('an unresolved charge cannot be bypassed by a second funded generation', async () => {
  const { t, run, rows, cloneRun } = await setup()
  const first = stub({
    triage: () => {
      throw new Error('Lost request')
    },
  })
  expect((await run()).disposition).toBe('blocked')
  const lost = (await rows()).attempts[0]
  expect(lost.state).toBe('uncertain')
  expect(first).toHaveLength(1)

  const another = 'retry-generation'
  const next = await cloneRun(another, { cloneScan: true })
  await t.mutation(ledger.authorize, { generation: another, enabled: true })
  const second = stub()
  const resume = () =>
    run({ generation: another, jobId: next, versionKey: 'reformatted-only' })
  expect(await resume()).toMatchObject({
    disposition: 'blocked',
    reason: expect.stringContaining('earlier charge'),
  })
  expect(second).toHaveLength(0)
  const summary = () =>
    t.query(ledger.status, { generation: another, state: 'cached' })
  expect((await summary()).budget?.chargedMicros).toBe(0)
  await t.mutation(ledger.resolve, {
    attemptId: lost._id,
    reference: 'invoice-zero',
    decision: 'retry',
    confirmedMicros: 0,
  })
  expect((await resume()).disposition).toBe('verified')
  expect(second).toHaveLength(3)
  expect((await summary()).budget?.chargedMicros).toBe(9520)
  expect(
    (await t.query(ledger.status, { generation, state: 'released' })).budget
      ?.chargedMicros,
  ).toBe(0)
})

test('an automatic worker checks the monitor and budget before each stage and settles an active request during a pause', async () => {
  const { t, run, runId, rows } = await setup()
  await t.run(async (ctx) =>
    ctx.db.patch('pipelineGenerations', runId, { automatic: true }),
  )
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'false')
  const calls = stub({
    writer: async (c) => {
      await t.mutation(ledger.authorize, { generation, enabled: false })
      return extracted()(c)
    },
  })
  expect((await run()).disposition).toBe('blocked')
  expect(calls).toHaveLength(0)
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  expect((await run()).disposition).toBe('blocked')
  expect(calls).toHaveLength(2)
  expect((await rows()).allowance.chargedMicros).toBe(9100)
  await t.mutation(ledger.authorize, { generation, enabled: true })
  expect((await run()).disposition).toBe('verified')
  expect(calls).toHaveLength(3)
  expect(calls.at(-1)?.url).toBe(OPENROUTER_CHAT_URL)
})

test('offline identity reproduces the worker fingerprint only at the same output limit and item evidence', async () => {
  const { input } = await setup()
  const normal = await modelIdentity(input)
  const alternate = await modelIdentityAtLimit(input, 8_000)
  expect(await modelIdentityAtLimit(input, 24_000)).toEqual(normal)
  expect(alternate.evidenceDigest).toBe(normal.evidenceDigest)
  expect(alternate.packetKey).toBe(normal.packetKey)
  expect(alternate.roles).toEqual(normal.roles)
  expect(alternate.promptDigest).not.toBe(normal.promptDigest)
  expect(alternate.fingerprint).not.toBe(normal.fingerprint)
  expect(
    (
      await modelIdentityAtLimit(
        { ...input, itemFingerprint: 'changed' },
        8_000,
      )
    ).fingerprint,
  ).not.toBe(alternate.fingerprint)
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('a spending line must cite the primary item even if another item shares the same subject', async () => {
  const { run } = await setup()
  const context =
    'The Parish Council approved a contract with $100,000 for equipment.'
  const draft = cleanDraft({
    moneyImpact: {
      amountUsd: 1_250_000,
      summary: 'The parish will pay $1,250,000 for the repaving.',
      items: [
        { label: 'Road work', amount: '$1,250,000', citationIndex: 0 },
        { label: 'Equipment', amount: '$100,000', citationIndex: 3 },
      ],
    },
    citations: [...cleanDraft().citations, { quote: context }],
  })
  const review = supportedReview(draft)
  review.results.find((r) => r.id === 'item_2')!.claims[0].supportingPassage =
    'The Parish Council approved a contract'
  const calls = stub({
    writer: extracted([draft]),
    review: ({ body }) => chat(body.model, review),
  })
  const result = await run({
    text: '[[Page 20]]\n' + context + '\n\n' + text,
    itemText: text,
  })
  expect(result.disposition).toBe('held')
  expect(result.flagged[0].reviewNotes).toContain('primary item')
  expect(calls.some((c) => c.url === OPENROUTER_CHAT_URL)).toBe(false)
})

test('payment instructions in item context or title stop before triage without retaining details in a ledger', async () => {
  const { run, rows } = await setup()
  const calls = stub()
  const fake = '97'.repeat(5)
  const sensitive = 'Bank routing number: ' + fake
  const first = await run({
    text: text + '\n\n[[Page 22]]\n' + sensitive,
    itemText: text,
  })
  const second = await run({ title: sensitive })
  for (const result of [first, second]) {
    expect(result.disposition).toBe('held')
    expect(result.reason).toContain('Payment details')
    expect(result.reason.includes(fake)).toBe(false)
  }
  expect(calls).toHaveLength(0)
  const stored = await rows()
  expect(stored.attempts).toHaveLength(0)
  expect(stored.usage).toHaveLength(0)
  expect(stored.budget?.chargedMicros).toBe(0)
})

test('does not cache or forward invented payment instructions from an item writer', async () => {
  const { run, rows } = await setup()
  const fake = '97'.repeat(5)
  const calls = stub({
    writer: extracted([
      cleanDraft({ headline: 'Checking account number: ' + fake }),
    ]),
  })
  const result = await run()
  expect(result.disposition).toBe('blocked')
  const { usage, attempts } = await rows()
  expect(calls).toHaveLength(2)
  expect(usage).toHaveLength(2)
  expect(attempts.at(-1)).toMatchObject({ state: 'held', stage: 'extraction' })
  expect(JSON.stringify([result, usage, attempts]).includes(fake)).toBe(false)
})

test('a wire variant with a known billing rate still needs an exact independent review identity', async () => {
  const { run } = await setup()
  const calls = stub({
    writer: () =>
      chat('gemini-4-hydrogen-20261217', {
        receipts: [cleanDraft()],
        emptyReason: null,
      }),
  })
  const result = await run()
  expect(result.disposition).toBe('held')
  expect(result.verified).toHaveLength(0)
  expect(result.flagged[0].reviewNotes).toContain('independent review')
  expect(await run()).toEqual(result)
  expect(calls).toHaveLength(3)
})

test('an archived attachment cannot be charged after its current version or reading changes', async () => {
  const { t, raw, input, rows } = await setup()
  const { targetId, readingId } = await linkArchive(t, input)
  const calls = stub({})
  await t.run((ctx) =>
    ctx.db.patch('pipelineTargets', targetId, { currentReadingId: undefined }),
  )
  expect((await raw()).disposition).toBe('blocked')
  await t.run((ctx) =>
    ctx.db.patch('pipelineTargets', targetId, {
      currentReadingId: readingId,
      currentVersionId: undefined,
    }),
  )
  expect((await raw()).disposition).toBe('blocked')
  expect(calls).toHaveLength(0)
  expect((await rows()).usage).toHaveLength(0)
})

async function pairedShadows() {
  const fixture = await setup()
  const { t, cloneRun, patchRun, input } = fixture
  const monitor = 'paired-monitor'
  const book = 'active-release'
  const releaseApproval = 'a'.repeat(64)
  const now = Date.now()
  await patchRun({ automatic: true })
  const jobId = await cloneRun(monitor, { cloneScan: true })
  const peer = {
    ...input,
    generation: monitor,
    jobId,
    itemKey: 'monitor-local-id',
  }
  await linkArchive(t, peer)
  await t.mutation(ledger.authorize, { generation: monitor, enabled: true })
  const { senderHash } = await import('./liveDelivery')
  const { updateHash } = await import('./updatePermit')
  const { reviewVersion } = await import('./reviewVersion')
  const sender = { generation: book, shadow: monitor, liveFrom: now, epoch: 1 }
  const approval = await senderHash(sender, releaseApproval)
  const grant = { publisher: generation, since: now, through: now, pass: 1 }
  const grantState = await t.run(async (ctx) => {
    for (const name of [generation, monitor])
      await ctx.db.insert('pipelineWatermarks', {
        generation: name,
        pass: 1,
        through: now,
        cursor: null,
        startedAt: now,
        completedAt: now,
        scanned: 0,
        held: 0,
        matched: 0,
        queued: 0,
        undated: 0,
        outside: 0,
        otherSources: 0,
        missingOriginal: 0,
      })
    await ctx.db.insert('pipelineGenerations', {
      generation: book,
      mode: 'backfill',
      state: 'sealed',
      sourceSlugs: [input.sourceSlug],
      asOfDay: '2026-12-17',
      startedAt: now,
      updatedAt: now,
      allowPaid: false,
      automatic: false,
      cursor: 0,
    })
    const id = await ctx.db.insert('pipelineReleases', {
      generation: book,
      state: 'active',
      rehearsal: false,
      phase: 'done',
      day: '2026-12-17',
      startedAt: now,
      finishedAt: now,
      activatedAt: now,
      cursor: null,
      problems: [],
      through: now,
      channelCount: 1,
      assessed: 1,
      claims: 1,
      unresolved: 0,
      scanned: 1,
      visible: 1,
      archived: 0,
      skipped: 0,
      digest: releaseApproval,
      sourceSlugs: [input.sourceSlug],
      overview: {
        sources: 1,
        places: [],
        trackers: [],
        cells: [],
        capped: false,
      },
      auditVersion: await reviewVersion(ctx),
      approvalHash: releaseApproval,
      commit: 'd'.repeat(40),
    })
    const updateApproval = await updateHash(
      (await ctx.db.get('pipelineReleases', id))!,
      grant,
    )
    await ctx.db.patch('pipelineReleases', id, {
      updates: { ...grant, approval: updateApproval },
    })
    await ctx.db.insert('pipelineSwitch', {
      key: 'read',
      generation: book,
      epoch: 2,
      sender: 'released',
      changedAt: now,
    })
    await ctx.db.insert('pipelineSwitchHistory', {
      epoch: 2,
      action: 'resume',
      sender: 'released',
      at: now,
      from: book,
      to: book,
      reason: 'Synthetic paired monitor',
      reviewHash: approval,
    })
    await ctx.db.insert('pipelineDeliveryPermits', {
      ...sender,
      epoch: 2,
      authorizedAt: now,
      approval,
      releaseApproval,
      shadowThrough: now,
      shadowPass: 1,
    })
    return { id, updateApproval }
  })
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://befitting-flamingo-587.convex.cloud')
  vi.stubEnv('CONVEX_SITE_URL', 'https://befitting-flamingo-587.convex.site')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com')
  vi.stubEnv('AGENTMAIL_API_KEY', 'mock')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'mock@example.invalid')
  vi.stubEnv('AGENTMAIL_WEBHOOK_SECRET', 'mock')
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', 'mock')
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', 'mock')
  return { ...fixture, peer, id: grantState.id }
}

test.each([true, false])(
  'paired shadows share one settled call chain, publisher first %s',
  async (publisherFirst) => {
    const { t, raw, input, peer, id } = await pairedShadows()
    const [first, second] = publisherFirst ? [input, peer] : [peer, input]
    let concurrent
    const calls = stub({
      triage: async () => {
        concurrent = await raw(second)
        return decision()
      },
    })
    const original = await raw(first)
    expect(original.disposition).toBe('verified')
    expect(concurrent).toMatchObject({
      disposition: 'retry',
      retryAfterMs: 105_000,
    })
    await t.run(async (ctx) => {
      const job = await ctx.db.get('pipelineJobs', first.jobId)
      await ctx.db.patch('pipelineItems', job!.itemId!, {
        disposition: 'verified',
      })
      await ctx.db.patch('pipelineJobs', first.jobId, {
        state: 'done',
        claimToken: undefined,
        expiresAt: undefined,
      })
    })
    expect(await raw(second)).toEqual(original)
    expect(await raw(second)).toEqual(original)
    expect(calls).toHaveLength(3)
    const summary = await t.query(ledger.status, {
      generation: second.generation,
      state: 'cached',
    })
    expect(summary.budget?.chargedMicros).toBe(0)
    expect(summary.stages.map((s) => s.cacheReuses)).toEqual([1, 1, 1])
    const attempts = await t.run((ctx) =>
      ctx.db.query('pipelineModelAttempts').take(4),
    )
    expect(attempts).toHaveLength(3)
    expect(attempts.every((a) => a.generation === first.generation)).toBe(true)
    const offline = { ...second, allowPaid: false }
    expect((await raw({ ...offline, claimToken: 'expired' })).disposition).toBe(
      'blocked',
    )
    expect((await raw({ ...offline, versionKey: 'another' })).disposition).toBe(
      'blocked',
    )
    await t.run((ctx) =>
      ctx.db.patch('pipelineReleases', id, { rehearsal: true }),
    )
    expect((await raw(offline)).disposition).toBe('blocked')
    await t.run((ctx) =>
      ctx.db.patch('pipelineReleases', id, { rehearsal: false }),
    )
    vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
    expect((await raw(offline)).disposition).toBe('blocked')
    expect((await raw(second)).disposition).toBe('blocked')
    expect(calls).toHaveLength(3)
  },
)

test('an uncertain charge in the other active shadow cannot be spent again', async () => {
  const { raw, peer } = await pairedShadows()
  const calls = stub({
    triage: () => {
      throw new Error('Lost acknowledgement')
    },
  })
  expect((await raw()).disposition).toBe('blocked')
  expect((await raw(peer)).disposition).toBe('blocked')
  expect(calls).toHaveLength(1)
})

test('a peer settlement between lookup and reservation prevents a second debit', async () => {
  const { t, raw, peer } = await pairedShadows()
  stub()
  expect((await raw()).disposition).toBe('verified')
  const source = await t.run((ctx) =>
    ctx.db.query('pipelineModelAttempts').first(),
  )
  if (!source) throw new Error('Missing provider attempt.')
  const intent: ModelIntent = {
    generation: peer.generation,
    jobId: peer.jobId,
    itemKey: peer.itemKey,
    claimToken: peer.claimToken,
    versionKey: peer.versionKey,
    sourceSlug: peer.sourceSlug,
    readerVersion: peer.readerVersion,
    jurisdictionSlug: peer.jurisdictionSlug,
    packetKey: source.packetKey,
    bindingDigest: source.bindingDigest,
    fingerprint: source.fingerprint,
    evidenceDigest: source.evidenceDigest,
    promptDigest: source.promptDigest,
    wireDigest: source.wireDigest,
    wireModel: source.wireModel,
    callKey: source.callKey,
    stage: source.stage,
  }
  await expect(
    t.mutation(internal.ai.spendingLedger.reserve, {
      scope: 'sources',
      role: source.role,
      purpose: 'document_triage',
      route: source.route,
      requestedModel: source.requestedModel,
      micros: source.reservedMicros,
      pipeline: intent,
    }),
  ).rejects.toThrow(/paired monitor/)
  expect(
    await t.run((ctx) => ctx.db.query('aiUsageLogs').take(4)),
  ).toHaveLength(3)
  await t.run((ctx) =>
    ctx.db.patch('pipelineModelAttempts', source._id, {
      responseDigest: 'corrupt',
    }),
  )
  expect((await raw(peer)).disposition).toBe('blocked')
})

test('a single continuous shadow worker serving as both publisher and monitor does not self-block in peerAttempt', async () => {
  const { t, raw, patchRun, input } = await setup()
  const book = 'active-release'
  const releaseApproval = 'a'.repeat(64)
  const now = Date.now()
  await patchRun({ automatic: true })
  const { senderHash } = await import('./liveDelivery')
  const sender = {
    generation: book,
    shadow: generation,
    liveFrom: now,
    epoch: 1,
  }
  const approval = await senderHash(sender, releaseApproval)
  await t.run(async (ctx) => {
    await ctx.db.insert('pipelineGenerations', {
      generation: book,
      mode: 'backfill',
      state: 'sealed',
      sourceSlugs: [input.sourceSlug],
      asOfDay: '2026-12-17',
      startedAt: now,
      updatedAt: now,
      allowPaid: false,
      automatic: false,
      cursor: 0,
    })
    await ctx.db.insert('pipelineReleases', {
      generation: book,
      state: 'active',
      rehearsal: false,
      phase: 'done',
      day: '2026-12-17',
      startedAt: now,
      finishedAt: now,
      activatedAt: now,
      cursor: null,
      problems: [],
      through: now,
      channelCount: 1,
      assessed: 0,
      claims: 0,
      unresolved: 0,
      scanned: 1,
      visible: 1,
      archived: 0,
      skipped: 0,
      digest: releaseApproval,
      sourceSlugs: [input.sourceSlug],
      overview: {
        sources: 1,
        places: [],
        trackers: [],
        cells: [],
        capped: false,
      },
      updates: {
        publisher: generation,
        approval: 'enabled',
        since: now,
        pass: 0,
        through: 0,
      },
    })
    await ctx.db.insert('pipelineSwitch', {
      key: 'read',
      generation: book,
      epoch: 2,
      sender: 'released',
      changedAt: now,
    })
    await ctx.db.insert('pipelineSwitchHistory', {
      epoch: 2,
      action: 'resume',
      sender: 'released',
      at: now,
      from: book,
      to: book,
      reason: 'Single continuous shadow worker',
      reviewHash: approval,
    })
    await ctx.db.insert('pipelineDeliveryPermits', {
      ...sender,
      epoch: 2,
      authorizedAt: now,
      approval,
      releaseApproval,
      shadowThrough: 0,
      shadowPass: 0,
    })
  })
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://befitting-flamingo-587.convex.cloud')
  vi.stubEnv('CONVEX_SITE_URL', 'https://befitting-flamingo-587.convex.site')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com')
  vi.stubEnv('AGENTMAIL_API_KEY', 'mock')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'mock@example.invalid')
  vi.stubEnv('AGENTMAIL_WEBHOOK_SECRET', 'mock')
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', 'mock')
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', 'mock')
  const calls = stub()
  const result = await raw()
  expect(result.disposition).toBe('verified')
  expect(calls).toHaveLength(3)
})

test('live shadow cutover reuses sealed backfill cache at zero spend and processes changed evidence once', async () => {
  const { t, raw, input, patchRun, cloneRun } = await setup({
    mode: 'backfill',
    allowance: 50_000_000,
  })
  const calls = stub()
  const original = await raw()
  expect(original.disposition).toBe('verified')
  expect(calls).toHaveLength(3)
  const usageAfterBackfill = await t.run((ctx) =>
    ctx.db.query('aiUsageLogs').take(20),
  )
  expect(usageAfterBackfill).toHaveLength(3)

  // Seal the backfill generation and start a brand-new live shadow worker
  await patchRun({ state: 'sealed', allowPaid: false, automatic: false })
  const liveJobId = await cloneRun('prod-live-01', {
    allowPaid: true,
    cloneScan: true,
  })
  await t.run(async (ctx) => {
    const liveRun = await ctx.db
      .query('pipelineGenerations')
      .withIndex('by_generation', (q) => q.eq('generation', 'prod-live-01'))
      .unique()
    await ctx.db.patch('pipelineGenerations', liveRun!._id, {
      mode: 'shadow',
      state: 'running',
    })
  })
  await t.mutation(ledger.authorize, {
    generation: 'prod-live-01',
    enabled: true,
    mode: 'monitor',
    expiresAt: Date.now() + 30 * 86_400_000,
    totalMicros: 30_000_000,
    packetMicros: 1_000_000,
    parishMicros: 10_000_000,
    liveReserveMicros: 1_000,
  })
  const liveInput: ModelInput = {
    ...input,
    generation: 'prod-live-01',
    jobId: liveJobId,
    versionKey: 'pdf-live-1',
    allowPaid: true,
  }
  await linkArchive(t, liveInput)

  // Initial live sync on identical item incurs ZERO new paid calls
  expect(await raw(liveInput)).toEqual(original)
  // Repeated unchanged scan incurs ZERO new paid calls
  expect(await raw(liveInput)).toEqual(original)
  expect(calls).toHaveLength(3)
  const usageAfterLiveSync = await t.run((ctx) =>
    ctx.db.query('aiUsageLogs').take(20),
  )
  expect(usageAfterLiveSync).toHaveLength(3)
  const liveStatus = await t.query(ledger.status, {
    generation: 'prod-live-01',
    state: 'cached',
  })
  expect(liveStatus.budget?.chargedMicros).toBe(0)
  expect(liveStatus.stages.map((s) => s.cacheReuses)).toEqual([1, 1, 1])
  const monthlyBeforeChange = await t.query(ledger.monthlyStatus, {})
  expect(monthlyBeforeChange.chargedMicros).toBe(0)

  // Genuinely changed evidence processes ONCE, then caches
  const updatedText = text.replace('Fifth Avenue', 'Sixth Avenue')
  const updatedInput: ModelInput = {
    ...liveInput,
    versionKey: 'pdf-live-2',
    text: updatedText,
  }
  await linkArchive(t, updatedInput)
  const baseDraft = cleanDraft()
  const changedDraft: ReceiptDraft = {
    ...baseDraft,
    plainEnglishSummary: baseDraft.plainEnglishSummary.replace(
      'Fifth Avenue',
      'Sixth Avenue',
    ),
    tldrBullets: baseDraft.tldrBullets.map((b) =>
      b.replace('Fifth Avenue', 'Sixth Avenue'),
    ),
    citations: baseDraft.citations.map((c) => ({
      ...c,
      quote: c.quote.replace('Fifth Avenue', 'Sixth Avenue'),
    })),
  }
  const changedReview = supportedReview(changedDraft)
  const updatedStub = stub({
    writer: extracted([changedDraft]),
    review: ({ body }) =>
      chat(body.model, {
        ...changedReview,
        results: changedReview.results.map((r) => ({
          ...r,
          claims: r.claims.map((c) => ({
            ...c,
            supportingPassage: c.supportingPassage?.replace(
              'Fifth Avenue',
              'Sixth Avenue',
            ),
          })),
        })),
      }),
  })
  const changedRes = await raw(updatedInput)
  expect(changedRes.disposition).toBe('verified')
  expect(updatedStub).toHaveLength(3)
  // Repeat of changed evidence reuses cache at $0
  expect(await raw(updatedInput)).toEqual(changedRes)
  expect(updatedStub).toHaveLength(3)
  const monthlyAfterChange = await t.query(ledger.monthlyStatus, {})
  expect(monthlyAfterChange.chargedMicros).toBeGreaterThan(0)
  expect(monthlyAfterChange.calls).toBe(3)
})

test('global monthly monitoring cap persists across restarts, parallel runs and rolls over on a new month', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-18T18:00:00Z'))
    const { t, raw, input, cloneRun } = await setup({
      mode: 'shadow',
      allowance: 80_000_000,
    })
    await t.run(async (ctx) => {
      const allowance = await ctx.db.query('aiSpendingAllowances').unique()
      await ctx.db.patch('aiSpendingAllowances', allowance!._id, {
        expiresAt: Date.now() + 60 * 86_400_000,
      })
    })
    // Configure a tight $0.05 monthly cap to exercise exact cap enforcement
    await t.mutation(ledger.setMonthlyCap, {
      limitUsd: 0.05,
      month: '2026-12',
    })
    const status0 = await t.query(ledger.monthlyStatus, { month: '2026-12' })
    expect(status0.limitMicros).toBe(50_000)

    const reserveOne = async (
      gen: string,
      jobId: typeof input.jobId,
      callKey: string,
      micros: number,
    ) => {
      const digest = 'a'.repeat(64)
      await t.run(async (ctx) => {
        const job = await ctx.db.get('pipelineJobs', jobId)
        await ctx.db.patch('pipelineJobs', jobId, {
          state: 'running',
          claimToken: input.claimToken,
          expiresAt: Date.now() + 600_000,
        })
        if (job?.itemId) {
          await ctx.db.patch('pipelineItems', job.itemId, {
            disposition: 'pending',
          })
        }
      })
      const intent: ModelIntent = {
        generation: gen,
        jobId,
        claimToken: input.claimToken,
        itemKey: input.itemKey,
        versionKey: input.versionKey,
        sourceSlug: input.sourceSlug,
        jurisdictionSlug: input.jurisdictionSlug,
        readerVersion: input.readerVersion,
        packetKey: await (await import('../lib/hashing')).sha256HexOfText(
          JSON.stringify([input.sourceSlug, input.url]),
        ),
        evidenceDigest: await (await import('../lib/hashing')).sha256HexOfText(
          input.text,
        ),
        bindingDigest: await (
          await import('./modelCharges')
        ).bindingDigest({
          title: input.title,
          url: input.url,
          publishedDate: input.publishedDate,
          recordKind: input.recordKind,
          itemText: input.text,
          text: input.text,
          forceExtract: false,
        }),
        promptDigest: digest,
        fingerprint: digest,
        callKey,
        wireDigest: digest,
        wireModel: 'google/gemini-decision-1',
        stage: 'triage',
      }
      return t.mutation(internal.ai.spendingLedger.reserve, {
        scope: 'sources',
        role: 'MODEL_DECISION',
        purpose: 'document_triage',
        route: 'direct_gemini',
        requestedModel: 'google/gemini-decision-1',
        micros,
        pipeline: intent,
      })
    }

    // Reserve $0.03 in generation 1 (unsettled / outstanding reservation!)
    const log1 = await reserveOne(generation, input.jobId, 'call-1', 30_000)
    expect(log1).not.toBeNull()

    // Restart under a brand-new shadow generation name 'shadow-restart-2'
    const job2 = await cloneRun('shadow-restart-2', {
      allowPaid: true,
      cloneScan: true,
    })
    await t.mutation(ledger.authorize, {
      generation: 'shadow-restart-2',
      enabled: true,
      mode: 'monitor',
      expiresAt: Date.now() + 30 * 86_400_000,
      totalMicros: 30_000_000,
      packetMicros: 1_000_000,
      parishMicros: 10_000_000,
      liveReserveMicros: 1_000,
    })
    await linkArchive(t, {
      ...input,
      generation: 'shadow-restart-2',
      jobId: job2,
    })

    // Parallel reservation of $0.025 in gen 2 must fail ($0.03 + $0.025 > $0.05)
    await expect(
      reserveOne('shadow-restart-2', job2, 'call-2', 25_000),
    ).rejects.toThrow(/Monthly monitoring AI limit/)

    // $0.02 succeeds (brings Dec 2026 to exact $0.05 cap)
    const log2 = await reserveOne('shadow-restart-2', job2, 'call-2', 20_000)
    expect(log2).not.toBeNull()
    expect(
      (await t.query(ledger.monthlyStatus, { month: '2026-12' })).chargedMicros,
    ).toBe(50_000)

    // Advance into January 2027 (month rollover): inherits the configured cap cleanly
    vi.setSystemTime(new Date('2027-01-02T18:00:00Z'))
    const janBefore = await t.query(ledger.monthlyStatus, { month: '2027-01' })
    expect(janBefore.limitMicros).toBe(50_000)
    expect(janBefore.chargedMicros).toBe(0)

    // Settling the December reservation in January adjusts Dec 2026, not Jan 2027!
    await t.mutation(internal.ai.spendingLedger.settle, {
      logId: log1!,
      chargedMicros: 12_000,
      pipelineReply: null,
      outcome: 'success',
      servedModel: 'google/gemini-decision-1',
      latencyMs: 100,
    })
    expect(
      (await t.query(ledger.monthlyStatus, { month: '2026-12' })).chargedMicros,
    ).toBe(32_000)
    expect(
      (await t.query(ledger.monthlyStatus, { month: '2027-01' })).chargedMicros,
    ).toBe(0)

    // New reservation in Jan 2027 succeeds under Jan's fresh budget
    const log3 = await reserveOne('shadow-restart-2', job2, 'call-3', 40_000)
    expect(log3).not.toBeNull()
    expect(
      (await t.query(ledger.monthlyStatus, { month: '2027-01' })).chargedMicros,
    ).toBe(40_000)
    void raw
  } finally {
    vi.useRealTimers()
  }
})

test('paidUpcomingOnly and paidSinceDay prevent historical backlog from spending while keeping upcoming items eligible', async () => {
  const { archiveOnlyForVersion } = await import('./policy')
  expect(
    archiveOnlyForVersion(
      { selection: 'current', meetingDay: '2026-12-10' },
      { paidUpcomingOnly: true },
    ),
  ).toBe('upcoming_only_archive')
  expect(
    archiveOnlyForVersion(
      { selection: 'upcoming', meetingDay: '2026-12-22' },
      { paidUpcomingOnly: true },
    ),
  ).toBeNull()
  expect(
    archiveOnlyForVersion(
      { selection: 'current', meetingDay: '2026-12-16', postedDay: '2026-12-16' },
      { paidSinceDay: '2026-12-18' },
    ),
  ).toBe('pre_cutover_archive_only')
  expect(
    archiveOnlyForVersion(
      { selection: 'current', meetingDay: '2026-12-16', postedDay: '2026-12-18' },
      { paidSinceDay: '2026-12-18' },
    ),
  ).toBeNull()
  expect(
    archiveOnlyForVersion(
      { selection: 'upcoming', meetingDay: '2026-12-22' },
      { paidSinceDay: '2026-12-18' },
    ),
  ).toBeNull()
})

test('recheckHeldDrafts promotes fixed displayHold drafts at zero AI spend, preserves sibling holds, requires model job+scan, and skips existing history keys', async () => {
  const { t, input } = await setup({ mode: 'backfill' })
  const baseDraft = cleanDraft()
  let itemId!: Id<'pipelineItems'>
  await t.run(async (ctx) => {
    const job = await ctx.db.get('pipelineJobs', input.jobId)
    itemId = job!.itemId!
    await ctx.db.patch('pipelineVersions', job!.versionId!, {
      sourceSlug: 'rapides-parish',
    })
    await ctx.db.patch('pipelineItems', itemId, {
      disposition: 'held',
      reason: 'unsupported_deadline',
    })
    const storedCitations = baseDraft.citations.map((c) => ({
      quote: c.quote,
      pageOrSection: 'Page 21',
      url: input.url,
    }))
    // 1. Clean verified draft held only by displayHold -> should promote
    await ctx.db.insert('pipelineDrafts', {
      generation,
      mode: 'backfill',
      itemId,
      versionId: job!.versionId!,
      jurisdictionSlug: input.jurisdictionSlug,
      verifiedAt: Date.now(),
      receipt: {
        headline: baseDraft.headline,
        category: baseDraft.category,
        tldrBullets: baseDraft.tldrBullets,
        status: baseDraft.status,
        citizenHeatScore: baseDraft.citizenHeatScore,
        heatSignals: baseDraft.heatSignals,
        heatReason: baseDraft.heatReason,
        plainEnglishSummary: baseDraft.plainEnglishSummary,
        whoIsAffected: baseDraft.whoIsAffected ?? undefined,
        jurisdictionSlug: input.jurisdictionSlug,
        heatModelScore: baseDraft.citizenHeatScore,
        heatModelSignals: baseDraft.heatSignals,
        citations: storedCitations,
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        reviewModel: 'meta/muse-ember-1.1',
        reviewNotes: '',
        promptVersions: { extraction: 'test', review: 'test' },
        searchText: '',
        moneyImpact: {
          amountUsd: baseDraft.moneyImpact.amountUsd ?? undefined,
          summary: baseDraft.moneyImpact.summary,
          items: baseDraft.moneyImpact.items,
        },
        nextDeadline: {},
        videoBrief: { hook: '', beats: [] },
      },
      displayHold: 'unsupported_deadline',
      status: 'held',
      searchText: '',
    })
    // 2. Draft with existing matterKey/eventKey -> must be skipped to avoid duplicate history
    await ctx.db.insert('pipelineDrafts', {
      generation,
      mode: 'backfill',
      itemId,
      versionId: job!.versionId!,
      matterKey: 'existing-matter-key',
      eventKey: 'existing-event-key',
      jurisdictionSlug: input.jurisdictionSlug,
      verifiedAt: Date.now(),
      receipt: {
        headline: baseDraft.headline,
        category: baseDraft.category,
        tldrBullets: baseDraft.tldrBullets,
        status: baseDraft.status,
        citizenHeatScore: baseDraft.citizenHeatScore,
        heatSignals: baseDraft.heatSignals,
        heatReason: baseDraft.heatReason,
        plainEnglishSummary: baseDraft.plainEnglishSummary,
        jurisdictionSlug: input.jurisdictionSlug,
        heatModelScore: baseDraft.citizenHeatScore,
        heatModelSignals: baseDraft.heatSignals,
        citations: storedCitations,
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        reviewModel: 'meta/muse-ember-1.1',
        reviewNotes: '',
        promptVersions: { extraction: 'test', review: 'test' },
        searchText: '',
        moneyImpact: { summary: '' },
        nextDeadline: {},
        videoBrief: { hook: '', beats: [] },
      },
      status: 'held',
      searchText: '',
    })
    // 3. Sibling flagged draft on the same item -> item.disposition must remain 'held'
    await ctx.db.insert('pipelineDrafts', {
      generation,
      mode: 'backfill',
      itemId,
      versionId: job!.versionId!,
      jurisdictionSlug: input.jurisdictionSlug,
      receipt: {
        headline: baseDraft.headline,
        category: baseDraft.category,
        tldrBullets: baseDraft.tldrBullets,
        status: baseDraft.status,
        citizenHeatScore: baseDraft.citizenHeatScore,
        heatSignals: baseDraft.heatSignals,
        heatReason: baseDraft.heatReason,
        jurisdictionSlug: input.jurisdictionSlug,
        heatModelScore: baseDraft.citizenHeatScore,
        heatModelSignals: baseDraft.heatSignals,
        citations: storedCitations,
        reviewState: 'flagged',
        extractionModel: 'google/gemini-4-neon',
        reviewModel: 'meta/muse-ember-1.1',
        reviewNotes: 'mismatch',
        promptVersions: { extraction: 'test', review: 'test' },
        searchText: '',
        moneyImpact: { summary: '' },
        nextDeadline: {},
        videoBrief: { hook: '', beats: [] },
      },
      status: 'flagged',
      searchText: '',
    })
  })
  const res = await t.mutation(internal.pipeline.results.recheckHeldDrafts, {
    generation,
  })
  expect(res.checked).toBe(2)
  expect(res.promoted).toBe(1)
  expect(res.historyHeld).toBe(1)
  expect(res.isDone).toBe(true)
  const drafts = await t.run((ctx) =>
    ctx.db.query('pipelineDrafts').collect(),
  )
  expect(
    drafts.filter((d) => d.status === 'verified'),
  ).toHaveLength(1)
  expect(
    drafts.find((d) => d.matterKey === 'existing-matter-key')?.status,
  ).toBe('held')
  expect(drafts.find((d) => d.receipt.reviewState === 'flagged')?.status).toBe(
    'flagged',
  )
  // Sibling held/flagged drafts exist on itemId -> item stays held!
  const itemAfter = await t.run((ctx) => ctx.db.get('pipelineItems', itemId))
  expect(itemAfter?.disposition).toBe('held')
  expect(
    await t.run((ctx) => ctx.db.query('aiUsageLogs').take(5)),
  ).toHaveLength(0)

  // Missing model job skips promotion
  const { t: t2, input: input2 } = await setup({ mode: 'backfill' })
  await t2.run(async (ctx) => {
    const job = await ctx.db.get('pipelineJobs', input2.jobId)
    await ctx.db.patch('pipelineVersions', job!.versionId!, {
      sourceSlug: 'rapides-parish',
    })
    await ctx.db.delete('pipelineJobs', input2.jobId)
    await ctx.db.insert('pipelineDrafts', {
      generation,
      mode: 'backfill',
      itemId: job!.itemId!,
      versionId: job!.versionId!,
      jurisdictionSlug: input2.jurisdictionSlug,
      verifiedAt: Date.now(),
      receipt: {
        headline: baseDraft.headline,
        category: baseDraft.category,
        tldrBullets: baseDraft.tldrBullets,
        status: baseDraft.status,
        citizenHeatScore: baseDraft.citizenHeatScore,
        heatSignals: baseDraft.heatSignals,
        heatReason: baseDraft.heatReason,
        plainEnglishSummary: baseDraft.plainEnglishSummary,
        jurisdictionSlug: input2.jurisdictionSlug,
        heatModelScore: baseDraft.citizenHeatScore,
        heatModelSignals: baseDraft.heatSignals,
        citations: baseDraft.citations.map((c) => ({
          quote: c.quote,
          pageOrSection: 'Page 21',
          url: input2.url,
        })),
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        reviewModel: 'meta/muse-ember-1.1',
        reviewNotes: '',
        promptVersions: { extraction: 'test', review: 'test' },
        searchText: '',
        moneyImpact: {
          amountUsd: baseDraft.moneyImpact.amountUsd ?? undefined,
          summary: baseDraft.moneyImpact.summary,
          items: baseDraft.moneyImpact.items,
        },
        nextDeadline: {},
        videoBrief: { hook: '', beats: [] },
      },
      displayHold: 'unsupported_deadline',
      status: 'held',
      searchText: '',
    })
  })
  const res2 = await t2.mutation(internal.pipeline.results.recheckHeldDrafts, {
    generation,
  })
  expect(res2.skipped).toBe(1)
  expect(res2.promoted).toBe(0)
})

test('resolve keep_held closes uncertain ledger attempts conservatively at full reservation and blocks cross-generation retry', async () => {
  const { t, raw, rows, input, cloneRun } = await setup({ mode: 'backfill' })
  const calls1 = stub({
    triage: () => {
      throw new Error('Lost acknowledgement')
    },
  })
  expect((await raw()).disposition).toBe('blocked')
  expect(calls1).toHaveLength(1)
  const before = await rows()
  const uncertain = before.attempts.find((a) => a.state === 'uncertain')!
  expect(uncertain).toBeDefined()
  const reserved = uncertain.reservedMicros
  expect(before.budget?.chargedMicros).toBe(reserved)

  // Must reject an invented confirmedMicros with keep_held
  await expect(
    t.mutation(ledger.resolve, {
      attemptId: uncertain._id,
      reference: 'rollout-dec17-close',
      decision: 'keep_held',
      confirmedMicros: 0,
    }),
  ).rejects.toThrow(/without an invoice confirmation/)

  // Conservative keep_held keeps 100% of reservedMicros charged and sets state to 'held_closed'
  await t.mutation(ledger.resolve, {
    attemptId: uncertain._id,
    reference: 'rollout-dec17-close',
    decision: 'keep_held',
  })
  const after = await rows()
  const closed = after.attempts.find((a) => a._id === uncertain._id)!
  expect(closed.state).toBe('held_closed')
  expect(closed.chargedMicros).toBe(reserved)
  expect(closed.resolution).toBe('keep_held/rollout-dec17-close')
  expect(after.budget?.chargedMicros).toBe(reserved)
  expect(after.allowance.chargedMicros).toBe(reserved)
  expect(after.usage[0]?.settledAt).toBeDefined()
  expect(after.usage[0]?.chargedMicros).toBe(reserved)

  // Starting a second live generation on the SAME input must incur ZERO additional calls
  const liveJobId = await cloneRun('live-after-keep-held', {
    allowPaid: true,
    cloneScan: true,
  })
  await t.run(async (ctx) => {
    const liveRun = await ctx.db
      .query('pipelineGenerations')
      .withIndex('by_generation', (q) =>
        q.eq('generation', 'live-after-keep-held'),
      )
      .unique()
    await ctx.db.patch('pipelineGenerations', liveRun!._id, {
      mode: 'shadow',
      state: 'running',
    })
  })
  await t.mutation(ledger.authorize, {
    generation: 'live-after-keep-held',
    enabled: true,
    mode: 'monitor',
    expiresAt: Date.now() + 30 * 86_400_000,
    totalMicros: 30_000_000,
    packetMicros: 1_000_000,
    parishMicros: 10_000_000,
    liveReserveMicros: 1_000,
  })
  const liveInput: ModelInput = {
    ...input,
    generation: 'live-after-keep-held',
    jobId: liveJobId,
    allowPaid: true,
  }
  await linkArchive(t, liveInput)
  const calls2 = stub()
  expect((await raw(liveInput)).disposition).toBe('blocked')
  expect(calls2).toHaveLength(0)
  expect(
    await t.run((ctx) => ctx.db.query('aiUsageLogs').collect()),
  ).toHaveLength(1)
})
