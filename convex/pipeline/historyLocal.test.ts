// @vitest-environment node
// Fictional cases, only in convex-test. Exercise the normal sealed worker
// input, synthetic result callback, current draft and authenticated review.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { modules } from '../test.setup'
import schema from '../schema'
import { localEffect } from './historyLocal'
import type { Selection } from './historyLocalParish'
import { checkedRecord } from './historyLocalRecords'
import {
  seedTestUser,
  storeTextRaw,
  verifiedReceipt,
} from './testHelpers.fixture'

const generation = 'local-proof-test'
const now = Date.parse('2026-12-17T18:00:00Z')
const packet = 'state-bond-commission'
const minutes = packet + '-outcomes'
const day = '2026-11-05'
const date = 'November 5, 2026'
const decision = 'Application L26-901 was approved.'
const line =
  '3. L26-901 - Lafayette Parish Council, Road Lighting District No. 8 - 5.0 mills tax, 10 years, 2027-2036'
const reason = 'Matched the final application and the voted district.'
const { queue, archive, worker, results } = internal.pipeline
const review = api.pipeline.historyReview

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.stubEnv('ADMIN_EMAIL', 'owner@example.invalid')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Offline review only.')
    }),
  )
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function setup() {
  const t = convexTest(schema, modules)
  const { session: owner, subject } = await seedTestUser(
    t,
    'owner@example.invalid',
    now,
  )
  const { session: reader } = await seedTestUser(
    t,
    'reader@example.invalid',
    now,
  )
  await t.mutation(queue.start, {
    generation,
    mode: 'replay',
    sourceSlugs: [minutes, packet, 'lpsc'],
  })

  const stage = async (
    sourceSlug: string,
    recordKind: 'agenda' | 'minutes' | 'other',
    text: string,
    quotes: string[],
    url = 'https://www.treasury.la.gov/fictional/' + recordKind + '.txt',
  ) => {
    const raw = await storeTextRaw(t, text, url)
    const { storageId, digest } = raw
    const document = {
      url,
      title: 'Fictional meeting ' + recordKind,
      meetingDay: day,
      recordKind,
    }
    const scanId = await t.mutation(archive.stage, {
      generation,
      listingKey: sourceSlug + ':0',
      document,
      raw,
    })
    expect(await t.action(worker.step, { generation })).toBe(true)
    let ready
    for (let n = 0; n < 12; n++) {
      const ticket = await t.mutation(queue.claimNext, { generation })
      if (!ticket) break
      const job = await t.run((ctx) => ctx.db.get('pipelineJobs', ticket.jobId))
      if (!job?.itemId || !job.versionId || job.stage !== 'model')
        throw new Error('Missing model job.')
      const item = (await t.run((ctx) =>
        ctx.db.get('pipelineItems', job.itemId!),
      ))!
      const selected = quotes.every((q) =>
        item.itemText.replace(/\s+/g, ' ').includes(q),
      )
      const headline =
        recordKind === 'agenda'
          ? 'A local tax request'
          : recordKind === 'minutes'
            ? 'The commission approved the request'
            : 'The department listed a bid'
      const receipt =
        selected &&
        verifiedReceipt(
          { ...document, sourceName: 'Fictional board' },
          item.evidence,
          {
            headline,
            plainEnglishSummary: headline + '.',
            tldrBullets: [headline],
            category: 'other',
            heatSignals: [],
            heatReason: 'Fictional test.',
            status:
              recordKind === 'agenda'
                ? 'proposed'
                : recordKind === 'minutes'
                  ? 'approved'
                  : 'ongoing',
            whoIsAffected: null,
            moneyImpact: { summary: '', amountUsd: null },
            nextDeadline: { date: null, action: null },
            citations: quotes.map((quote) => ({ quote })),
            videoBrief: { hook: '', beats: [], angle: null },
          },
          { heatScore: 30, heatSignals: [], reviewNotes: 'Synthetic test.' },
        )
      expect(
        await t.mutation(results.accept, {
          ...ticket,
          result: {
            disposition: receipt ? 'verified' : 'archived',
            fingerprint: item.fingerprint,
            verified: receipt ? [receipt] : [],
            flagged: [],
            reason: 'Synthetic test only.',
          },
        }),
      ).toBe(true)
      if (selected) ready = { job, item }
    }
    if (!ready) throw new Error('No complete synthetic record.')
    const { job, item } = ready
    const { draft, evidence } = await t.run(async (ctx) => ({
      draft: await ctx.db
        .query('pipelineDrafts')
        .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
        .unique(),
      evidence: await ctx.db
        .query('historyEvidence')
        .withIndex('by_generation_and_itemKey', (q) =>
          q.eq('generation', generation).eq('itemKey', item.itemKey),
        )
        .unique(),
    }))
    expect(draft?.status, draft?.displayHold).toBe('verified')
    if (!evidence || !draft) throw new Error('Missing synthetic evidence.')
    const version = (await t.run((ctx) =>
      ctx.db.get('pipelineVersions', draft.versionId),
    ))!
    const record = await t.run((ctx) =>
      checkedRecord(ctx, generation, evidence._id),
    )
    expect(
      record,
      'Expected the exact sealed version for ' + recordKind,
    ).not.toBeNull()
    return { evidence, draft, version, item, scanId, job, digest, storageId }
  }
  const project = async () => {
    const state = await stage(
      minutes,
      'minutes',
      [
        'MINUTES',
        'STATE BOND COMMISSION',
        date,
        'The meeting opened.',
        decision,
      ].join('\n'),
      [decision],
    )
    const local = await stage(
      packet,
      'agenda',
      [
        'FINAL AGENDA',
        'STATE BOND COMMISSION',
        date,
        '1. Opening.',
        '2. Minutes.',
        line,
      ].join('\n'),
      [line],
    )
    const selection: Selection = {
      generation,
      role: 'service_area',
      parish: 'lafayette-parish',
      decision: { evidenceId: state.evidence._id, citationIndex: 0 },
      effect: { evidenceId: local.evidence._id, citationIndex: 0 },
      match: { kind: 'case', caseId: 'L26-901' },
    }
    const preview = await owner.query(review.inspectLocal, selection)
    if (!preview) throw new Error('No match for the synthetic application.')
    return {
      state,
      local,
      selection,
      preview,
      confirm: { ...selection, expectedDigest: preview.digest, reason },
    }
  }
  const read = async (linkId: Id<'historyLinks'>) =>
    (await t.run((ctx) => ctx.db.get('historyLinks', linkId)))!
  const check = (link: Doc<'historyLinks'>) =>
    t.run((ctx) => localEffect(ctx, link))
  return { t, owner, subject, reader, stage, project, read, check }
}

test('only the owner can inspect, confirm and withdraw one exact, dated state placement', async () => {
  const { t, owner, subject, reader, project, read, check } = await setup()
  const { selection, confirm, preview, state, local } = await project()
  const parishFeed = () =>
    owner.query(api.pipeline.preview.feed, {
      generation,
      asOf: now,
      parish: selection.parish,
    })
  expect((await parishFeed()).cards).toHaveLength(0)
  expect(preview.raw).toBe('Lafayette Parish')
  expect(preview.effect).toMatchObject({
    sha256: local.digest,
    versionKey: local.version.versionKey,
    itemKey: local.item.itemKey,
    citation: {
      pageOrSection: 'Section 1',
      quote: line,
      url: local.version.url,
    },
  })
  expect(preview.decision).toMatchObject({
    sha256: state.digest,
    versionKey: state.version.versionKey,
    citation: {
      pageOrSection: 'Section 1',
      quote: decision,
      url: state.version.url,
    },
  })
  for (const session of [t, reader]) {
    await expect(session.query(review.inspectLocal, selection)).rejects.toThrow(
      /Sign in|Owner access/,
    )
    await expect(
      session.mutation(review.confirmLocal, confirm),
    ).rejects.toThrow(/Sign in|Owner access/)
  }
  await expect(
    owner.mutation(review.confirmLocal, { ...confirm, reason: '  ' }),
  ).rejects.toThrow(/reason/)
  await expect(
    owner.mutation(review.confirmLocal, {
      ...confirm,
      expectedDigest: 'unchecked',
    }),
  ).rejects.toThrow(/Inspect/)
  const linkId = await owner.mutation(review.confirmLocal, confirm)
  expect(await owner.mutation(review.confirmLocal, confirm)).toBe(linkId)
  const link = await read(linkId)
  expect(link).toMatchObject({
    generation,
    eventKey: state.evidence.eventKey,
    bodyKey: packet,
    value: selection.parish,
    relation: 'place',
    role: selection.role,
    raw: preview.raw,
    localReview: {
      decision: preview.decision,
      effect: preview.effect,
      digest: preview.digest,
    },
  })
  expect(await check(link)).toEqual({
    reason: preview.reason,
    citation: preview.effect.citation,
    support: [preview.decision.citation],
  })
  expect((await parishFeed()).cards).toMatchObject([
    {
      eventKey: state.evidence.eventKey,
      localReason: preview.reason,
      localProof: [preview.effect.citation, preview.decision.citation],
    },
  ])
  const withdraw = {
    generation,
    linkId,
    reason: 'The evidence is under review.',
  }
  for (const session of [t, reader])
    await expect(
      session.mutation(review.withdrawLocal, withdraw),
    ).rejects.toThrow(/Sign in|Owner access/)
  await expect(
    t.mutation(internal.pipeline.historyReview.reviewLink, {
      generation,
      reviewer: 'caller',
      ...selection.decision,
      linkId,
      action: 'withdraw',
      reason,
    }),
  ).rejects.toThrow(/owner review/)
  await owner.mutation(review.withdrawLocal, withdraw)
  await owner.mutation(review.withdrawLocal, withdraw)
  expect(await check(link)).toBeNull()
  expect(await check(await read(linkId))).toBeNull()
  expect((await parishFeed()).cards).toHaveLength(0)
  const audit = await t.run((ctx) =>
    ctx.db
      .query('historyReviews')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', state.evidence.eventKey),
      )
      .take(3),
  )
  expect(audit).toMatchObject([
    {
      reviewer: subject,
      reason,
      action: 'confirm',
      linkId,
      crossReference: { ...selection.effect, phrase: preview.raw },
    },
    { reviewer: subject, reason: withdraw.reason, action: 'withdraw', linkId },
  ])
  expect((await read(linkId)).localReview).toEqual(link.localReview)
  expect(await t.run((ctx) => ctx.db.query('receipts').first())).toBeNull()
  expect(
    await t.run((ctx) => ctx.db.query('pipelinePlacements').first()),
  ).toBeNull()
})

test('never promotes a confirmed name, same year, similar case or unrelated item to a local placement', async () => {
  const { t, owner, project, read, check } = await setup()
  const { selection, confirm, local } = await project()
  const name = await t.mutation(internal.pipeline.historyReview.citeName, {
    generation,
    ...selection.effect,
    reviewer: 'operator',
    reason,
    relation: 'place',
    raw: 'Lafayette Parish',
    role: 'service_area',
  })
  expect((await read(name)).state).toBe('verified')
  expect(await check(await read(name))).toBeNull()
  const bad: Partial<Selection>[] = [
    { role: 'site' },
    { generation: 'elsewhere' },
    { parish: 'orleans-parish' },
    { match: { kind: 'case', caseId: 'L26-901A' } },
    { match: { kind: 'case', caseId: '26' } },
    { match: { kind: 'case', caseId: '2026' } },
    { match: { kind: 'case', caseId: 'U-37882' } },
    { match: { kind: 'direct' } },
    {
      match: { kind: 'agenda', item: 3, first: 1, last: 10, caseId: 'L26-901' },
    },
    { match: { kind: 'certificate', caseId: '101010' } },
    { effect: { evidenceId: local.evidence._id, citationIndex: -1 } },
    { decision: { ...selection.decision, citationIndex: 0.5 } },
    { decision: selection.effect },
    { effect: selection.decision },
  ]
  for (const change of bad) {
    expect(
      await owner.query(review.inspectLocal, { ...selection, ...change }),
    ).toBeNull()
    await expect(
      owner.mutation(review.confirmLocal, { ...confirm, ...change }),
    ).rejects.toThrow()
  }
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('historyLinks')
        .withIndex('by_generation_and_eventKey', (q) =>
          q
            .eq('generation', generation)
            .eq('eventKey', local.evidence.eventKey),
        )
        .take(10),
    ),
  ).not.toContainEqual(
    expect.objectContaining({ localReview: expect.anything() }),
  )
})

type Staged = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['stage']>>
type ReversibleDamage = (
  ctx: MutationCtx,
  row: Staged,
) => Promise<() => Promise<unknown>>

const patch =
  <TTable extends 'pipelineVersions' | 'pipelineTargets' | 'pipelineScans' | 'pipelineReadings' | 'pipelineItems' | 'pipelineJobs' | 'pipelineDrafts' | 'historyEvidence'>(
    table: TTable,
    idOf: (r: Staged) => Id<TTable>,
    changes: (r: Staged) => Partial<Doc<TTable>>,
  ): ReversibleDamage =>
  async (ctx, r) => {
    const id = idOf(r)
    const before = (await ctx.db.get(table, id))!
    const delta = changes(r)
    await ctx.db.patch(table, id, delta)
    return () => {
      const restore: Record<string, unknown> = {}
      for (const k of Object.keys(delta)) restore[k] = (before as Record<string, unknown>)[k]
      return ctx.db.patch(table, id, restore as Partial<Doc<TTable>>)
    }
  }

const reversibleDamage: Array<[string, ReversibleDamage]> = [
  ['changed file SHA', patch('pipelineVersions', (r) => r.version._id, () => ({ digest: '0'.repeat(64) }))],
  ['changed version key', patch('pipelineVersions', (r) => r.version._id, () => ({ versionKey: 'different' }))],
  ['foreign redirect', patch('pipelineVersions', (r) => r.version._id, () => ({ finalUrl: 'https://example.invalid/draft' }))],
  ['replaced version', patch('pipelineTargets', (r) => r.version.targetId, () => ({ currentVersionId: undefined }))],
  ['replaced reading', patch('pipelineTargets', (r) => r.version.targetId, () => ({ currentReadingId: undefined }))],
  ['wrong authority', patch('pipelineTargets', (r) => r.version.targetId, () => ({ bodyKey: 'lpsc' }))],
  ['incomplete scan', patch('pipelineScans', (r) => r.scanId, () => ({ problem: 'partial_listing' }))],
  ['unsealed reading', patch('pipelineReadings', (r) => r.item.readingId, () => ({ sealedAt: undefined }))],
  ['incomplete reading', patch('pipelineReadings', (r) => r.item.readingId, () => ({ complete: false }))],
  ['missing pages', patch('pipelineReadings', (r) => r.item.readingId, () => ({ pages: 0 }))],
  [
    'edited page',
    async (ctx, r) => {
      const page = (await ctx.db
        .query('pipelinePages')
        .withIndex('by_readingId_and_number', (q) =>
          q.eq('readingId', r.item.readingId).eq('number', 1),
        )
        .unique())!
      await ctx.db.patch('pipelinePages', page._id, { text: page.text + ' A change.' })
      return () => ctx.db.patch('pipelinePages', page._id, { text: page.text })
    },
  ],
  ['context only', patch('pipelineItems', (r) => r.item._id, (r) => ({ spans: r.item.spans.map((s) => ({ ...s, role: 'context' as const })) }))],
  ['held item', patch('pipelineItems', (r) => r.item._id, () => ({ disposition: 'held' as const }))],
  ['blocked job', patch('pipelineJobs', (r) => r.job._id, () => ({ state: 'held' as const }))],
  ['flagged draft', patch('pipelineDrafts', (r) => r.draft._id, () => ({ status: 'flagged' as const }))],
  ['display hold', patch('pipelineDrafts', (r) => r.draft._id, () => ({ displayHold: 'incomplete' }))],
  ['same provider', patch('pipelineDrafts', (r) => r.draft._id, (r) => ({ receipt: { ...r.draft.receipt, reviewModel: r.draft.receipt.extractionModel } }))],
  ['edited citation', patch('historyEvidence', (r) => r.evidence._id, (r) => ({ citations: [{ ...r.evidence.citations[0], pageOrSection: 'Section 2' }] }))],
  ['changed meeting', patch('historyEvidence', (r) => r.evidence._id, () => ({ meetingDate: '2026-11-06' }))],
  [
    'held event',
    async (ctx, r) => {
      const event = (await ctx.db.query('historyEvents').withIndex('by_generation_and_eventKey', (q) => q.eq('generation', generation).eq('eventKey', r.evidence.eventKey)).unique())!
      await ctx.db.patch('historyEvents', event._id, { hold: 'owner_hold' })
      return () => ctx.db.patch('historyEvents', event._id, { hold: event.hold })
    },
  ],
  [
    'superseded event',
    async (ctx, r) => {
      const event = (await ctx.db.query('historyEvents').withIndex('by_generation_and_eventKey', (q) => q.eq('generation', generation).eq('eventKey', r.evidence.eventKey)).unique())!
      await ctx.db.patch('historyEvents', event._id, { supersededBy: 'newer' })
      return () => ctx.db.patch('historyEvents', event._id, { supersededBy: event.supersededBy })
    },
  ],
  [
    'disputed matter',
    async (ctx, r) => {
      const matter = (await ctx.db.query('historyMatters').withIndex('by_generation_and_matterKey', (q) => q.eq('generation', generation).eq('matterKey', r.draft.matterKey!)).unique())!
      await ctx.db.patch('historyMatters', matter._id, { hold: 'conflicting_records' })
      return () => ctx.db.patch('historyMatters', matter._id, { hold: matter.hold })
    },
  ],
  [
    'multiple proofs',
    async (ctx, r) => {
      const { _id: _, _creationTime: _c, ...fields } = r.evidence
      const id = await ctx.db.insert('historyEvidence', { ...fields, evidenceKey: 'second-proof' })
      return () => ctx.db.delete('historyEvidence', id)
    },
  ],
  [
    'ambiguous draft',
    async (ctx, r) => {
      const { _id: _, _creationTime: _c, ...fields } = r.draft
      const id = await ctx.db.insert('pipelineDrafts', fields)
      return () => ctx.db.delete('pipelineDrafts', id)
    },
  ],
  [
    'overlapping event',
    async (ctx, r) => {
      const { _id: _, _creationTime: _c, ...fields } = r.evidence
      const id = await ctx.db.insert('historyEvidence', { ...fields, evidenceKey: 'other', eventKey: 'another-vote' })
      return () => ctx.db.delete('historyEvidence', id)
    },
  ],
]

test.each(['state', 'local'] as const)(
  '%s record fails closed on all 26 evidence/integrity violations',
  async (side) => {
    const { t, owner, project, read, check } = await setup()
    const entry = await project()
    const linkId = await owner.mutation(review.confirmLocal, entry.confirm)
    const link = await read(linkId)
    for (const [name, change] of reversibleDamage) {
      let undo!: () => Promise<unknown>
      await t.run(async (ctx) => {
        undo = await change(ctx, entry[side])
      })
      expect(await check(link), name).toBeNull()
      expect(await owner.query(review.inspectLocal, entry.selection), name).toBeNull()
      await expect(owner.mutation(review.confirmLocal, entry.confirm), name).rejects.toThrow()
      await t.run(async () => {
        await undo()
      })
      expect(await check(link), name + ' restored').not.toBeNull()
    }
    // Missing original storage (irreversible) tested last, followed by withdrawal.
    await t.run((ctx) => ctx.storage.delete(entry[side].storageId))
    expect(await check(link), 'missing original').toBeNull()
    expect(await owner.query(review.inspectLocal, entry.selection), 'missing original').toBeNull()
    await expect(owner.mutation(review.confirmLocal, entry.confirm)).rejects.toThrow()
    await owner.mutation(review.withdrawLocal, { generation, linkId, reason })
  },
)

test('the digest binds the inspected context and the review reason, even when a quote survives', async () => {
  const { t, owner, project, read, check } = await setup()
  const { selection, confirm, local } = await project()
  await t.run((ctx) =>
    ctx.db.patch('pipelineDrafts', local.draft._id, {
      receipt: {
        ...local.draft.receipt,
        reviewNotes: 'The reviewer reconsidered the wording.',
      },
    }),
  )
  const revised = await owner.query(review.inspectLocal, selection)
  expect(revised?.digest).not.toBe(confirm.expectedDigest)
  await expect(owner.mutation(review.confirmLocal, confirm)).rejects.toThrow(
    /Inspect/,
  )
  const linkId = await owner.mutation(review.confirmLocal, {
    ...confirm,
    expectedDigest: revised!.digest,
  })
  const link = await read(linkId)
  expect(await check(link)).not.toBeNull()
  expect(await check({ ...link, state: 'candidate' })).toBeNull()
  expect(await check({ ...link, value: 'orleans-parish' })).toBeNull()
  await t.run((ctx) =>
    ctx.db.patch('historyReviews', link.localReview!.reviewId, {
      reason: 'Different reason.',
    }),
  )
  expect(await check(link)).toBeNull()
  await owner.mutation(review.withdrawLocal, { generation, linkId, reason })
})

test('a sealed generation keeps its checked evidence and rejects review changes', async () => {
  const { t, owner, project, read, check } = await setup()
  const { confirm } = await project()
  const linkId = await owner.mutation(review.confirmLocal, confirm)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  expect(await check(await read(linkId))).not.toBeNull()
  await expect(owner.mutation(review.confirmLocal, confirm)).rejects.toThrow(
    /sealed/,
  )
  await expect(
    owner.mutation(review.withdrawLocal, { generation, linkId, reason }),
  ).rejects.toThrow(/sealed/)
})
