// @vitest-environment node
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import type { MatterChange } from '../validators'
import { fixtureMarker } from './handoffRecords'

const {
  handoff,
  queue,
  release,
  historyReview,
  historyLegacy,
  archive,
  results,
  worker,
} = internal.pipeline
const monday = Date.parse('2026-12-21T14:00:00Z')
const pair = { previous: 'previous', candidate: 'candidate' }
const generations = [pair.previous, pair.candidate]
const audit = {
  reviewer: 'test',
  reason: 'Compared the two recorded vote passages.',
  citationIndex: 1,
}
const scratch = () => convexTest(schema, modules)
type Harness = ReturnType<typeof scratch>
const control = { ...pair, switchEpoch: 1, epoch: 0, sender: pair.candidate }
const plan = { epoch: 1, slot: 1, timing: 'instant' } as const
const account = {
  state: 'verified' as const,
  verifiedAt: monday,
  createdAt: monday,
  updatedAt: monday,
  encryptionVersion: 1 as const,
  encryptedAddress: 'unusable-fixture',
}
const simulate = (t: Harness, id: Id<'pipelineHandoffIntents'>) =>
  t.mutation(handoff.simulate, { intentId: id, transport: 'accepted' })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(monday)
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:8081')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
  vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
  for (const k of ['PIPELINE_SHADOW_ENABLED', 'SOURCE_MONITORING_ENABLED'])
    vi.stubEnv(k, 'false')
  for (const k of ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY'])
    vi.stubEnv(k, undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No network in a rehearsal.')
    }),
  )
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup() {
  const t = scratch()
  for (const generation of generations)
    await t.mutation(queue.start, {
      generation,
      mode: 'shadow',
      sourceSlugs: ['lpsc'],
    })
  await t.mutation(release.pauseSender, {
    epoch: 0,
    reason: 'Simulate in the offline restore.',
  })
  await t.mutation(handoff.setSender, control)
  const subscriberId = await t.run((ctx) =>
    ctx.db.insert('emailSubscribers', {
      ...account,
      addressHash: fixtureMarker(1),
    }),
  )
  await t.mutation(handoff.setSuppression, { slot: 1, status: 'clear' })
  vi.setSystemTime(monday + 60_000)
  const follow = (
    targetKey: string,
    changes: MatterChange[] = ['outcome'],
    since = monday,
  ) =>
    t.run((ctx) =>
      ctx.db.insert('follows', {
        subscriberId,
        targetKey,
        changes,
        targetType: 'matter',
        question: 'What did the board decide?',
        cadence: 'both',
        createdAt: since,
        updatedAt: since,
      }),
    )
  return { t, subscriberId, follow }
}

// File bytes and verdicts are synthetic. Let the worker, history evaluator,
// and proof loader produce the actual keys, dates, evidence and changes.
async function stage(
  t: Harness,
  generation: string,
  n: number,
  amount = 5_000_000,
  postedDay = '2026-12-21',
  upcoming = false,
) {
  const heading = 'RESOLUTION NO. 2026-' + n
  const statement = upcoming
    ? 'The board will vote on the school roof budget on December 22, 2026.'
    : 'The board approved a $' +
      amount.toLocaleString('en-US') +
      ' budget for the school roof. The motion passed 4:1.'
  const text =
    heading +
    '\nSchool facilities committee. The following item concerns the district budget.\n' +
    statement
  const url =
    'https://lpsc.louisiana.gov/docs/test-only/' +
    (upcoming ? 'agenda-' : 'minutes-') +
    n +
    '-' +
    amount +
    '.txt'
  const document = {
    title: upcoming ? 'Synthetic agenda' : 'Synthetic minutes',
    url,
    recordKind: upcoming ? ('agenda' as const) : ('minutes' as const),
    postedDay,
    meetingDay: upcoming ? '2026-12-22' : '2026-12-21',
  }
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])))
  const raw = {
    storageId,
    digest: createHash('sha256').update(text).digest('hex'),
    bytes: Buffer.byteLength(text),
    contentType: 'text/plain',
    finalUrl: url,
  }
  await t.mutation(archive.stage, {
    generation,
    listingKey: 'lpsc:0',
    document,
  })
  const fetchJob = await t.mutation(queue.claimNext, { generation })
  await t.mutation(archive.acceptFetch, { ...fetchJob!, raw })
  const read = await t.mutation(queue.claimNext, { generation })
  const readStage = await t.run(
    async (ctx) => (await ctx.db.get('pipelineJobs', read!.jobId))?.stage,
  )
  expect(readStage).toBe('read')
  await t.action(worker.process, read!)
  const ticket = await t.mutation(queue.claimNext, { generation })
  const item = await t.run(async (ctx) => {
    const job = await ctx.db.get('pipelineJobs', ticket!.jobId)
    if (!job?.itemId || job.stage !== 'model')
      throw new Error('Missing fixture job.')
    return ctx.db.get('pipelineItems', job.itemId)
  })
  if (!item || !ticket) throw new Error('Missing staged evidence.')
  const receipt = reviewedFields(
    {
      ...document,
      sourceName: 'Synthetic board',
      text: item.evidence,
      jurisdictionSlug: 'louisiana',
    },
    cleanDraft({
      status: upcoming ? 'upcoming_vote' : 'approved',
      headline: statement,
      plainEnglishSummary: statement,
      tldrBullets: [statement],
      moneyImpact: upcoming
        ? { summary: 'No amount stated.', amountUsd: null }
        : { summary: statement, amountUsd: amount },
      whoIsAffected: null,
      nextDeadline: { date: upcoming ? '2026-12-22' : null, action: null },
      citations: [{ quote: heading }, { quote: statement }],
      heatSignals: ['budget'],
      heatReason: 'Roof budget.',
    }),
    'gemini-4-neon',
    {
      reviewModel: 'meta/muse-ember-1.1',
      decision: {
        reviewState: 'verified',
        reviewNotes: 'Fixture verdict.',
        heat: enforceHeatBand(60, ['budget']),
      },
    },
  )
  expect(
    await t.mutation(results.accept, {
      ...ticket,
      result: {
        verified: [receipt],
        flagged: [],
        disposition: 'verified',
        reason: 'Synthetic fixture.',
        fingerprint: item.fingerprint,
      },
    }),
  ).toBe(true)
  const draft = await t.run((ctx) =>
    ctx.db
      .query('pipelineDrafts')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .unique(),
  )
  const evidence = await t.run((ctx) =>
    ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_itemKey', (q) =>
        q.eq('generation', generation).eq('itemKey', item.itemKey),
      )
      .unique(),
  )
  if (!draft?.eventKey || !draft.matterKey || !evidence)
    throw new Error('Missing reviewed proof.')
  return {
    draftId: draft._id,
    jobId: ticket.jobId,
    matterKey: draft.matterKey,
    eventKey: draft.eventKey,
    generation,
    evidence,
    receipt,
    text,
    url,
  }
}
type Row = Awaited<ReturnType<typeof stage>>
async function vote(t: Harness, n = 9101, amount?: number, postedDay?: string) {
  const previous = await stage(t, pair.previous, n, amount, postedDay)
  const candidate = await stage(t, pair.candidate, n, amount, postedDay)
  expect(previous.eventKey).toBe(candidate.eventKey)
  expect(previous.matterKey).toBe(candidate.matterKey)
  return {
    previous,
    candidate,
    draftIds: [candidate.draftId],
    matterKey: candidate.matterKey,
  }
}
async function reader() {
  const setupState = await setup()
  const row = await vote(setupState.t)
  const followId = await setupState.follow(row.matterKey)
  return {
    ...setupState,
    ...row,
    followId,
    args: { ...plan, draftIds: row.draftIds },
  }
}

test('only an isolated restore can simulate, and the real sender always stays paused', async () => {
  const { t, args } = await reader()
  const reserved = await t.mutation(handoff.plan, args)
  expect(reserved).toMatchObject({ state: 'planned', count: 1 })
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://not-local.invalid')
  await expect(t.mutation(handoff.plan, args)).rejects.toThrow(/isolated/)
  await expect(simulate(t, reserved.intentId!)).rejects.toThrow(/isolated/)
  await expect(t.query(handoff.inspect, { slot: 1 })).rejects.toThrow(
    /isolated/,
  )
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://localhost:8081')
  expect(await simulate(t, reserved.intentId!)).toMatchObject({
    state: 'rehearsed',
    count: 1,
  })
  expect(await t.query(release.current, {})).toMatchObject({
    sender: 'paused',
    epoch: 1,
  })
  expect(
    await t.run((ctx) => ctx.db.query('emailDeliveries').first()),
  ).toBeNull()
  expect(
    await t.run((ctx) => ctx.db.system.query('_scheduled_functions').first()),
  ).toBeNull()
})
test('concurrent reservations and duplicate acknowledgements leave one durable handoff per timing across rollback', async () => {
  const { t, subscriberId, args, previous } = await reader()
  await t.run((ctx) =>
    ctx.db.insert('follows', {
      subscriberId,
      targetType: 'jurisdiction',
      targetKey: 'all',
      cadence: 'both',
      createdAt: monday,
      updatedAt: monday,
    }),
  )
  const overlapping = {
    ...args,
    draftIds: [...args.draftIds, ...args.draftIds],
  }
  for (const timing of ['instant', 'weekly'] as const) {
    const request = { ...overlapping, timing }
    const plans = await Promise.all([
      t.mutation(handoff.plan, request),
      t.mutation(handoff.plan, request),
    ])
    expect(plans.map((p) => p.count).sort()).toEqual([0, 1])
    const intent = plans.find((p) => p.count === 1)!.intentId!
    const attempts = await Promise.all([
      simulate(t, intent),
      simulate(t, intent),
    ])
    expect(attempts.map((p) => p.count).sort()).toEqual([0, 1])
    expect((await t.mutation(handoff.plan, request)).reason).toBe('duplicate')
  }
  expect(
    (await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').take(10)))
      .length,
  ).toBe(3)
  await t.mutation(handoff.setSender, { ...control, epoch: 1, sender: null })
  expect((await t.mutation(handoff.plan, args)).reason).toBe('paused')
  await t.mutation(handoff.setSender, {
    ...control,
    epoch: 2,
    sender: pair.previous,
  })
  for (const timing of ['instant', 'weekly'] as const) {
    expect(
      (
        await t.mutation(handoff.plan, {
          ...args,
          epoch: 3,
          draftIds: [previous.draftId],
          timing,
        })
      ).reason,
    ).toBe('duplicate')
  }
  expect((await t.query(handoff.inspect, { slot: 1 })).intents).toHaveLength(2)
})

test.each([
  'pending',
  'unverified',
  'unsubscribed',
  'leftover_unsubscribe',
  'suppressed',
  'unknown',
  'missing_suppression',
  'duplicate_account',
  'duplicate_follow',
  'wrong_changes',
  'wrong_cadence',
  'newer_consent',
  'no_follows',
  'missing_marker',
])(
  'a held plan is cancelled when the account changes to %s',
  async (change) => {
    const { t, args, subscriberId, followId, follow, matterKey } =
      await reader()
    const reserved = await t.mutation(handoff.plan, args)
    expect(reserved.state).toBe('planned')
    vi.setSystemTime(Date.now() + 1000)
    if (change === 'suppressed' || change === 'unknown')
      await t.mutation(handoff.setSuppression, { slot: 1, status: change })
    if (change === 'duplicate_follow') await follow(matterKey)
    await t.run(async ({ db }) => {
      if (change === 'pending' || change === 'unsubscribed')
        await db.patch('emailSubscribers', subscriberId, { state: change })
      if (change === 'unverified')
        await db.patch('emailSubscribers', subscriberId, {
          verifiedAt: undefined,
        })
      if (change === 'leftover_unsubscribe')
        await db.patch('emailSubscribers', subscriberId, {
          unsubscribedAt: Date.now(),
        })
      if (change === 'duplicate_account')
        await db.insert('emailSubscribers', {
          ...account,
          addressHash: fixtureMarker(1),
        })
      if (change === 'wrong_changes')
        await db.patch('follows', followId, { changes: ['date'] })
      if (change === 'wrong_cadence')
        await db.patch('follows', followId, { cadence: 'weekly' })
      if (change === 'newer_consent')
        await db.patch('follows', followId, { updatedAt: Date.now() })
      if (change === 'no_follows') await db.delete('follows', followId)
      if (change === 'missing_marker')
        await db.patch('emailSubscribers', subscriberId, {
          addressHash: 'a'.repeat(64),
        })
      if (change === 'missing_suppression') {
        const row = await db.query('pipelineHandoffSuppressions').first()
        await db.delete('pipelineHandoffSuppressions', row!._id)
      }
    })
    expect(await simulate(t, reserved.intentId!)).toMatchObject({
      state: 'cancelled',
      count: 0,
    })
    expect((await t.mutation(handoff.plan, args)).count).toBe(0)
    expect(
      await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').first()),
    ).toBeNull()
  },
)

test('one Chicago Monday edition holds its whole batch. An edited choice releases every unsent key', async () => {
  const { t, args, follow } = await reader()
  const next = await vote(t, 9102)
  const second = await follow(next.matterKey)
  const both = {
    ...args,
    timing: 'weekly' as const,
    draftIds: [...args.draftIds, ...next.draftIds],
  }
  const reserved = await t.mutation(handoff.plan, both)
  expect(reserved.count).toBe(2)
  expect(
    await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').take(5)),
  ).toHaveLength(3)
  await t.run((ctx) => ctx.db.delete('follows', second))
  expect((await simulate(t, reserved.intentId!)).state).toBe('cancelled')
  expect(
    await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').first()),
  ).toBeNull()
  const fresh = await t.mutation(handoff.plan, both)
  expect(fresh.count).toBe(1)
  expect((await simulate(t, fresh.intentId!)).count).toBe(1)
  await follow(next.matterKey)
  expect(
    (await t.mutation(handoff.plan, { ...both, draftIds: next.draftIds }))
      .reason,
  ).toBe('edition_used')
  expect(
    (await t.mutation(handoff.plan, { ...args, draftIds: next.draftIds }))
      .count,
  ).toBe(1)
})
test('a paused sender, switch epoch or expired lease invalidates only unsent plans', async () => {
  const { t, args } = await reader()
  const reserve = () => t.mutation(handoff.plan, args)
  const first = await reserve()
  vi.setSystemTime(Date.now() + 301_000)
  const replacement = await reserve()
  expect(replacement.count).toBe(1)
  expect(await simulate(t, first.intentId!)).toMatchObject({
    state: 'cancelled',
    reason: 'expired',
    count: 0,
  })
  await t.mutation(release.pauseSender, { epoch: 1, reason: 'Restore rewind.' })
  expect((await simulate(t, replacement.intentId!)).reason).toBe(
    'sender_changed',
  )
  expect((await reserve()).count).toBe(0)
  await expect(
    t.mutation(handoff.setSender, { ...control, epoch: 1, sender: null }),
  ).rejects.toThrow(/epochs/)
  await t.mutation(handoff.setSender, {
    ...control,
    switchEpoch: 2,
    epoch: 1,
    sender: null,
  })
  await t.mutation(handoff.setSender, { ...control, switchEpoch: 2, epoch: 2 })
  const next = await t.mutation(handoff.plan, { ...args, epoch: 3 })
  expect(next.state).toBe('planned')
  await t.mutation(release.resumeLegacy, {
    epoch: 2,
    reason: 'Return to the old reader.',
  })
  expect((await simulate(t, next.intentId!)).reason).toBe('paused')
  expect((await t.query(handoff.inspect, { slot: 1 })).active).toBe(false)
  expect(
    await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').first()),
  ).toBeNull()
})
test.each(['confirmed', 'not_dispatched'] as const)(
  'unknown transport holds both histories until explicit %s reconciliation',
  async (decision) => {
    const { t, args, previous } = await reader()
    const held = await t.mutation(handoff.plan, args)
    const intentId = held.intentId!
    expect(
      await t.mutation(handoff.simulate, { intentId, transport: 'unknown' }),
    ).toMatchObject({ state: 'uncertain', count: 0 })
    vi.setSystemTime(Date.now() + 301_000)
    expect((await t.mutation(handoff.cancel, { intentId })).state).toBe(
      'uncertain',
    )
    expect((await simulate(t, intentId)).state).toBe('uncertain')
    expect(await t.query(handoff.inspect, { slot: 1 })).toMatchObject({
      active: false,
      epoch: 2,
    })
    const resume = { ...control, epoch: 2, sender: pair.previous }
    await expect(t.mutation(handoff.setSender, resume)).rejects.toThrow(
      /uncertain/,
    )
    expect(
      (await t.mutation(handoff.resolve, { intentId, decision })).reason,
    ).toBe(decision)
    const contrary = decision === 'confirmed' ? 'not_dispatched' : 'confirmed'
    expect(
      (await t.mutation(handoff.resolve, { intentId, decision: contrary }))
        .reason,
    ).toBe(decision)
    await t.mutation(handoff.setSender, resume)
    const rolled = await t.mutation(handoff.plan, {
      ...args,
      epoch: 3,
      draftIds: [previous.draftId],
    })
    expect(rolled.count).toBe(decision === 'confirmed' ? 0 : 1)
    if (rolled.intentId)
      expect((await simulate(t, rolled.intentId)).count).toBe(1)
    expect(
      await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').take(2)),
    ).toHaveLength(1)
  },
)
test('either history can veto a plan before handoff', async () => {
  const { t, args, previous } = await reader()
  const held = await t.mutation(handoff.plan, args)
  await t.mutation(historyReview.reviewEvent, {
    ...audit,
    generation: previous.generation,
    evidenceId: previous.evidence._id,
    action: 'hold',
  })
  expect(await simulate(t, held.intentId!)).toMatchObject({
    state: 'cancelled',
    reason: 'stale_evidence',
  })
  expect((await t.mutation(handoff.plan, args)).count).toBe(0)
})
test('the caller cannot hide a missing peer, old post or conflicting version of the same vote', async () => {
  const { t, follow } = await setup()
  const selected = await stage(t, pair.candidate, 9110)
  await follow(selected.matterKey)
  const attempt = () =>
    t.mutation(handoff.plan, { ...plan, draftIds: [selected.draftId] })
  expect((await attempt()).reason).toBe('conflict')
  const other = await stage(t, pair.previous, 9110, 4_980_000)
  expect(other.eventKey).toBe(selected.eventKey)
  expect((await attempt()).reason).toBe('conflict')
  const older = await vote(t, 9111, undefined, '2026-12-20')
  await follow(older.matterKey)
  for (const timing of ['instant', 'weekly'] as const)
    expect(
      (
        await t.mutation(handoff.plan, {
          ...plan,
          timing,
          draftIds: older.draftIds,
        })
      ).count,
    ).toBe(0)
})

async function legacy(t: Harness, row: Row, slug = 'old-vote') {
  const receiptId = await t.run(async ({ db }) => {
    const sourceId = await db.insert('sources', {
      slug: 'lpsc',
      name: 'Test board',
      category: 'utility',
      rootUrl: new URL(row.url).origin,
      allowedHosts: [new URL(row.url).hostname],
      adapterType: 'fixture',
      jurisdictionSlug: 'louisiana',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await db.insert('sourceDocuments', {
      sourceId,
      url: row.url,
      title: 'Synthetic minutes',
      contentHash: createHash('sha256').update(row.text).digest('hex'),
      extractedText: row.text,
      extractedTextTruncated: false,
      publishedDate: '2026-12-21',
      fetchedAt: Date.now(),
      status: 'extracted',
    })
    return db.insert('receipts', {
      ...row.receipt,
      slug,
      sourceId,
      documentId,
      publishedAt: Date.now(),
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
  })
  const link = async (event: Row) => {
    const key = { generation: event.generation, receiptSlug: slug }
    const original = await t.query(historyLegacy.byReceipt, key)
    if (!original) throw new Error('No original claim.')
    return t.mutation(historyLegacy.link, {
      ...key,
      ...audit,
      evidenceId: event.evidence._id,
      expectedDigest: original.digest,
      passage: event.evidence.citations[1].quote,
      legacyCitationIndex: 1,
      claimKeys: original.unlinked,
    })
  }
  const deliver = (
    subscriberId: Id<'emailSubscribers'>,
    status: 'sent' | 'queued' | 'failed',
    week?: string,
  ) =>
    t.run((ctx) =>
      ctx.db.insert('emailDeliveries', {
        subscriberId,
        status,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        receiptIds: [receiptId],
        kind: week ? 'weekly_roundup' : 'instant_alert',
        idempotencyKey: week
          ? 'weekly:' + subscriberId + ':' + week
          : 'instant:' + subscriberId + ':' + receiptId,
      }),
    )
  return { receiptId, link, deliver }
}

test.each(['queued', 'sent', 'failed'] as const)(
  'an old %s intent requires complete agreement before either channel can proceed',
  async (status) => {
    const { t, previous, candidate, subscriberId, args } = await reader()
    const old = await legacy(t, previous)
    const oldId = await old.deliver(subscriberId, status)
    const planAgain = () => t.mutation(handoff.plan, args)
    expect((await planAgain()).reason).toBe('unresolved_delivery')
    await old.link(previous)
    expect((await planAgain()).reason).toBe('unresolved_delivery')
    await old.link(candidate)
    expect((await planAgain()).reason).toBe('duplicate')
    expect(
      await t.run((ctx) => ctx.db.query('pipelineHandoffMappings').take(3)),
    ).toHaveLength(1)
    const weekly = { ...args, timing: 'weekly' as const }
    const reserved = await t.mutation(handoff.plan, weekly)
    expect(reserved.count).toBe(1)
    await old.deliver(subscriberId, status, '2026-12-21')
    expect(await simulate(t, reserved.intentId!)).toMatchObject({
      state: 'cancelled',
      reason: 'duplicate',
      count: 0,
    })
    expect(
      await t.run((ctx) => ctx.db.query('pipelineHandoffMappings').take(3)),
    ).toHaveLength(2)
    await t.mutation(handoff.setSender, { ...control, epoch: 1, sender: null })
    await t.mutation(handoff.setSender, {
      ...control,
      epoch: 2,
      sender: pair.previous,
    })
    const rotated = { ...weekly, epoch: 3, draftIds: [previous.draftId] }
    expect((await t.mutation(handoff.plan, rotated)).reason).toBe('duplicate')
    await t.run((ctx) => ctx.db.delete('emailDeliveries', oldId))
    expect((await t.mutation(handoff.plan, rotated)).reason).toBe(
      'unresolved_delivery',
    )
  },
)

test('an unreviewed mapping, an invalid old Monday key and a revoked link block the full batch', async () => {
  const { t, candidate, previous, subscriberId, follow } = await reader()
  const old = await legacy(t, previous)
  await old.link(previous)
  const reviewed = await old.link(candidate)
  const next = await vote(t, 9102)
  await follow(next.matterKey)
  const request = { ...plan, draftIds: next.draftIds }
  const invalid = await old.deliver(subscriberId, 'sent', '2026-12-22')
  expect((await t.mutation(handoff.plan, request)).reason).toBe(
    'unresolved_delivery',
  )
  await t.run((ctx) =>
    ctx.db.patch('emailDeliveries', invalid, {
      idempotencyKey: 'weekly:' + subscriberId + ':2026-12-21',
    }),
  )
  expect(
    (await t.mutation(handoff.plan, { ...request, timing: 'weekly' })).reason,
  ).toBe('edition_used')
  const reserved = await t.mutation(handoff.plan, request)
  expect(reserved.count).toBe(1)
  await t.mutation(historyLegacy.revoke, {
    reviewer: audit.reviewer,
    reason: audit.reason,
    generation: pair.candidate,
    linkId: reviewed,
  })
  expect(await simulate(t, reserved.intentId!)).toMatchObject({
    state: 'cancelled',
    reason: 'unresolved_delivery',
  })
  expect(
    await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').first()),
  ).toBeNull()
})

test('same-day inventory in either history cancels a previously eligible vote', async () => {
  const { t, previous, args } = await reader()
  const weekly = await t.mutation(handoff.plan, { ...args, timing: 'weekly' })
  const instant = await t.mutation(handoff.plan, args)
  expect(weekly.count + instant.count).toBe(2)
  await legacy(t, previous)
  vi.setSystemTime(Date.now() + 2000)
  await t.mutation(internal.pipeline.backfill.begin, {
    generation: pair.previous,
    catchUp: false,
  })
  for (const intent of [weekly, instant])
    expect(await simulate(t, intent.intentId!)).toMatchObject({
      state: 'cancelled',
      reason: 'stale_evidence',
    })
  expect((await t.mutation(handoff.plan, args)).count).toBe(0)
})

test('a reviewed correction is a new revision for direct opt-ins alone', async () => {
  const { t, previous, candidate, args, followId } = await reader()
  const first = await t.mutation(handoff.plan, args)
  expect((await simulate(t, first.intentId!)).count).toBe(1)
  // The first reader explicitly adds corrections before the board's
  // correction. A second reader keeps the old outcome and parish choices.
  await t.run(async ({ db }) => {
    await db.patch('follows', followId, {
      changes: ['outcome', 'correction'],
      updatedAt: Date.now(),
    })
    const subscriberId = await db.insert('emailSubscribers', {
      ...account,
      addressHash: fixtureMarker(2),
    })
    const choice = {
      subscriberId,
      cadence: 'both' as const,
      createdAt: monday,
      updatedAt: monday,
    }
    await db.insert('follows', {
      ...choice,
      targetType: 'jurisdiction',
      targetKey: 'all',
    })
    await db.insert('follows', {
      ...choice,
      targetType: 'matter',
      targetKey: previous.matterKey,
      question: 'Roof budget',
      changes: ['outcome'],
    })
  })
  await t.mutation(handoff.setSuppression, { slot: 2, status: 'clear' })
  vi.setSystemTime(Date.now() + 1000)
  const amended = await vote(t, 9101, 4_980_000)
  vi.setSystemTime(Date.now() + 1000)
  for (const lane of ['previous', 'candidate'] as const) {
    const next = amended[lane]
    const original = lane === 'previous' ? previous : candidate
    const proof = {
      ...audit,
      generation: next.generation,
      evidenceId: next.evidence._id,
    }
    await t.mutation(historyReview.reviewEvent, {
      ...proof,
      action: 'correction',
      targetEventKey: original.eventKey,
    })
    await t.mutation(historyReview.reconcileJob, {
      ...proof,
      jobId: next.jobId,
    })
  }
  for (const timing of ['instant', 'weekly'] as const) {
    expect(
      (
        await t.mutation(handoff.plan, {
          ...args,
          timing,
          slot: 2,
          draftIds: amended.draftIds,
        })
      ).count,
    ).toBe(0)
  }
  const next = await t.mutation(handoff.plan, {
    ...args,
    draftIds: amended.draftIds,
  })
  expect(next.count).toBe(1)
  expect((await simulate(t, next.intentId!)).count).toBe(1)
  const rows = await t.run((ctx) =>
    ctx.db.query('pipelineHandoffIntents').take(4),
  )
  expect(rows).toHaveLength(2)
  expect(rows[1].units[0].eventKey).toBe(rows[0].units[0].eventKey)
  expect(rows[1].units[0].revision).not.toBe(rows[0].units[0].revision)
  expect(
    (await t.mutation(handoff.plan, { ...args, draftIds: amended.draftIds }))
      .reason,
  ).toBe('duplicate')
})

test('an upcoming hearing uses the direct date setting and a replaced account cannot inherit a suppression check', async () => {
  const { t, subscriberId, follow } = await setup()
  const hearing = await stage(
    t,
    pair.candidate,
    9120,
    undefined,
    undefined,
    true,
  )
  await stage(t, pair.previous, 9120, undefined, undefined, true)
  await follow(hearing.matterKey, ['date'])
  const request = { ...plan, draftIds: [hearing.draftId] }
  const scheduled = await t.mutation(handoff.plan, request)
  expect(scheduled.count).toBe(1)
  await t.run(async ({ db }) => {
    await db.delete('emailSubscribers', subscriberId)
    const replacement = await db.insert('emailSubscribers', {
      ...account,
      addressHash: fixtureMarker(1),
    })
    await db.insert('follows', {
      subscriberId: replacement,
      targetType: 'matter',
      targetKey: hearing.matterKey,
      question: 'Same question',
      changes: ['date'],
      cadence: 'instant',
      createdAt: monday,
      updatedAt: monday,
    })
  })
  expect((await simulate(t, scheduled.intentId!)).reason).toBe('suppressed')
  expect((await t.mutation(handoff.plan, request)).reason).toBe('suppressed')
  await expect(
    t.mutation(handoff.setSuppression, { slot: 1, status: 'clear' }),
  ).rejects.toThrow(/reuse/)
})
test('a held roundup cannot cross Monday midnight in Chicago or revive on a later retry', async () => {
  const { t, args } = await reader()
  vi.setSystemTime(Date.parse('2026-12-28T05:59:00Z'))
  const batch = { ...args, timing: 'weekly' as const }
  const held = await t.mutation(handoff.plan, batch)
  expect(held.state).toBe('planned')
  vi.setSystemTime(Date.parse('2026-12-28T06:00:00Z'))
  expect((await simulate(t, held.intentId!)).reason).toBe('expired')
  const fresh = await t.mutation(handoff.plan, batch)
  expect(fresh.count).toBe(1)
  expect((await simulate(t, fresh.intentId!)).count).toBe(1)
  expect((await simulate(t, held.intentId!)).count).toBe(0)
})
test('unpausing never turns same-day events seen before the watermark into new mail', async () => {
  const { t, follow } = await setup()
  vi.setSystemTime(monday)
  const old = await vote(t)
  await follow(old.matterKey)
  vi.setSystemTime(monday + 90_000)
  await t.mutation(handoff.setSender, { ...control, epoch: 1, sender: null })
  await t.mutation(handoff.setSender, {
    ...control,
    epoch: 2,
    sender: pair.previous,
  })
  for (const timing of ['instant', 'weekly'] as const)
    expect(
      (
        await t.mutation(handoff.plan, {
          ...plan,
          timing,
          epoch: 3,
          draftIds: [old.previous.draftId],
        })
      ).reason,
    ).toBe('ineligible')
})

test('clearing a suppression allows only later changes and a cancellation releases a never-dispatched plan', async () => {
  const { t, args, follow } = await reader()
  vi.setSystemTime(Date.now() + 1)
  await t.mutation(handoff.setSuppression, { slot: 1, status: 'suppressed' })
  await t.mutation(handoff.setSuppression, { slot: 1, status: 'clear' })
  expect((await t.mutation(handoff.plan, args)).reason).toBe('ineligible')
  vi.setSystemTime(Date.now() + 1)
  const fresh = await vote(t, 9200)
  await follow(fresh.matterKey)
  const request = { ...args, draftIds: fresh.draftIds }
  const reservation = await t.mutation(handoff.plan, request)
  expect(
    (await t.mutation(handoff.cancel, { intentId: reservation.intentId! }))
      .state,
  ).toBe('cancelled')
  const retry = await t.mutation(handoff.plan, request)
  expect((await simulate(t, reservation.intentId!)).count).toBe(0)
  expect((await simulate(t, retry.intentId!)).count).toBe(1)
  expect(
    (await t.mutation(handoff.cancel, { intentId: retry.intentId! })).state,
  ).toBe('rehearsed')
})

test('a delivery mapped for one reader cannot be repurposed for another slot', async () => {
  const { t, previous, candidate, args, subscriberId } = await reader()
  const old = await legacy(t, previous)
  await old.link(previous)
  await old.link(candidate)
  const deliveryId = await old.deliver(subscriberId, 'sent')
  expect((await t.mutation(handoff.plan, args)).reason).toBe('duplicate')
  await t.run(async ({ db }) => {
    const next = await db.insert('emailSubscribers', {
      ...account,
      addressHash: fixtureMarker(2),
    })
    await db.insert('follows', {
      subscriberId: next,
      targetType: 'matter',
      targetKey: previous.matterKey,
      question: 'Roof budget',
      changes: ['outcome'],
      cadence: 'both',
      createdAt: monday,
      updatedAt: monday,
    })
    await db.patch('emailDeliveries', deliveryId, {
      subscriberId: next,
      idempotencyKey: 'instant:' + next + ':' + old.receiptId,
    })
  })
  await t.mutation(handoff.setSuppression, { slot: 2, status: 'clear' })
  for (const slot of [1, 2])
    expect((await t.mutation(handoff.plan, { ...args, slot })).reason).toBe(
      'unresolved_delivery',
    )
})

test('a lost response to an ambiguous attempt remains discoverable without a subscriber lookup', async () => {
  const { t, args } = await reader()
  const held = await t.mutation(handoff.plan, args)
  await t.mutation(handoff.simulate, {
    intentId: held.intentId!,
    transport: 'unknown',
  })
  const elsewhere = await t.query(handoff.inspect, { slot: 50 })
  expect(elsewhere.uncertainId).toBe(held.intentId)
  expect(elsewhere.intents).toEqual([])
  await t.mutation(handoff.resolve, {
    intentId: elsewhere.uncertainId!,
    decision: 'confirmed',
  })
  expect(
    (await t.query(handoff.inspect, { slot: 50 })).uncertainId,
  ).toBeUndefined()
})
