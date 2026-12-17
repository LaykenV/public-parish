// @vitest-environment node
import { createHash } from 'node:crypto'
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
import { enforceHeatBand } from '../receipts/heat'
import { reviewedFields } from '../receipts/pipeline'
import { cleanDraft } from '../receipts/testDocument.fixture'
import schema from '../schema'
import { modules } from '../test.setup'
import { activePermit, senderHash } from './liveDelivery'
import { reviewVersion } from './reviewVersion'

const { queue, archive, worker, results, release, releaseBuild, backfill } =
  internal.pipeline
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
// File bytes and verdicts are synthetic. Let the worker, history evaluator,
// and proof loader produce the actual keys, dates, evidence and changes.
async function stage(
  t: Harness,
  generationName: string,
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
  await t.mutation(queue.refresh, {
    generation: generationName,
    sourceSlug: 'lpsc',
  })
  const discover = await t.mutation(queue.claimNext, {
    generation: generationName,
  })
  if (!discover) throw new Error('Missing listing.')
  await t.mutation(archive.discoverBatch, {
    ...discover,
    documents: [document],
    last: true,
    incomplete: false,
  })
  const fetchJob = await t.mutation(queue.claimNext, {
    generation: generationName,
  })
  await t.mutation(archive.acceptFetch, { ...fetchJob!, raw })
  const read = await t.mutation(queue.claimNext, { generation: generationName })
  const readStage = await t.run(
    async (ctx) => (await ctx.db.get('pipelineJobs', read!.jobId))?.stage,
  )
  expect(readStage).toBe('read')
  await t.action(worker.process, read!)
  const ticket = await t.mutation(queue.claimNext, {
    generation: generationName,
  })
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
        q.eq('generation', generationName).eq('itemKey', item.itemKey),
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
    generation: generationName,
    evidence,
    receipt,
    text,
    url,
  }
}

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
  vi.stubEnv('PIPELINE_RELEASE_SHA256', hash)
  const args = { generation: book, epoch, shadow, liveFrom, reason }
  vi.stubEnv('PIPELINE_DELIVERY_SHA256', await senderHash(args, hash))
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

test.each([
  'PIPELINE_DELIVERY_SHA256',
  'PIPELINE_RELEASE_SHA256',
  'CONVEX_SITE_URL',
  'CONVEX_CLOUD_URL',
  'PUBLIC_SITE_URL',
  'AGENTMAIL_WEBHOOK_SECRET',
  'AGENTMAIL_UPDATES_INBOX_ID',
  'EMAIL_ADDRESS_HMAC_KEY',
  'EMAIL_ENCRYPTION_KEY',
  'AGENTMAIL_API_KEY',
])('disabled before consent without %s', async (key) => {
  const { t } = await setup()
  vi.stubEnv(key, '')
  expect(await t.mutation(advance, instant)).toEqual({ state: 'off' })
  expect(mail.send).not.toHaveBeenCalled()
  expect(mail.status).not.toHaveBeenCalled()
})

test('no backdating a cutoff through a pause or an intervening reader change', async () => {
  const { t } = await setup()
  await t.mutation(release.pauseSender, { epoch: 4, reason })
  const args = { epoch: 5, generation, shadow, liveFrom, reason }
  vi.stubEnv('PIPELINE_DELIVERY_SHA256', await senderHash(args, approved))
  await expect(t.mutation(release.resumeReleased, args)).rejects.toThrow(
    /cutoff/,
  )
  const fresh = { ...args, liveFrom: Date.now() }
  await expect(t.mutation(release.resumeReleased, fresh)).rejects.toThrow(
    /approved/,
  )
  vi.stubEnv('PIPELINE_DELIVERY_SHA256', await senderHash(fresh, approved))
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
  'rehearsal',
  'new audit',
  'new inventory',
  'stale',
  'subscriber',
  'unsubscribe',
  'changed cadence',
  'changed choice',
  'removed follow',
  'late edit',
  'suppression',
  'changed address',
  'digest',
  'archived',
  'unpublished',
  'hold',
  'unread',
  'partial listing',
  'not yet posted',
  'past import',
  'context',
  'sampling',
  'changed copy',
  'payment details',
  'old unconfirmed mail',
  'unmapped legacy',
  'duplicate key',
  'no approval',
] as const)('handoff fails closed after %s', async (change) => {
  const { t, subscriberId, followId, observed } = await setup()
  const id = await plan(t)
  if (change === 'pause')
    await t.mutation(release.pauseSender, { epoch: 4, reason })
  else if (change === 'rollback')
    await t.mutation(release.rollback, { epoch: 4, generation, reason })
  else if (change === 'stale') vi.setSystemTime(monday + 5 * 60_000)
  else if (change === 'no approval')
    vi.stubEnv('PIPELINE_DELIVERY_SHA256', undefined)
  else if (change === 'suppression') await t.mutation(hold, { subscriberId })
  else
    await t.run(async (ctx) => {
      const row = await ctx.db.query('pipelinePublications').unique()
      const pub = row!._id
      const candidate = await ctx.db.get('pipelineDrafts', observed.draftId)
      const versionId = candidate!.versionId
      const releaseRow = await ctx.db
        .query('pipelineReleases')
        .withIndex('by_generation', (q) => q.eq('generation', generation))
        .unique()
      switch (change) {
        case 'subscriber':
          return ctx.db.patch('emailSubscribers', subscriberId, {
            state: 'pending',
          })
        case 'unsubscribe':
          return ctx.db.patch('emailSubscribers', subscriberId, {
            state: 'unsubscribed',
            unsubscribedAt: monday,
          })
        case 'changed cadence':
          return ctx.db.patch('follows', followId, { cadence: 'weekly' })
        case 'changed choice':
          return ctx.db.patch('follows', followId, { changes: ['date'] })
        case 'removed follow':
          return ctx.db.delete('follows', followId)
        case 'late edit':
          return ctx.db.patch('follows', followId, { updatedAt: monday })
        case 'changed address':
          return ctx.db.patch('emailSubscribers', subscriberId, {
            encryptedAddress: await encryptAddress('other@example.invalid'),
          })
        case 'digest':
          return ctx.db.patch('pipelineVersions', versionId, {
            digest: '1'.repeat(64),
          })
        case 'archived':
          return ctx.db.patch('pipelinePublications', pub, {
            decision: { ...row!.decision, archived: true },
          })
        case 'unpublished':
          return ctx.db.delete('pipelinePublications', pub)
        case 'hold':
          return ctx.db.patch('pipelineDrafts', observed.draftId, {
            displayHold: 'review',
          })
        case 'unread':
          return ctx.db.patch('pipelineItems', candidate!.itemId, {
            disposition: 'blocked',
          })
        case 'partial listing': {
          const listing = await ctx.db
            .query('pipelineListings')
            .withIndex('by_generation_and_listingKey', (q) =>
              q.eq('generation', shadow),
            )
            .first()
          return ctx.db.patch('pipelineListings', listing!._id, {
            lastProblem: 'incomplete',
          })
        }
        case 'not yet posted':
          return ctx.db.patch('pipelineVersions', versionId, {
            postedDay: '2026-12-22',
          })
        case 'past import':
          return ctx.db.patch('pipelineVersions', versionId, {
            postedDay: '2026-12-19',
          })
        case 'context':
          return ctx.db.patch('pipelineVersions', versionId, {
            selection: 'context',
          })
        case 'sampling':
          return ctx.db.patch('pipelineVersions', versionId, {
            selection: 'outside',
          })
        case 'changed copy':
          return ctx.db.patch('pipelinePublications', pub, {
            headline: 'Changed after approval',
          })
        case 'payment details':
          return ctx.db.patch('pipelinePublications', pub, {
            recordText: 'Routing number: 000000000',
          })
        case 'new audit':
          return ctx.db.patch('pipelineReleases', releaseRow!._id, {
            auditVersion: 'changed',
          })
        case 'rehearsal':
          return ctx.db.patch('pipelineReleases', releaseRow!._id, {
            rehearsal: true,
          })
        case 'new inventory': {
          const mark = await ctx.db
            .query('pipelineWatermarks')
            .withIndex('by_generation', (q) => q.eq('generation', shadow))
            .unique()
          return ctx.db.patch('pipelineWatermarks', mark!._id, { pass: 2 })
        }
        case 'old unconfirmed mail':
        case 'unmapped legacy': {
          await ctx.db.insert('emailDeliveries', {
            subscriberId,
            idempotencyKey: 'instant:unmapped',
            kind: 'instant_alert',
            receiptIds: [],
            status: change === 'old unconfirmed mail' ? 'queued' : 'sent',
            createdAt: monday,
            updatedAt: monday,
          })
          return
        }
        case 'duplicate key': {
          const c = await ctx.db.query('pipelineDeliveryCandidates').unique()
          await ctx.db.insert('pipelineDeliveryClaims', {
            subscriberId,
            timing: 'instant',
            key: JSON.stringify([c!.eventKey, c!.revision]),
            outboxId: id,
            createdAt: monday,
          })
          return
        }
      }
    })
  expect(await t.mutation(enqueue, tokens(id))).toBe(false)
  expect(mail.send).not.toHaveBeenCalled()
  const box = await t.run((ctx) => ctx.db.get('pipelineDeliveryOutbox', id))
  expect(box?.state).toBe('cancelled')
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
const historyLegacy = internal.pipeline.historyLegacy
const audit = {
  reviewer: 'test',
  reason: 'Reviewed the synthetic stored motion.',
  citationIndex: 1,
}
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
