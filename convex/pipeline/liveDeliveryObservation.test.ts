// @vitest-environment node
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import { TRACKERS } from '../trackerLinks'
import { configuration } from './catalog'
import { planDelivery, rehearseDelivery } from './delivery'
import type { DeliveryFollow } from './delivery'
import { discoverListing } from './discovery'
import { nextPage } from './liveDeliveryPlan'
import { asEvent, prove } from './liveDeliveryProof'
import {
  acceptNextModelItem,
  claimStage,
  patchWithUndo,
  storeTextRaw,
} from './testHelpers.fixture'

const { queue, backfill, archive, worker, releaseBuild, historyReview } =
  internal.pipeline
const shadow = 'monitor'
const generation = 'release'
const trackerSlug = 'synthetic-power-project'
const now = Date.parse('2026-12-21T14:00:00Z')
const hour = 3_600_000
const liveFrom = now - 7 * hour
const asOf = '2026-12-21'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(liveFrom - hour)
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://localhost:3210')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
  vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'false')
  vi.stubEnv('SOURCE_MONITORING_ENABLED', 'false')
  for (const key of ['OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'])
    vi.stubEnv(key, undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup(
  docket = 'U-37882',
  project: 'manual' | 'auto' | 'none' = 'manual',
) {
  const t = convexTest(schema, modules)
  const sourceSlug = 'lpsc-' + docket.toLowerCase()
  const match = {
    MatterNumber: docket,
    MatterId: docket === 'U-37882' ? 32728 : 32146,
  }
  const older = {
    DocumentType: 'Filing',
    DocumentId: 101,
    DateFiled: '/Date(1756209600000)/',
    Files: [{ FileId: 'AAAAAAAAAAA=', FileName: 'Earlier.pdf' }],
  }
  const order = {
    DocumentType: 'Order',
    DocumentId: 102,
    DateFiled: '/Date(' + (now - hour) + ')/',
    Files: [{ FileId: 'BBBBBBBBBBB=', FileName: 'Order.pdf' }],
  }
  const page = (Data: unknown[]) => Response.json({ Data, Total: Data.length })
  const mock = vi
    .fn()
    .mockResolvedValueOnce(page([match]))
    .mockResolvedValueOnce(page([order, older]))
    .mockResolvedValueOnce(page([{ OrderId: 102, Dockets: [match] }]))
  vi.stubGlobal('fetch', mock)
  const listing = await discoverListing(configuration(sourceSlug), 0, asOf)
  expect(listing.incomplete).toBe(false)
  expect(mock).toHaveBeenCalledTimes(3)
  const [document, previous] = listing.documents
  expect(document).toMatchObject({ recordKind: 'order', publishedDate: asOf })
  expect(document.postedDay).toBeUndefined()
  const quotes = [
    'ORDER NUMBER ' + docket,
    'IT IS ORDERED that the Commission approves a rate increase for Example Power.',
    'BY ORDER OF THE COMMISSION BATON ROUGE, LOUISIANA December 21, 2026',
  ]
  const raw = await storeTextRaw(t, quotes.join('\n'), document.url)
  async function start(name: string) {
    await t.mutation(queue.start, {
      generation: name,
      mode: name === shadow ? 'shadow' : 'backfill',
      sourceSlugs: [sourceSlug],
    })
    await t.mutation(backfill.begin, { generation: name })
    await t.mutation(backfill.advance, { generation: name, pass: 1 })
  }
  async function check(name: string, include: boolean) {
    await t.mutation(queue.refresh, { generation: name, sourceSlug })
    const { ticket, job } = await claimStage(t, name, 'discover')
    await t.mutation(archive.discoverBatch, {
      ...ticket,
      documents: include ? [document, previous] : [previous],
      last: true,
      incomplete: false,
    })
    return job.scanId
  }
  async function record(name: string) {
    const scanId = await check(name, true)
    const fetchJob = await claimStage(t, name, 'fetch')
    await t.mutation(archive.acceptFetch, { ...fetchJob.ticket, raw })
    const read = await claimStage(t, name, 'read')
    await t.action(worker.process, read.ticket)
    const saved = await acceptNextModelItem(
      t,
      name,
      { title: document.title, url: document.url },
      {
        headline: quotes[1],
        plainEnglishSummary: quotes[1],
        tldrBullets: [quotes[1]],
        category: 'utilities',
        status: 'approved',
        whoIsAffected: null,
        heatSignals: ['utility_rate_hike'],
        heatReason: 'Rate increase.',
        moneyImpact: { summary: 'Rate increase.', amountUsd: null },
        nextDeadline: { date: null, action: null },
        citations: quotes.map((quote) => ({ quote })),
      },
      { heatScore: 90 },
    )
    const review = {
      generation: name,
      reviewer: 'fixture',
      reason: 'Checked synthetic order.',
      evidenceId: saved.evidenceId,
      citationIndex: 1,
    }
    const partyId =
      project === 'auto'
        ? undefined
        : await t.mutation(historyReview.citeName, {
            ...review,
            relation: 'party',
            role: 'party',
            raw: 'Example Power',
          })
    const links = await t.run((ctx) =>
      ctx.db
        .query('historyLinks')
        .withIndex('by_evidenceId', (q) => q.eq('evidenceId', saved.evidenceId))
        .take(10),
    )
    const id = links.find((l) => l.role === 'primary' && l.value === docket)!
    if (project === 'manual' && partyId)
      await t.mutation(historyReview.connectProject, {
        ...review,
        partyId,
        identifierId: id._id,
        trackerSlug,
      })
    return {
      ...saved,
      scanId,
      targetId: fetchJob.job.targetId!,
      observationId: fetchJob.job.observationId!,
      partyId,
    }
  }
  await t.run((ctx) =>
    ctx.db.insert('trackers', {
      slug: trackerSlug,
      title: 'Example Power',
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      summaryPlainEnglish: 'Rates',
      totalDollarsLabel: 'Pending',
      statusLabel: 'Open',
      updatedAt: Date.now(),
    }),
  )
  if (project === 'auto') {
    const { rules: _, ...seed } = TRACKERS.find(
      (definition) => definition.slug === 'meta-richland-parish-data-center',
    )!
    await t.run((ctx) =>
      ctx.db.insert('trackers', { ...seed, updatedAt: Date.now() }),
    )
  }
  await start(shadow)
  const pre = await check(shadow, false)
  vi.setSystemTime(liveFrom + 60_000)
  const baseline = await check(shadow, false)
  vi.setSystemTime(now - hour + 60_000)
  const observed = await record(shadow)
  vi.setSystemTime(now)
  await start(generation)
  const released = await record(generation)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  const release = await t.mutation(releaseBuild.begin, {
    generation,
    rehearsal: true,
  })
  const built = await t.mutation(releaseBuild.advance, {
    generation,
    digest: release.digest,
  })
  expect(built.problems).toEqual([])
  const { permit, pub } = await t.run(async (ctx) => {
    const id = await ctx.db.insert('pipelineDeliveryPermits', {
      shadow,
      generation,
      liveFrom,
      epoch: 1,
      authorizedAt: now,
      releaseApproval: 'fixture',
      approval: 'fixture',
      shadowThrough: liveFrom - hour,
      shadowPass: 1,
    })
    return {
      permit: (await ctx.db.get('pipelineDeliveryPermits', id))!,
      pub: (await ctx.db.query('pipelinePublications').unique())!,
    }
  })
  const proof = (at = now) => t.run((ctx) => prove(ctx, permit, pub._id, at))
  expect(mock).toHaveBeenCalledTimes(3)
  return {
    t,
    permit,
    pub,
    proof,
    pre,
    baseline,
    observed,
    released,
    check,
    raw,
  }
}

const tracker = {
  targetType: 'tracker',
  targetKey: trackerSlug,
  since: liveFrom,
  cadence: 'both',
} as const
const context = (follows: DeliveryFollow[]) => ({
  timing: 'instant' as const,
  asOf: now,
  liveFrom,
  sender: shadow,
  mappings: [],
  reader: { slot: 1, state: 'verified' as const, follows, delivered: [] },
})
test.each(['U-37882', 'U-37425'])(
  '%s first appearance supports a question and a reviewed tracker without claiming a posting date',
  async (docket) => {
    const { proof, permit, observed } = await setup(docket)
    const candidate = (await proof())!.candidate
    expect(candidate.postedDay).toBeUndefined()
    expect(candidate.publishedDate).toBe(asOf)
    const event = asEvent(candidate, permit)
    expect(event.change).toBe('outcome')
    const follow = {
      targetType: 'matter',
      targetKey: observed.matterKey,
      changes: ['outcome'],
      since: liveFrom,
      cadence: 'both',
    } as const
    const joinedDuringReview = { ...follow, since: event.firstSeenAt + 1 }
    expect(
      planDelivery(
        [{ ...event, verifiedAt: now }],
        context([joinedDuringReview]),
      ).units,
    ).toEqual([])
    for (const follows of [[follow], [tracker], [follow, tracker]]) {
      const ctx = context(follows)
      const held = planDelivery([event], ctx)
      const first = rehearseDelivery(held, [event], ctx)
      expect(first.units).toEqual([
        { eventKey: observed.eventKey, revision: observed.eventKey },
      ])
      expect(
        rehearseDelivery(held, [event], { ...ctx, reader: first.reader }).units,
      ).toEqual([])
      expect(rehearseDelivery(held, [event], context([])).units).toEqual([])
    }
  },
)

test.each(['U-37882', 'U-37425'])(
  '%s can reach the seeded Meta tracker without manual review of each new order',
  async (docket) => {
    const { proof, permit } = await setup(docket, 'auto')
    const event = asEvent((await proof())!.candidate, permit)
    const targetKey = 'meta-richland-parish-data-center'
    expect(event.trackerSlugs).toEqual([targetKey])
    expect(
      planDelivery([event], context([{ ...tracker, targetKey }])).units,
    ).toHaveLength(1)
  },
)

test('the live planner saves one candidate and skips late and unsubscribed readers', async () => {
  const { t, permit, observed } = await setup()
  const [early] = await t.run(async (ctx) => {
    const ids: Id<'emailSubscribers'>[] = []
    for (const since of [liveFrom, now, liveFrom]) {
      const subscriberId = await ctx.db.insert('emailSubscribers', {
        addressHash: String(ids.length).repeat(64),
        encryptedAddress: 'offline',
        encryptionVersion: 1,
        state: ids.length === 2 ? 'unsubscribed' : 'verified',
        createdAt: since,
        updatedAt: since,
        verifiedAt: since,
      })
      ids.push(subscriberId)
      const fields = {
        subscriberId,
        createdAt: since,
        updatedAt: since,
        cadence: 'instant' as const,
      }
      await ctx.db.insert('follows', {
        ...fields,
        targetType: 'tracker',
        targetKey: trackerSlug,
      })
      await ctx.db.insert('follows', {
        ...fields,
        targetType: 'matter',
        targetKey: observed.matterKey,
        question: 'What did the commission decide?',
        changes: ['outcome'],
      })
    }
    return ids
  })
  for (let i = 0; i < 12; i++) {
    const page = await t.run((ctx) => nextPage(ctx, permit, 'instant'))
    if (page.state === 'done') break
    // Stop before transport. Mark the simulated plan cancelled so the
    // next call can continue checking the other readers.
    if (page.outboxId)
      await t.run((ctx) =>
        ctx.db.patch('pipelineDeliveryOutbox', page.outboxId!, {
          state: 'cancelled',
        }),
      )
  }
  await t.run(async (ctx) => {
    const row = await ctx.db.query('pipelineDeliveryCandidates').unique()
    expect(row?.publishedDate).toBe(asOf)
    expect(row?.postedDay).toBeUndefined()
    expect(await ctx.db.query('pipelineDeliveryOutbox').unique()).toMatchObject(
      { subscriberId: early, selected: [row!._id] },
    )
    expect(await ctx.db.query('emailDeliveries').first()).toBeNull()
    expect(await ctx.db.query('pipelineDeliverySweeps').unique()).toMatchObject(
      { phase: 'done', readers: 2 },
    )
  })
})

test('a cited party alone never grants a tracker alert', async () => {
  const { permit, proof } = await setup('U-37882', 'none')
  const event = asEvent((await proof())!.candidate, permit)
  expect(event.trackerSlugs).toEqual([])
  expect(planDelivery([event], context([tracker])).units).toEqual([])
})

test('rejects gaps, imported or revised records, old dates and withdrawn evidence', async () => {
  const { t, proof, pre, baseline, observed, released, pub } = await setup()
  expect(await proof()).not.toBeNull()
  const patch = patchWithUndo.bind(null, t)
  const { listing, older, original } = await t.run(async (ctx) => ({
    listing: (await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', shadow),
      )
      .unique())!,
    older: (await ctx.db
      .query('pipelineObservations')
      .withIndex('by_scanId_and_targetId', (q) => q.eq('scanId', baseline))
      .unique())!,
    original: (await ctx.db.get(
      'pipelineObservations',
      observed.observationId,
    ))!,
  }))
  const holds = [
    // An excluded URL may have been assigned a new agency document ID.
    () =>
      patch('pipelineObservations', older._id, {
        url: original.url,
        urlHash: original.urlHash,
      }),
    () => patch('pipelineListings', listing._id, { intervalMs: 3 * hour }),
    () => patch('pipelineScans', pre, { problem: 'partial_listing' }),
    () => patch('pipelineScans', baseline, { checkedAt: undefined }),
    () => patch('pipelineScans', baseline, { problem: 'partial_listing' }),
    () => patch('pipelineScans', baseline, { held: 1 }),
    () => patch('pipelineScans', baseline, { pending: 1 }),
    () => patch('pipelineScans', baseline, { failed: 1 }),
    () => patch('pipelineScans', baseline, { finishedAt: now }),
    () => patch('pipelineScans', baseline, { startedAt: liveFrom - 1 }),
    () => patch('pipelineScans', baseline, { listingKey: 'lpsc-u-37425:0' }),
    () => patch('pipelineScans', observed.scanId, { checkedAt: undefined }),
    () => patch('pipelineScans', observed.scanId, { failed: 1 }),
    () =>
      patch('pipelineTargets', observed.targetId, { firstSeenAt: liveFrom }),
    () => patch('pipelineTargets', observed.targetId, { unresolved: true }),
    () =>
      patch('pipelineVersions', observed.versionId, {
        previousVersionId: observed.versionId,
      }),
    () =>
      patch('pipelineVersions', observed.versionId, {
        revisedDay: '2026-12-19',
      }),
    () =>
      patch('pipelineVersions', observed.versionId, {
        postedDay: '2026-12-22',
      }),
    () =>
      patch('pipelineVersions', observed.versionId, { postedDay: 'not-a-day' }),
    () =>
      patch('pipelineVersions', observed.versionId, { selection: 'context' }),
    () =>
      patch('pipelineObservations', observed.observationId, {
        status: 'unchanged',
      }),
    () => patch('historyLinks', observed.partyId!, { state: 'withdrawn' }),
    () =>
      patch('pipelinePublications', pub._id, {
        recordText: 'Routing number: 123456789 Account number: 12345678',
      }),
  ]
  for (const hold of holds) {
    const undo = await hold()
    expect(await proof(), hold.toString()).toBeNull()
    await undo()
  }
  for (const publishedDate of ['2026-12-20', '2026-12-22']) {
    const undos = [
      await patch('pipelineVersions', released.versionId, { publishedDate }),
      await patch('pipelineVersions', observed.versionId, { publishedDate }),
      await patch('pipelineObservations', observed.observationId, {
        publishedDate,
      }),
    ]
    expect(await proof()).toBeNull()
    for (const undo of undos) await undo()
  }
  expect(await proof()).not.toBeNull()
  expect(await proof(now + 12 * hour)).toBeNull()
  // A normal successful listing between the launch and the new order is
  // required. Suppress the first scan after launch even with a filing day.
  await t.run((ctx) => ctx.db.delete('pipelineScans', baseline))
  expect(await proof()).toBeNull()
})

test('rechecking an unchanged file preserves the first clock and removal stops the plan', async () => {
  const { t, proof, check, raw } = await setup()
  const original = (await proof())!.candidate
  vi.setSystemTime(now + hour)
  await check(shadow, true)
  expect(await proof(Date.now())).toBeNull()
  const fetchJob = await claimStage(t, shadow, 'fetch')
  await t.mutation(archive.acceptFetch, { ...fetchJob.ticket, raw })
  expect((await proof(Date.now()))?.candidate).toEqual(original)
  vi.setSystemTime(now + 2 * hour)
  await check(shadow, false)
  expect(await proof(Date.now())).toBeNull()
})

test('a known held attachment on another docket entry cannot suppress a new signed order', async () => {
  const { t, proof, baseline, observed } = await setup()
  const heldJob = await t.run(async (ctx) => {
    const listing = await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', shadow),
      )
      .unique()
    const other = await ctx.db
      .query('pipelineObservations')
      .withIndex('by_scanId_and_targetId', (q) => q.eq('scanId', baseline))
      .unique()
    await ctx.db.patch('pipelineScans', observed.scanId, { held: 1 })
    await ctx.db.patch('pipelineListings', listing!._id, {
      lastProblem: 'incomplete_review',
      lastCompleteAt: undefined,
    })
    return ctx.db.insert('pipelineJobs', {
      generation: shadow,
      scanId: observed.scanId,
      stage: 'read',
      sourceSlug: listing!.sourceSlug,
      state: 'held',
      lane: 'followup',
      reason: 'oversized_file',
      attempts: 1,
      createdAt: now,
      updatedAt: now,
      dueAt: now,
      targetId: other!.targetId,
    })
  })
  expect(await proof()).not.toBeNull()
  await t.run((ctx) =>
    ctx.db.patch('pipelineJobs', heldJob, { targetId: observed.targetId }),
  )
  expect(await proof()).toBeNull()
})
