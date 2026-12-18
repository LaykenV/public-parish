// @vitest-environment node
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'

const generation = 'recover-history'
const {
  queue,
  archive,
  worker,
  results,
  historyReview: review,
  historyViews: views,
} = internal.pipeline
const document = {
  url: 'https://lpsc.louisiana.gov/docs/minutes/December_16_2026_Minutes.txt',
  title: 'Test minutes',
  meetingDay: '2026-12-16',
  recordKind: 'minutes' as const,
}
const audit = {
  generation,
  reviewer: 'test',
  reason: 'Checked corrected minutes.',
  citationIndex: 1,
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse('2026-12-17T16:00:00Z'))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('No provider or network access in replay.')
    }),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function setup() {
  const t = convexTest(schema, modules)
  await t.mutation(queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: ['lpsc'],
  })
  const add = async (yes: boolean, flagged = false) => {
    const heading = 'RESOLUTION NO. 2026-114'
    const vote = yes ? 'The motion passed 4:3.' : 'The motion failed 3:4.'
    const text = [
      heading,
      'Local road project. Council members discussed the proposal for Main Street.',
      vote,
    ].join('\n')
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])))
    const scanId = await t.mutation(archive.stage, {
      generation,
      listingKey: 'lpsc:0',
      document,
      raw: {
        storageId,
        digest: createHash('sha256').update(text).digest('hex'),
        contentType: 'text/plain',
        bytes: Buffer.byteLength(text),
        finalUrl: document.url,
      },
    })
    expect(await t.action(worker.step, { generation })).toBe(true)
    const ticket = await t.mutation(queue.claimNext, { generation })
    if (!ticket)
      throw new Error('Expected a model job from the sealed reading.')
    const item = await t.run(async (ctx) => {
      const job = await ctx.db.get('pipelineJobs', ticket.jobId)
      if (!job?.itemId) throw new Error('Missing item on model job.')
      return ctx.db.get('pipelineItems', job.itemId)
    })
    if (!item) throw new Error('Missing worker evidence.')
    const receipt = reviewedFields(
      {
        ...document,
        text: item.evidence,
        sourceName: 'Fixture',
        jurisdictionSlug: 'louisiana',
      },
      cleanDraft({
        citations: [{ quote: heading }, { quote: vote }],
        headline: 'Test vote',
        plainEnglishSummary: vote,
        tldrBullets: [vote],
        whoIsAffected: null,
        status: yes ? 'approved' : 'denied',
        moneyImpact: { amountUsd: null, summary: 'No amount stated.' },
        nextDeadline: { action: null, date: null },
      }),
      yes ? 'gemini-4-hydrogen' : 'gemini-4-neon',
      {
        reviewModel: 'meta/muse-ember-1.1',
        decision: {
          reviewState: 'verified',
          reviewNotes: 'Verified fixture',
          heat: enforceHeatBand(10, []),
        },
      },
    )
    expect(
      await t.mutation(results.accept, {
        ...ticket,
        result: {
          fingerprint: 'verified-item-' + item.ordinal,
          verified: [receipt],
          flagged: flagged ? [{ ...receipt, reviewState: 'flagged' }] : [],
          reason: 'test',
          disposition: flagged ? 'held' : 'verified',
        },
      }),
    ).toBe(true)
    const evidence = await t.run((ctx) =>
      ctx.db
        .query('historyEvidence')
        .withIndex('by_generation_and_itemKey', (q) =>
          q.eq('generation', generation).eq('itemKey', item.itemKey),
        )
        .unique(),
    )
    if (!evidence) throw new Error('Missing stored proof.')
    const inspect = () =>
      t.run(async (ctx) => ({
        scan: await ctx.db.get('pipelineScans', scanId),
        job: await ctx.db.get('pipelineJobs', ticket.jobId),
        item: await ctx.db.get('pipelineItems', item._id),
        attempt: await ctx.db
          .query('pipelineAttempts')
          .withIndex('by_jobId_and_claimToken', (q) =>
            q.eq('jobId', ticket.jobId).eq('claimToken', ticket.claimToken),
          )
          .unique(),
        drafts: await ctx.db
          .query('pipelineDrafts')
          .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
          .take(4),
        reviews: await ctx.db.query('historyReviews').take(4),
        published: await ctx.db.query('receipts').first(),
      }))
    return {
      eventKey: evidence.eventKey,
      evidenceId: evidence._id,
      jobId: ticket.jobId,
      inspect,
    }
  }
  return { t, add }
}

test.each([false, true])(
  'a held job becomes usable once after a reviewed correction. Replaced = %s',
  async (replaced) => {
    const { t, add } = await setup()
    const first = await add(true)
    const second = await add(false)
    const held = await second.inspect()
    expect(held.job).toMatchObject({
      state: 'held',
      reason: 'conflicting_records',
    })
    expect(held.scan).toMatchObject({ verified: 0, pending: 0, held: 1 })
    const args = {
      ...audit,
      jobId: second.jobId,
      evidenceId: second.evidenceId,
    }
    await expect(t.mutation(review.reconcileJob, args)).rejects.toThrow(
      'Resolve every',
    )
    const correct = replaced ? first : second
    const other = replaced ? second : first
    const matterKey = await t.mutation(review.reviewEvent, {
      ...audit,
      evidenceId: correct.evidenceId,
      action: 'correction',
      targetEventKey: other.eventKey,
    })
    await expect(
      t.mutation(review.reconcileJob, {
        ...args,
        evidenceId: first.evidenceId,
      }),
    ).rejects.toThrow('sealed item')
    await t.mutation(queue.setState, { generation, state: 'paused' })
    expect(await t.mutation(review.reconcileJob, args)).toEqual({
      released: 1,
      historical: Number(replaced),
    })
    await expect(t.mutation(review.reconcileJob, args)).rejects.toThrow('held')
    const after = await second.inspect()
    expect(after.scan).toMatchObject({ verified: 1, pending: 0, held: 0 })
    expect(after.job?.state).toBe('done')
    expect(after.item?.disposition).toBe('verified')
    expect(after.attempt?.outcome).toBe('held')
    expect(after.drafts[0]).toMatchObject({ status: 'verified', matterKey })
    expect(after.reviews.at(-1)).toMatchObject({
      action: 'reconcile',
      jobId: second.jobId,
    })
    expect(after.published).toBeNull()
    const view = await t.query(views.matter, { generation, matterKey })
    expect(view?.matter.currentEventKey).toBe(correct.eventKey)
    expect(
      view?.events.find((e) => e.eventKey === other.eventKey)?.supersededBy,
    ).toBe(correct.eventKey)
    await t.mutation(queue.setState, { generation, state: 'sealed' })
    await expect(
      t.mutation(review.reviewEvent, {
        ...audit,
        evidenceId: correct.evidenceId,
        action: 'split',
      }),
    ).rejects.toThrow('sealed')
    expect(fetch).not.toHaveBeenCalled()
  },
)

test('resolving a conflict cannot release a flagged sibling draft', async () => {
  const { t, add } = await setup()
  const first = await add(true)
  const second = await add(false, true)
  const args = { ...audit, evidenceId: second.evidenceId }
  await t.mutation(review.reviewEvent, {
    ...args,
    action: 'correction',
    targetEventKey: first.eventKey,
  })
  await expect(
    t.mutation(review.reconcileJob, { ...args, jobId: second.jobId }),
  ).rejects.toThrow('flagged')
  const after = await second.inspect()
  expect(after.job?.state).toBe('held')
  expect(after.scan?.held).toBe(1)
  expect(after.drafts.map((d) => d.status)).toEqual(['held', 'flagged'])
  expect(after.reviews.map((r) => r.action)).toEqual(['correction'])
})

test.each([
  ['invented/extractor', 'meta/muse-ember-1.1'],
  ['gemini-4-neon', 'other/reviewer'],
  ['gemini-4-neon', 'google/gemini-4-hydrogen'],
])(
  'a corrected job still needs a supported independent review for %s and %s',
  async (extractionModel, reviewModel) => {
    const { t, add } = await setup()
    const first = await add(true)
    const second = await add(false)
    const args = { ...audit, evidenceId: second.evidenceId }
    await t.mutation(review.reviewEvent, {
      ...args,
      action: 'correction',
      targetEventKey: first.eventKey,
    })
    const [draft] = (await second.inspect()).drafts
    await t.run((ctx) =>
      ctx.db.patch('pipelineDrafts', draft._id, {
        receipt: { ...draft.receipt, extractionModel, reviewModel },
      }),
    )
    await expect(
      t.mutation(review.reconcileJob, { ...args, jobId: second.jobId }),
    ).rejects.toThrow('independent review')
    const after = await second.inspect()
    expect(after.job?.state).toBe('held')
    expect(after.scan).toMatchObject({ verified: 0, held: 1 })
    expect(after.reviews.map((r) => r.action)).toEqual(['correction'])
  },
)
