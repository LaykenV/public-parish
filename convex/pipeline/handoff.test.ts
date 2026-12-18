// @vitest-environment node
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import type { MatterChange } from '../validators'
import { fixtureMarker } from './handoffRecords'
import {
  patchWithUndo,
  seedLegacyLinkedReceipt,
  stageSyntheticMotion,
} from './testHelpers.fixture'

const { handoff, queue, release, historyReview, historyLegacy } =
  internal.pipeline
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

const stage = (
  t: Harness,
  generation: string,
  number: number,
  amount = 5_000_000,
  postedDay = '2026-12-21',
  upcoming = false,
) =>
  stageSyntheticMotion(t, {
    generation,
    number,
    amount,
    postedDay,
    upcoming,
    via: 'stage',
    heatScore: 60,
    heatSignals: ['budget'],
  })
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

test('a held plan is cancelled across all 14 account, suppression, and follow changes', async () => {
  const { t, args, subscriberId, followId, follow, matterKey } = await reader()
  const verifyCancelled = async (
    name: string,
    mutate: () => Promise<() => Promise<unknown>>,
  ) => {
    const reserved = await t.mutation(handoff.plan, args)
    expect(reserved.state, name).toBe('planned')
    const undo = await mutate()
    expect(await simulate(t, reserved.intentId!), name).toMatchObject({
      state: 'cancelled',
      count: 0,
    })
    expect((await t.mutation(handoff.plan, args)).count, name).toBe(0)
    expect(
      await t.run((ctx) => ctx.db.query('pipelineHandoffClaims').first()),
      name,
    ).toBeNull()
    await undo()
  }
  const sup = (await t.run((c) => c.db.query('pipelineHandoffSuppressions').first()))!
  const p = <T extends Parameters<typeof patchWithUndo>[1]>(
    table: T,
    id: Parameters<typeof patchWithUndo<T>>[2],
    patch: Record<string, unknown>,
  ) => () => patchWithUndo(t, table, id, patch)
  const cases: Array<[string, () => Promise<() => Promise<unknown>>]> = [
    ['pending', p('emailSubscribers', subscriberId, { state: 'pending' })],
    ['unsubscribed', p('emailSubscribers', subscriberId, { state: 'unsubscribed' })],
    ['unverified', p('emailSubscribers', subscriberId, { verifiedAt: undefined })],
    ['leftover_unsubscribe', p('emailSubscribers', subscriberId, { unsubscribedAt: Date.now() })],
    ['suppressed', async () => {
      await t.mutation(handoff.setSuppression, { slot: 1, status: 'suppressed' })
      return () => t.run((c) => c.db.patch('pipelineHandoffSuppressions', sup._id, { status: 'clear', checkedAt: sup.checkedAt }))
    }],
    ['unknown', async () => {
      await t.mutation(handoff.setSuppression, { slot: 1, status: 'unknown' })
      return () => t.run((c) => c.db.patch('pipelineHandoffSuppressions', sup._id, { status: 'clear', checkedAt: sup.checkedAt }))
    }],
    ['duplicate_account', async () => {
      const dupId = await t.run((c) => c.db.insert('emailSubscribers', { ...account, addressHash: fixtureMarker(1) }))
      return () => t.run((c) => c.db.delete('emailSubscribers', dupId))
    }],
    ['duplicate_follow', async () => {
      const dupId = await follow(matterKey)
      return () => t.run((c) => c.db.delete('follows', dupId))
    }],
    ['wrong_changes', p('follows', followId, { changes: ['date'] })],
    ['wrong_cadence', p('follows', followId, { cadence: 'weekly' })],
    ['newer_consent', p('follows', followId, { updatedAt: Date.now() + 1000 })],
    ['missing_marker', p('emailSubscribers', subscriberId, { addressHash: 'a'.repeat(64) })],
    ['missing_suppression', async () => {
      await t.run((c) => c.db.delete('pipelineHandoffSuppressions', sup._id))
      return () => t.run((c) => c.db.insert('pipelineHandoffSuppressions', { slot: sup.slot, subscriberId: sup.subscriberId, status: sup.status, checkedAt: sup.checkedAt }))
    }],
    ['no_follows', async () => {
      await t.run((c) => c.db.delete('follows', followId))
      return async () => {}
    }],
  ]
  for (const [name, mutate] of cases) await verifyCancelled(name, mutate)
})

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

const legacy = (t: Harness, row: Row, slug = 'old-vote') =>
  seedLegacyLinkedReceipt(t, row, {
    slug,
    reviewer: audit.reviewer,
    reason: audit.reason,
  })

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
