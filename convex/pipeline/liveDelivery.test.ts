// @vitest-environment node
import agentmailTest from '@agentmail/convex/test'
import type { OutboundId } from '@agentmail/convex'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { agentmail } from '../email/agentmail'
import {
  encryptAddress,
  hashAddress,
  createOpaqueToken,
} from '../email/secrets'
import schema from '../schema'
import { modules } from '../test.setup'
import { activePermit } from './liveDelivery'
import { reviewVersion } from './reviewVersion'
import {
  patchWithUndo,
  seedLegacyLinkedReceipt,
  stageSyntheticMotion,
} from './testHelpers.fixture'

const { queue, release, releaseBuild, backfill } = internal.pipeline
const { dispatch, enqueue, advance, reconcile, hold } = internal.email.released
const monday = Date.parse('2026-12-21T14:00:00Z')
const liveFrom = monday - 10 * 60_000
const shadow = 'observation'
const generation = 'published'
const reason = 'Synthetic reviewed successor.'
const approved = 'b'.repeat(64)
const base = 'a'.repeat(64)
const instant = { timing: 'instant' } as const
const weekly = { timing: 'weekly' } as const
const scratch = () => convexTest(schema, modules)
type Harness = ReturnType<typeof scratch>

const mockStatus = (
  status:
    | 'sent'
    | 'delivered'
    | 'pending'
    | 'bounced'
    | 'rejected'
    | 'complained'
    | 'failed',
) => ({
  status,
  agentmailMessageId: 'synthetic',
  threadId: 'synthetic',
  errorMessage: null,
})
function intercept() {
  const send = vi
    .spyOn(agentmail, 'sendMessage')
    .mockResolvedValue('outbound-1' as OutboundId)
  const status = vi
    .spyOn(agentmail, 'status')
    .mockResolvedValue(mockStatus('delivered'))
  return { send, status }
}
let mail: ReturnType<typeof intercept>
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(liveFrom - 60_000)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Network is forbidden in sender tests.')
    }),
  )
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://befitting-flamingo-587.convex.cloud')
  vi.stubEnv('CONVEX_SITE_URL', 'https://befitting-flamingo-587.convex.site')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'alerts@example.invalid')
  vi.stubEnv('AGENTMAIL_WEBHOOK_SECRET', 'fixture')
  vi.stubEnv('AGENTMAIL_API_KEY', 'intercepted')
  vi.stubEnv('PIPELINE_DELIVERY_SHA256', undefined)
  vi.stubEnv('PIPELINE_RELEASE_SHA256', undefined)
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', btoa('x'.repeat(32)))
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', btoa('y'.repeat(32)))
  mail = intercept()
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const stage = (
  t: Harness,
  generationName: string,
  number: number,
  amount = 5_000_000,
  postedDay = '2026-12-21',
  upcoming = false,
) =>
  stageSyntheticMotion(t, {
    generation: generationName,
    number,
    amount,
    postedDay,
    upcoming,
    via: 'discover',
    heatScore: 60,
    heatSignals: ['budget'],
  })

// Supply only the synthetic release review and read transition. Building
// the publication, matching the independent shadow, permit approval and
// every subscriber operation use the actual Convex mutations.
async function publish(
  t: Harness,
  book: string,
  hash: string,
  epoch: number,
  previous?: string,
) {
  const now = Date.now()
  const id = await t.run(async (ctx) =>
    ctx.db.insert('pipelineReleases', {
      generation: book,
      state: 'building',
      rehearsal: false,
      phase: 'records',
      day: '2026-12-21',
      startedAt: now,
      cursor: null,
      problems: [],
      through: now,
      channelCount: 0,
      assessed: 1,
      claims: 1,
      unresolved: 0,
      scanned: 0,
      visible: 0,
      archived: 0,
      skipped: 0,
      digest: hash,
      sourceSlugs: [],
      overview: {
        sources: 0,
        places: [],
        trackers: [],
        cells: [],
        capped: false,
      },
    }),
  )
  if (previous) {
    let row = await t.mutation(releaseBuild.advance, {
      generation: book,
      digest: hash,
    })
    while (row.phase === 'records')
      row = await t.mutation(releaseBuild.advance, {
        generation: book,
        digest: row.digest,
      })
    expect(row.visible).toBeGreaterThan(0)
    expect(row.problems).toEqual([])
  }
  await t.run(async (ctx) => {
    const old = await ctx.db.query('pipelineSwitch').unique()
    const fields = {
      key: 'read' as const,
      sender: 'paused' as const,
      epoch,
      generation: book,
      previous,
      changedAt: now,
    }
    if (old) await ctx.db.replace('pipelineSwitch', old._id, fields)
    else await ctx.db.insert('pipelineSwitch', fields)
    if (previous) {
      const oldRelease = await ctx.db
        .query('pipelineReleases')
        .withIndex('by_generation', (q) => q.eq('generation', previous))
        .unique()
      await ctx.db.patch('pipelineReleases', oldRelease!._id, {
        state: 'retained',
      })
    }
    await ctx.db.insert('pipelineSwitchHistory', {
      epoch,
      action: 'activate',
      sender: 'paused',
      at: now,
      from: previous,
      to: book,
      reason,
      reviewHash: hash,
    })
    await ctx.db.patch('pipelineReleases', id, {
      state: 'active',
      phase: 'done',
      visible: 1,
      finishedAt: now,
      activatedAt: now,
      auditVersion: await reviewVersion(ctx),
      approvalHash: hash,
      commit: 'd'.repeat(40),
    })
  })
  const args = { generation: book, epoch, shadow, liveFrom, reason }
  await t.mutation(release.resumeReleased, args)
}

async function bookStart(t: Harness, book: string) {
  await t.mutation(queue.start, {
    generation: book,
    mode: book === shadow ? 'shadow' : 'backfill',
    sourceSlugs: ['lpsc'],
  })
  await t.mutation(backfill.begin, { generation: book })
  await t.mutation(backfill.advance, { generation: book, pass: 1 })
}

async function audience(t: Harness, key: string, n = 1, since = liveFrom) {
  const address = 'subscriber-' + n + '@example.invalid'
  return t.run(async (ctx) => {
    const subscriberId = await ctx.db.insert('emailSubscribers', {
      addressHash: await hashAddress(address),
      encryptedAddress: await encryptAddress(address),
      encryptionVersion: 1,
      state: 'verified',
      verifiedAt: since,
      createdAt: since,
      updatedAt: since,
    })
    const followId = await ctx.db.insert('follows', {
      subscriberId,
      targetType: 'matter',
      targetKey: key,
      changes: ['outcome'],
      question: 'What did the board decide?',
      cadence: 'both',
      createdAt: since,
      updatedAt: since,
    })
    return { subscriberId, followId }
  })
}

async function setup(withPrior = false) {
  const t = scratch()
  await bookStart(t, shadow)
  await stage(t, shadow, 9100)
  await bookStart(t, 'first')
  await stage(t, 'first', 9100)
  await t.mutation(queue.setState, { generation: 'first', state: 'sealed' })
  vi.setSystemTime(liveFrom)
  await publish(t, 'first', base, 1)
  vi.setSystemTime(liveFrom + 60_000)
  const observed = await stage(t, shadow, 9101)
  await bookStart(t, generation)
  const book = await stage(t, generation, 9101)
  expect(book.eventKey).toBe(observed.eventKey)
  expect(book.matterKey).toBe(observed.matterKey)
  const account = await audience(t, book.matterKey)
  if (withPrior) {
    const linked = await legacy(t, book)
    await linked.link(book)
    await linked.link(observed)
    await linked.deliver(account.subscriberId, 'sent')
    vi.setSystemTime(liveFrom + 61_000)
    await t.mutation(backfill.begin, { generation, catchUp: true })
    await t.mutation(backfill.advance, { generation, pass: 2 })
  }
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  vi.setSystemTime(monday)
  await publish(t, generation, approved, 3, 'first')
  return { t, book, observed, ...account }
}

async function plan(t: Harness, timing: 'instant' | 'weekly' = 'instant') {
  for (let i = 0; i < 30; i++) {
    const page = await t.mutation(advance, { timing })
    if (page.state === 'ready' && page.outboxId) return page.outboxId
    if (page.state !== 'next') break
  }
  throw new Error('Expected one eligible alert.')
}
function tokens(id: Id<'pipelineDeliveryOutbox'>) {
  return {
    outboxId: id,
    manage: createOpaqueToken(),
    unsubscribe: createOpaqueToken(),
  }
}

test('one approved live update survives retries, overlaps and a second Monday cadence', async () => {
  const { t } = await setup()
  expect(await t.run((ctx) => activePermit(ctx))).toMatchObject({
    generation,
    shadow,
    liveFrom,
    epoch: 4,
  })
  const id = await plan(t)
  const first = tokens(id)
  expect(await t.mutation(enqueue, first)).toBe(true)
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 1 })
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 0 })
  expect(mail.send).toHaveBeenCalledTimes(2)
  const message = mail.send.mock.calls[0][2]
  expect(message.to).toBe('subscriber-1@example.invalid')
  for (const body of [message.text, message.html]) {
    expect(body).toContain('/receipt/decision-')
    expect(body).toContain('/email/manage/' + first.manage)
    expect(body).toContain('/email/unsubscribe/' + first.unsubscribe)
    expect(body).toContain('#correction')
    expect(body).toContain('https://lpsc.louisiana.gov/')
  }
  expect(
    await t.mutation(api.email.management.unsubscribeFromDelivery, {
      token: first.unsubscribe,
    }),
  ).toBe(true)
  const reader = await t.run((ctx) => ctx.db.query('emailSubscribers').unique())
  expect(reader?.state).toBe('unsubscribed')
})

test('disabled before consent when any required mail env var is missing', async () => {
  const { t } = await setup()
  const required = [
    'CONVEX_SITE_URL',
    'CONVEX_CLOUD_URL',
    'PUBLIC_SITE_URL',
    'AGENTMAIL_WEBHOOK_SECRET',
    'AGENTMAIL_UPDATES_INBOX_ID',
    'EMAIL_ADDRESS_HMAC_KEY',
    'EMAIL_ENCRYPTION_KEY',
    'AGENTMAIL_API_KEY',
  ]
  for (const key of required) {
    const prev = process.env[key]
    vi.stubEnv(key, '')
    expect(await t.mutation(advance, instant), key).toEqual({ state: 'off' })
    vi.stubEnv(key, prev ?? '')
  }
  expect(mail.send).not.toHaveBeenCalled()
  expect(mail.status).not.toHaveBeenCalled()
})

test('no backdating a cutoff through a pause or an intervening reader change', async () => {
  const { t } = await setup()
  await t.mutation(release.pauseSender, { epoch: 4, reason })
  const args = { epoch: 5, generation, shadow, liveFrom, reason }
  await expect(t.mutation(release.resumeReleased, args)).rejects.toThrow(
    /cutoff/,
  )
  const fresh = { ...args, liveFrom: Date.now() }
  await t.mutation(release.resumeReleased, fresh)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(mail.send).not.toHaveBeenCalled()
})

test('multiple workers race one reservation and a lost action response never requeues it', async () => {
  const { t } = await setup()
  const ids = await Promise.all([plan(t), plan(t)])
  expect(ids[0]).toBe(ids[1])
  const access = await Promise.all(
    ids.map((id) => t.mutation(enqueue, tokens(id))),
  )
  expect(access.sort()).toEqual([false, true])
  const after = await t.mutation(advance, instant)
  expect(after.state).toBe('done')
  expect(mail.send).toHaveBeenCalledTimes(1)
  const claims = await t.run((ctx) =>
    ctx.db.query('pipelineDeliveryClaims').take(5),
  )
  expect(claims).toHaveLength(1)
  expect(claims[0].outboxId).toBe(ids[0])
})

test('a component transaction failure leaves neither a sent key nor a rotated token', async () => {
  const { t, subscriberId } = await setup()
  const id = await plan(t)
  mail.send.mockRejectedValueOnce(new Error('synthetic component rollback'))
  await expect(t.mutation(enqueue, tokens(id))).rejects.toThrow(
    /component rollback/,
  )
  await t.run(async (ctx) => {
    expect(await ctx.db.query('pipelineDeliveryClaims').first()).toBeNull()
    expect(await ctx.db.query('emailDeliveries').first()).toBeNull()
    const subscriber = await ctx.db.get('emailSubscribers', subscriberId)
    expect(subscriber?.managementTokenHash).toBeUndefined()
  })
  expect(await t.mutation(enqueue, tokens(id))).toBe(true)
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
})

test.each([
  'pause',
  'rollback',
  'suppression',
  'unpublished',
  'removed follow',
] as const)('handoff fails closed after destructive %s', async (change) => {
  const { t, subscriberId, followId } = await setup()
  const id = await plan(t)
  if (change === 'pause')
    await t.mutation(release.pauseSender, { epoch: 4, reason })
  else if (change === 'rollback')
    await t.mutation(release.rollback, { epoch: 4, generation, reason })
  else if (change === 'suppression') await t.mutation(hold, { subscriberId })
  else if (change === 'removed follow')
    await t.run((ctx) => ctx.db.delete('follows', followId))
  else
    await t.run(async (ctx) => {
      const row = await ctx.db.query('pipelinePublications').unique()
      await ctx.db.delete('pipelinePublications', row!._id)
    })
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  expect(mail.send).not.toHaveBeenCalled()
  expect(
    (await t.run((ctx) => ctx.db.get('pipelineDeliveryOutbox', id)))?.state,
  ).toBe('cancelled')
})

test('handoff fails closed after any of 24 reversible permit, consent, proof or ledger changes', async () => {
  const { t, subscriberId, followId, observed } = await setup()
  const id = await plan(t)
  const snapshot = await t.run(async (ctx) => {
    const pub = (await ctx.db.query('pipelinePublications').unique())!
    const draft = (await ctx.db.get('pipelineDrafts', observed.draftId))!
    const version = (await ctx.db.get('pipelineVersions', draft.versionId))!
    const item = (await ctx.db.get('pipelineItems', draft.itemId))!
    const rel = (await ctx.db
      .query('pipelineReleases')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique())!
    const listing = (await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', shadow),
      )
      .first())!
    const mark = (await ctx.db
      .query('pipelineWatermarks')
      .withIndex('by_generation', (q) => q.eq('generation', shadow))
      .unique())!
    const cand = (await ctx.db.query('pipelineDeliveryCandidates').unique())!
    return { pub, version, item, rel, listing, mark, cand }
  })
  const p =
    <T extends Parameters<typeof patchWithUndo>[1]>(
      table: T,
      rowId: Parameters<typeof patchWithUndo<T>>[2],
      patch: Record<string, unknown>,
    ) =>
    () =>
      patchWithUndo(t, table, rowId, patch)
  const insertLegacy = (status: 'queued' | 'sent') => async () => {
    const delId = await t.run((c) =>
      c.db.insert('emailDeliveries', {
        subscriberId,
        idempotencyKey: 'instant:unmapped',
        kind: 'instant_alert',
        receiptIds: [],
        status,
        createdAt: monday,
        updatedAt: monday,
      }),
    )
    return () => t.run((c) => c.db.delete('emailDeliveries', delId))
  }
  const cases: Array<[string, () => Promise<() => Promise<unknown>>]> = [
    [
      'stale',
      async () => {
        vi.setSystemTime(monday + 5 * 60_000)
        return async () => vi.setSystemTime(monday)
      },
    ],
    [
      'no mail key',
      async () => {
        const prev = process.env.AGENTMAIL_API_KEY
        vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
        return async () => vi.stubEnv('AGENTMAIL_API_KEY', prev ?? '')
      },
    ],
    ['subscriber', p('emailSubscribers', subscriberId, { state: 'pending' })],
    [
      'unsubscribe',
      p('emailSubscribers', subscriberId, {
        state: 'unsubscribed',
        unsubscribedAt: monday,
      }),
    ],
    ['changed cadence', p('follows', followId, { cadence: 'weekly' })],
    ['changed choice', p('follows', followId, { changes: ['date'] })],
    ['late edit', p('follows', followId, { updatedAt: monday })],
    [
      'changed address',
      async () =>
        patchWithUndo(t, 'emailSubscribers', subscriberId, {
          encryptedAddress: await encryptAddress('other@example.invalid'),
        }),
    ],
    [
      'digest',
      p('pipelineVersions', snapshot.version._id, { digest: '1'.repeat(64) }),
    ],
    [
      'archived',
      p('pipelinePublications', snapshot.pub._id, {
        decision: { ...snapshot.pub.decision, archived: true },
      }),
    ],
    ['hold', p('pipelineDrafts', observed.draftId, { displayHold: 'review' })],
    [
      'unread',
      p('pipelineItems', snapshot.item._id, { disposition: 'blocked' }),
    ],
    [
      'partial listing',
      p('pipelineListings', snapshot.listing._id, {
        lastProblem: 'incomplete',
      }),
    ],
    [
      'not yet posted',
      p('pipelineVersions', snapshot.version._id, { postedDay: '2026-12-22' }),
    ],
    [
      'past import',
      p('pipelineVersions', snapshot.version._id, { postedDay: '2026-12-19' }),
    ],
    [
      'context',
      p('pipelineVersions', snapshot.version._id, { selection: 'context' }),
    ],
    [
      'sampling',
      p('pipelineVersions', snapshot.version._id, { selection: 'outside' }),
    ],
    [
      'changed copy',
      p('pipelinePublications', snapshot.pub._id, {
        headline: 'Changed after approval',
      }),
    ],
    [
      'payment details',
      p('pipelinePublications', snapshot.pub._id, {
        recordText: 'Routing number: 000000000',
      }),
    ],
    ['rehearsal', p('pipelineReleases', snapshot.rel._id, { rehearsal: true })],
    ['new inventory', p('pipelineWatermarks', snapshot.mark._id, { pass: 2 })],
    ['old unconfirmed mail', insertLegacy('queued')],
    ['unmapped legacy', insertLegacy('sent')],
    [
      'duplicate key',
      async () => {
        const claimId = await t.run((c) =>
          c.db.insert('pipelineDeliveryClaims', {
            subscriberId,
            timing: 'instant',
            key: JSON.stringify([
              snapshot.cand.eventKey,
              snapshot.cand.revision,
            ]),
            outboxId: id,
            createdAt: monday,
          }),
        )
        return () =>
          t.run((c) => c.db.delete('pipelineDeliveryClaims', claimId))
      },
    ],
  ]
  for (const [name, apply] of cases) {
    const undo = await apply()
    expect(await t.mutation(enqueue, tokens(id)), name).toBe(false)
    expect(mail.send, name).not.toHaveBeenCalled()
    expect(
      (await t.run((ctx) => ctx.db.get('pipelineDeliveryOutbox', id)))?.state,
      name,
    ).toBe('cancelled')
    await undo()
    await t.run((ctx) =>
      ctx.db.patch('pipelineDeliveryOutbox', id, { state: 'planned' }),
    )
  }
})

test.each(['bounced', 'complained', 'rejected', 'failed'] as const)(
  'a late %s result suppresses both paths',
  async (outcome) => {
    const { t } = await setup()
    const id = await plan(t)
    await t.mutation(enqueue, tokens(id))
    expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
    mail.status.mockResolvedValue(mockStatus(outcome))
    expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 0 })
    const held = await t.run((ctx) =>
      ctx.db.query('pipelineDeliveryHolds').unique(),
    )
    expect(held?.reason).toBe(outcome)
    expect(mail.send).toHaveBeenCalledTimes(1)
  },
)

test('a lost or pending provider acknowledgement keeps delivery keys through a rollback', async () => {
  const { t } = await setup()
  const id = await plan(t)
  await t.mutation(enqueue, tokens(id))
  mail.status.mockResolvedValue(null)
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(false)
  await t.mutation(release.rollback, { epoch: 4, generation, reason })
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  const outbox = await t.run((ctx) => ctx.db.get('pipelineDeliveryOutbox', id))
  expect(outbox?.state).toBe('uncertain')
  mail.status.mockResolvedValue(mockStatus('pending'))
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(false)
  mail.status.mockResolvedValue(mockStatus('sent'))
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('late registration, old consent and duplicate accounts are never inherited', async () => {
  const { t, book, subscriberId } = await setup()
  await audience(t, book.matterKey, 2, monday)
  await t.run(async (ctx) => {
    const account = await ctx.db.get('emailSubscribers', subscriberId)
    const { _id, _creationTime, ...fields } = account!
    await ctx.db.insert('emailSubscribers', fields)
  })
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(mail.send).not.toHaveBeenCalled()
})

test('the weekly digest stays within Monday and the current edition', async () => {
  const { t } = await setup()
  const id = await plan(t, 'weekly')
  vi.setSystemTime(Date.parse('2026-12-22T07:00:00Z'))
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  expect(await t.mutation(advance, weekly)).toEqual({ state: 'off' })
  expect(mail.send).not.toHaveBeenCalled()
})

test('stable claims follow the logical event into its next approved publication', async () => {
  const { t } = await setup()
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  vi.setSystemTime(monday + 30_000)
  await bookStart(t, 'successor')
  await stage(t, 'successor', 9101)
  await t.mutation(queue.setState, { generation: 'successor', state: 'sealed' })
  await publish(t, 'successor', 'c'.repeat(64), 5, generation)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 1 })
  expect(mail.send).toHaveBeenCalledTimes(2)
})

type Row = Awaited<ReturnType<typeof stage>>
const legacy = (t: Harness, row: Row, slug = 'old-vote') =>
  seedLegacyLinkedReceipt(t, row, { slug })

test('AgentMail accepts exactly one real component job, with dispatch blocked before transport', async () => {
  const { t } = await setup()
  agentmailTest.register(t)
  mail.send.mockRestore()
  mail.status.mockRestore()
  const id = await plan(t)
  expect(await t.mutation(enqueue, tokens(id))).toBe(true)
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  const box = await t.run((ctx) => ctx.db.get('pipelineDeliveryOutbox', id))
  expect(box?.state).toBe('queued')
  expect(
    await t.run((ctx) => agentmail.status(ctx, box!.outboundId as OutboundId)),
  ).toMatchObject({ status: 'pending' })
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

test('prior instant receipts suppress their own event and keep the opted-in weekly digest', async () => {
  const { t } = await setup(true)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  const mapped = await t.run((ctx) =>
    ctx.db.query('pipelineDeliveryLegacy').unique(),
  )
  expect(mapped?.units).toHaveLength(1)
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 1 })
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('a released hold blocks legacy planning and the old held delivery while leaving other subscribers eligible', async () => {
  const { t, book, subscriberId } = await setup()
  const { receiptId } = await legacy(t, book)
  await t.mutation(release.rollback, { epoch: 4, generation, reason })
  await t.mutation(release.rollback, { epoch: 5, generation: 'first', reason })
  await t.mutation(release.resumeLegacy, { epoch: 6, reason })
  const other = await audience(t, book.matterKey, 2)
  await t.run(async (ctx) => {
    await ctx.db.patch('receipts', receiptId, { citizenHeatScore: 92 })
    for (const id of [subscriberId, other.subscriberId])
      await ctx.db.insert('follows', {
        subscriberId: id,
        targetType: 'jurisdiction',
        targetKey: 'louisiana',
        cadence: 'both',
        createdAt: liveFrom,
        updatedAt: liveFrom,
      })
  })
  const initial = await t.query(internal.email.alerts.instantPlan, {
    now: monday,
  })
  expect(initial.jobs).toHaveLength(2)
  const before = initial.jobs.find((job) => job.subscriberId === subscriberId)!
  await t.mutation(hold, { subscriberId })
  const next = await t.query(internal.email.alerts.instantPlan, { now: monday })
  expect(next.jobs.map((job) => job.subscriberId)).toEqual([other.subscriberId])
  const weeklyPlan = await t.query(internal.email.alerts.weeklyPlan, {
    now: monday,
    weekKey: '2026-12-21',
  })
  expect(weeklyPlan.jobs.map((job) => job.subscriberId)).toEqual([
    other.subscriberId,
  ])
  expect(
    await t.mutation(internal.email.alerts.deliver, {
      deliveries: before.deliveries,
      subscriberId,
      kind: 'instant_alert',
      recipient: 'subscriber-1@example.invalid',
      managementToken: 'fixture',
      managementTokenHash: 'fixture',
    }),
  ).toBe(false)
  expect(mail.send).not.toHaveBeenCalled()
  const account = await t.run((ctx) =>
    ctx.db.get('emailSubscribers', subscriberId),
  )
  expect(account?.state).toBe('verified')
})

test('old confirmed IDs retire only after a fresh check near the component deletion date', async () => {
  const { t } = await setup()
  const id = await plan(t)
  await t.mutation(enqueue, tokens(id))
  vi.setSystemTime(monday + 29 * 86_400_000)
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
  vi.setSystemTime(monday + 31 * 86_400_000)
  mail.status.mockResolvedValue(null)
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
  expect(
    (
      await t.run((ctx) =>
        ctx.db.query('pipelineDeliveryAcknowledgements').unique(),
      )
    )?.retired,
  ).toBe(true)
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('the next active dispatch observes delayed provider failures even after the last reader page', async () => {
  const { t } = await setup()
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  vi.setSystemTime(monday + 120_000)
  mail.status.mockResolvedValue(mockStatus('complained'))
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(
    (await t.run((ctx) => ctx.db.query('pipelineDeliveryHolds').unique()))
      ?.reason,
  ).toBe('complained')
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('subscriber pages persist progress across a failed worker and a retry', async () => {
  const { t, book } = await setup()
  for (let n = 2; n <= 6; n++) await audience(t, book.matterKey, n)
  const id = await plan(t)
  expect(await t.mutation(enqueue, tokens(id))).toBe(true)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 5 })
  expect(mail.send).toHaveBeenCalledTimes(6)
  expect(new Set(mail.send.mock.calls.map((call) => call[2].to)).size).toBe(6)
})

test('a post-rollback complaint reaches the legacy sender even with released reconciliation paused', async () => {
  const { t, book, subscriberId } = await setup()
  const id = await plan(t, 'weekly')
  expect(await t.mutation(enqueue, tokens(id))).toBe(true)
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
  await t.mutation(release.rollback, { epoch: 4, generation, reason })
  await t.mutation(release.rollback, { epoch: 5, generation: 'first', reason })
  await t.mutation(release.resumeLegacy, { epoch: 6, reason })
  const { receiptId } = await legacy(t, book)
  await t.run(async (ctx) => {
    await ctx.db.patch('receipts', receiptId, { citizenHeatScore: 92 })
    await ctx.db.insert('follows', {
      subscriberId,
      targetType: 'jurisdiction',
      targetKey: 'louisiana',
      cadence: 'both',
      createdAt: liveFrom,
      updatedAt: liveFrom,
    })
  })
  expect(
    (await t.query(internal.email.alerts.instantPlan, { now: monday })).jobs,
  ).toHaveLength(1)
  mail.status.mockResolvedValue(mockStatus('complained'))
  expect(
    (await t.query(internal.email.alerts.instantPlan, { now: monday })).jobs,
  ).toHaveLength(0)
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('pending acknowledgements and a recent instant alert both prevent unsafe legacy resume', async () => {
  const { t } = await setup()
  const id = await plan(t)
  expect(await t.mutation(enqueue, tokens(id))).toBe(true)
  await t.mutation(release.rollback, { epoch: 4, generation, reason })
  await t.mutation(release.rollback, { epoch: 5, generation: 'first', reason })
  const resume = () => t.mutation(release.resumeLegacy, { epoch: 6, reason })
  await expect(resume()).rejects.toThrow(/Reconcile/)
  expect(await t.mutation(reconcile, { outboxId: id })).toBe(true)
  await expect(resume()).rejects.toThrow(/instant alert/)
  vi.setSystemTime(monday + 8 * 86_400_000)
  expect((await resume()).sender).toBe('legacy')
  expect(mail.send).toHaveBeenCalledTimes(1)
})

async function prepareUpdates(withBaseNotice = false) {
  const t = scratch()
  const publisher = 'publishing'
  await bookStart(t, shadow)
  await bookStart(t, generation)
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  await t.mutation(queue.start, {
    generation: publisher,
    mode: 'shadow',
    sourceSlugs: ['lpsc'],
  })
  // Consume the synthetic worker tickets ourselves. Only run the
  // automatic publisher between fixture inserts.
  const scheduled = (automatic: boolean) =>
    t.mutation(queue.setState, {
      generation: publisher,
      state: 'running',
      automatic,
    })
  const mark = await t.mutation(backfill.begin, { generation: publisher })
  await t.mutation(backfill.advance, { generation: publisher, pass: 1 })
  for (const name of [generation, publisher, shadow]) await stage(t, name, 9100)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  vi.setSystemTime(liveFrom)
  await publish(t, generation, approved, 1)
  if (withBaseNotice) {
    await bookStart(t, 'renewed')
    await stage(t, 'renewed', 9113, 5000000, '2026-12-21', true)
    await t.mutation(queue.setState, { generation: 'renewed', state: 'sealed' })
    await publish(t, 'renewed', 'd'.repeat(64), 3, generation)
  }
  const activeName = withBaseNotice ? 'renewed' : generation
  await scheduled(true)
  const grant = { publisher, since: liveFrom, through: mark.through, pass: 1 }
  const { updates } = internal.pipeline
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  await t.mutation(updates.enable, {
    generation: activeName,
    publisher,
    since: liveFrom,
  })
  const approval = (
    await t.query(releaseBuild.status, { generation: activeName })
  )!.updates!.approval
  return { t, publisher, scheduled, updates, grant, approval }
}

test('approved monitors keep the site and alerts current across instant sweeps, without a new release', async () => {
  const { t, publisher, scheduled, updates } = await prepareUpdates()
  // A sweep before the first record must not permanently close the edition.
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  vi.setSystemTime(monday)
  await scheduled(false)
  const notice = await stage(t, publisher, 9108, 5000000, '2026-12-21', true)
  await scheduled(true)
  const slug = 'decision-' + notice.matterKey
  const bySlug = () => t.query(api.receipts.public.bySlug, { slug })
  expect(await bySlug()).toBeNull()
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect((await bySlug())?.status).toBe('upcoming_vote')
  expect(await t.mutation(updates.tick, {})).toBe(0)
  // A follow made after release gets the next result only.
  await audience(t, notice.matterKey, 5, monday)
  vi.setSystemTime(monday + 16 * 60_000)
  await scheduled(false)
  const result = await stage(t, publisher, 9108)
  await scheduled(true)
  expect(result.matterKey).toBe(notice.matterKey)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect(await bySlug()).toMatchObject({
    status: 'approved',
    history: [{ eventKey: notice.eventKey }],
  })
  expect(await t.query(internal.ask.receiptContext, { slug })).toMatchObject({
    receipt: { headline: result.receipt.headline },
  })
  const hits = await t.query(api.receipts.public.search, {
    text: 'school roof',
  })
  expect(hits.map((r) => r.slug)).toEqual([slug])
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  await stage(t, shadow, 9108)
  vi.setSystemTime(monday + 32 * 60_000)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  vi.setSystemTime(monday + 48 * 60_000)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(mail.send).toHaveBeenCalledTimes(1)
  expect(await t.query(release.current, {})).toMatchObject({
    generation,
    epoch: 2,
  })
  vi.setSystemTime(monday + 31 * 86400000)
  expect(await t.mutation(updates.tick, {})).toBe(0)
  expect((await bySlug())?.decision?.archived).toBe(true)
  expect(
    await t.query(api.receipts.public.search, { text: 'school roof' }),
  ).toHaveLength(0)
  await t.mutation(release.rollback, { generation, epoch: 2, reason })
  expect(await t.mutation(updates.tick, {})).toBe(0)
  expect((await bySlug())?.decision?.archived).toBe(true)
})

async function latestUpdateFixture() {
  const { t, publisher, scheduled, updates } = await prepareUpdates()
  const status = () => t.query(releaseBuild.status, { generation })
  const initial = await status()
  vi.setSystemTime(monday)
  await scheduled(false)
  const notice = await stage(t, publisher, 9108, 5000000, '2026-12-21', true)
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  const { matterKey } = notice
  const slug = 'decision-' + matterKey
  const bySlug = () => t.query(api.receipts.public.bySlug, { slug })
  const latest = () =>
    t.run((ctx) =>
      ctx.db
        .query('pipelinePublications')
        .withIndex('by_generation_and_matterKey', (q) =>
          q.eq('generation', generation).eq('matterKey', matterKey),
        )
        .unique(),
    )
  const first = (await latest())!
  const beforeResult = await status()
  vi.setSystemTime(monday + 16 * 60_000)
  await scheduled(false)
  const result = await stage(t, publisher, 9108)
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  const current = (await latest())!
  expect(current.update?.prior).toBe(first._id)
  const revert = (publicationId: Id<'pipelinePublications'>) =>
    t.mutation(internal.pipeline.revertUpdate.revert, {
      generation,
      publicationId,
      reviewer: 'Fixture',
      reason,
    })
  return {
    t,
    status,
    initial,
    beforeResult,
    first,
    current,
    result,
    bySlug,
    latest,
    slug,
    revert,
    updates,
  }
}

test('undo only the current update, restore its exact predecessor and never republish the withdrawn event', async () => {
  const {
    t,
    status,
    initial,
    beforeResult,
    first,
    current,
    result,
    bySlug,
    latest,
    slug,
    revert,
    updates,
  } = await latestUpdateFixture()
  await expect(revert(first._id)).rejects.toThrow('latest automatic update')
  await expect(
    t.mutation(internal.pipeline.revertUpdate.revert, {
      generation: 'wrong',
      publicationId: current._id,
      reviewer: 'Fixture',
      reason,
    }),
  ).rejects.toThrow('active release')
  expect(await revert(current._id)).toBe(first._id)
  await expect(revert(current._id)).rejects.toThrow('latest automatic update')
  const restored = (await latest())!
  expect(restored).toMatchObject({
    _id: first._id,
    eventKey: first.eventKey,
    withdrawnAt: Date.now(),
    generation,
  })
  expect(restored.decision.nextCheck).toBeUndefined()
  expect(restored.refreshOn).toBeDefined()
  expect(await bySlug()).toMatchObject({ status: 'upcoming_vote' })
  expect(JSON.stringify(await bySlug())).not.toContain(result.eventKey)
  expect(await t.query(internal.ask.receiptContext, { slug })).toMatchObject({
    receipt: { headline: first.headline },
  })
  expect(await status()).toMatchObject({
    visible: beforeResult!.visible,
    archived: beforeResult!.archived,
    overview: beforeResult!.overview,
    channelCount: beforeResult!.channelCount,
    sourceSlugs: beforeResult!.sourceSlugs,
    updates: beforeResult!.updates,
  })
  expect((await status())!.updateDigest).not.toBe(beforeResult!.updateDigest)
  await t.run(async (ctx) => {
    const removed = await ctx.db.get('pipelinePublications', current._id)
    expect(removed).toMatchObject({
      generation: '~' + current._id,
      recordText: current.recordText,
      citations: current.citations,
    })
    expect(await ctx.db.query('pipelineUpdateReverts').unique()).toMatchObject({
      generation,
      publicationId: current._id,
      restoredId: first._id,
      reason,
      reviewer: 'Fixture',
      at: Date.now(),
    })
    await ctx.db.patch('pipelineDrafts', result.draftId, {
      updateDueAt: Date.now(),
    })
  })
  expect(await t.mutation(updates.tick, {})).toBe(0)
  expect((await latest())?._id).toBe(first._id)
  // The prior answer was itself an automatic addition. With no predecessor
  // the rollback must remove it entirely, even while publishing is paused.
  await t.mutation(updates.pause, { generation })
  expect(await revert(first._id)).toBeNull()
  expect(await bySlug()).toBeNull()
  expect(await t.query(internal.ask.receiptContext, { slug })).toBeNull()
  expect(await status()).toMatchObject({
    visible: initial!.visible,
    archived: initial!.archived,
    channelCount: initial!.channelCount,
    overview: initial!.overview,
  })
  expect(mail.send).not.toHaveBeenCalled()
})

test('restoring an expired answer keeps its link and leaves it out of the feed', async () => {
  const {
    t,
    status,
    initial,
    first,
    current,
    bySlug,
    latest,
    revert,
    updates,
  } = await latestUpdateFixture()
  vi.setSystemTime(monday + 31 * 86400000)
  await t.mutation(updates.tick, {})
  expect(await revert(current._id)).toBe(first._id)
  expect((await bySlug())?.decision?.archived).toBe(true)
  const restored = await latest()
  expect(restored?.refreshOn).toBeUndefined()
  expect(restored?.decision.nextCheck).toBeUndefined()
  expect(await status()).toMatchObject({
    visible: initial!.visible,
    archived: initial!.archived + 1,
    channelCount: initial!.channelCount,
  })
  expect(
    await t.query(api.receipts.public.search, { text: 'school roof' }),
  ).toEqual([])
})

test('a result accepted three hours after verification reaches a previously consenting reader once', async () => {
  const { t, publisher, scheduled, updates } = await prepareUpdates()
  vi.setSystemTime(monday)
  await scheduled(false)
  const result = await stage(t, publisher, 9111)
  await stage(t, shadow, 9111)
  await audience(t, result.matterKey)
  await scheduled(true)
  vi.setSystemTime(monday + 3 * 3600000)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  vi.setSystemTime(monday + 3 * 3600000 + 16 * 60000)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('a held sibling does not block a complete result and a later tally dispute removes the old answer', async () => {
  const { t, publisher, scheduled, updates, approval, grant } =
    await prepareUpdates()
  vi.setSystemTime(monday)
  await scheduled(false)
  const result = await stage(t, publisher, 9112)
  const slug = 'decision-' + result.matterKey
  const bySlug = () => t.query(api.receipts.public.bySlug, { slug })
  await scheduled(true)
  await t.run(async (ctx) => {
    const listing = await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', publisher).eq('listingKey', 'lpsc:0'),
      )
      .unique()
    await ctx.db.patch('pipelineListings', listing!._id, {
      lastProblem: 'incomplete_review',
      lastCompleteAt: liveFrom - 60000,
    })
    await ctx.db.patch('pipelineScans', listing!.latestScanId!, { held: 1 })
  })
  await t.mutation(updates.pause, { generation, approval })
  expect(await t.mutation(updates.tick, {})).toBe(0)
  await t.mutation(updates.enable, { generation, ...grant, approval })
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect((await bySlug())?.decision?.archived).toBe(false)
  vi.setSystemTime(monday + 60_000)
  await scheduled(false)
  const dispute = await stage(t, publisher, 9112, 6_000_000)
  expect(dispute.matterKey).toBe(result.matterKey)
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(0)
  expect((await bySlug())?.decision).toMatchObject({
    archived: true,
    underReview: true,
  })
  expect(await t.query(internal.ask.receiptContext, { slug })).toBeNull()
  expect(
    await t.query(api.receipts.public.search, { text: 'school roof' }),
  ).toHaveLength(0)
  expect(mail.send).not.toHaveBeenCalled()
})

test('a withdrawn publication cancels its pending alert before enqueue', async () => {
  const { t, first, current, revert } = await latestUpdateFixture()
  await audience(t, current.matterKey, 5, monday)
  await stage(t, shadow, 9108)
  vi.setSystemTime(monday + 32 * 60_000)
  const id = await plan(t)
  expect(await revert(current._id)).toBe(first._id)
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  vi.setSystemTime(monday + 48 * 60_000)
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 0 })
  expect(mail.send).not.toHaveBeenCalled()
})

test('a missing prior placement aborts rollback without partially removing the current answer', async () => {
  const { t, first, current, latest, status, revert } =
    await latestUpdateFixture()
  const before = await status()
  await t.run(async (ctx) => {
    const hits = await ctx.db
      .query('pipelinePlacements')
      .withIndex('by_generation_and_publicationId', (q) =>
        q.eq('generation', '~' + first._id).eq('publicationId', first._id),
      )
      .take(101)
    const all = hits.find((hit) => hit.channel === 'all')!
    await ctx.db.patch('pipelinePlacements', all._id, { generation: 'missing' })
  })
  await expect(revert(current._id)).rejects.toThrow('incomplete placement')
  expect(await latest()).toEqual(current)
  expect(await status()).toEqual(before)
  expect(
    await t.run((ctx) => ctx.db.query('pipelineUpdateReverts').first()),
  ).toBeNull()
})

test('removing an introduced question masks older shared links only for this release', async () => {
  const { t, first, current, revert, bySlug, status } =
    await latestUpdateFixture()
  const {
    _id: releaseId,
    _creationTime: created,
    ...record
  } = (await status())!
  const { _id: firstId, _creationTime: published, ...publication } = first
  expect(releaseId).toBeDefined()
  expect(created).toBeLessThanOrEqual(published)
  const priorId = await t.run(async (ctx) => {
    const older = 'an-earlier-release'
    await ctx.db.insert('pipelineReleases', {
      ...record,
      generation: older,
      state: 'retained',
    })
    return ctx.db.insert('pipelinePublications', {
      ...publication,
      generation: older,
    })
  })
  await revert(current._id)
  await revert(firstId)
  expect(await bySlug()).toBeNull()
  await t.mutation(release.rollback, { generation, epoch: 2, reason })
  expect(await bySlug()).toMatchObject({
    _id: priorId,
    decision: { archived: true },
  })
})

test('a sealed notice, changed meeting date and vote keep one question across a release change', async () => {
  const { t, publisher, scheduled, updates } = await prepareUpdates(true)
  vi.setSystemTime(monday)
  await scheduled(false)
  const changed = await stageSyntheticMotion(t, {
    generation: publisher,
    number: 9113,
    status: 'proposed',
    statement:
      'The board deferred the school roof budget vote to December 23, 2026.',
    meetingDay: '2026-12-21',
    deadline: '2026-12-23',
    via: 'discover',
    url: 'https://lpsc.louisiana.gov/docs/test-only/deferral9113.txt',
  })
  const slug = 'decision-' + changed.matterKey
  const current = () => t.query(api.receipts.public.bySlug, { slug })
  expect((await current())?.nextDeadline.date).toBe('2026-12-22')
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect((await current())?.nextDeadline.date).toBe('2026-12-23')
  await audience(t, changed.matterKey, 8, monday)
  vi.setSystemTime(monday + 2 * 86400000)
  await scheduled(false)
  for (const name of [publisher, shadow])
    await stageSyntheticMotion(t, {
      generation: name,
      number: 9113,
      meetingDay: '2026-12-23',
      postedDay: '2026-12-23',
      via: 'discover',
    })
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect(await current()).toMatchObject({
    status: 'approved',
    history: [{ eventKey: changed.eventKey }, { action: 'scheduled' }],
  })
  expect(await t.query(internal.ask.receiptContext, { slug })).not.toBeNull()
  expect(
    (await t.query(api.receipts.public.search, { text: 'school roof' })).map(
      (r) => r.slug,
    ),
  ).toEqual([slug])
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  expect(mail.send).toHaveBeenCalledTimes(1)
})

test('one continuous shadow worker publishes updates and delivers alerts without watermarks or SHA-256 env vars', async () => {
  const t = scratch()
  vi.stubEnv('PIPELINE_SHADOW_ENABLED', 'true')
  await t.mutation(queue.start, {
    generation: shadow,
    mode: 'shadow',
    sourceSlugs: ['lpsc'],
  })
  await stage(t, shadow, 9100)
  await bookStart(t, generation)
  await stage(t, generation, 9100)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  vi.setSystemTime(liveFrom)
  const now = Date.now()
  await t.run(async (ctx) => {
    await ctx.db.insert('pipelineReleases', {
      generation,
      state: 'active',
      rehearsal: false,
      phase: 'done',
      day: '2026-12-21',
      startedAt: now,
      finishedAt: now,
      activatedAt: now,
      cursor: null,
      problems: [],
      through: now,
      channelCount: 0,
      assessed: 0,
      claims: 0,
      unresolved: 1,
      scanned: 0,
      visible: 1,
      archived: 0,
      skipped: 0,
      digest: approved,
      sourceSlugs: [],
      overview: {
        sources: 0,
        places: [],
        trackers: [],
        cells: [],
        capped: false,
      },
    })
    await ctx.db.insert('pipelineSwitch', {
      key: 'read',
      sender: 'paused',
      epoch: 1,
      generation,
      changedAt: now,
    })
    await ctx.db.insert('pipelineSwitchHistory', {
      epoch: 1,
      action: 'activate',
      sender: 'paused',
      at: now,
      to: generation,
      reason,
      reviewHash: approved,
    })
  })
  await t.mutation(release.resumeReleased, {
    generation,
    epoch: 1,
    shadow,
    liveFrom,
    reason,
  })
  const scheduled = (automatic: boolean) =>
    t.mutation(queue.setState, {
      generation: shadow,
      state: 'running',
      automatic,
    })
  await scheduled(true)
  const { updates } = internal.pipeline
  await t.mutation(updates.enable, {
    generation,
    publisher: shadow,
    since: liveFrom,
  })
  vi.setSystemTime(monday)
  await scheduled(false)
  const notice = await stage(t, shadow, 9120, 5_000_000, '2026-12-21', true)
  await scheduled(true)
  expect(await t.mutation(updates.tick, {})).toBe(1)
  await audience(t, notice.matterKey, 9, monday)
  vi.setSystemTime(monday + 16 * 60_000)
  await scheduled(false)
  const result = await stage(t, shadow, 9120)
  await scheduled(true)
  // Allow scheduler jitter up to 2x listing interval before deferring.
  const listing = await t.run((ctx) =>
    ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', shadow).eq('listingKey', 'lpsc:0'),
      )
      .unique(),
  )
  vi.setSystemTime(
    listing!.lastSuccessAt! + Math.floor(1.5 * listing!.intervalMs),
  )
  expect(await t.mutation(updates.tick, {})).toBe(1)
  expect(
    await t.query(api.receipts.public.bySlug, {
      slug: 'decision-' + result.matterKey,
    }),
  ).toMatchObject({ status: 'approved' })
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 1 })
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 0 })
  expect(mail.send).toHaveBeenCalledTimes(1)
  await expect(
    t.mutation(updates.pause, { generation, approval: 'wrong' }),
  ).rejects.toThrow(/active publisher/)
  await t.mutation(updates.pause, { generation })
  expect(
    (await t.query(releaseBuild.status, { generation }))?.updates,
  ).toBeUndefined()
})

test('unmapped pre-v2 deliveries do not hold subscribers while preserving weekly dedup and bounce holds', async () => {
  const { t, book, subscriberId } = await setup()
  const prevWeekSubscriber = await audience(t, book.matterKey, 2)
  const sameWeekSubscriber = await audience(t, book.matterKey, 3)
  const bouncedSubscriber = await audience(t, book.matterKey, 4)
  const failedSubscriber = await audience(t, book.matterKey, 5)
  const { receiptId } = await legacy(t, book, 'unmapped-legacy-receipt')
  await t.run(async (ctx) => {
    // Subscriber 1: unmapped pre-v2 instant_alert -> must still get v2 instant + weekly.
    await ctx.db.insert('emailDeliveries', {
      subscriberId,
      idempotencyKey: 'instant:' + subscriberId + ':' + receiptId,
      kind: 'instant_alert',
      receiptIds: [receiptId],
      status: 'sent',
      createdAt: liveFrom,
      updatedAt: liveFrom,
    })
    // Subscriber 2: unmapped pre-v2 weekly_roundup from prior Monday -> must get both instant + this Monday weekly.
    await ctx.db.insert('emailDeliveries', {
      subscriberId: prevWeekSubscriber.subscriberId,
      idempotencyKey:
        'weekly:' + prevWeekSubscriber.subscriberId + ':2026-12-14',
      kind: 'weekly_roundup',
      receiptIds: [receiptId],
      status: 'sent',
      createdAt: liveFrom,
      updatedAt: liveFrom,
    })
    // Subscriber 3: unmapped pre-v2 weekly_roundup from THIS Monday -> gets instant, must NOT double-send weekly.
    await ctx.db.insert('emailDeliveries', {
      subscriberId: sameWeekSubscriber.subscriberId,
      idempotencyKey:
        'weekly:' + sameWeekSubscriber.subscriberId + ':2026-12-21',
      kind: 'weekly_roundup',
      receiptIds: [receiptId],
      status: 'sent',
      createdAt: monday,
      updatedAt: monday,
    })
    // Subscriber 4: pre-v2 instant_alert that bounced -> must be suppressed.
    await ctx.db.insert('emailDeliveries', {
      subscriberId: bouncedSubscriber.subscriberId,
      idempotencyKey:
        'instant:' + bouncedSubscriber.subscriberId + ':' + receiptId,
      kind: 'instant_alert',
      receiptIds: [receiptId],
      status: 'sent',
      outboundId: 'bounced-outbound',
      createdAt: liveFrom,
      updatedAt: liveFrom,
    })
    // Subscriber 5: pre-v2 instant_alert that failed -> must be suppressed.
    await ctx.db.insert('emailDeliveries', {
      subscriberId: failedSubscriber.subscriberId,
      idempotencyKey:
        'instant:' + failedSubscriber.subscriberId + ':' + receiptId,
      kind: 'instant_alert',
      receiptIds: [receiptId],
      status: 'failed',
      createdAt: liveFrom,
      updatedAt: liveFrom,
    })
  })
  mail.status.mockImplementation(async (_ctx, id) =>
    id === ('bounced-outbound' as OutboundId)
      ? mockStatus('bounced')
      : mockStatus('delivered'),
  )
  expect(await t.action(dispatch, instant)).toMatchObject({ queued: 3 })
  expect(await t.action(dispatch, weekly)).toMatchObject({ queued: 2 })
  const recipients = mail.send.mock.calls.map((call) => call[2].to)
  expect(
    recipients.filter((to) => to === 'subscriber-1@example.invalid'),
  ).toHaveLength(2)
  expect(
    recipients.filter((to) => to === 'subscriber-2@example.invalid'),
  ).toHaveLength(2)
  expect(
    recipients.filter((to) => to === 'subscriber-3@example.invalid'),
  ).toHaveLength(1)
  expect(recipients).not.toContain('subscriber-4@example.invalid')
  expect(recipients).not.toContain('subscriber-5@example.invalid')
  const holds = await t.run((ctx) =>
    ctx.db.query('pipelineDeliveryHolds').take(10),
  )
  expect(holds.map((h) => h.reason).sort()).toEqual(['bounced', 'failed'])
})
