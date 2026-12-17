// @vitest-environment node
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../ai/chatCompletions'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { LEASE_MS, MAX_ATTEMPTS } from './work'
import { configuration } from './catalog'
import {
  authority,
  officialKey,
  sameListingContext,
  selectForBackfill,
  toDiscovery,
} from './policy'

const pipe = internal.pipeline
const generation = 'private-pilot'
const args = { generation }
const asOfDay = '2026-12-17'
const sourceSlug = 'lpsc'
const listingKey = 'lpsc:0'
const url =
  'https://lpsc.louisiana.gov/docs/minutes/December_16_2026_Minutes.txt'
const document = {
  url,
  title: 'December 16, 2026 Minutes',
  recordKind: 'minutes' as const,
  meetingDay: '2026-12-16',
}
const now = Date.parse('2026-12-17T18:00:00Z')

function setup() {
  const t = convexTest(schema, modules)
  const start = (
    mode: 'shadow' | 'replay' | 'backfill' = 'shadow',
    sourceSlugs = [sourceSlug],
  ) => t.mutation(pipe.queue.start, { generation, sourceSlugs, mode, asOfDay })
  const plan = () => t.mutation(pipe.queue.planDue, args)
  const step = () => t.action(pipe.worker.step, args)
  const next = () => t.mutation(pipe.queue.claimNext, args)
  const stage = async (text: string, rawDigest?: string) => {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])))
    return t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document,
      raw: {
        storageId,
        digest: rawDigest ?? createHash('sha256').update(text).digest('hex'),
        bytes: Buffer.byteLength(text),
        contentType: 'text/plain',
        finalUrl: url,
      },
    })
  }
  const inspect = () =>
    t.run(async (ctx) => ({
      jobs: await ctx.db.query('pipelineJobs').take(100),
      attempts: await ctx.db.query('pipelineAttempts').take(100),
      scans: await ctx.db.query('pipelineScans').take(16),
      listings: await ctx.db.query('pipelineListings').take(16),
      versions: await ctx.db.query('pipelineVersions').take(16),
      targets: await ctx.db.query('pipelineTargets').take(64),
      readings: await ctx.db.query('pipelineReadings').take(16),
      pages: await ctx.db.query('pipelinePages').take(100),
      items: await ctx.db.query('pipelineItems').take(100),
      drafts: await ctx.db.query('pipelineDrafts').take(16),
      history: await ctx.db.query('historyEvents').take(16),
      watches: await ctx.db.query('historyFollowups').take(16),
      charges: await ctx.db.query('aiUsageLogs').take(16),
      public: [
        await ctx.db.query('receipts').first(),
        await ctx.db.query('sources').first(),
        await ctx.db.query('sourceDocuments').first(),
        await ctx.db.query('trackers').first(),
        await ctx.db.query('emailDeliveries').first(),
      ],
    }))
  return { t, start, step, plan, stage, next, inspect }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_DECISION_ID', 'google/gemini-decision-1')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('GEMINI_API_KEY', 'test')
  vi.stubEnv('OPENROUTER_API_KEY', 'test')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'false')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Unexpected network request')
    }),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('backfill selection and identity', () => {
  test('30 Chicago days plus context, new activity, future and separately inspected unknown dates', () => {
    for (const [day, expected] of [
      ['2026-12-18', 'upcoming'],
      ['2026-12-17', 'current'],
      ['2026-11-18', 'current'],
      ['2026-11-17', 'context'],
      ['2026-10-14', 'context'],
      ['2026-10-13', 'outside'],
      ['2026-02-29', 'undated'],
      [undefined, 'undated'],
    ] as const)
      expect(
        selectForBackfill({ url, title: 'test', publishedDate: day }, asOfDay),
      ).toBe(expected)
    expect(
      selectForBackfill(
        { ...document, meetingDay: '2025-01-01', revisedDay: '2026-12-14' },
        asOfDay,
      ),
    ).toBe('current')
    expect(
      selectForBackfill(
        { ...document, meetingDay: '2025-01-01' },
        asOfDay,
        true,
      ),
    ).toBe('unresolved')
    expect(() => selectForBackfill(document, '2026-02-31')).toThrow()
  })
  test('never joins on a date alone, a supplement, a different record kind or a separate authority', () => {
    const config = configuration('plaquemines-parish')
    const normalize = (id: number, kind: string, title: string) =>
      toDiscovery(config, {
        title,
        url:
          'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/' +
          kind +
          '/_12102026-' +
          id,
      })!
    const agenda = normalize(702, 'Agenda', 'Parish Council meeting')
    const minutes = normalize(702, 'Minutes', 'Parish Council meeting')
    const port = normalize(
      703,
      'Minutes',
      'Plaquemines Port, Harbor & Terminal District',
    )
    const key = (doc: typeof agenda) =>
      officialKey(doc, authority(config.slug, 'plaquemines-parish:0', doc))
    expect(agenda.meetingDay).toBe('2026-12-10')
    expect(agenda.postedDay).toBeUndefined()
    expect(
      new Set([
        key(agenda),
        key(minutes),
        key(port),
        key({
          ...agenda,
          title: 'Supplemental agenda',
          url: agenda.url + '?supp=1',
        }),
      ]).size,
    ).toBe(4)
    expect(key({ ...minutes, title: 'Updated minutes' })).toBe(key(minutes))
    expect(
      toDiscovery(config, {
        ...agenda,
        url: 'https://www.plaqueminesparish.gov.bad.example/file',
      }),
    ).toBeNull()
    expect(
      toDiscovery(config, {
        ...agenda,
        url: 'https://a:b@www.plaqueminesparish.gov/file',
      }),
    ).toBeNull()
    expect(authority('rapides-parish', 'rapides-parish:0', minutes)).not.toBe(
      authority('rapides-parish', 'rapides-parish:1', minutes),
    )
  })
})

describe('durable private worker', () => {
  test('offline replay reads the whole record, keeps the fourth item, and never schedules mail', async () => {
    const { t, start, step, plan, inspect, stage } = setup()
    await start('replay')
    expect((await plan()).scheduled).toBe(0)
    const input = Array.from(
      { length: 37 },
      (_, i) =>
        i +
        1 +
        '. Public hearing on local project ' +
        (i + 1) +
        '\n' +
        'See the terms. '.repeat(180),
    ).join('\f')
    await stage(input)
    expect(await step()).toBe(true)
    const db = await inspect()
    expect(db.readings[0], JSON.stringify(db.jobs[0])).toMatchObject({
      pages: 37,
      totalPages: 37,
      complete: true,
      queuedThrough: 37,
    })
    expect(db.items[3].itemText).toContain('project 4')
    expect(db.items[36].itemText).toContain('[[Section 37]]')
    expect(db.jobs).toHaveLength(38)
    expect(db.scans[0]).toMatchObject({ pending: 37, items: 37, pages: 37 })
    expect(await step()).toBe(true)
    expect((await inspect()).items[0].disposition).toBe('blocked')
    expect(db.public.every((x) => x === null)).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    await expect(
      t.mutation(pipe.queue.setState, {
        generation,
        state: 'running',
        allowPaid: true,
      }),
    ).rejects.toThrow('Offline')
    await expect(
      t.mutation(pipe.queue.setState, { generation, state: 'sealed' }),
    ).rejects.toThrow('Resolve')
  })
  test('a repeated input is a no-op, and changing only page 21 retains both versions and the page evidence', async () => {
    const { start, step, inspect, stage, next, t } = setup()
    await start('replay')
    const pages = Array.from(
      { length: 21 },
      (_, i) => 'Section text on page ' + (i + 1),
    )
    await stage(pages.join('\f'))
    await step()
    const first = await inspect()
    await stage(pages.join('\f'))
    expect((await inspect()).versions).toHaveLength(1)
    pages[20] = 'Amended section text on page 21'
    await stage(pages.join('\f'))
    for (let i = 0; i < 10; i++) {
      const ticket = await next()
      if (!ticket) break
      await t.action(pipe.worker.process, ticket)
      if ((await inspect()).readings.length === 2) break
    }
    const latest = await inspect()
    expect(latest.versions).toHaveLength(2)
    expect(latest.versions[1].previousVersionId).toBe(first.versions[0]._id)
    expect(latest.pages[20].text).toBe('Section text on page 21')
    expect(latest.pages[41].text).toContain('Amended')
    expect(latest.targets[0].currentReadingId).toBe(latest.readings[1]._id)
    expect(latest.scans[1].unchanged).toBe(1)
    expect(fetch).not.toHaveBeenCalled()
  })
  test('remembers position 16 and later after a lost discovery response, but never accepts a lost lease', async () => {
    const { start, plan, inspect, next, t } = setup()
    await start()
    await plan()
    const ticket = (await next())!
    const documents = Array.from({ length: 26 }, (_, i) => ({
      ...document,
      url: url + '?id=' + i,
    }))
    expect(
      await t.mutation(pipe.archive.discoverBatch, {
        ...ticket,
        documents,
        last: false,
        incomplete: false,
      }),
    ).toBe(true)
    expect(
      await t.mutation(pipe.archive.discoverBatch, {
        ...ticket,
        documents,
        last: false,
        incomplete: false,
      }),
    ).toBe(true)
    expect((await inspect()).targets).toHaveLength(26)
    vi.setSystemTime(now + LEASE_MS + 1)
    expect((await plan()).expired).toBe(1)
    expect(
      await t.mutation(pipe.archive.discoverBatch, {
        ...ticket,
        documents,
        last: true,
        incomplete: false,
      }),
    ).toBe(false)
    expect((await inspect()).scans[0]).toMatchObject({ found: 26, pending: 27 })
    expect((await inspect()).attempts[0].outcome).toBe('expired')
  })
  test('pause fences off the old worker even after resume, and retries are capped', async () => {
    const { start, plan, inspect, next, t } = setup()
    await start()
    await plan()
    const ticket = (await next())!
    await t.mutation(pipe.queue.setState, { generation, state: 'paused' })
    expect(await next()).toBeNull()
    await t.mutation(pipe.queue.setState, { generation, state: 'running' })
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      const active = (await next())!
      expect(active.claimToken).not.toBe(ticket.claimToken)
      expect(
        await t.mutation(pipe.queue.fail, {
          ...ticket,
          outcome: 'dead',
          reason: 'old',
        }),
      ).toBe(false)
      await t.mutation(pipe.queue.fail, {
        ...active,
        outcome: 'retry',
        reason: 'temporary',
      })
      expect(await next()).toBeNull()
      vi.setSystemTime(now + i * 600_000)
    }
    const db = await inspect()
    expect(db.jobs[0]).toMatchObject({ attempts: MAX_ATTEMPTS, state: 'dead' })
    expect(db.scans[0]).toMatchObject({ failed: 1, pending: 0 })
    expect(db.listings[0].lastCompleteAt).toBeUndefined()
    expect(await t.mutation(pipe.queue.tick, {})).toBe(0)
    await t.mutation(pipe.queue.retry, { generation, jobId: ticket.jobId })
    expect((await next())?.jobId).toBe(ticket.jobId)
  })
  test('incomplete sibling listing holds only that check, including layout changes', async () => {
    const { start, plan, inspect, step } = setup()
    await start('shadow', ['rapides-parish'])
    await plan()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (input: string) =>
          new Response(
            input.includes('rppj.com')
              ? 'No links'
              : '<a href="/wp-content/uploads/2025/01/example.pdf">January 4, 2025 City Council Meeting Agenda</a>',
          ),
      ),
    )
    await step()
    await step()
    const db = await inspect()
    expect(
      db.listings.find((l) => l.listingKey.endsWith(':1'))?.lastProblem,
    ).toBe('empty_listing')
    expect(
      db.listings.find((l) => l.listingKey.endsWith(':0'))?.lastSuccessAt,
    ).toBe(now)
    expect(db.scans.find((s) => s.listingKey.endsWith(':1'))?.held).toBe(1)
  })
  test('a forged digest fails before it can alias a real file or reach the models', async () => {
    const { start, stage, inspect } = setup()
    await start('replay')
    await expect(stage(TEST_DOCUMENT_TEXT, 'a'.repeat(64))).rejects.toThrow(
      'Invalid archived file',
    )
    const db = await inspect()
    expect(db.versions).toHaveLength(0)
    expect(db.jobs).toHaveLength(0)
    expect(db.charges).toHaveLength(0)
  })
  test('a duplicate download cannot turn an unresolved review into a complete check', async () => {
    const { start, stage, step, inspect } = setup()
    await start('replay')
    await stage(TEST_DOCUMENT_TEXT)
    await step()
    await stage(TEST_DOCUMENT_TEXT)
    await step()
    await stage(TEST_DOCUMENT_TEXT)
    const db = await inspect()
    expect(db.scans[1]).toMatchObject({
      unchanged: 1,
      held: 1,
      problem: 'previous_review_pending',
    })
    expect(db.scans[2]).toMatchObject({
      unchanged: 1,
      held: 1,
      problem: 'previous_review_blocked',
    })
    expect(db.versions).toHaveLength(1)
  })
  test('retains different attachments with a shared official ID across interrupted scans', async () => {
    const { start, plan, next, inspect, t } = setup()
    await start()
    await plan()
    const ticket = (await next())!
    const documents = [document, { ...document, url: url + '?other=true' }].map(
      (doc) => ({ ...doc, officialId: 'shared-meeting' }),
    )
    for (const last of [false, true]) {
      await t.mutation(pipe.archive.discoverBatch, {
        ...ticket,
        documents,
        last,
        incomplete: false,
      })
    }
    const db = await inspect()
    expect(db.targets.map((target) => target.url)).toEqual(
      documents.map((d) => d.url),
    )
    expect(db.scans[0].found).toBe(2)
    expect(db.scans[0].pending).toBe(2)
  })
  test('load, triage, verify, archive the evidence and history, then use conditional rechecks without sending', async () => {
    const { t, start, step, inspect } = setup()
    await start('backfill')
    const draft = cleanDraft({
      headline: 'Council approves $1.25 million contract to repave Main Street',
    })
    const seen: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit) => {
        if (input === url) {
          if (new Headers(init.headers).get('If-None-Match') === '"1"')
            return new Response(null, { status: 304 })
          return new Response(TEST_DOCUMENT_TEXT, {
            headers: { etag: '"1"', 'content-type': 'text/plain' },
          })
        }
        const req = JSON.parse(String(init.body)) as { model: string }
        seen.push(input)
        if (input === GEMINI_DECISIONS_URL)
          return Response.json({
            answers: {
              has_consequential_impact: { noul: 0.99 },
              is_routine_or_ceremonial_only: { noul: 0.01 },
              lane: { choice: 'standard', confidence: 0.99 },
            },
            usage: { total_input_tokens: 500 },
          })
        if (input !== GEMINI_CHAT_URL && input !== OPENROUTER_CHAT_URL)
          throw new Error('Unexpected destination')
        const output =
          input === GEMINI_CHAT_URL
            ? { receipts: [draft], emptyReason: null }
            : supportedReview(draft)
        return Response.json({
          model: req.model,
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(output) },
            },
          ],
          usage: { prompt_tokens: 400, completion_tokens: 500 },
        })
      }),
    )
    await t.mutation(internal.ai.spendingLedger.renewFromCli, {
      scope: 'sources',
      addUsd: 4,
    })
    await t.mutation(pipe.modelLedger.authorize, { generation, enabled: true })
    await t.mutation(pipe.queue.setState, {
      generation,
      state: 'running',
      allowPaid: true,
    })
    await t.mutation(pipe.archive.stage, { generation, listingKey, document })
    for (let i = 0; i < 4; i++) if (!(await step())) break
    const db = await inspect()
    expect(db.scans[0], JSON.stringify(db.history)).toMatchObject({
      versions: 1,
      items: 1,
      verified: 1,
      pending: 0,
      failed: 0,
      held: 0,
    })
    expect(db.drafts[0].receipt.citations[0]).toMatchObject({
      pageOrSection: 'Section 1',
      url,
    })
    expect(db.history).toHaveLength(1)
    expect(db.public.every((x) => x === null)).toBe(true)
    expect(seen).toEqual([
      GEMINI_DECISIONS_URL,
      GEMINI_CHAT_URL,
      OPENROUTER_CHAT_URL,
    ])
    await t.mutation(pipe.archive.stage, { generation, listingKey, document })
    await step()
    const repeat = await inspect()
    expect(repeat.scans[1]).toMatchObject({ unchanged: 1, pending: 0 })
    expect(repeat.charges).toHaveLength(3)
    expect(repeat.history).toHaveLength(1)
    expect(repeat.public.every((x) => x === null)).toBe(true)

    const updated = {
      ...document,
      title: 'Corrected meeting minutes',
      meetingDay: '2026-12-15',
    }
    await t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document: updated,
    })
    await step()
    const corrected = await inspect()
    expect(corrected.versions).toHaveLength(2)
    expect(corrected.versions[1]).toMatchObject({
      ...updated,
      storageId: db.versions[0].storageId,
      previousVersionId: db.versions[0]._id,
    })
    expect(corrected.targets[0].currentReadingId).toBeUndefined()
    expect(corrected.charges).toHaveLength(3)
  })
})

test('a replacement arriving after extraction starts cannot write a decision for the old reading', async () => {
  const { start, t, stage, step, next, inspect } = setup()
  await start('replay')
  await stage(TEST_DOCUMENT_TEXT)
  await step()
  const ticket = (await next())!
  await stage(
    TEST_DOCUMENT_TEXT +
      ' Revised on December 17. The board withdrew the request.',
  )
  const accepted = await t.mutation(pipe.results.accept, {
    ...ticket,
    result: {
      disposition: 'retry',
      reason: 'retry-after-revision',
      verified: [],
      flagged: [],
      fingerprint: 'old',
    },
  })
  expect(accepted).toBe(true)
  const db = await inspect()
  expect(db.versions).toHaveLength(2)
  expect(db.items[0]).toMatchObject({
    disposition: 'archived',
    reason: 'superseded_input',
  })
  expect(db.drafts).toHaveLength(0)
  expect(db.history).toHaveLength(0)
  expect(db.charges).toHaveLength(0)
  expect(db.jobs.find((j) => j._id === ticket.jobId)?.state).toBe('done')
})

test('an incomplete live packet preserves usable text but waits for OCR before model fan-out', async () => {
  const { start, t, step, inspect } = setup()
  await start('backfill')
  const html =
    '<html><body><article><h1>Minutes of the meeting</h1><p>' +
    TEST_DOCUMENT_TEXT +
    '</p><a href="https://lpsc.louisiana.gov/file.pdf">Meeting attachment</a></article></body></html>'
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(html, { headers: { 'Content-Type': 'text/html' } }),
    ),
  )
  await t.mutation(pipe.archive.stage, {
    generation,
    listingKey,
    document: {
      ...document,
      url: 'https://lpsc.louisiana.gov/docs/minutes/example.html',
    },
  })
  await step()
  await step()
  const db = await inspect()
  expect(db.readings[0].complete).toBe(false)
  expect(db.items.some((i) => i.status === 'ready')).toBe(true)
  expect(db.items.every((i) => i.disposition === 'held')).toBe(true)
  expect(db.jobs.some((j) => j.stage === 'model')).toBe(false)
  expect(db.charges).toHaveLength(0)
  expect(db.scans[0]).toMatchObject({ held: 1, pending: 0 })
  const read = db.jobs.find((j) => j.stage === 'read')!
  const ocrStorageId = await t.run(async (ctx) => {
    await ctx.db.patch('pipelineTargets', read.targetId!, {
      currentVersionId: undefined,
    })
    return ctx.storage.store(new Blob(['{}']))
  })
  await expect(
    t.mutation(pipe.queue.retry, { generation, jobId: read._id, ocrStorageId }),
  ).rejects.toThrow('current version')
  expect(
    (await inspect()).jobs.find((j) => j._id === read._id)?.ocrStorageId,
  ).toBeUndefined()
})

test('a date found only inside the file stays distinct from a clerk changing a listing', () => {
  const found = { ...document, inferredMeetingDay: true }
  expect(
    sameListingContext(found, { ...document, meetingDay: undefined }),
  ).toBe(true)
  expect(sameListingContext(found, document)).toBe(false)
  for (const changed of [
    { revisedDay: asOfDay },
    { postedDay: asOfDay },
    { publishedDate: asOfDay },
    { title: 'Updated' },
    { meetingDay: asOfDay },
  ])
    expect(sameListingContext(document, { ...document, ...changed })).toBe(
      false,
    )
})
test('a fetch that started against an old version must recheck before writing even a conditional response', async () => {
  const { t, start, next, inspect } = setup()
  await start('backfill')
  await t.mutation(pipe.archive.stage, { generation, listingKey, document })
  const ticket = (await next())!
  const newerId = await t.run(async (ctx) => {
    const job = await ctx.db.get('pipelineJobs', ticket.jobId)
    const version = await ctx.db.insert('pipelineVersions', {
      ...document,
      generation,
      sourceSlug,
      targetId: job!.targetId!,
      versionKey: 'new',
      digest: 'a'.repeat(64),
      storageId: await ctx.storage.store(new Blob(['current'])),
      fetchedAt: now,
      bytes: 7,
      contentType: 'text/plain',
      selection: 'current',
      finalUrl: url,
    })
    await ctx.db.patch('pipelineTargets', job!.targetId!, {
      currentVersionId: version,
      etag: 'changed',
    })
    return version
  })
  expect(
    await t.mutation(pipe.archive.acceptFetch, {
      ...ticket,
      expectedVersion: null,
    }),
  ).toEqual({ accepted: false, stored: false })
  const db = await inspect()
  expect(db.targets[0].currentVersionId).toBe(newerId)
  expect(db.versions).toHaveLength(1)
  expect(db.jobs[0]).toMatchObject({
    state: 'queued',
    reason: 'version_changed_during_fetch',
  })
})
