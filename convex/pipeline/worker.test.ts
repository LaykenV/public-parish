// @vitest-environment node
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fixtures } from '../../scripts/v2-read-fixtures'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { chicagoDay } from '../../src/lib/chicago-day'
import { internal } from '../_generated/api'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../ai/chatCompletions'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { LEASE_MS, MAX_ATTEMPTS } from './work'
import {
  EXHAUSTED_ARCHIVE_READ_REASON,
  LARGE_HISTORY_PDF_BYTES,
  LARGE_HISTORY_PDF_TIMEOUT_REASON,
} from './queue'
import { READER_VERSION } from './segments'
import { configuration } from './catalog'
import {
  archiveOnlyReason,
  authority,
  isPaidExtractionSelection,
  officialKey,
  paidEligibilityHold,
  sameListingContext,
  selectForBackfill,
  shouldForceExtract,
  toDiscovery,
} from './policy'
import { bindingDigest } from './modelCharges'
import { writePublication } from './releaseBuild'
import {
  chatResponse,
  decisionResponse,
  storeTextRaw,
} from './testHelpers.fixture'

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
    const raw = await storeTextRaw(t, text, url)
    return t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document,
      raw: rawDigest ? { ...raw, digest: rawDigest } : raw,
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
  test.runIf(process.env.RUN_V2_ST_BERNARD === '1')(
    'St. Bernard archives 13 blank forms and queues both hearings after the last scan is read',
    async () => {
      const { t, start, step, inspect } = setup()
      const fixture = fixtures.stBernard
      const file = join(homedir(), '.cache/public-parish-v2/read', fixture.name)
      const bytes = readFileSync(file)
      await start('backfill', [fixture.sourceSlug])
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(bytes, {
              headers: { 'Content-Type': 'application/pdf' },
            }),
        ),
      )
      await t.mutation(pipe.archive.stage, {
        generation,
        listingKey: fixture.sourceSlug + ':0',
        document: {
          url: fixture.url,
          title: 'Council meeting agenda for December 15th, 2026 (PDF).',
          recordKind: 'agenda',
          meetingDay: '2026-12-15',
          postedDay: '2026-12-10',
        },
      })
      await step()
      await step()
      const before = await inspect()
      expect(before.versions[0]?.digest, JSON.stringify(before.jobs)).toBe(
        fixture.digest,
      )
      expect(before.readings[0]?.complete).toBe(false)
      expect(before.jobs.filter((j) => j.stage === 'model')).toHaveLength(0)
      const read = before.jobs.find((j) => j.stage === 'read')!
      const ocrStorageId = await t.run((ctx) =>
        ctx.storage.store(new Blob([readFileSync(file + '.ocr.json', 'utf8')])),
      )
      await t.mutation(pipe.queue.retry, {
        generation,
        jobId: read._id,
        ocrStorageId,
      })
      await step()
      const db = await inspect()
      const readingId = db.targets[0].currentReadingId!
      expect(
        db.readings.find((r) => r._id === readingId),
        JSON.stringify(db.jobs.slice(0, 2)),
      ).toMatchObject({
        complete: true,
        pages: 75,
        queuedThrough: 75,
        issues: [],
      })
      const rows = await t.run((ctx) =>
        ctx.db
          .query('pipelineItems')
          .withIndex('by_readingId_and_ordinal', (q) =>
            q.eq('readingId', readingId),
          )
          .take(100),
      )
      const forms = rows.filter((i) => i.status === 'held')
      expect(forms).toHaveLength(13)
      const queued = new Set(
        db.jobs.filter((j) => j.stage === 'model').map((j) => j.itemId),
      )
      expect(queued.size).toBe(62)
      for (const form of forms) {
        expect(form).toMatchObject({
          disposition: 'archived',
          reason: 'unfilled_vote_template',
        })
        expect(queued.has(form._id)).toBe(false)
      }
      for (const [label, landmark] of [
        ['7', 'PARIS ROAD'],
        ['9', 'HANNAN TRACT'],
      ]) {
        const hearing = rows.find((item) => item.label === label)!
        expect(hearing.evidence).toContain('PUBLIC HEARINGS')
        expect(hearing.itemText).toContain(landmark)
        expect(hearing.itemText).not.toContain('cast his vote as')
        expect(queued.has(hearing._id)).toBe(true)
      }
      expect(db.scans[0]).toMatchObject({ archived: 13, pending: 62 })
      expect(db.charges).toHaveLength(0)
      expect(fetch).toHaveBeenCalledTimes(1)
    },
    45000,
  )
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
        if (input === GEMINI_DECISIONS_URL) return decisionResponse('standard')
        if (input !== GEMINI_CHAT_URL && input !== OPENROUTER_CHAT_URL)
          throw new Error('Unexpected destination')
        return chatResponse(
          req.model,
          input === GEMINI_CHAT_URL
            ? { receipts: [draft], emptyReason: null }
            : supportedReview(draft),
        )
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

describe('tightened backfill scope and archive-only defaults', () => {
  test('supports configurable backfill windows and keeps undated/context records archive_only by default', () => {
    expect(
      selectForBackfill(
        { url, title: 'test', publishedDate: '2026-12-04' },
        asOfDay,
        false,
        { windowDays: 14 },
      ),
    ).toBe('current')
    expect(
      selectForBackfill(
        { url, title: 'test', publishedDate: '2026-12-03' },
        asOfDay,
        false,
        { windowDays: 14 },
      ),
    ).toBe('context')
    expect(() =>
      selectForBackfill(document, asOfDay, false, { windowDays: 0 }),
    ).toThrow(/between 1 and 90/)
    expect(isPaidExtractionSelection('upcoming')).toBe(true)
    expect(isPaidExtractionSelection('current')).toBe(true)
    expect(isPaidExtractionSelection('unresolved')).toBe(true)
    expect(isPaidExtractionSelection('undated')).toBe(false)
    expect(isPaidExtractionSelection('context')).toBe(false)
    expect(archiveOnlyReason('undated')).toBe('undated_archive_only')
    expect(archiveOnlyReason('context')).toBe('context_archive_only')
    expect(
      isPaidExtractionSelection('undated', { includeUndated: true }),
    ).toBe(true)
    expect(
      isPaidExtractionSelection('context', { includeContext: true }),
    ).toBe(true)
  })

  test('undated backfill records are read and archived without queueing paid model jobs unless explicitly opted in', async () => {
    const undatedDoc = {
      url: 'https://lpsc.louisiana.gov/docs/archive-packet.txt',
      title: 'Historical archive packet',
    }
    const fetchMock = vi.fn(
      async () =>
        new Response(TEST_DOCUMENT_TEXT, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    // Default backfill: undated record is fetched and read, then archived with zero model jobs.
    const defaultRun = setup()
    await defaultRun.t.mutation(pipe.queue.start, {
      generation,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay,
      backfillWindowDays: 14,
    })
    await defaultRun.t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document: undatedDoc,
    })
    expect(await defaultRun.step()).toBe(true) // fetch
    expect(await defaultRun.step()).toBe(true) // read + archive_only fanOut
    expect(await defaultRun.step()).toBe(false) // no model job queued
    const dbDefault = await defaultRun.inspect()
    expect(dbDefault.versions[0].selection).toBe('undated')
    expect(dbDefault.items.length).toBeGreaterThan(0)
    expect(
      dbDefault.items.every(
        (i) =>
          i.disposition === 'archived' && i.reason === 'undated_archive_only',
      ),
    ).toBe(true)
    expect(dbDefault.jobs.filter((j) => j.stage === 'model')).toHaveLength(0)
    expect(dbDefault.scans[0]).toMatchObject({
      pending: 0,
      archived: dbDefault.items.length,
    })

    // Opt-in backfill: includeUndatedPaid queues model stage as requested.
    const optInRun = setup()
    await optInRun.t.mutation(pipe.queue.start, {
      generation,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay,
      includeUndatedPaid: true,
    })
    await optInRun.t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document: undatedDoc,
    })
    expect(await optInRun.step()).toBe(true) // fetch
    expect(await optInRun.step()).toBe(true) // read + fanOut to model
    const dbOptIn = await optInRun.inspect()
    expect(dbOptIn.jobs.filter((j) => j.stage === 'model').length).toBe(
      dbOptIn.items.length,
    )

    // Discovery-before-reconciliation: if archive reconciliation later marks
    // the rediscovered target as unresolved, archived items are promoted and
    // enqueued exactly once as followup model jobs.
    const cfg = configuration(sourceSlug)
    await defaultRun.t.run(async (ctx) => {
      const legacySourceId = await ctx.db.insert('sources', {
        slug: cfg.slug,
        name: cfg.name,
        jurisdictionSlug: cfg.jurisdictionSlug,
        category: cfg.category,
        rootUrl: cfg.rootUrl,
        allowedHosts: [...cfg.allowedHosts],
        cadenceHours: cfg.cadenceHours,
        status: 'active',
        adapterType: 'html',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: legacySourceId,
        url: undatedDoc.url,
        title: undatedDoc.title,
        contentHash: 'legacy-hash',
        extractedText: 'Legacy text',
        extractedTextTruncated: false,
        fetchedAt: Date.now(),
        status: 'extracted',
      })
      const receipt = reviewedFields(
        {
          url: undatedDoc.url,
          title: undatedDoc.title,
          text: TEST_DOCUMENT_TEXT,
          sourceName: cfg.name,
          jurisdictionSlug: cfg.jurisdictionSlug,
        },
        cleanDraft({
          status: 'upcoming_vote',
          nextDeadline: { action: 'Vote', date: '2026-12-20' },
        }),
        'google/gemini-4-hydrogen',
        {
          reviewModel: 'meta/muse-ember-1.1',
          decision: {
            reviewState: 'verified',
            reviewNotes: 'Fixture',
            heat: enforceHeatBand(50, []),
          },
        },
      )
      await ctx.db.insert('receipts', {
        ...receipt,
        slug: 'legacy-unresolved-1',
        sourceId: legacySourceId,
        documentId: docId,
        publishedAt: Date.now(),
        trackerIds: [],
        filmedStatus: 'unfilmed',
      })
    })
    // Ensure mark.through is >= convex-test's wall-clock _creationTime.
    vi.useRealTimers()
    const { pass } = await defaultRun.t.mutation(pipe.backfill.begin, {
      generation,
    })
    await defaultRun.t.mutation(pipe.backfill.advance, { generation, pass })
    const dbAfterReconcile = await defaultRun.inspect()
    expect(dbAfterReconcile.targets[0].unresolved).toBe(true)
    expect(dbAfterReconcile.versions[0].selection).toBe('unresolved')
    expect(
      dbAfterReconcile.items.every((i) => i.disposition === 'pending'),
    ).toBe(true)
    const modelJobs = dbAfterReconcile.jobs.filter((j) => j.stage === 'model')
    expect(modelJobs).toHaveLength(dbAfterReconcile.items.length)
    expect(modelJobs.every((j) => j.lane === 'followup')).toBe(true)
  })

  test('discoverBatch does not re-infer a conflicting date stripped by discovery', async () => {
    const run = setup()
    await run.t.mutation(pipe.queue.start, {
      generation,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay,
    })
    await run.t.mutation(pipe.queue.planDue, { generation })
    const ticket = await run.t.mutation(pipe.queue.claimNext, {
      generation,
    })
    expect(ticket).not.toBeNull()
    // Simulate a record whose conflicting date was stripped by discoverListing
    // even though the title still mentions a date string inside the window.
    await run.t.mutation(pipe.archive.discoverBatch, {
      jobId: ticket!.jobId,
      claimToken: ticket!.claimToken,
      documents: [
        {
          url: 'https://lpsc.louisiana.gov/docs/agenda/2026-12-08-agenda.pdf',
          title: 'Board Meeting December 9, 2026',
          recordKind: 'agenda',
        },
      ],
      last: true,
      incomplete: false,
    })
    const observations = await run.t.run((ctx) =>
      ctx.db.query('pipelineObservations').collect(),
    )
    expect(observations).toHaveLength(1)
    expect(observations[0].publishedDate).toBeUndefined()
    expect(observations[0].meetingDay).toBeUndefined()
    expect(observations[0].selection).toBe('undated')
  })

  test('rediscovering an unresolved undated target on a newer scan promotes cleanly without negative scan accounting', async () => {
    const undatedDoc = {
      url: 'https://lpsc.louisiana.gov/docs/cross-scan-archive.txt',
      title: 'Cross-scan archive packet',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(TEST_DOCUMENT_TEXT, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
      ),
    )
    const run = setup()
    await run.t.mutation(pipe.queue.start, {
      generation,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay,
    })
    // Scan 1 reads and archives the undated items.
    const scan1 = await run.t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document: undatedDoc,
    })
    expect(await run.step()).toBe(true) // fetch
    expect(await run.step()).toBe(true) // read -> archive_only on scan1

    // Scan 2 observes the same URL with zero archived items on scan2.
    const scan2 = await run.t.mutation(pipe.archive.stage, {
      generation,
      listingKey,
      document: undatedDoc,
    })
    expect(scan2).not.toBe(scan1)
    const cfg = configuration(sourceSlug)
    await run.t.run(async (ctx) => {
      const legacySourceId = await ctx.db.insert('sources', {
        slug: cfg.slug,
        name: cfg.name,
        jurisdictionSlug: cfg.jurisdictionSlug,
        category: cfg.category,
        rootUrl: cfg.rootUrl,
        allowedHosts: [...cfg.allowedHosts],
        cadenceHours: cfg.cadenceHours,
        status: 'active',
        adapterType: 'html',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: legacySourceId,
        url: undatedDoc.url,
        title: undatedDoc.title,
        contentHash: 'cross-scan-hash',
        extractedText: 'Legacy text',
        extractedTextTruncated: false,
        fetchedAt: Date.now(),
        status: 'extracted',
      })
      const receipt = reviewedFields(
        {
          url: undatedDoc.url,
          title: undatedDoc.title,
          text: TEST_DOCUMENT_TEXT,
          sourceName: cfg.name,
          jurisdictionSlug: cfg.jurisdictionSlug,
        },
        cleanDraft({
          status: 'upcoming_vote',
          nextDeadline: { action: 'Vote', date: '2026-12-20' },
        }),
        'google/gemini-4-hydrogen',
        {
          reviewModel: 'meta/muse-ember-1.1',
          decision: {
            reviewState: 'verified',
            reviewNotes: 'Fixture',
            heat: enforceHeatBand(50, []),
          },
        },
      )
      await ctx.db.insert('receipts', {
        ...receipt,
        slug: 'cross-scan-unresolved',
        sourceId: legacySourceId,
        documentId: docId,
        publishedAt: Date.now(),
        trackerIds: [],
        filmedStatus: 'unfilmed',
      })
    })
    vi.useRealTimers()
    const { pass } = await run.t.mutation(pipe.backfill.begin, { generation })
    await run.t.mutation(pipe.backfill.advance, { generation, pass })
    const db = await run.inspect()
    const s1 = db.scans.find((s) => s._id === scan1)!
    const s2 = db.scans.find((s) => s._id === scan2)!
    expect(s1.archived).toBe(0)
    expect(s2.archived).toBe(0)
    expect(s2.pending).toBeGreaterThan(0)
    expect(db.items.every((i) => i.disposition === 'pending')).toBe(true)
  })

  test('replay staging does not mark a current document unresolved and preserves cached model fingerprints', async () => {
    const run = setup()
    await run.t.mutation(pipe.queue.start, {
      generation: 'live-gen',
      sourceSlugs: [sourceSlug],
      mode: 'shadow',
      asOfDay,
    })
    await run.t.mutation(pipe.queue.start, {
      generation: 'replay-gen',
      sourceSlugs: [sourceSlug],
      mode: 'replay',
      asOfDay,
    })
    const raw = await storeTextRaw(run.t, TEST_DOCUMENT_TEXT, url)
    await run.t.mutation(pipe.archive.stage, {
      generation: 'live-gen',
      listingKey,
      document,
    })
    await run.t.mutation(pipe.archive.stage, {
      generation: 'replay-gen',
      listingKey,
      document,
      raw,
    })
    const targets = await run.t.run((ctx) =>
      ctx.db.query('pipelineTargets').collect(),
    )
    const liveTarget = targets.find((t) => t.generation === 'live-gen')!
    const replayTarget = targets.find((t) => t.generation === 'replay-gen')!
    expect(liveTarget.unresolved).toBeUndefined()
    expect(replayTarget.unresolved).toBeUndefined()
    const versions = await run.t.run((ctx) =>
      ctx.db.query('pipelineVersions').collect(),
    )
    const replayVersion = versions.find((v) => v.generation === 'replay-gen')!
    expect(replayVersion.selection).toBe('current')
    // Confirm identical model binding digest (same forceExtract = false).
    const baseBind = {
      ...replayVersion,
      publishedDate: replayVersion.postedDay ?? replayVersion.publishedDate,
      itemText: TEST_DOCUMENT_TEXT,
      itemFingerprint: 'fp-1',
      text: TEST_DOCUMENT_TEXT,
    }
    const liveDigest = await bindingDigest({
      ...baseBind,
      forceExtract: shouldForceExtract('current', liveTarget.unresolved, false),
    })
    const replayDigest = await bindingDigest({
      ...baseBind,
      forceExtract: shouldForceExtract(
        replayVersion.selection,
        replayTarget.unresolved,
        false,
      ),
    })
    expect(replayDigest).toBe(liveDigest)
  })

  test('follow-up scans, unresolved targets, already-queued jobs and spend boundary enforce paidSinceDay and paidUpcomingOnly', async () => {
    const run = setup()
    const gen = 'live-guard'
    await run.t.mutation(pipe.queue.start, {
      generation: gen,
      sourceSlugs: [sourceSlug],
      mode: 'shadow',
      asOfDay: '2026-12-17',
      backfillWindowDays: 3,
      paidSinceDay: '2026-12-17',
    })
    await run.t.run(async (ctx) => {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        enabled: true,
        chargedMicros: 0,
        allowanceMicros: 30_000_000,
        expiresAt: Date.now() + 30 * 86_400_000,
        updatedAt: Date.now(),
      })
    })
    await run.t.mutation(pipe.modelLedger.authorize, {
      generation: gen,
      enabled: true,
      mode: 'monitor',
      expiresAt: Date.now() + 30 * 86_400_000,
      totalMicros: 30_000_000,
      packetMicros: 1_000_000,
      parishMicros: 10_000_000,
      liveReserveMicros: 1_000,
    })
    await run.t.mutation(pipe.queue.setState, {
      generation: gen,
      state: 'running',
      allowPaid: true,
    })

    // Stage an old minutes packet (2026-12-05) marked unresolved and routed via followup lane,
    // and an eligible new minutes packet dated today (>= paidSinceDay and <= today).
    const todayDay = chicagoDay(Date.now())
    const origin = new URL(url).origin
    const oldUrl = origin + '/minutes-2026-12-05.txt'
    const newUrl = origin + `/minutes-${todayDay}.txt`
    const oldScanId = await run.t.mutation(pipe.archive.stage, {
      generation: gen,
      listingKey,
      unresolved: true,
      document: {
        url: oldUrl,
        title: 'Police Jury Minutes December 5, 2026',
        publishedDate: '2026-12-05',
        meetingDay: '2026-12-05',
        postedDay: '2026-12-05',
        recordKind: 'minutes',
      },
    })
    const newScanId = await run.t.mutation(pipe.archive.stage, {
      generation: gen,
      listingKey,
      document: {
        url: newUrl,
        title: `Police Jury Minutes ${todayDay}`,
        publishedDate: todayDay,
        meetingDay: todayDay,
        postedDay: todayDay,
        recordKind: 'minutes',
      },
    })
    // Force both fetch jobs into the followup lane to simulate scheduleFollowups
    await run.t.run(async (ctx) => {
      const jobs = await ctx.db.query('pipelineJobs').collect()
      for (const j of jobs) {
        if (j.scanId === oldScanId || j.scanId === newScanId) {
          await ctx.db.patch('pipelineJobs', j._id, { lane: 'followup' })
        }
      }
    })
    // Fetch and read both packets cleanly (mocking HTTP fetch with plain text)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (targetUrl: string) => {
        if (targetUrl === oldUrl || targetUrl === newUrl) {
          return new Response(TEST_DOCUMENT_TEXT, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          })
        }
        throw new Error('Unexpected paid model or network call: ' + targetUrl)
      }),
    )
    // Run fetch + read steps (4 jobs total: 2 fetch + 2 read)
    for (let i = 0; i < 4; i++) {
      expect(await run.t.action(pipe.worker.step, { generation: gen })).toBe(true)
    }

    const afterRead = await run.inspect()
    const oldVersion = afterRead.versions.find((v) => v.url === oldUrl)!
    const newVersion = afterRead.versions.find((v) => v.url === newUrl)!
    const oldItems = afterRead.items.filter(
      (i) =>
        i.disposition === 'archived' &&
        i.reason === 'pre_cutover_archive_only',
    )
    expect(oldItems.length).toBeGreaterThan(0)
    // Old minutes packet stayed archived at $0 and searchable (status === 'ready')
    expect(oldItems.every((i) => i.status === 'ready')).toBe(true)
    expect(
      afterRead.jobs.filter((j) => j.versionId === oldVersion._id && j.stage === 'model'),
    ).toHaveLength(0)
    // Eligible new minutes packet (2026-12-19 >= paidSinceDay) DID enqueue a model job
    const newModelJobs = afterRead.jobs.filter(
      (j) => j.versionId === newVersion._id && j.stage === 'model',
    )
    expect(newModelJobs.length).toBeGreaterThan(0)

    // Now test an ALREADY-QUEUED model job in followup lane for the old version:
    // both the worker AND the spend boundary (aiSpendingLedger.reserve) must block spending!
    const oldItem = oldItems[0]
    const { queuedJobId, runningJobId, claimToken } = await run.t.run(async (ctx) => {
      await ctx.db.patch('pipelineItems', oldItem._id, {
        disposition: 'pending',
        reason: undefined,
      })
      const scanRow = await ctx.db.get('pipelineScans', oldScanId)
      await ctx.db.patch('pipelineScans', oldScanId, {
        pending: (scanRow?.pending ?? 0) + 1,
      })
      const ts = Date.now()
      const qId = await ctx.db.insert('pipelineJobs', {
        generation: gen,
        sourceSlug,
        scanId: oldScanId,
        stage: 'model',
        lane: 'followup',
        state: 'queued',
        targetId: oldVersion.targetId,
        versionId: oldVersion._id,
        itemId: oldItem._id,
        dueAt: ts,
        createdAt: ts,
        updatedAt: ts,
        attempts: 0,
      })
      const token = 'boundary-token'
      const rId = await ctx.db.insert('pipelineJobs', {
        generation: gen,
        sourceSlug,
        scanId: oldScanId,
        stage: 'model',
        lane: 'followup',
        state: 'running',
        targetId: oldVersion.targetId,
        versionId: oldVersion._id,
        itemId: oldItem._id,
        dueAt: ts,
        createdAt: ts,
        updatedAt: ts,
        attempts: 1,
        claimToken: token,
        expiresAt: ts + 600_000,
      })
      return { queuedJobId: qId, runningJobId: rId, claimToken: token }
    })

    // Spend boundary must hard-reject reservation for the old version even in followup lane
    const { sha256HexOfText } = await import('../lib/hashing')
    await expect(
      run.t.mutation(internal.ai.spendingLedger.reserve, {
        scope: 'sources',
        role: 'MODEL_DECISION',
        purpose: 'document_triage',
        route: 'direct_gemini',
        requestedModel: 'google/gemini-decision-1',
        micros: 1_000,
        pipeline: {
          generation: gen,
          jobId: runningJobId,
          claimToken,
          itemKey: oldItem.itemKey,
          versionKey: oldVersion.versionKey,
          sourceSlug,
          jurisdictionSlug: 'rapides-parish',
          readerVersion: 'v1',
          packetKey: await sha256HexOfText(JSON.stringify([sourceSlug, oldUrl])),
          evidenceDigest: oldItem.digest,
          bindingDigest: 'b'.repeat(64),
          promptDigest: 'c'.repeat(64),
          fingerprint: 'd'.repeat(64),
          callKey: 'e'.repeat(64),
          wireDigest: 'f'.repeat(64),
          wireModel: 'gemini-decision-1',
          stage: 'triage',
        },
      }),
    ).rejects.toThrow(/Paid processing is off|lost its claim/)

    // archiveQueuedNonUpcoming archives the already-queued old followup model job at $0
    const archived = await run.t.mutation(pipe.queue.archiveQueuedNonUpcoming, {
      generation: gen,
      limit: 50,
    })
    expect(archived.archived).toBe(1)
    const archivedJob = await run.t.run((ctx) =>
      ctx.db.get('pipelineJobs', queuedJobId),
    )
    expect(archivedJob?.state).toBe('done')
    expect(archivedJob?.reason).toBe('pre_cutover_archive_only')
    expect(
      await run.t.run((ctx) => ctx.db.query('aiUsageLogs').collect()),
    ).toHaveLength(0)

    // Backfill generation with due followups must NOT schedule followup scans in planDue
    const bfGen = 'bf-no-followup'
    await run.t.mutation(pipe.queue.start, {
      generation: bfGen,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay: '2026-12-17',
      paidUpcomingOnly: true,
    })
    await run.t.run(async (ctx) => {
      const listing = await ctx.db
        .query('pipelineListings')
        .withIndex('by_generation_and_listingKey', (q) =>
          q.eq('generation', bfGen).eq('listingKey', listingKey),
        )
        .unique()
      await ctx.db.patch('pipelineListings', listing!._id, {
        nextAt: Number.MAX_SAFE_INTEGER,
      })
      await ctx.db.insert('historyFollowups', {
        generation: bfGen,
        matterKey: 'm1',
        eventKey: 'e1',
        sourceSlug,
        listingKey,
        state: 'open',
        expected: 'result',
        anchorDay: '2026-12-05',
        dueAt: Date.now() - 60_000,
        attempts: 0,
        failures: 0,
        token: 'tok-1',
      })
    })
    const planned = await run.t.mutation(pipe.queue.planDue, {
      generation: bfGen,
    })
    expect(planned.scheduled).toBe(0)
    const bfScans = await run.t.run((ctx) =>
      ctx.db
        .query('pipelineScans')
        .withIndex('by_generation_and_startedAt', (q) =>
          q.eq('generation', bfGen),
        )
        .collect(),
    )
    expect(bfScans).toHaveLength(0)
  })

  test('holds large archive-only history PDF reads in backfill only after confirmed zero-progress timeout while preserving originals, counts, recovery, and non-matching retries', async () => {
    const run = setup()
    const storageId = await run.t.run((ctx) =>
      ctx.storage.store(new Blob(['%PDF-1.4\n%stub'], { type: 'application/pdf' })),
    )

    async function seedReadJob(opts: {
      gen: string
      mode: 'backfill' | 'shadow'
      lane?: 'history' | 'current' | 'notice' | 'followup'
      stage?: 'read' | 'fetch'
      selection?: 'undated' | 'context' | 'current' | 'upcoming' | 'unresolved'
      bytes?: number
      contentType?: string
      includeUndatedPaid?: boolean
      paidUpcomingOnly?: boolean
      unresolved?: boolean
      withPartialReading?: boolean
      previouslyExpired?: boolean
      operatorPaused?: boolean
    }) {
      await run.t.mutation(pipe.queue.start, {
        generation: opts.gen,
        sourceSlugs: [sourceSlug],
        mode: opts.mode,
        asOfDay: '2026-12-17',
        ...(opts.includeUndatedPaid && { includeUndatedPaid: true }),
        ...(opts.paidUpcomingOnly && { paidUpcomingOnly: true }),
      })
      return run.t.run(async (ctx) => {
        const ts = Date.now()
        const listing = await ctx.db
          .query('pipelineListings')
          .withIndex('by_generation_and_listingKey', (q) =>
            q.eq('generation', opts.gen).eq('listingKey', listingKey),
          )
          .unique()
        const scanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          listingKey,
          sourceSlug,
          startedAt: ts - 60_000,
          checkedAt: ts - 30_000,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 1,
          pages: 0,
          items: 0,
          verified: 0,
          archived: 0,
          pending: 1,
          held: 0,
          failed: 0,
        })
        await ctx.db.patch('pipelineListings', listing!._id, {
          latestScanId: scanId,
          lastAttemptAt: ts - 60_000,
          lastSuccessAt: ts - 30_000,
          nextAt: Number.MAX_SAFE_INTEGER,
        })
        const docUrl =
          opts.contentType === 'text/html'
            ? 'https://lpsc.louisiana.gov/docs/budget-2026.html'
            : 'https://lpsc.louisiana.gov/docs/budget-2026.pdf'
        const targetId = await ctx.db.insert('pipelineTargets', {
          generation: opts.gen,
          sourceSlug,
          recordKey: `rec-${opts.gen}`,
          bodyKey: `body-${opts.gen}`,
          url: docUrl,
          lastSeenAt: ts,
          firstSeenAt: ts,
          ...(opts.unresolved && { unresolved: true }),
        })
        const versionId = await ctx.db.insert('pipelineVersions', {
          generation: opts.gen,
          sourceSlug,
          targetId,
          versionKey: `vk-${opts.gen}`,
          digest: 'a'.repeat(64),
          fetchedAt: ts,
          storageId,
          contentType: opts.contentType ?? 'application/pdf',
          bytes: opts.bytes ?? LARGE_HISTORY_PDF_BYTES + 2 * 1024 * 1024,
          url: docUrl,
          finalUrl: docUrl,
          title: '2026 Annual Operating Budget (PDF)',
          recordKind: 'other',
          selection: opts.selection ?? 'undated',
        })
        await ctx.db.patch('pipelineTargets', targetId, {
          currentVersionId: versionId,
        })
        if (opts.withPartialReading) {
          await ctx.db.insert('pipelineReadings', {
            generation: opts.gen,
            versionId,
            readerVersion: 'packet-2026-12-17.1',
            startedAt: ts - 10_000,
            totalPages: 400,
            totalItems: 50,
            pages: 32,
            items: 0,
            complete: false,
            queuedThrough: 0,
            issues: [],
          })
        }
        const jobId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug,
          scanId,
          stage: opts.stage ?? 'read',
          lane: opts.lane ?? 'history',
          state: 'queued',
          targetId,
          versionId,
          dueAt: ts - 1_000,
          createdAt: ts - 60_000,
          updatedAt: ts - 1_000,
          attempts: opts.previouslyExpired ? 1 : 0,
          ...(opts.previouslyExpired && { reason: 'lease_expired' }),
          ...(opts.operatorPaused && { reason: 'operator_pause' }),
        })
        if (opts.previouslyExpired) {
          await ctx.db.insert('pipelineAttempts', {
            jobId,
            claimToken: `prev-${opts.gen}`,
            startedAt: ts - LEASE_MS - 10_000,
            finishedAt: ts - 5_000,
            outcome: 'expired',
            reason: 'lease_expired',
          })
        }
        return { jobId, scanId, targetId, versionId, listingId: listing!._id }
      })
    }

    // 1. Unattempted large archive-only history PDF in backfill MUST NOT be skipped;
    //    only after a confirmed lease expiration with zero saved progress does it become held.
    const main = await seedReadJob({
      gen: 'bf-large-pdf-timeout',
      mode: 'backfill',
      paidUpcomingOnly: true,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'bf-large-pdf-timeout' })
    const beforeClaim = await run.t.run((ctx) => ctx.db.get('pipelineJobs', main.jobId))
    expect(beforeClaim?.state).toBe('queued')
    expect(beforeClaim?.attempts).toBe(0)

    const ticket = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'bf-large-pdf-timeout',
    })
    expect(ticket?.jobId).toBe(main.jobId)

    // Advance past lease expiry so planDue sweeps the timed-out read
    vi.setSystemTime(Date.now() + LEASE_MS + 1_000)
    const swept = await run.t.mutation(pipe.queue.planDue, {
      generation: 'bf-large-pdf-timeout',
    })
    expect(swept.expired).toBe(1)

    const afterHold = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', main.jobId),
      scan: await ctx.db.get('pipelineScans', main.scanId),
      listing: await ctx.db.get('pipelineListings', main.listingId),
      target: await ctx.db.get('pipelineTargets', main.targetId),
      version: await ctx.db.get('pipelineVersions', main.versionId),
    }))
    expect(afterHold.job?.state).toBe('held')
    expect(afterHold.job?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(afterHold.scan?.pending).toBe(0)
    expect(afterHold.scan?.held).toBe(1)
    expect(afterHold.scan?.pages).toBe(0)
    expect(afterHold.scan?.items).toBe(0)
    expect(afterHold.scan?.archived).toBe(0)
    expect(afterHold.scan?.verified).toBe(0)
    expect(afterHold.listing?.lastProblem).toBe('incomplete_review')
    expect(afterHold.listing?.lastCompleteAt).toBeUndefined()
    expect(afterHold.version?.storageId).toBe(storageId)
    expect(afterHold.target?.currentVersionId).toBe(main.versionId)
    expect(afterHold.target?.currentReadingId).toBeUndefined()

    // Recoverable via queue.retry: resets to queued/attempts=0 and is NOT immediately re-held
    await run.t.mutation(pipe.queue.retry, {
      generation: 'bf-large-pdf-timeout',
      jobId: main.jobId,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'bf-large-pdf-timeout' })
    const reopened = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', main.jobId),
      scan: await ctx.db.get('pipelineScans', main.scanId),
    }))
    expect(reopened.job?.state).toBe('queued')
    expect(reopened.job?.attempts).toBe(0)
    expect(reopened.scan?.pending).toBe(1)
    expect(reopened.scan?.held).toBe(0)

    // 2. Previously-expired queued large archive-only history PDF is held on planDue without a second full read
    const prev = await seedReadJob({
      gen: 'bf-prev-expired-pdf',
      mode: 'backfill',
      paidUpcomingOnly: true,
      previouslyExpired: true,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'bf-prev-expired-pdf' })
    const prevAfter = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', prev.jobId),
      scan: await ctx.db.get('pipelineScans', prev.scanId),
      target: await ctx.db.get('pipelineTargets', prev.targetId),
    }))
    expect(prevAfter.job?.state).toBe('held')
    expect(prevAfter.job?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(prevAfter.scan?.pending).toBe(0)
    expect(prevAfter.scan?.held).toBe(1)
    expect(prevAfter.target?.currentReadingId).toBeUndefined()

    // 3. Explicit read_timeout via queue.fail also holds large archive-only history PDFs
    const explicitTimeout = await seedReadJob({
      gen: 'bf-read-timeout-fail',
      mode: 'backfill',
    })
    const failTicket = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'bf-read-timeout-fail',
    })
    await run.t.mutation(pipe.queue.fail, {
      ...failTicket!,
      outcome: 'retry',
      reason: 'read_timeout',
    })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', explicitTimeout.jobId)))
        ?.state,
    ).toBe('held')

    // 4. Negative boundaries: ALL of these MUST stay queued (retry) after timeout, NEVER auto-held
    const mustRetryCases = [
      { gen: 'neg-partial-reading', mode: 'backfill' as const, withPartialReading: true },
      { gen: 'neg-shadow-live', mode: 'shadow' as const },
      { gen: 'neg-current-lane', mode: 'backfill' as const, lane: 'current' as const, selection: 'current' as const },
      { gen: 'neg-upcoming-sel', mode: 'backfill' as const, selection: 'upcoming' as const },
      { gen: 'neg-paid-undated', mode: 'backfill' as const, includeUndatedPaid: true },
      { gen: 'neg-unresolved-target', mode: 'backfill' as const, unresolved: true },
      { gen: 'neg-small-pdf', mode: 'backfill' as const, bytes: LARGE_HISTORY_PDF_BYTES - 1 },
      { gen: 'neg-html-large', mode: 'backfill' as const, contentType: 'text/html' },
      { gen: 'neg-fetch-stage', mode: 'backfill' as const, stage: 'fetch' as const },
    ]
    for (const c of mustRetryCases) {
      const seeded = await seedReadJob(c)
      const claimed = await run.t.mutation(pipe.queue.claimNext, {
        generation: c.gen,
      })
      expect(claimed?.jobId).toBe(seeded.jobId)
      vi.setSystemTime(Date.now() + LEASE_MS + 1_000)
      await run.t.mutation(pipe.queue.planDue, { generation: c.gen })
      const job = await run.t.run((ctx) => ctx.db.get('pipelineJobs', seeded.jobId))
      expect(job?.state, `expected ${c.gen} to retry`).toBe('queued')
      expect(job?.reason, `expected ${c.gen} reason lease_expired`).toBe('lease_expired')
    }

    // Operator-paused large history PDF MUST NOT be held
    const paused = await seedReadJob({
      gen: 'neg-operator-paused',
      mode: 'backfill',
      operatorPaused: true,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'neg-operator-paused' })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', paused.jobId)))?.state,
    ).toBe('queued')

    // Reopened job with an operator-attached OCR archive MUST NOT auto-hold on timeout
    const ocrBlob = await run.t.run((ctx) =>
      ctx.storage.store(new Blob(['{}'], { type: 'application/json' })),
    )
    const withOcr = await seedReadJob({
      gen: 'neg-ocr-attached',
      mode: 'backfill',
      previouslyExpired: true,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'neg-ocr-attached' })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', withOcr.jobId)))?.state,
    ).toBe('held')
    await run.t.mutation(pipe.queue.retry, {
      generation: 'neg-ocr-attached',
      jobId: withOcr.jobId,
      ocrStorageId: ocrBlob,
    })
    const ocrTicket = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'neg-ocr-attached',
    })
    expect(ocrTicket?.jobId).toBe(withOcr.jobId)
    vi.setSystemTime(Date.now() + LEASE_MS + 1_000)
    await run.t.mutation(pipe.queue.planDue, { generation: 'neg-ocr-attached' })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', withOcr.jobId)))?.state,
    ).toBe('queued')
  })

  test('extends large history PDF timeout hold to shadow only for expired identical PDFs previously held in sealed reuseFromGeneration', async () => {
    const run = setup()
    const storageId = await run.t.run((ctx) =>
      ctx.storage.store(new Blob(['%PDF-1.4\n%stub'], { type: 'application/pdf' })),
    )
    const MATCH_DIGEST = 'b'.repeat(64)
    const OTHER_DIGEST = 'c'.repeat(64)
    const MATCH_BYTES = LARGE_HISTORY_PDF_BYTES + 4 * 1024 * 1024

    // Seed a sealed backfill generation with one large_history_pdf_timeout held PDF
    // and one PDF held for a different reason ('blocked_pages').
    const sealedGen = 'bf-sealed-origin'
    await run.t.mutation(pipe.queue.start, {
      generation: sealedGen,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay: '2026-12-17',
      paidUpcomingOnly: true,
    })
    await run.t.run(async (ctx) => {
      const ts = Date.now()
      const listing = await ctx.db
        .query('pipelineListings')
        .withIndex('by_generation_and_listingKey', (q) =>
          q.eq('generation', sealedGen).eq('listingKey', listingKey),
        )
        .unique()
      const scanId = await ctx.db.insert('pipelineScans', {
        generation: sealedGen,
        listingKey,
        sourceSlug,
        startedAt: ts - 120_000,
        checkedAt: ts - 90_000,
        finishedAt: ts - 60_000,
        found: 2,
        excluded: 0,
        unchanged: 0,
        versions: 2,
        pages: 0,
        items: 0,
        verified: 0,
        archived: 0,
        pending: 0,
        held: 2,
        failed: 0,
      })
      await ctx.db.patch('pipelineListings', listing!._id, {
        latestScanId: scanId,
        lastAttemptAt: ts - 120_000,
        lastSuccessAt: ts - 90_000,
        lastProblem: 'incomplete_review',
        nextAt: Number.MAX_SAFE_INTEGER,
      })

      async function insertSealedHeld(
        key: string,
        digest: string,
        reason: string,
      ) {
        const targetId = await ctx.db.insert('pipelineTargets', {
          generation: sealedGen,
          sourceSlug,
          recordKey: `rec-${key}`,
          bodyKey: `body-${key}`,
          url: `https://lpsc.louisiana.gov/docs/${key}.pdf`,
          lastSeenAt: ts,
          firstSeenAt: ts,
        })
        const versionId = await ctx.db.insert('pipelineVersions', {
          generation: sealedGen,
          sourceSlug,
          targetId,
          versionKey: `vk-${key}`,
          digest,
          fetchedAt: ts,
          storageId,
          contentType: 'application/pdf',
          bytes: MATCH_BYTES,
          url: `https://lpsc.louisiana.gov/docs/${key}.pdf`,
          finalUrl: `https://lpsc.louisiana.gov/docs/${key}.pdf`,
          title: '2026 Annual Operating Budget (PDF)',
          recordKind: 'other',
          selection: 'undated',
        })
        await ctx.db.patch('pipelineTargets', targetId, {
          currentVersionId: versionId,
        })
        await ctx.db.insert('pipelineJobs', {
          generation: sealedGen,
          sourceSlug,
          scanId,
          stage: 'read',
          lane: 'history',
          state: 'held',
          targetId,
          versionId,
          dueAt: ts - 60_000,
          createdAt: ts - 120_000,
          updatedAt: ts - 60_000,
          attempts: 1,
          reason,
        })
      }

      await insertSealedHeld(
        'timed-out',
        MATCH_DIGEST,
        LARGE_HISTORY_PDF_TIMEOUT_REASON,
      )
      await insertSealedHeld('other-hold', OTHER_DIGEST, 'blocked_pages')
    })
    await run.t.mutation(pipe.queue.setState, {
      generation: sealedGen,
      state: 'sealed',
    })

    // Also seed an UNSEALED backfill generation with the same digest to confirm
    // shadow requires the reuse generation to be sealed.
    const unsealedGen = 'bf-unsealed-origin'
    await run.t.mutation(pipe.queue.start, {
      generation: unsealedGen,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay: '2026-12-17',
    })
    await run.t.run(async (ctx) => {
      const ts = Date.now()
      const listing = await ctx.db
        .query('pipelineListings')
        .withIndex('by_generation_and_listingKey', (q) =>
          q.eq('generation', unsealedGen).eq('listingKey', listingKey),
        )
        .unique()
      const scanId = await ctx.db.insert('pipelineScans', {
        generation: unsealedGen,
        listingKey,
        sourceSlug,
        startedAt: ts - 60_000,
        checkedAt: ts - 30_000,
        found: 1,
        excluded: 0,
        unchanged: 0,
        versions: 1,
        pages: 0,
        items: 0,
        verified: 0,
        archived: 0,
        pending: 0,
        held: 1,
        failed: 0,
      })
      await ctx.db.patch('pipelineListings', listing!._id, {
        latestScanId: scanId,
        nextAt: Number.MAX_SAFE_INTEGER,
      })
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: unsealedGen,
        sourceSlug,
        recordKey: 'rec-unsealed',
        bodyKey: 'body-unsealed',
        url: 'https://lpsc.louisiana.gov/docs/unsealed.pdf',
        lastSeenAt: ts,
        firstSeenAt: ts,
      })
      const versionId = await ctx.db.insert('pipelineVersions', {
        generation: unsealedGen,
        sourceSlug,
        targetId,
        versionKey: 'vk-unsealed',
        digest: MATCH_DIGEST,
        fetchedAt: ts,
        storageId,
        contentType: 'application/pdf',
        bytes: MATCH_BYTES,
        url: 'https://lpsc.louisiana.gov/docs/unsealed.pdf',
        finalUrl: 'https://lpsc.louisiana.gov/docs/unsealed.pdf',
        title: '2026 Annual Operating Budget (PDF)',
        recordKind: 'other',
        selection: 'undated',
      })
      await ctx.db.insert('pipelineJobs', {
        generation: unsealedGen,
        sourceSlug,
        scanId,
        stage: 'read',
        lane: 'history',
        state: 'held',
        targetId,
        versionId,
        dueAt: ts - 30_000,
        createdAt: ts - 60_000,
        updatedAt: ts - 30_000,
        attempts: 1,
        reason: LARGE_HISTORY_PDF_TIMEOUT_REASON,
      })
    })

    async function seedShadowRead(opts: {
      gen: string
      reuseFromGeneration?: string
      digest?: string
      bytes?: number
      lane?: 'history' | 'current' | 'notice'
      selection?: 'undated' | 'context' | 'current' | 'upcoming'
      includeUndatedPaid?: boolean
      withPartialReading?: boolean
      previouslyExpired?: boolean
      withOcr?: boolean
    }) {
      await run.t.mutation(pipe.queue.start, {
        generation: opts.gen,
        sourceSlugs: [sourceSlug],
        mode: 'shadow',
        asOfDay: '2026-12-17',
        paidSinceDay: '2026-12-18',
        ...(opts.reuseFromGeneration && {
          reuseFromGeneration: opts.reuseFromGeneration,
        }),
        ...(opts.includeUndatedPaid && { includeUndatedPaid: true }),
      })
      const ocrStorageId = opts.withOcr
        ? await run.t.run((ctx) =>
            ctx.storage.store(new Blob(['{}'], { type: 'application/json' })),
          )
        : undefined
      return run.t.run(async (ctx) => {
        const ts = Date.now()
        const listing = await ctx.db
          .query('pipelineListings')
          .withIndex('by_generation_and_listingKey', (q) =>
            q.eq('generation', opts.gen).eq('listingKey', listingKey),
          )
          .unique()
        const scanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          listingKey,
          sourceSlug,
          startedAt: ts - 60_000,
          checkedAt: ts - 30_000,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 1,
          pages: 0,
          items: 0,
          verified: 0,
          archived: 0,
          pending: 1,
          held: 0,
          failed: 0,
        })
        await ctx.db.patch('pipelineListings', listing!._id, {
          latestScanId: scanId,
          lastAttemptAt: ts - 60_000,
          lastSuccessAt: ts - 30_000,
          nextAt: Number.MAX_SAFE_INTEGER,
        })
        const targetId = await ctx.db.insert('pipelineTargets', {
          generation: opts.gen,
          sourceSlug,
          recordKey: `rec-${opts.gen}`,
          bodyKey: `body-${opts.gen}`,
          url: 'https://lpsc.louisiana.gov/docs/budget-2026.pdf',
          lastSeenAt: ts,
          firstSeenAt: ts,
        })
        const versionId = await ctx.db.insert('pipelineVersions', {
          generation: opts.gen,
          sourceSlug,
          targetId,
          versionKey: `vk-${opts.gen}`,
          digest: opts.digest ?? MATCH_DIGEST,
          fetchedAt: ts,
          storageId,
          contentType: 'application/pdf',
          bytes: opts.bytes ?? MATCH_BYTES,
          url: 'https://lpsc.louisiana.gov/docs/budget-2026.pdf',
          finalUrl: 'https://lpsc.louisiana.gov/docs/budget-2026.pdf',
          title: '2026 Annual Operating Budget (PDF)',
          recordKind: 'other',
          selection: opts.selection ?? 'undated',
        })
        await ctx.db.patch('pipelineTargets', targetId, {
          currentVersionId: versionId,
        })
        if (opts.withPartialReading) {
          await ctx.db.insert('pipelineReadings', {
            generation: opts.gen,
            versionId,
            readerVersion: 'packet-2026-12-17.1',
            startedAt: ts - 10_000,
            totalPages: 400,
            totalItems: 50,
            pages: 16,
            items: 0,
            complete: false,
            queuedThrough: 0,
            issues: [],
          })
        }
        const jobId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug,
          scanId,
          stage: 'read',
          lane: opts.lane ?? 'history',
          state: 'queued',
          targetId,
          versionId,
          ...(ocrStorageId && { ocrStorageId }),
          dueAt: ts - 1_000,
          createdAt: ts - 60_000,
          updatedAt: ts - 1_000,
          attempts: opts.previouslyExpired ? 1 : 0,
          ...(opts.previouslyExpired && { reason: 'lease_expired' }),
        })
        if (opts.previouslyExpired) {
          await ctx.db.insert('pipelineAttempts', {
            jobId,
            claimToken: `prev-${opts.gen}`,
            startedAt: ts - LEASE_MS - 10_000,
            finishedAt: ts - 5_000,
            outcome: 'expired',
            reason: 'lease_expired',
          })
        }
        return { jobId, scanId, targetId, versionId, listingId: listing!._id }
      })
    }

    // 1. Positive: active expiry in shadow matching sealed reuseFromGeneration holds cleanly & is retryable
    const match = await seedShadowRead({
      gen: 'sh-match-active',
      reuseFromGeneration: sealedGen,
    })
    // Unattempted job is NOT skipped
    await run.t.mutation(pipe.queue.planDue, { generation: 'sh-match-active' })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', match.jobId)))?.state,
    ).toBe('queued')

    const claimed = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'sh-match-active',
    })
    expect(claimed?.jobId).toBe(match.jobId)
    vi.setSystemTime(Date.now() + LEASE_MS + 1_000)
    await run.t.mutation(pipe.queue.planDue, { generation: 'sh-match-active' })
    const heldState = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', match.jobId),
      scan: await ctx.db.get('pipelineScans', match.scanId),
      listing: await ctx.db.get('pipelineListings', match.listingId),
      target: await ctx.db.get('pipelineTargets', match.targetId),
      version: await ctx.db.get('pipelineVersions', match.versionId),
    }))
    expect(heldState.job?.state).toBe('held')
    expect(heldState.job?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(heldState.scan?.pending).toBe(0)
    expect(heldState.scan?.held).toBe(1)
    expect(heldState.scan?.pages).toBe(0)
    expect(heldState.scan?.items).toBe(0)
    expect(heldState.scan?.archived).toBe(0)
    expect(heldState.listing?.lastProblem).toBe('incomplete_review')
    expect(heldState.listing?.lastCompleteAt).toBeUndefined()
    expect(heldState.version?.storageId).toBe(storageId)
    expect(heldState.target?.currentReadingId).toBeUndefined()

    // Retryable via queue.retry
    await run.t.mutation(pipe.queue.retry, {
      generation: 'sh-match-active',
      jobId: match.jobId,
    })
    await run.t.mutation(pipe.queue.planDue, { generation: 'sh-match-active' })
    const retried = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', match.jobId),
      scan: await ctx.db.get('pipelineScans', match.scanId),
    }))
    expect(retried.job?.state).toBe('queued')
    expect(retried.job?.attempts).toBe(0)
    expect(retried.scan?.pending).toBe(1)
    expect(retried.scan?.held).toBe(0)

    // 2. Positive: existing queued lease_expired job in shadow is held on planDue
    const queuedPrev = await seedShadowRead({
      gen: 'sh-match-queued-expired',
      reuseFromGeneration: sealedGen,
      previouslyExpired: true,
    })
    await run.t.mutation(pipe.queue.planDue, {
      generation: 'sh-match-queued-expired',
    })
    const prevAfter = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', queuedPrev.jobId),
      scan: await ctx.db.get('pipelineScans', queuedPrev.scanId),
    }))
    expect(prevAfter.job?.state).toBe('held')
    expect(prevAfter.job?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(prevAfter.scan?.pending).toBe(0)
    expect(prevAfter.scan?.held).toBe(1)

    // 3. Negative cases: ALL of these MUST retry (state: 'queued', reason: 'lease_expired')
    const shadowMustRetry = [
      // Changed bytes: different digest
      { gen: 'sh-neg-changed-digest', reuseFromGeneration: sealedGen, digest: 'd'.repeat(64) },
      // Changed bytes: same digest test with different byte count
      { gen: 'sh-neg-changed-bytes', reuseFromGeneration: sealedGen, bytes: MATCH_BYTES + 1 },
      // No prior timeout hold (held for blocked_pages, not large_history_pdf_timeout)
      { gen: 'sh-neg-other-hold', reuseFromGeneration: sealedGen, digest: OTHER_DIGEST },
      // Reuse generation not sealed
      { gen: 'sh-neg-unsealed-origin', reuseFromGeneration: unsealedGen },
      // No reuseFromGeneration configured
      { gen: 'sh-neg-no-reuse' },
      // OCR attached
      { gen: 'sh-neg-ocr', reuseFromGeneration: sealedGen, withOcr: true },
      // Partial saved progress
      { gen: 'sh-neg-partial', reuseFromGeneration: sealedGen, withPartialReading: true },
      // Current work (not archive-only history)
      { gen: 'sh-neg-current', reuseFromGeneration: sealedGen, lane: 'current' as const, selection: 'current' as const },
      // Paid-eligible undated work
      { gen: 'sh-neg-paid-undated', reuseFromGeneration: sealedGen, includeUndatedPaid: true },
    ]
    for (const c of shadowMustRetry) {
      const seeded = await seedShadowRead(c)
      const ticket = await run.t.mutation(pipe.queue.claimNext, {
        generation: c.gen,
      })
      expect(ticket?.jobId).toBe(seeded.jobId)
      vi.setSystemTime(Date.now() + LEASE_MS + 1_000)
      await run.t.mutation(pipe.queue.planDue, { generation: c.gen })
      const job = await run.t.run((ctx) => ctx.db.get('pipelineJobs', seeded.jobId))
      expect(job?.state, `expected ${c.gen} to retry`).toBe('queued')
      expect(job?.reason, `expected ${c.gen} reason lease_expired`).toBe('lease_expired')
    }
  })

  test('archive.unchanged preserves live large_history_pdf_timeout holds on 304 and same-bytes rescans while allowing manual retry, changed versions, and non-matching reads', async () => {
    const run = setup()
    const { createHash } = await import('node:crypto')
    const urlHash = createHash('sha256')
      .update('https://lpsc.louisiana.gov/docs/budget-unchanged.pdf')
      .digest('hex')
    const bigPdf = new Uint8Array(LARGE_HISTORY_PDF_BYTES + 64)
    bigPdf.set(Buffer.from('%PDF-1.4\n%big-budget-book'))
    const bigDigest = createHash('sha256').update(bigPdf).digest('hex')
    const bigStorageId = await run.t.run((ctx) =>
      ctx.storage.store(new Blob([bigPdf], { type: 'application/pdf' })),
    )
    const changedPdf = new Uint8Array(LARGE_HISTORY_PDF_BYTES + 128)
    changedPdf.set(Buffer.from('%PDF-1.4\n%revised-budget-book'))
    const changedDigest = createHash('sha256').update(changedPdf).digest('hex')
    const changedStorageId = await run.t.run((ctx) =>
      ctx.storage.store(new Blob([changedPdf], { type: 'application/pdf' })),
    )
    const docUrl = 'https://lpsc.louisiana.gov/docs/budget-unchanged.pdf'

    // Seed sealed reuse generation with matching bigDigest held for large_history_pdf_timeout
    const sealedGen = 'bf-sealed-rescan'
    await run.t.mutation(pipe.queue.start, {
      generation: sealedGen,
      sourceSlugs: [sourceSlug],
      mode: 'backfill',
      asOfDay: '2026-12-17',
      paidUpcomingOnly: true,
    })
    await run.t.run(async (ctx) => {
      const ts = Date.now()
      const listing = await ctx.db
        .query('pipelineListings')
        .withIndex('by_generation_and_listingKey', (q) =>
          q.eq('generation', sealedGen).eq('listingKey', listingKey),
        )
        .unique()
      const scanId = await ctx.db.insert('pipelineScans', {
        generation: sealedGen,
        listingKey,
        sourceSlug,
        startedAt: ts - 120_000,
        checkedAt: ts - 90_000,
        finishedAt: ts - 60_000,
        found: 1,
        excluded: 0,
        unchanged: 0,
        versions: 1,
        pages: 0,
        items: 0,
        verified: 0,
        archived: 0,
        pending: 0,
        held: 1,
        failed: 0,
      })
      await ctx.db.patch('pipelineListings', listing!._id, {
        latestScanId: scanId,
        lastAttemptAt: ts - 120_000,
        lastSuccessAt: ts - 90_000,
        lastProblem: 'incomplete_review',
        nextAt: Number.MAX_SAFE_INTEGER,
      })
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: sealedGen,
        sourceSlug,
        recordKey: 'rec-sealed-rescan',
        bodyKey: 'body-sealed-rescan',
        url: docUrl,
        lastSeenAt: ts,
        firstSeenAt: ts,
      })
      const versionId = await ctx.db.insert('pipelineVersions', {
        generation: sealedGen,
        sourceSlug,
        targetId,
        versionKey: 'vk-sealed-rescan',
        digest: bigDigest,
        fetchedAt: ts,
        storageId: bigStorageId,
        contentType: 'application/pdf',
        bytes: bigPdf.byteLength,
        url: docUrl,
        finalUrl: docUrl,
        title: '2026 Annual Operating Budget (PDF)',
        recordKind: 'other',
        selection: 'undated',
      })
      await ctx.db.insert('pipelineJobs', {
        generation: sealedGen,
        sourceSlug,
        scanId,
        stage: 'read',
        lane: 'history',
        state: 'held',
        targetId,
        versionId,
        dueAt: ts - 60_000,
        createdAt: ts - 120_000,
        updatedAt: ts - 60_000,
        attempts: 1,
        reason: LARGE_HISTORY_PDF_TIMEOUT_REASON,
      })
    })
    await run.t.mutation(pipe.queue.setState, {
      generation: sealedGen,
      state: 'sealed',
    })

    async function seedLiveRescan(opts: {
      gen: string
      heldReason?: string
      withPartialReading?: boolean
      includeUndatedPaid?: boolean
      fetchLane?: 'history' | 'current'
    }) {
      await run.t.mutation(pipe.queue.start, {
        generation: opts.gen,
        sourceSlugs: [sourceSlug],
        mode: 'shadow',
        asOfDay: '2026-12-17',
        paidSinceDay: '2026-12-18',
        reuseFromGeneration: sealedGen,
        ...(opts.includeUndatedPaid && { includeUndatedPaid: true }),
      })
      return run.t.run(async (ctx) => {
        const ts = Date.now()
        const listing = await ctx.db
          .query('pipelineListings')
          .withIndex('by_generation_and_listingKey', (q) =>
            q.eq('generation', opts.gen).eq('listingKey', listingKey),
          )
          .unique()
        const firstScanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          listingKey,
          sourceSlug,
          startedAt: ts - 86_400_000,
          checkedAt: ts - 86_390_000,
          finishedAt: ts - 86_380_000,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 1,
          pages: 0,
          items: 0,
          verified: 0,
          archived: 0,
          pending: 0,
          held: 1,
          failed: 0,
        })
        const targetId = await ctx.db.insert('pipelineTargets', {
          generation: opts.gen,
          sourceSlug,
          recordKey: `rec-${opts.gen}`,
          bodyKey: `body-${opts.gen}`,
          url: docUrl,
          etag: '"v1"',
          lastSeenAt: ts,
          firstSeenAt: ts - 86_400_000,
          lastFetchAt: ts - 86_400_000,
          lastFullAt: ts - 86_400_000,
        })
        const versionId = await ctx.db.insert('pipelineVersions', {
          generation: opts.gen,
          sourceSlug,
          targetId,
          versionKey: `vk-${opts.gen}`,
          digest: bigDigest,
          fetchedAt: ts - 86_400_000,
          storageId: bigStorageId,
          contentType: 'application/pdf',
          bytes: bigPdf.byteLength,
          url: docUrl,
          finalUrl: docUrl,
          title: '2026 Annual Operating Budget (PDF)',
          recordKind: 'other',
          selection: 'undated',
        })
        await ctx.db.patch('pipelineTargets', targetId, {
          currentVersionId: versionId,
        })
        const heldReadId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug,
          scanId: firstScanId,
          stage: 'read',
          lane: 'history',
          state: 'held',
          targetId,
          versionId,
          dueAt: ts - 86_380_000,
          createdAt: ts - 86_400_000,
          updatedAt: ts - 86_380_000,
          attempts: 1,
          reason: opts.heldReason ?? LARGE_HISTORY_PDF_TIMEOUT_REASON,
        })
        if (opts.withPartialReading) {
          await ctx.db.insert('pipelineReadings', {
            generation: opts.gen,
            versionId,
            readerVersion: 'packet-2026-12-17.1',
            startedAt: ts - 86_390_000,
            totalPages: 400,
            totalItems: 20,
            pages: 16,
            items: 0,
            complete: false,
            queuedThrough: 0,
            issues: [],
          })
        }
        // Day-2 rescan: new scan + observation + queued fetch job
        const rescanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          listingKey,
          sourceSlug,
          startedAt: ts - 5_000,
          checkedAt: ts - 2_000,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 0,
          pages: 0,
          items: 0,
          verified: 0,
          archived: 0,
          pending: 1,
          held: 0,
          failed: 0,
        })
        await ctx.db.patch('pipelineListings', listing!._id, {
          latestScanId: rescanId,
          lastAttemptAt: ts - 5_000,
          lastSuccessAt: ts - 2_000,
          nextAt: Number.MAX_SAFE_INTEGER,
        })
        const observationId = await ctx.db.insert('pipelineObservations', {
          generation: opts.gen,
          sourceSlug,
          scanId: rescanId,
          targetId,
          observedAt: ts - 2_000,
          url: docUrl,
          urlHash,
          title: '2026 Annual Operating Budget (PDF)',
          recordKind: 'other',
          selection: 'undated',
          status: 'queued',
        })
        const fetchJobId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug,
          scanId: rescanId,
          stage: 'fetch',
          lane: opts.fetchLane ?? 'history',
          state: 'queued',
          targetId,
          observationId,
          dueAt: ts - 1_000,
          createdAt: ts - 2_000,
          updatedAt: ts - 2_000,
          attempts: 0,
        })
        return {
          listingId: listing!._id,
          targetId,
          versionId,
          heldReadId,
          rescanId,
          observationId,
          fetchJobId,
        }
      })
    }

    // 1. 304 Not Modified on unchanged held large history PDF: preserves hold, no new read queued, incomplete coverage honest, manual retry still works
    const case304 = await seedLiveRescan({ gen: 'sh-rescan-304' })
    const t304 = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'sh-rescan-304',
    })
    expect(t304?.jobId).toBe(case304.fetchJobId)
    const r304 = await run.t.mutation(pipe.archive.acceptFetch, {
      ...t304!,
      expectedVersion: case304.versionId,
    })
    expect(r304).toEqual({ accepted: true, stored: false })
    const after304 = await run.t.run(async (ctx) => ({
      jobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) => q.eq('scanId', case304.rescanId))
        .collect(),
      fetchJob: await ctx.db.get('pipelineJobs', case304.fetchJobId),
      obs: await ctx.db.get('pipelineObservations', case304.observationId),
      scan: await ctx.db.get('pipelineScans', case304.rescanId),
      listing: await ctx.db.get('pipelineListings', case304.listingId),
      target: await ctx.db.get('pipelineTargets', case304.targetId),
    }))
    expect(after304.jobs.filter((j) => j.stage === 'read')).toHaveLength(0)
    expect(after304.fetchJob?.state).toBe('held')
    expect(after304.fetchJob?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(after304.obs?.status).toBe('held')
    expect(after304.scan?.unchanged).toBe(1)
    expect(after304.scan?.pending).toBe(0)
    expect(after304.scan?.held).toBe(1)
    expect(after304.scan?.pages).toBe(0)
    expect(after304.listing?.lastProblem).toBe('incomplete_review')
    expect(after304.listing?.lastCompleteAt).toBeUndefined()
    expect(after304.target?.currentReadingId).toBeUndefined()

    // Manual retry on the original held read job still works
    await run.t.mutation(pipe.queue.retry, {
      generation: 'sh-rescan-304',
      jobId: case304.heldReadId,
    })
    expect(
      (await run.t.run((ctx) => ctx.db.get('pipelineJobs', case304.heldReadId)))
        ?.state,
    ).toBe('queued')

    // 2. Same bytes full GET on unchanged held large history PDF: preserves hold, no new read queued, incomplete coverage honest
    const caseSame = await seedLiveRescan({ gen: 'sh-rescan-same-bytes' })
    const tSame = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'sh-rescan-same-bytes',
    })
    const dupUploadId = await run.t.run((ctx) =>
      ctx.storage.store(new Blob([bigPdf], { type: 'application/pdf' })),
    )
    const rSame = await run.t.mutation(pipe.archive.acceptFetch, {
      ...tSame!,
      expectedVersion: caseSame.versionId,
      raw: {
        storageId: dupUploadId,
        contentType: 'application/pdf',
        finalUrl: docUrl,
        bytes: bigPdf.byteLength,
        digest: bigDigest,
      },
      etag: '"v1"',
    })
    expect(rSame).toEqual({ accepted: true, stored: false })
    const afterSame = await run.t.run(async (ctx) => ({
      jobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) => q.eq('scanId', caseSame.rescanId))
        .collect(),
      fetchJob: await ctx.db.get('pipelineJobs', caseSame.fetchJobId),
      scan: await ctx.db.get('pipelineScans', caseSame.rescanId),
      listing: await ctx.db.get('pipelineListings', caseSame.listingId),
    }))
    expect(afterSame.jobs.filter((j) => j.stage === 'read')).toHaveLength(0)
    expect(afterSame.fetchJob?.state).toBe('held')
    expect(afterSame.fetchJob?.reason).toBe(LARGE_HISTORY_PDF_TIMEOUT_REASON)
    expect(afterSame.scan?.unchanged).toBe(1)
    expect(afterSame.scan?.pending).toBe(0)
    expect(afterSame.scan?.held).toBe(1)
    expect(afterSame.listing?.lastProblem).toBe('incomplete_review')
    expect(afterSame.listing?.lastCompleteAt).toBeUndefined()

    // 3. Changed bytes creates a new version and queues a fresh read job
    const caseChanged = await seedLiveRescan({ gen: 'sh-rescan-changed' })
    const tChanged = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'sh-rescan-changed',
    })
    const rChanged = await run.t.mutation(pipe.archive.acceptFetch, {
      ...tChanged!,
      expectedVersion: caseChanged.versionId,
      raw: {
        storageId: changedStorageId,
        contentType: 'application/pdf',
        finalUrl: docUrl,
        bytes: changedPdf.byteLength,
        digest: changedDigest,
      },
      etag: '"v2"',
    })
    expect(rChanged).toEqual({ accepted: true, stored: true })
    const afterChanged = await run.t.run(async (ctx) => ({
      jobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) =>
          q.eq('scanId', caseChanged.rescanId),
        )
        .collect(),
      target: await ctx.db.get('pipelineTargets', caseChanged.targetId),
    }))
    const newReads = afterChanged.jobs.filter((j) => j.stage === 'read')
    expect(newReads).toHaveLength(1)
    expect(newReads[0].state).toBe('queued')
    expect(afterChanged.target?.currentVersionId).not.toBe(caseChanged.versionId)

    // 4. Negative safeguards: non-timeout hold, partial reading, paid-eligible, or current lane MUST still queue fresh read on 304
    for (const neg of [
      { gen: 'sh-rescan-neg-other-reason', heldReason: 'blocked_pages' },
      { gen: 'sh-rescan-neg-partial', withPartialReading: true },
      { gen: 'sh-rescan-neg-paid', includeUndatedPaid: true },
      { gen: 'sh-rescan-neg-current', fetchLane: 'current' as const },
    ]) {
      const seeded = await seedLiveRescan(neg)
      const ticket = await run.t.mutation(pipe.queue.claimNext, {
        generation: neg.gen,
      })
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...ticket!,
        expectedVersion: seeded.versionId,
      })
      const scanJobs = await run.t.run((ctx) =>
        ctx.db
          .query('pipelineJobs')
          .withIndex('by_scanId_and_state', (q) => q.eq('scanId', seeded.rescanId))
          .collect(),
      )
      const queuedReads = scanJobs.filter(
        (j) => j.stage === 'read' && j.state === 'queued',
      )
      expect(queuedReads, `expected ${neg.gen} to queue read`).toHaveLength(1)
    }
  })

  test('future-dated minutes cannot qualify as upcoming across archive, followup (304, same bytes, changed bytes, unresolved promotion), or spend boundary, while legitimate changed followups still process', async () => {
    const run = setup()
    const todayDay = chicagoDay(Date.now())
    const gen = 'live-future-minutes-guard'

    // 1. Direct policy unit checks
    expect(
      selectForBackfill(
        {
          url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
          title: 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)',
          recordKind: 'minutes',
          publishedDate: '2027-10-14',
        },
        todayDay,
      ),
    ).toBe('undated')
    expect(
      paidEligibilityHold(
        {
          recordKind: 'minutes',
          publishedDate: '2027-10-14',
          selection: 'upcoming',
        },
        { paidSinceDay: todayDay },
        { unresolved: true, isFollowup: true, asOfDay: todayDay },
      ),
    ).toBe('undated_archive_only')
    expect(
      paidEligibilityHold(
        {
          recordKind: 'minutes',
          publishedDate: '2027-10-14',
          selection: 'upcoming',
        },
        { paidUpcomingOnly: true },
        { asOfDay: todayDay },
      ),
    ).toBe('upcoming_only_archive')
    expect(
      paidEligibilityHold(
        {
          recordKind: 'minutes',
          publishedDate: '2027-10-14',
          selection: 'upcoming',
        },
        { paidSinceDay: todayDay },
        { unresolved: true, isFollowup: true },
      ),
    ).toBe('undated_archive_only')
    // Positive controls: current minutes dated today & upcoming agendas remain eligible
    expect(
      paidEligibilityHold(
        {
          recordKind: 'minutes',
          meetingDay: todayDay,
          publishedDate: todayDay,
          selection: 'current',
        },
        { paidSinceDay: todayDay },
        { isFollowup: true, asOfDay: todayDay },
      ),
    ).toBeNull()
    expect(
      paidEligibilityHold(
        {
          recordKind: 'agenda',
          meetingDay: '2027-01-25',
          publishedDate: '2027-01-25',
          selection: 'upcoming',
        },
        { paidSinceDay: todayDay },
        { asOfDay: todayDay },
      ),
    ).toBeNull()

    // 2. End-to-end production reproduction: already-stored upcoming future-dated minutes,
    // already-queued model jobs, AND a queued followup fetch for the same minutes.
    await run.t.mutation(pipe.queue.start, {
      generation: gen,
      sourceSlugs: ['port-manchac'],
      mode: 'shadow',
      asOfDay: todayDay,
      backfillWindowDays: 3,
      paidSinceDay: todayDay,
    })
    await run.t.run(async (ctx) => {
      await ctx.db.insert('aiSpendingAllowances', {
        scope: 'sources',
        enabled: true,
        chargedMicros: 0,
        allowanceMicros: 30_000_000,
        expiresAt: Date.now() + 30 * 86_400_000,
        updatedAt: Date.now(),
      })
    })
    await run.t.mutation(pipe.modelLedger.authorize, {
      generation: gen,
      enabled: true,
      mode: 'monitor',
      expiresAt: Date.now() + 30 * 86_400_000,
      totalMicros: 3_500_000,
      packetMicros: 1_000_000,
      parishMicros: 1_500_000,
      liveReserveMicros: 100_000,
    })
    await run.t.mutation(pipe.queue.setState, {
      generation: gen,
      state: 'running',
      allowPaid: true,
    })

    const { createHash } = await import('node:crypto')
    const sha256Hex = (data: Uint8Array) =>
      createHash('sha256').update(data).digest('hex')
    const pmUrl =
      'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf'
    const rawV1 = new TextEncoder().encode(TEST_DOCUMENT_TEXT)
    const digestV1 = sha256Hex(rawV1)
    const rawV2 = new TextEncoder().encode(
      TEST_DOCUMENT_TEXT + '\nUpdated addendum line.',
    )
    const digestV2 = sha256Hex(rawV2)

    const seeded = await run.t.run(async (ctx) => {
      const ts = Date.now()
      const storageV1 = await ctx.storage.store(
        new Blob([rawV1], { type: 'text/plain' }),
      )
      const storageV2 = await ctx.storage.store(
        new Blob([rawV2], { type: 'text/plain' }),
      )
      const scanId = await ctx.db.insert('pipelineScans', {
        generation: gen,
        sourceSlug: 'port-manchac',
        listingKey: 'port-manchac:1',
        startedAt: ts,
        checkedAt: ts,
        found: 1,
        excluded: 0,
        unchanged: 0,
        versions: 1,
        pages: 1,
        items: 1,
        pending: 1,
        archived: 0,
        verified: 0,
        held: 0,
        failed: 0,
      })
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: gen,
        sourceSlug: 'port-manchac',
        recordKey: 'pm-oct-2026',
        bodyKey: 'port-manchac',
        url: pmUrl,
        etag: '"pm-v1"',
        unresolved: true,
        firstSeenAt: ts,
        lastSeenAt: ts,
      })
      const versionId = await ctx.db.insert('pipelineVersions', {
        generation: gen,
        sourceSlug: 'port-manchac',
        targetId,
        versionKey: 'pm-ver-1',
        url: pmUrl,
        finalUrl: pmUrl,
        title: 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)',
        recordKind: 'minutes',
        publishedDate: '2027-10-14',
        selection: 'upcoming',
        digest: digestV1,
        storageId: storageV1,
        contentType: 'text/plain',
        bytes: rawV1.byteLength,
        fetchedAt: ts,
      })
      const readingId = await ctx.db.insert('pipelineReadings', {
        generation: gen,
        versionId,
        readerVersion: READER_VERSION,
        startedAt: ts,
        complete: true,
        totalPages: 1,
        pages: 1,
        totalItems: 1,
        items: 1,
        queuedThrough: 1,
        issues: [],
        sealedAt: ts,
      })
      const itemId = await ctx.db.insert('pipelineItems', {
        generation: gen,
        readingId,
        ordinal: 1,
        label: 'Item 1',
        kind: 'item',
        itemKey: 'pm-item-1',
        fingerprint: 'pm-fp-1',
        status: 'ready',
        disposition: 'pending',
        evidence: TEST_DOCUMENT_TEXT,
        itemText: TEST_DOCUMENT_TEXT,
        digest: sha256Hex(new TextEncoder().encode(TEST_DOCUMENT_TEXT)),
        spans: [
          {
            page: 1,
            start: 0,
            end: TEST_DOCUMENT_TEXT.length,
            role: 'item',
          },
        ],
        issues: [],
      })
      await ctx.db.patch('pipelineTargets', targetId, {
        currentVersionId: versionId,
        currentReadingId: readingId,
      })
      const modelJobId = await ctx.db.insert('pipelineJobs', {
        generation: gen,
        sourceSlug: 'port-manchac',
        scanId,
        stage: 'model',
        lane: 'notice',
        state: 'queued',
        targetId,
        versionId,
        itemId,
        attempts: 0,
        dueAt: ts,
        createdAt: ts,
        updatedAt: ts,
      })
      return {
        scanId,
        targetId,
        versionId,
        readingId,
        itemId,
        modelJobId,
        storageV1,
        storageV2,
      }
    })

    // 2a. archiveQueuedNonUpcoming archives the queued model job at $0
    const arch = await run.t.mutation(pipe.queue.archiveQueuedNonUpcoming, {
      generation: gen,
    })
    expect(arch.archived).toBe(1)
    const afterArch = await run.t.run(async (ctx) => ({
      job: await ctx.db.get('pipelineJobs', seeded.modelJobId),
      item: await ctx.db.get('pipelineItems', seeded.itemId),
    }))
    expect(afterArch.job?.state).toBe('done')
    expect(afterArch.job?.reason).toBe('undated_archive_only')
    expect(afterArch.item?.disposition).toBe('archived')
    expect(afterArch.item?.status).toBe('ready')

    // Helper to stage a queued followup fetch for the same pre-fix upcoming observation
    const enqueueFollowupFetch = async () =>
      await run.t.run(async (ctx) => {
        const ts = Date.now()
        const fScanId = await ctx.db.insert('pipelineScans', {
          generation: gen,
          sourceSlug: 'port-manchac',
          listingKey: 'port-manchac:1',
          startedAt: ts,
          checkedAt: ts,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 0,
          pages: 0,
          items: 0,
          pending: 1,
          archived: 0,
          verified: 0,
          held: 0,
          failed: 0,
        })
        const obsId = await ctx.db.insert('pipelineObservations', {
          generation: gen,
          sourceSlug: 'port-manchac',
          scanId: fScanId,
          targetId: seeded.targetId,
          url: pmUrl,
          urlHash: sha256Hex(new TextEncoder().encode(pmUrl)),
          title: 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)',
          recordKind: 'minutes',
          publishedDate: '2027-10-14',
          selection: 'upcoming',
          status: 'queued',
          observedAt: ts,
        })
        await ctx.db.insert('pipelineJobs', {
          generation: gen,
          sourceSlug: 'port-manchac',
          scanId: fScanId,
          stage: 'fetch',
          lane: 'followup',
          state: 'queued',
          targetId: seeded.targetId,
          observationId: obsId,
          attempts: 0,
          dueAt: ts,
          createdAt: ts,
          updatedAt: ts,
        })
        return fScanId
      })

    // 2b. Queued followup fetch returning HTTP 304 (unchanged) with target.unresolved=true:
    // must NOT promote version or reopen archived items or enqueue any model jobs
    await enqueueFollowupFetch()
    const t304 = await run.t.mutation(pipe.queue.claimNext, { generation: gen })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...t304!,
        expectedVersion: seeded.versionId,
      }),
    ).toEqual({ accepted: true, stored: false })
    const after304 = await run.t.run(async (ctx) => ({
      item: await ctx.db.get('pipelineItems', seeded.itemId),
      version: await ctx.db.get('pipelineVersions', seeded.versionId),
      modelJobs: (await ctx.db.query('pipelineJobs').collect()).filter(
        (j) =>
          j.generation === gen &&
          j.stage === 'model' &&
          j.state === 'queued',
      ),
    }))
    expect(after304.item?.disposition).toBe('archived')
    expect(after304.version?.selection).toBe('upcoming') // NOT promoted to 'unresolved'
    expect(after304.modelJobs).toHaveLength(0)

    // 2c. Queued followup fetch returning same bytes with target.unresolved=true:
    // must NOT promote or enqueue any model jobs
    await enqueueFollowupFetch()
    const tSame = await run.t.mutation(pipe.queue.claimNext, { generation: gen })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...tSame!,
        expectedVersion: seeded.versionId,
        raw: {
          storageId: seeded.storageV1,
          contentType: 'text/plain',
          finalUrl: pmUrl,
          bytes: rawV1.byteLength,
          digest: digestV1,
        },
        etag: '"pm-v1"',
      }),
    ).toEqual({ accepted: true, stored: false })
    const afterSame = await run.t.run(async (ctx) =>
      (await ctx.db.query('pipelineJobs').collect()).filter(
        (j) =>
          j.generation === gen &&
          j.stage === 'model' &&
          j.state === 'queued',
      ),
    )
    expect(afterSame).toHaveLength(0)

    // 2d. Queued followup fetch returning changed bytes on the pre-fix stale observation:
    // creates non-'upcoming' version, reads & archives items at $0, queues ZERO model jobs
    await enqueueFollowupFetch()
    const tChanged = await run.t.mutation(pipe.queue.claimNext, {
      generation: gen,
    })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...tChanged!,
        expectedVersion: seeded.versionId,
        raw: {
          storageId: seeded.storageV2,
          contentType: 'text/plain',
          finalUrl: pmUrl,
          bytes: rawV2.byteLength,
          digest: digestV2,
        },
        etag: '"pm-v2"',
      }),
    ).toEqual({ accepted: true, stored: true })
    // Process the queued read job for the changed bytes
    const readTicket = await run.t.mutation(pipe.queue.claimNext, {
      generation: gen,
    })
    expect(await run.t.action(pipe.worker.process, readTicket!)).toBe(true)
    const afterChanged = await run.t.run(async (ctx) => {
      const target = await ctx.db.get('pipelineTargets', seeded.targetId)
      const latestVersion = target?.currentVersionId
        ? await ctx.db.get('pipelineVersions', target.currentVersionId)
        : null
      const jobs = (await ctx.db.query('pipelineJobs').collect()).filter(
        (j) => j.generation === gen && j.stage === 'model' && j.state === 'queued',
      )
      return { latestVersion, jobs }
    })
    expect(afterChanged.latestVersion?.selection).not.toBe('upcoming')
    expect(afterChanged.jobs).toHaveLength(0)

    // 2e. Positive control: legitimate followup fetch with changed bytes on current minutes (todayDay)
    // DOES enqueue model jobs normally
    const legitUrl =
      'https://portmanchac.com/wp-content/uploads/2026/12/MINUTES-LEGIT-TODAY.txt'
    const legitScanId = await run.t.mutation(pipe.archive.stage, {
      generation: gen,
      listingKey: 'port-manchac:1',
      document: {
        url: legitUrl,
        title: `Minutes ${todayDay}`,
        publishedDate: todayDay,
        meetingDay: todayDay,
        postedDay: todayDay,
        recordKind: 'minutes',
      },
    })
    await run.t.run(async (ctx) => {
      const jobs = await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) => q.eq('scanId', legitScanId))
        .collect()
      for (const j of jobs) {
        await ctx.db.patch('pipelineJobs', j._id, { lane: 'followup' })
      }
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (targetUrl: string) => {
        if (targetUrl === legitUrl) {
          return new Response(TEST_DOCUMENT_TEXT, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          })
        }
        throw new Error('Unexpected fetch: ' + targetUrl)
      }),
    )
    // Run fetch + read for the legitimate changed followup
    expect(await run.t.action(pipe.worker.step, { generation: gen })).toBe(true)
    expect(await run.t.action(pipe.worker.step, { generation: gen })).toBe(true)
    const legitQueuedModels = await run.t.run(async (ctx) =>
      (await ctx.db.query('pipelineJobs').collect()).filter(
        (j) =>
          j.generation === gen &&
          j.scanId === legitScanId &&
          j.stage === 'model' &&
          j.state === 'queued',
      ),
    )
    expect(legitQueuedModels.length).toBeGreaterThan(0)

    // 2f. Spend boundary (aiSpendingLedger.reserve / liveClaim) rejects a direct claim
    // on the future-dated minutes version even if a job is forced to 'running'
    const forced = await run.t.run(async (ctx) => {
      const ts = Date.now()
      const claimToken = 'direct-future-minutes-claim'
      await ctx.db.patch('pipelineItems', seeded.itemId, {
        disposition: 'pending',
        reason: undefined,
      })
      await ctx.db.patch('pipelineTargets', seeded.targetId, {
        currentVersionId: seeded.versionId,
        currentReadingId: seeded.readingId,
      })
      const forcedJobId = await ctx.db.insert('pipelineJobs', {
        generation: gen,
        sourceSlug: 'port-manchac',
        scanId: seeded.scanId,
        stage: 'model',
        lane: 'followup',
        state: 'running',
        targetId: seeded.targetId,
        versionId: seeded.versionId,
        itemId: seeded.itemId,
        attempts: 1,
        dueAt: ts,
        createdAt: ts,
        updatedAt: ts,
        claimToken,
        expiresAt: ts + LEASE_MS,
      })
      return { forcedJobId, claimToken }
    })
    const { sha256HexOfText } = await import('../lib/hashing')
    const bindHash = await bindingDigest({
      title: 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)',
      url: pmUrl,
      publishedDate: '2027-10-14',
      recordKind: 'minutes',
      itemText: TEST_DOCUMENT_TEXT,
      itemFingerprint: 'pm-fp-1',
      forceExtract: true,
      text: TEST_DOCUMENT_TEXT,
    })
    await expect(
      run.t.mutation(internal.ai.spendingLedger.reserve, {
        scope: 'sources',
        role: 'MODEL_DECISION',
        purpose: 'document_triage',
        route: 'direct_gemini',
        requestedModel: 'google/gemini-2.5-flash',
        micros: 1_000,
        pipeline: {
          generation: gen,
          jobId: forced.forcedJobId,
          claimToken: forced.claimToken,
          itemKey: 'pm-item-1',
          versionKey: 'pm-ver-1',
          sourceSlug: 'port-manchac',
          jurisdictionSlug: 'tangipahoa-parish',
          readerVersion: READER_VERSION,
          packetKey: await sha256HexOfText(
            JSON.stringify(['port-manchac', pmUrl]),
          ),
          evidenceDigest: sha256Hex(new TextEncoder().encode(TEST_DOCUMENT_TEXT)),
          bindingDigest: bindHash,
          promptDigest: 'c'.repeat(64),
          fingerprint: 'pm-fp-1',
          callKey: 'e'.repeat(64),
          wireDigest: 'f'.repeat(64),
          wireModel: 'gemini-2.5-flash',
          stage: 'extraction',
        },
      }),
    ).rejects.toThrow(/Paid processing is off|lost its claim/)
  })

  test('correctRecordDay fixes future-dated minutes in active release while preserving URL, evidence, and ranking', async () => {
    const run = setup()
    const todayDay = chicagoDay(Date.now())
    const gen = 'prod-dec1-v3'
    const slug =
      'decision-0440ffa4be8c8aa9d7d0dea032de13a0c2d30d2255d645f58a6010b180c2f662'

    const { openPubId, closedPubId } = await run.t.run(async (ctx) => {
      const ts = Date.now()
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: gen,
        sourceSlug: 'port-manchac',
        recordKey: 'pm-rec',
        bodyKey: 'port-manchac',
        url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
        firstSeenAt: ts,
        lastSeenAt: ts,
      })
      const storageId = await ctx.storage.store(
        new Blob(['test'], { type: 'text/plain' }),
      )
      const versionId = await ctx.db.insert('pipelineVersions', {
        generation: gen,
        sourceSlug: 'port-manchac',
        targetId,
        versionKey: 'pm-v',
        url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
        finalUrl:
          'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
        title: 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)',
        recordKind: 'minutes',
        publishedDate: '2027-10-14',
        selection: 'upcoming',
        digest: 'digest-pm',
        storageId,
        contentType: 'application/pdf',
        bytes: 4,
        fetchedAt: ts,
      })
      const readingId = await ctx.db.insert('pipelineReadings', {
        generation: gen,
        versionId,
        readerVersion: READER_VERSION,
        startedAt: ts,
        complete: true,
        totalPages: 1,
        pages: 1,
        totalItems: 1,
        items: 1,
        queuedThrough: 1,
        issues: [],
        sealedAt: ts,
      })
      const itemId = await ctx.db.insert('pipelineItems', {
        generation: gen,
        readingId,
        ordinal: 1,
        label: 'Item 1',
        kind: 'item',
        itemKey: 'item-1',
        fingerprint: 'fp-1',
        status: 'ready',
        disposition: 'verified',
        evidence: 'REGULAR MEETING WEDNESDAY, OCTOBER 14, 2026 9:00AM',
        itemText: 'REGULAR MEETING WEDNESDAY, OCTOBER 14, 2026 9:00AM',
        digest: 'ev-digest',
        spans: [
          {
            page: 1,
            start: 0,
            end: 48,
            role: 'item',
          },
        ],
        issues: [],
      })
      const draftId = await ctx.db.insert('pipelineDrafts', {
        generation: gen,
        mode: 'backfill',
        itemId,
        versionId,
        matterKey: '0440ffa4be8c8aa9d7d0dea032de13a0c2d30d2255d645f58a6010b180c2f662',
        eventKey: 'bd146287d2a31f19f8d05a0ce35d508dca14c7ff74e6dfb5344987de14f8020c',
        jurisdictionSlug: 'tangipahoa-parish',
        status: 'verified',
        verifiedAt: ts,
        searchText: 'Port drainage and paving hit 60% design',
        receipt: {
          jurisdictionSlug: 'tangipahoa-parish',
          category: 'coastal_infra',
          headline: 'Port drainage and paving hit 60% design',
          plainEnglishSummary:
            'On October 14, 2026, GIS Engineering updated the port.',
          tldrBullets: ['60% design complete'],
          moneyImpact: { summary: 'No dollar amount stated.' },
          whoIsAffected: 'Port commission and tenant.',
          status: 'ongoing',
          nextDeadline: { action: 'Cost estimate due at next meeting' },
          citizenHeatScore: 58,
          heatSignals: ['infrastructure_project'],
          heatReason: 'Drainage and fire suppression project.',
          heatModelScore: 58,
          heatModelSignals: ['infrastructure_project'],
          videoBrief: { hook: 'Port drainage update', beats: [] },
          reviewState: 'verified',
          extractionModel: 'test',
          reviewModel: 'test',
          reviewNotes: 'ok',
          promptVersions: { extraction: 'v1', review: 'v1' },
          searchText: 'Port drainage and paving hit 60% design',
          citations: [
            {
              url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
              pageOrSection: 'Page 2',
              quote: '60% design',
            },
          ],
        },
      })
      await ctx.db.insert('pipelineSwitch', {
        key: 'read',
        epoch: 1,
        generation: gen,
        sender: 'paused',
        changedAt: ts,
      })
      await ctx.db.insert('pipelineReleases', {
        generation: gen,
        state: 'active',
        rehearsal: false,
        phase: 'done',
        assessed: 2,
        claims: 0,
        unresolved: 0,
        day: todayDay,
        startedAt: ts,
        finishedAt: ts,
        activatedAt: ts,
        cursor: null,
        problems: [],
        through: ts,
        scanned: 2,
        visible: 2,
        archived: 0,
        skipped: 0,
        digest: 'rel-digest',
        sourceSlugs: ['port-manchac'],
        channelCount: 4,
        overview: {
          capped: false,
          sources: 1,
          cells: [
            {
              jurisdictionSlug: 'tangipahoa-parish',
              category: 'coastal_infra',
              receipts: 2,
              dollars: 0,
            },
          ],
          places: [{ jurisdictionSlug: 'tangipahoa-parish', sources: 1 }],
          trackers: [],
        },
      })
      const basePub = {
        generation: gen,
        sourceSlug: 'port-manchac',
        sourceName: 'South Tangipahoa Parish Port Commission',
        draftId,
        recordText: 'REGULAR MEETING WEDNESDAY, OCTOBER 14, 2026 9:00AM',
        documentUrl:
          'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
        originalDigest: 'digest-pm',
        trackerSlugs: [],
        trackerIds: [],
        jurisdictionSlug: 'tangipahoa-parish' as const,
        category: 'coastal_infra' as const,
        headline: 'Port drainage and paving hit 60% design',
        plainEnglishSummary:
          'On October 14, 2026, GIS Engineering updated the port.',
        tldrBullets: ['60% design complete'],
        moneyImpact: { summary: 'No dollar amount stated.' },
        whoIsAffected: 'Port commission and tenant.',
        status: 'ongoing' as const,
        nextDeadline: { action: 'Cost estimate due at next meeting' },
        citizenHeatScore: 58,
        heatSignals: ['infrastructure_project' as const],
        citations: [
          {
            url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
            pageOrSection: 'Page 2',
            quote: '60% design',
          },
        ],
        publishedAt: ts,
      }
      // Open matter (like Port Manchac in prod): stays visible, priority unchanged
      const openId = await ctx.db.insert('pipelinePublications', {
        ...basePub,
        ordinal: 7,
        slug,
        question: 'Port drainage and paving hit 60% design',
        matterKey: '0440ffa4be8c8aa9d7d0dea032de13a0c2d30d2255d645f58a6010b180c2f662',
        eventKey: 'bd146287d2a31f19f8d05a0ce35d508dca14c7ff74e6dfb5344987de14f8020c',
        decision: {
          question: 'Port drainage and paving hit 60% design',
          asOfDay: todayDay,
          matterKey: '0440ffa4be8c8aa9d7d0dea032de13a0c2d30d2255d645f58a6010b180c2f662',
          eventKey: 'bd146287d2a31f19f8d05a0ce35d508dca14c7ff74e6dfb5344987de14f8020c',
          recordDay: '2027-10-14',
          recordKind: 'minutes',
          updatedAt: ts,
          archived: false,
          nextCheck: { expected: 'next_action', dueAt: ts },
        },
      })
      for (const channel of ['all', 'place:tangipahoa-parish']) {
        await ctx.db.insert('pipelinePlacements', {
          generation: gen,
          channel,
          category: 'coastal_infra',
          publicationId: openId,
          priority: 580009999993,
          heat: 58,
          publishedAt: ts,
          searchText: 'Port drainage',
        })
      }
      // Closed old minutes (no nextCheck): archives cleanly from feed while preserving URL & evidence
      const closedId = await ctx.db.insert('pipelinePublications', {
        ...basePub,
        ordinal: 8,
        slug: 'decision-closed-old-minutes',
        question: 'Closed old minutes item',
        matterKey: 'closed-old-minutes',
        eventKey: 'closed-old-event',
        archiveOn: '2027-11-13',
        refreshOn: '2027-11-13',
        decision: {
          question: 'Closed old minutes item',
          asOfDay: todayDay,
          matterKey: 'closed-old-minutes',
          eventKey: 'closed-old-event',
          recordDay: '2027-10-14',
          recordKind: 'minutes',
          updatedAt: ts,
          archived: false,
        },
      })
      for (const channel of ['all', 'place:tangipahoa-parish']) {
        await ctx.db.insert('pipelinePlacements', {
          generation: gen,
          channel,
          category: 'coastal_infra',
          publicationId: closedId,
          priority: 580009999992,
          heat: 58,
          publishedAt: ts,
          searchText: 'Closed old minutes',
        })
      }
      return { openPubId: openId, closedPubId: closedId }
    })

    // Reject future corrected recordDay
    await expect(
      run.t.mutation(internal.pipeline.revertUpdate.correctRecordDay, {
        generation: gen,
        slug,
        recordDay: '2027-10-14',
        reviewer: 'operator',
        reason: 'Bad future date',
      }),
    ).rejects.toThrow('non-future')

    // Correct open Port Manchac publication: recordDay -> 2026-10-14, stays visible, priority unchanged, URL + evidence intact
    const resOpen = await run.t.mutation(
      internal.pipeline.revertUpdate.correctRecordDay,
      {
        generation: gen,
        slug,
        recordDay: '2026-10-14',
        reviewer: 'operator',
        reason: 'Page 1 minutes header states Wednesday, October 14, 2026',
      },
    )
    expect(resOpen).toMatchObject({
      publicationId: openPubId,
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      archived: false,
      placementsUpdated: 0,
    })
    const openPub = await run.t.run((ctx) =>
      ctx.db.get('pipelinePublications', openPubId),
    )
    expect(openPub?.slug).toBe(slug)
    expect(openPub?.decision.recordDay).toBe('2026-10-14')
    expect(openPub?.decision.recordDayCorrection).toMatchObject({
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      reason: 'Page 1 minutes header states Wednesday, October 14, 2026',
    })
    expect(openPub?.citations).toHaveLength(1)
    expect(openPub?.recordText).toContain('OCTOBER 14, 2026')
    const auditRows = await run.t.run((ctx) =>
      ctx.db
        .query('pipelineRecordCorrections')
        .withIndex('by_generation_and_slug', (q) =>
          q.eq('generation', gen).eq('slug', slug),
        )
        .collect(),
    )
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0]).toMatchObject({
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      reviewer: 'operator',
      originalDigest: 'digest-pm',
    })

    // Reject second call once recordDayCorrection is already recorded
    await expect(
      run.t.mutation(internal.pipeline.revertUpdate.correctRecordDay, {
        generation: gen,
        slug,
        recordDay: '2026-10-14',
        reviewer: 'operator',
        reason: 'Duplicate correction',
      }),
    ).rejects.toThrow('future-dated minutes')

    // Backfill audit + visible correction when recordDay was already fixed in-place
    // (backed by a future-dated version) and recordDayCorrection is not yet set
    await run.t.run(async (ctx) => {
      const pub = (await ctx.db.get('pipelinePublications', openPubId))!
      await ctx.db.patch('pipelinePublications', openPubId, {
        decision: { ...pub.decision, recordDayCorrection: undefined },
      })
    })
    const resBackfill = await run.t.mutation(
      internal.pipeline.revertUpdate.correctRecordDay,
      {
        generation: gen,
        slug,
        recordDay: '2026-10-14',
        reviewer: 'operator',
        reason: 'Backfill visible audit note from page 1 header',
      },
    )
    expect(resBackfill).toMatchObject({
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      archived: false,
      placementsUpdated: 0,
    })
    const afterBackfill = await run.t.run((ctx) =>
      ctx.db.get('pipelinePublications', openPubId),
    )
    expect(afterBackfill?.decision.recordDayCorrection).toMatchObject({
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      reason: 'Backfill visible audit note from page 1 header',
    })

    // Correct closed old minutes publication: transitions to archived, retains URL & evidence
    const resClosed = await run.t.mutation(
      internal.pipeline.revertUpdate.correctRecordDay,
      {
        generation: gen,
        slug: 'decision-closed-old-minutes',
        recordDay: '2026-10-14',
        reviewer: 'operator',
        reason: 'Page 1 minutes header states October 14, 2026',
      },
    )
    expect(resClosed).toMatchObject({
      publicationId: closedPubId,
      previousRecordDay: '2027-10-14',
      recordDay: '2026-10-14',
      archived: true,
      placementsUpdated: 2,
    })
    const afterClosed = await run.t.run(async (ctx) => ({
      pub: await ctx.db.get('pipelinePublications', closedPubId),
      rel: await ctx.db
        .query('pipelineReleases')
        .withIndex('by_generation', (q) => q.eq('generation', gen))
        .unique(),
    }))
    expect(afterClosed.pub?.slug).toBe('decision-closed-old-minutes')
    expect(afterClosed.pub?.generation).toBe(gen)
    expect(afterClosed.pub?.decision.recordDay).toBe('2026-10-14')
    expect(afterClosed.pub?.decision.archived).toBe(true)
    expect(afterClosed.rel?.visible).toBe(1)
    expect(afterClosed.rel?.archived).toBe(1)
    expect(afterClosed.rel?.channelCount).toBe(2)
  })

  test('writePublication never restores future minutes recordDay from stale drafts or rebuilds, applies audited corrections for matching digests, and preserves valid upcoming notices', async () => {
    const run = setup()
    const todayDay = chicagoDay(Date.now())
    const gen = 'rebuild-future-minutes-guard'

    await run.t.run(async (ctx) => {
      const ts = Date.now()
      const storageId = await ctx.storage.store(
        new Blob(['test'], { type: 'text/plain' }),
      )
      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: gen,
        sourceSlug: 'port-manchac',
        recordKey: 'pm-rec-wb',
        bodyKey: 'port-manchac',
        url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
        firstSeenAt: ts,
        lastSeenAt: ts,
      })
      const makeVersion = (digest: string, kind: 'minutes' | 'agenda', day: string) =>
        ctx.db.insert('pipelineVersions', {
          generation: gen,
          sourceSlug: kind === 'minutes' ? 'port-manchac' : 'east-baton-rouge-parish',
          targetId,
          versionKey: 'vk-' + digest,
          url:
            kind === 'minutes'
              ? 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf'
              : 'https://ebr.example.gov/agenda-2027-01-25.pdf',
          finalUrl:
            kind === 'minutes'
              ? 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf'
              : 'https://ebr.example.gov/agenda-2027-01-25.pdf',
          title:
            kind === 'minutes'
              ? 'October 14, 2027 (MINUTES-OCTOBER142026.pdf)'
              : 'January 25, 2027 Agenda',
          recordKind: kind,
          ...(kind === 'agenda' ? { meetingDay: day } : {}),
          publishedDate: day,
          selection: 'upcoming',
          digest,
          storageId,
          contentType: 'application/pdf',
          bytes: 4,
          fetchedAt: ts,
        })
      const staleMinVerId = await makeVersion('digest-pm-orig', 'minutes', '2027-10-14')
      const changedMinVerId = await makeVersion('digest-pm-new', 'minutes', '2027-10-14')
      const agendaVerId = await makeVersion('digest-ebr-agenda', 'agenda', '2027-01-25')

      const readingId = await ctx.db.insert('pipelineReadings', {
        generation: gen,
        versionId: staleMinVerId,
        readerVersion: READER_VERSION,
        startedAt: ts,
        complete: true,
        totalPages: 1,
        pages: 1,
        totalItems: 1,
        items: 1,
        queuedThrough: 1,
        issues: [],
        sealedAt: ts,
      })
      const itemId = await ctx.db.insert('pipelineItems', {
        generation: gen,
        readingId,
        ordinal: 1,
        label: 'Item 1',
        kind: 'item',
        itemKey: 'wb-item-1',
        fingerprint: 'wb-fp-1',
        status: 'ready',
        disposition: 'verified',
        evidence: 'REGULAR MEETING WEDNESDAY, OCTOBER 14, 2026 9:00AM',
        itemText: 'REGULAR MEETING WEDNESDAY, OCTOBER 14, 2026 9:00AM',
        digest: 'wb-ev-digest',
        spans: [{ page: 1, start: 0, end: 48, role: 'item' }],
        issues: [],
      })
      const draftId = await ctx.db.insert('pipelineDrafts', {
        generation: gen,
        mode: 'backfill',
        itemId,
        versionId: staleMinVerId,
        matterKey: 'pm-matter-open',
        eventKey: 'pm-event-open',
        jurisdictionSlug: 'tangipahoa-parish',
        status: 'verified',
        verifiedAt: ts,
        searchText: 'Port drainage update',
        receipt: {
          jurisdictionSlug: 'tangipahoa-parish',
          category: 'coastal_infra',
          headline: 'Port drainage and paving hit 60% design',
          plainEnglishSummary: 'On October 14, 2026, GIS Engineering updated the port.',
          tldrBullets: ['60% design complete'],
          moneyImpact: { summary: 'No dollar amount stated.' },
          whoIsAffected: 'Port commission and tenant.',
          status: 'ongoing',
          nextDeadline: { action: 'Cost estimate due at next meeting' },
          citizenHeatScore: 58,
          heatSignals: ['infrastructure_project'],
          heatReason: 'Infrastructure project.',
          heatModelScore: 58,
          heatModelSignals: ['infrastructure_project'],
          videoBrief: { hook: 'Port drainage update', beats: [] },
          reviewState: 'verified',
          extractionModel: 'test',
          reviewModel: 'test',
          reviewNotes: 'ok',
          promptVersions: { extraction: 'v1', review: 'v1' },
          searchText: 'Port drainage update',
          citations: [
            {
              url: 'https://portmanchac.com/wp-content/uploads/2026/11/MINUTES-OCTOBER142026.pdf',
              pageOrSection: 'Page 2',
              quote: '60% design',
            },
          ],
        },
      })
      const insertOpenFollowup = (matterKey: string, eventKey: string) =>
        ctx.db.insert('historyFollowups', {
          generation: gen,
          matterKey,
          eventKey,
          sourceSlug: 'port-manchac',
          listingKey: 'port-manchac:1',
          state: 'open',
          expected: 'next_action',
          dueAt: ts,
          token: 'tok-' + matterKey,
          anchorDay: todayDay,
          attempts: 0,
          failures: 0,
        })
      await insertOpenFollowup('pm-matter-open', 'pm-event-open')
      await insertOpenFollowup('pm-matter-corrected', 'pm-event-corrected')
      await insertOpenFollowup('pm-matter-changed-digest', 'pm-event-corrected')
      await insertOpenFollowup('pm-matter-live-update', 'pm-event-live-update')

      const relId = await ctx.db.insert('pipelineReleases', {
        generation: gen,
        state: 'building',
        rehearsal: false,
        phase: 'records',
        assessed: 0,
        claims: 0,
        unresolved: 0,
        day: todayDay,
        startedAt: ts,
        cursor: null,
        problems: [],
        through: ts,
        scanned: 0,
        visible: 0,
        archived: 0,
        skipped: 0,
        digest: 'init',
        sourceSlugs: [],
        channelCount: 0,
        overview: {
          capped: false,
          sources: 0,
          cells: [],
          places: [],
          trackers: [],
        },
      })
      const rel = (await ctx.db.get('pipelineReleases', relId))!
      const staleMinVer = (await ctx.db.get('pipelineVersions', staleMinVerId))!
      const changedMinVer = (await ctx.db.get('pipelineVersions', changedMinVerId))!
      const agendaVer = (await ctx.db.get('pipelineVersions', agendaVerId))!
      const itemDoc = (await ctx.db.get('pipelineItems', itemId))!
      const draftDoc = (await ctx.db.get('pipelineDrafts', draftId))!

      const makeCurrent = (opts: {
        version: typeof staleMinVer
        matterKey: string
        eventKey: string
        recordKind: 'minutes' | 'agenda'
        status?: 'ongoing' | 'upcoming_vote'
        deadlineDate?: string
        jurisdictionSlug?: 'tangipahoa-parish' | 'east-baton-rouge-parish'
      }) =>
        ({
          version: opts.version,
          item: itemDoc,
          draft: draftDoc,
          matter: {
            _id: 'fake' as never,
            _creationTime: ts,
            generation: gen,
            matterKey: opts.matterKey,
            question: 'Question for ' + opts.matterKey,
          },
          event: {
            _id: 'fake' as never,
            _creationTime: ts,
            generation: gen,
            matterKey: opts.matterKey,
            originalMatterKey: opts.matterKey,
            eventKey: opts.eventKey,
            sourceSlug: opts.version.sourceSlug,
            bodyKey: opts.version.sourceSlug,
            listingKey: opts.version.sourceSlug + ':0',
            recordKind: opts.recordKind,
            action: opts.recordKind === 'agenda' ? 'scheduled' : 'ongoing',
            headline: 'Headline for ' + opts.matterKey,
            needsOrder: false,
            firstSeenAt: ts,
            verifiedAt: ts,
            ...(opts.deadlineDate ? { scheduledDate: opts.deadlineDate } : {}),
          },
          delivery: {
            verifiedAt: ts,
            trackerSlugs: [],
          },
          view: {
            citations: draftDoc.receipt.citations,
            receipt: {
              ...draftDoc.receipt,
              jurisdictionSlug: opts.jurisdictionSlug ?? 'tangipahoa-parish',
              status: opts.status ?? 'ongoing',
              nextDeadline: opts.deadlineDate
                ? { date: opts.deadlineDate, action: 'Vote' }
                : { action: 'Next meeting' },
            },
          },
        }) as unknown as Parameters<typeof writePublication>[2]

      // 1. Stale open minutes without audited correction: NEVER restores 2027-10-14
      rel.scanned++
      const openUnfixedId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: staleMinVer,
          matterKey: 'pm-matter-open',
          eventKey: 'pm-event-open',
          recordKind: 'minutes',
        }),
      )
      expect(openUnfixedId).toBeDefined()
      const openUnfixed = await ctx.db.get('pipelinePublications', openUnfixedId!)
      expect(openUnfixed?.decision.recordDay).toBeUndefined()
      expect(openUnfixed?.citations).toHaveLength(1)
      expect(openUnfixed?.recordText).toContain('OCTOBER 14, 2026')

      // 2. Stale closed minutes without audited correction: skipped on rebuild, never writes 2027-10-14
      const skippedBefore = rel.skipped
      rel.scanned++
      const closedUnfixedId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: staleMinVer,
          matterKey: 'pm-matter-closed',
          eventKey: 'pm-event-closed',
          recordKind: 'minutes',
        }),
      )
      expect(closedUnfixedId).toBeUndefined()
      expect(rel.skipped).toBe(skippedBefore + 1)

      // 3. With audited correction matching (matterKey, eventKey, originalDigest): applies 2026-10-14 + visible note
      await ctx.db.insert('pipelineRecordCorrections', {
        generation: 'prod-dec1-v3',
        publicationId: openUnfixedId!,
        slug: 'decision-pm-matter-corrected',
        matterKey: 'pm-matter-corrected',
        eventKey: 'pm-event-corrected',
        originalDigest: 'digest-pm-orig',
        previousRecordDay: '2027-10-14',
        recordDay: '2026-10-14',
        reviewer: 'operator',
        reason: 'Page 1 minutes header states Wednesday, October 14, 2026',
        at: ts,
      })
      rel.scanned++
      const rebuiltCorrectedId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: staleMinVer,
          matterKey: 'pm-matter-corrected',
          eventKey: 'pm-event-corrected',
          recordKind: 'minutes',
        }),
      )
      const rebuiltCorrected = await ctx.db.get(
        'pipelinePublications',
        rebuiltCorrectedId!,
      )
      expect(rebuiltCorrected?.decision.recordDay).toBe('2026-10-14')
      expect(rebuiltCorrected?.decision.recordDayCorrection).toMatchObject({
        previousRecordDay: '2027-10-14',
        recordDay: '2026-10-14',
        reason: 'Page 1 minutes header states Wednesday, October 14, 2026',
      })

      // 4. Different PDF digest does NOT reuse old correction and still refuses 2027-10-14
      rel.scanned++
      const diffDigestId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: changedMinVer,
          matterKey: 'pm-matter-changed-digest',
          eventKey: 'pm-event-corrected',
          recordKind: 'minutes',
        }),
      )
      const diffDigest = await ctx.db.get('pipelinePublications', diffDigestId!)
      expect(diffDigest?.decision.recordDay).toBeUndefined()
      expect(diffDigest?.decision.recordDayCorrection).toBeUndefined()

      // 4b. Stale live update path (4th `update` arg): never restores 2027-10-14
      rel.scanned++
      const liveUpdateId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: staleMinVer,
          matterKey: 'pm-matter-live-update',
          eventKey: 'pm-event-live-update',
          recordKind: 'minutes',
        }),
        {
          publisher: 'prod-live-01',
          approval: 'test-live-update',
          acceptedAt: ts,
          action: 'ongoing',
        },
      )
      const liveUpdatePub = await ctx.db.get('pipelinePublications', liveUpdateId!)
      expect(liveUpdatePub?.decision.recordDay).toBeUndefined()

      // 5. Positive control: valid upcoming agenda notice preserves 2027-01-25
      rel.scanned++
      const agendaPubId = await writePublication(
        ctx,
        rel,
        makeCurrent({
          version: agendaVer,
          matterKey: 'ebr-upcoming-jan25',
          eventKey: 'ebr-event-jan25',
          recordKind: 'agenda',
          status: 'upcoming_vote',
          deadlineDate: '2027-01-25',
          jurisdictionSlug: 'east-baton-rouge-parish',
        }),
      )
      const agendaPub = await ctx.db.get('pipelinePublications', agendaPubId!)
      expect(agendaPub?.decision.recordDay).toBe('2027-01-25')
      expect(agendaPub?.decision.scheduledDate).toBe('2027-01-25')
      expect(agendaPub?.nextDeadline.date).toBe('2027-01-25')
    })
  })

  test('archive.unchanged suppresses repeat reads only on proven exhausted unchanged archive-only versions while preserving originals, partial readings, honest coverage, manual retry, OCR, changed, and current work', async () => {
    const run = setup()
    const { createHash } = await import('node:crypto')
    const todayDay = chicagoDay(Date.now())
    const src = 'vermilion-school-board'
    const lKey = 'vermilion-school-board:0'
    const docUrl =
      'https://vpsb-net.community.diligentoneplatform.com/document/11493'
    const urlHash = createHash('sha256').update(docUrl).digest('hex')
    const pdfV1 = new TextEncoder().encode('%PDF-1.4\nvermilion-context-v1\n')
    const digestV1 = createHash('sha256').update(pdfV1).digest('hex')
    const pdfV2 = new TextEncoder().encode('%PDF-1.4\nvermilion-context-v2\n')
    const digestV2 = createHash('sha256').update(pdfV2).digest('hex')

    async function seedExhaustedRescan(opts: {
      gen: string
      selection?: 'context' | 'undated' | 'current'
      fetchLane?: 'history' | 'current'
      readLane?: 'history' | 'current'
      unresolved?: boolean
      includeContextPaid?: boolean
      omitPaidSinceDay?: boolean
      withPartialReading?: boolean
      withOcrOnDeadRead?: boolean
      deadAttempts?: number
      attemptOutcomes?: Array<'expired' | 'retry' | 'dead' | 'paused'>
      withActiveQueuedRead?: boolean
    }) {
      await run.t.mutation(pipe.queue.start, {
        generation: opts.gen,
        sourceSlugs: [src],
        mode: 'shadow',
        asOfDay: todayDay,
        backfillWindowDays: 3,
        ...(opts.omitPaidSinceDay ? {} : { paidSinceDay: todayDay }),
        ...(opts.includeContextPaid ? { includeContextPaid: true } : {}),
      })
      await run.t.mutation(pipe.queue.setState, {
        generation: opts.gen,
        state: 'running',
        allowPaid: false,
      })
      return await run.t.run(async (ctx) => {
        const ts = Date.now()
        const storageV1 = await ctx.storage.store(
          new Blob([pdfV1], { type: 'application/pdf' }),
        )
        const storageV2 = await ctx.storage.store(
          new Blob([pdfV2], { type: 'application/pdf' }),
        )
        const ocrStorage = await ctx.storage.store(
          new Blob(['ocr-text'], { type: 'text/plain' }),
        )
        const initialScanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          sourceSlug: src,
          listingKey: lKey,
          startedAt: ts - 21_600_000,
          checkedAt: ts - 21_600_000,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 1,
          pages: 0,
          items: 0,
          pending: 0,
          archived: 0,
          verified: 0,
          held: 0,
          failed: 1,
        })
        const targetId = await ctx.db.insert('pipelineTargets', {
          generation: opts.gen,
          sourceSlug: src,
          recordKey: 'vsb-11493',
          bodyKey: src,
          url: docUrl,
          etag: '"vsb-v1"',
          ...(opts.unresolved ? { unresolved: true } : {}),
          firstSeenAt: ts - 21_600_000,
          lastSeenAt: ts,
        })
        const sel = opts.selection ?? 'context'
        const versionId = await ctx.db.insert('pipelineVersions', {
          generation: opts.gen,
          sourceSlug: src,
          targetId,
          versionKey: 'vk-vsb-1',
          url: docUrl,
          finalUrl: docUrl,
          title: 'November 18, 2026 Board Packet',
          recordKind: 'agenda',
          meetingDay: sel === 'current' ? todayDay : '2026-11-18',
          publishedDate: sel === 'current' ? todayDay : '2026-11-18',
          selection: sel,
          digest: digestV1,
          storageId: storageV1,
          contentType: 'application/pdf',
          bytes: 23_632_253,
          fetchedAt: ts - 21_600_000,
        })
        await ctx.db.patch('pipelineTargets', targetId, {
          currentVersionId: versionId,
        })
        if (opts.withPartialReading) {
          await ctx.db.insert('pipelineReadings', {
            generation: opts.gen,
            versionId,
            readerVersion: READER_VERSION,
            startedAt: ts - 21_000_000,
            totalPages: 246,
            totalItems: 0,
            pages: 120,
            items: 0,
            complete: false,
            queuedThrough: 0,
            issues: ['blocked_pages'],
          })
        }
        const deadAttempts = opts.deadAttempts ?? MAX_ATTEMPTS
        const deadReadId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug: src,
          scanId: initialScanId,
          stage: 'read',
          lane: opts.readLane ?? 'history',
          state: 'dead',
          targetId,
          versionId,
          ...(opts.withOcrOnDeadRead ? { ocrStorageId: ocrStorage } : {}),
          attempts: deadAttempts,
          dueAt: ts - 10_000_000,
          createdAt: ts - 21_000_000,
          updatedAt: ts - 10_000_000,
          reason: 'lease_expired',
        })
        const outcomes =
          opts.attemptOutcomes ??
          Array.from({ length: deadAttempts }, () => 'expired' as const)
        for (let i = 0; i < outcomes.length; i++) {
          await ctx.db.insert('pipelineAttempts', {
            jobId: deadReadId,
            claimToken: `tok-${i}`,
            startedAt: ts - (20 - i) * 600_000,
            finishedAt: ts - (20 - i) * 600_000 + 500_000,
            outcome: outcomes[i],
            reason: outcomes[i] === 'paused' ? 'operator_pause' : 'lease_expired',
          })
        }
        if (opts.withActiveQueuedRead) {
          await ctx.db.insert('pipelineJobs', {
            generation: opts.gen,
            sourceSlug: src,
            scanId: initialScanId,
            stage: 'read',
            lane: 'history',
            state: 'queued',
            targetId,
            versionId,
            attempts: 0,
            dueAt: ts + 60_000,
            createdAt: ts,
            updatedAt: ts,
          })
        }
        const rescanId = await ctx.db.insert('pipelineScans', {
          generation: opts.gen,
          sourceSlug: src,
          listingKey: lKey,
          startedAt: ts,
          checkedAt: ts,
          found: 1,
          excluded: 0,
          unchanged: 0,
          versions: 0,
          pages: 0,
          items: 0,
          pending: 1,
          archived: 0,
          verified: 0,
          held: 0,
          failed: 0,
        })
        const listing = await ctx.db
          .query('pipelineListings')
          .withIndex('by_generation_and_listingKey', (q) =>
            q.eq('generation', opts.gen).eq('listingKey', lKey),
          )
          .unique()
        if (listing) {
          await ctx.db.patch('pipelineListings', listing._id, {
            latestScanId: rescanId,
            lastAttemptAt: ts,
            lastSuccessAt: ts,
          })
        }
        const obsId = await ctx.db.insert('pipelineObservations', {
          generation: opts.gen,
          sourceSlug: src,
          scanId: rescanId,
          targetId,
          url: docUrl,
          urlHash,
          title: 'November 18, 2026 Board Packet',
          recordKind: 'agenda',
          meetingDay: sel === 'current' ? todayDay : '2026-11-18',
          publishedDate: sel === 'current' ? todayDay : '2026-11-18',
          selection: sel,
          status: 'queued',
          observedAt: ts,
        })
        const fetchJobId = await ctx.db.insert('pipelineJobs', {
          generation: opts.gen,
          sourceSlug: src,
          scanId: rescanId,
          stage: 'fetch',
          lane: opts.fetchLane ?? 'history',
          state: 'queued',
          targetId,
          observationId: obsId,
          attempts: 0,
          dueAt: ts,
          createdAt: ts,
          updatedAt: ts,
        })
        return {
          targetId,
          versionId,
          deadReadId,
          rescanId,
          fetchJobId,
          storageV1,
          storageV2,
          ocrStorage,
        }
      })
    }

    // 1. Proven exhausted context PDF on HTTP 304 rescan: suppresses repeat read, preserves original & honest incomplete coverage
    const case304 = await seedExhaustedRescan({ gen: 'exh-304' })
    const t304 = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'exh-304',
    })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...t304!,
        expectedVersion: case304.versionId,
      }),
    ).toEqual({ accepted: true, stored: false })
    const after304 = await run.t.run(async (ctx) => ({
      fetchJob: await ctx.db.get('pipelineJobs', case304.fetchJobId),
      deadJob: await ctx.db.get('pipelineJobs', case304.deadReadId),
      version: await ctx.db.get('pipelineVersions', case304.versionId),
      scan: await ctx.db.get('pipelineScans', case304.rescanId),
      listing: await ctx.db
        .query('pipelineListings')
        .withIndex('by_generation_and_listingKey', (q) =>
          q.eq('generation', 'exh-304').eq('listingKey', lKey),
        )
        .unique(),
      rescanJobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) =>
          q.eq('scanId', case304.rescanId),
        )
        .collect(),
    }))
    expect(after304.fetchJob?.state).toBe('held')
    expect(after304.fetchJob?.reason).toBe(EXHAUSTED_ARCHIVE_READ_REASON)
    expect(after304.rescanJobs.filter((j) => j.stage === 'read')).toHaveLength(0)
    expect(after304.deadJob?.state).toBe('dead')
    expect(after304.version?.storageId).toBe(case304.storageV1)
    expect(after304.scan?.held).toBe(1)
    expect(after304.scan?.pending).toBe(0)
    expect(after304.listing?.lastCompleteAt).toBeUndefined()
    expect(after304.listing?.lastProblem).toBe('incomplete_review')

    // 1b. Manual retry & OCR attachment remain fully recoverable on the dead job
    await run.t.mutation(pipe.queue.retry, {
      generation: 'exh-304',
      jobId: case304.deadReadId,
      ocrStorageId: case304.ocrStorage,
    })
    const retried = await run.t.run((ctx) =>
      ctx.db.get('pipelineJobs', case304.deadReadId),
    )
    expect(retried?.state).toBe('queued')
    expect(retried?.attempts).toBe(0)
    expect(retried?.ocrStorageId).toBe(case304.ocrStorage)

    // 2. Proven exhausted context PDF on same-bytes rescan: also suppresses repeat read
    const caseSame = await seedExhaustedRescan({ gen: 'exh-same-bytes' })
    const tSame = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'exh-same-bytes',
    })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...tSame!,
        expectedVersion: caseSame.versionId,
        raw: {
          storageId: caseSame.storageV1,
          contentType: 'application/pdf',
          finalUrl: docUrl,
          bytes: pdfV1.byteLength,
          digest: digestV1,
        },
        etag: '"vsb-v1"',
      }),
    ).toEqual({ accepted: true, stored: false })
    const afterSame = await run.t.run(async (ctx) => ({
      fetchJob: await ctx.db.get('pipelineJobs', caseSame.fetchJobId),
      rescanJobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) =>
          q.eq('scanId', caseSame.rescanId),
        )
        .collect(),
    }))
    expect(afterSame.fetchJob?.state).toBe('held')
    expect(afterSame.fetchJob?.reason).toBe(EXHAUSTED_ARCHIVE_READ_REASON)
    expect(afterSame.rescanJobs.filter((j) => j.stage === 'read')).toHaveLength(0)

    // 3. Changed bytes on rescan: creates new version and queues fresh read
    const caseChanged = await seedExhaustedRescan({ gen: 'exh-changed-bytes' })
    const tChanged = await run.t.mutation(pipe.queue.claimNext, {
      generation: 'exh-changed-bytes',
    })
    expect(
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...tChanged!,
        expectedVersion: caseChanged.versionId,
        raw: {
          storageId: caseChanged.storageV2,
          contentType: 'application/pdf',
          finalUrl: docUrl,
          bytes: pdfV2.byteLength,
          digest: digestV2,
        },
        etag: '"vsb-v2"',
      }),
    ).toEqual({ accepted: true, stored: true })
    const afterChanged = await run.t.run(async (ctx) => ({
      target: await ctx.db.get('pipelineTargets', caseChanged.targetId),
      rescanJobs: await ctx.db
        .query('pipelineJobs')
        .withIndex('by_scanId_and_state', (q) =>
          q.eq('scanId', caseChanged.rescanId),
        )
        .collect(),
    }))
    expect(afterChanged.target?.currentVersionId).not.toBe(
      caseChanged.versionId,
    )
    expect(
      afterChanged.rescanJobs.filter(
        (j) => j.stage === 'read' && j.state === 'queued',
      ),
    ).toHaveLength(1)

    // 4. Negative safeguards: ALL of these MUST still queue a fresh read on 304
    const negatives: Array<Parameters<typeof seedExhaustedRescan>[0]> = [
      { gen: 'exh-neg-partial', withPartialReading: true },
      { gen: 'exh-neg-under-attempted', deadAttempts: 1 },
      {
        gen: 'exh-neg-paused-attempts',
        deadAttempts: MAX_ATTEMPTS,
        attemptOutcomes: ['paused', 'paused', 'paused', 'expired'],
      },
      { gen: 'exh-neg-ocr-dead', withOcrOnDeadRead: true },
      { gen: 'exh-neg-paid-context', includeContextPaid: true, omitPaidSinceDay: true },
      { gen: 'exh-neg-current', selection: 'current', fetchLane: 'current', readLane: 'current' },
      { gen: 'exh-neg-unresolved', unresolved: true },
      { gen: 'exh-neg-active-retry', withActiveQueuedRead: true },
    ]
    for (const neg of negatives) {
      const seeded = await seedExhaustedRescan(neg)
      const ticket = await run.t.mutation(pipe.queue.claimNext, {
        generation: neg.gen,
      })
      await run.t.mutation(pipe.archive.acceptFetch, {
        ...ticket!,
        expectedVersion: seeded.versionId,
      })
      const rescanJobs = await run.t.run((ctx) =>
        ctx.db
          .query('pipelineJobs')
          .withIndex('by_scanId_and_state', (q) =>
            q.eq('scanId', seeded.rescanId),
          )
          .collect(),
      )
      expect(
        rescanJobs.filter((j) => j.stage === 'read' && j.state === 'queued'),
        `expected ${neg.gen} to still queue a fresh read`,
      ).toHaveLength(1)
    }
  })
})
