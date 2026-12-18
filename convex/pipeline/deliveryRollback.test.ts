// @vitest-environment node
import { convexTest } from 'convex-test'
import type { FunctionReturnType } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { chicagoDay } from '../../src/lib/chicago-day'
import { api, internal } from '../_generated/api'
import { instantBatchEmail, weeklyEmail } from '../email/alertEmails'
import { toAlertReceipt } from '../email/alerts'
import type { Doc, Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import type { ReceiptStatus } from '../validators'
import {
  deliveryEligibility,
  mapReceiptDeliveries,
  planDelivery,
  rehearseDelivery,
} from './delivery'
import type {
  DeliveryContext,
  DeliveryTiming,
  MatterChange,
  SyntheticReader,
} from './delivery'
import {
  deliveryEventForDraft,
  deliveryReceiptMapping,
} from './deliveryHistory'
import { sha256HexOfText } from '../lib/hashing'
import { KNOWN_GAP_SLUGS } from './launchScope'
import { releaseHash } from './release'
import {
  acceptNextModelItem,
  claimStage,
  seedTestSource,
  storeTextRaw,
} from './testHelpers.fixture'

const {
  queue,
  archive,
  backfill,
  worker,
  historyReview,
  historyLegacy,
  historyViews,
} = internal.pipeline
const generations = ['previous', 'candidate'] as const
const liveFrom = Date.parse('2026-12-20T14:00:00Z')
const monday = Date.parse('2026-12-21T14:00:00Z')
const minute = 60_000
const audit = {
  reviewer: 'fixture',
  reason: 'Reviewed the cited motion in the synthetic record.',
  citationIndex: 1,
}
const setup = () => convexTest(schema, modules)
type Harness = ReturnType<typeof setup>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(liveFrom)
  vi.stubEnv('PUBLIC_SITE_URL', 'https://rehearsal.invalid')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Rehearsals are offline.')
    }),
  )
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function start(
  t: Harness,
  generation: string,
  mode: Doc<'pipelineGenerations'>['mode'] = 'shadow',
) {
  return t.mutation(queue.start, { generation, mode, sourceSlugs: ['lpsc'] })
}

type Fixture = {
  number: number
  fileNumber?: number
  status: ReceiptStatus
  statement: string
  amount?: number
  deadline?: string
  footer?: string
  copy?: string
  meetingDay?: string
  postedDay?: string
}

const proposal: Fixture = {
  number: 9101,
  status: 'upcoming_vote',
  deadline: '2026-12-21',
  statement:
    'The board will vote on the school roof budget on December 21, 2026.',
}
const vote: Fixture = {
  number: 9101,
  status: 'approved',
  amount: 5_000_000,
  statement:
    'The board approved a $5,000,000 budget for the school roof. The motion passed 4:1.',
}

// Exercise the real file digest, packet reader, model lease, history writer
// and evidence checks. Supply bytes and a recorded verdict at the two I/O
// boundaries. Only a read job may ever enter the worker.
async function add(
  t: Harness,
  generation: string,
  fixture: Fixture,
  source: 'new' | 'queued' | 'delayed' = 'new',
) {
  const heading = 'RESOLUTION NO. 2026-' + fixture.number
  const text = [
    heading,
    'School facilities committee. The following item concerns the district budget.',
    fixture.statement,
    fixture.footer,
  ]
    .filter(Boolean)
    .join('\n')
  const recordKind =
    fixture.status === 'upcoming_vote'
      ? ('agenda' as const)
      : ('minutes' as const)
  const url =
    'https://lpsc.louisiana.gov/docs/test-only/' +
    recordKind +
    '-' +
    (fixture.fileNumber ?? fixture.number) +
    (fixture.copy ?? '') +
    '.txt'
  const document = {
    url,
    recordKind,
    title: 'Synthetic ' + recordKind,
    meetingDay: fixture.meetingDay ?? '2026-12-21',
    postedDay: fixture.postedDay ?? '2026-12-21',
  }
  const raw = await storeTextRaw(t, text, url)
  const run = await t.run((ctx) =>
    ctx.db
      .query('pipelineGenerations')
      .withIndex('by_generation', (q) => q.eq('generation', generation))
      .unique(),
  )
  const stage = { generation, listingKey: 'lpsc:0', document }
  if (run?.mode === 'replay') await t.mutation(archive.stage, { ...stage, raw })
  else {
    if (source !== 'queued') await t.mutation(archive.stage, stage)
    if (source === 'delayed') vi.setSystemTime(Date.now() + 2 * minute)
    const { ticket } = await claimStage(t, generation, 'fetch')
    expect(
      (await t.mutation(archive.acceptFetch, { ...ticket, raw })).accepted,
    ).toBe(true)
  }
  expect(
    await t.action(worker.process, (await claimStage(t, generation, 'read')).ticket),
  ).toBe(true)
  const stored = await acceptNextModelItem(
    t,
    generation,
    { ...document, sourceName: 'Test board' },
    {
      headline: fixture.statement,
      plainEnglishSummary: fixture.statement,
      tldrBullets: [fixture.statement],
      status: fixture.status,
      whoIsAffected: null,
      moneyImpact: {
        amountUsd: fixture.amount ?? null,
        summary: fixture.amount ? fixture.statement : 'No amount stated.',
      },
      nextDeadline: { action: null, date: fixture.deadline ?? null },
      citations: [{ quote: heading }, { quote: fixture.statement }],
      heatSignals: ['budget'],
      heatReason: 'The school roof budget.',
    },
    { heatScore: 60, heatSignals: ['budget'], reviewNotes: 'Synthetic verdict.' },
  )
  const draft = (await t.run((ctx) =>
    ctx.db.get('pipelineDrafts', stored.draftId),
  ))!
  return {
    draft,
    jobId: stored.jobId,
    eventKey: stored.eventKey,
    matterKey: stored.matterKey,
    evidence: stored.evidence,
    generation,
    text: stored.item.evidence,
  }
}
type RecordFixture = Awaited<ReturnType<typeof add>>
async function pair(t: Harness, fixture: Fixture) {
  const previous = await add(t, generations[0], fixture)
  const candidate = await add(t, generations[1], fixture)
  expect(candidate.matterKey).toBe(previous.matterKey)
  expect(candidate.eventKey).toBe(previous.eventKey)
  expect(candidate.draft._id).not.toBe(previous.draft._id)
  return [previous, candidate] as const
}
const read = (t: Harness, row: RecordFixture, asOf = Date.now()) =>
  t.run((ctx) => deliveryEventForDraft(ctx, row.draft._id, asOf))

const inspectDetail = (t: Harness, row: RecordFixture) =>
  t.query(internal.pipeline.preview.inspectDetail, {
    generation: row.generation,
    draftId: row.draft._id,
    asOf: Date.now(),
  })

function reader(
  targetKey: string,
  changes: MatterChange[],
  since = liveFrom,
): SyntheticReader {
  return {
    slot: 1,
    state: 'verified',
    delivered: [],
    follows: [
      { targetType: 'matter', targetKey, changes, since, cadence: 'both' },
    ],
  }
}
function context(
  timing: DeliveryTiming,
  current: SyntheticReader,
  sender: string,
): DeliveryContext {
  return {
    reader: current,
    timing,
    sender,
    asOf: Date.now(),
    mappings: [],
    liveFrom,
  }
}

test.each(['instant', 'weekly'] as const)(
  'rollback 1, %s uses one new follow and the latest opt-out in both histories',
  async (timing) => {
    const t = setup()
    for (const generation of generations) await start(t, generation)
    vi.setSystemTime(monday - 45 * minute)
    const notices = await pair(t, proposal)
    const notice = (await read(t, notices[0]))!
    const old = context(timing, reader(notice.matterKey, ['date']), 'previous')
    const held = planDelivery([notice], old)
    expect(held.units).toHaveLength(1)
    vi.setSystemTime(monday - 30 * minute)
    const one = reader(notice.matterKey, ['date', 'outcome'], Date.now())
    const two = { ...one, slot: 2 }
    expect(
      deliveryEligibility(notice, context(timing, one, 'previous')).eligible,
    ).toBe(false)
    vi.setSystemTime(monday)
    const votes = await pair(t, vote)
    const previous = (await read(t, votes[0]))!
    const candidate = (await read(t, votes[1]))!
    expect(previous.matterKey).toBe(notice.matterKey)
    expect(previous.eventKey).not.toBe(notice.eventKey)
    expect(await read(t, notices[0])).toBeNull()
    expect(
      rehearseDelivery(held, [previous], { ...old, asOf: Date.now() }).units,
    ).toEqual([])
    const chosen = context(timing, one, 'candidate')
    const other = context(timing, two, 'candidate')
    const events = [previous, candidate]
    const plan = planDelivery(events, chosen)
    const pending = planDelivery(events, other)
    expect(plan.units).toHaveLength(1)
    expect(pending.units).toHaveLength(1)
    expect(deliveryEligibility(previous, chosen).reason).toBe('not_sender')
    const unsubscribed = { ...two, state: 'unsubscribed' as const }
    expect(
      rehearseDelivery(pending, events, { ...other, reader: unsubscribed })
        .units,
    ).toEqual([])
    const simulated = rehearseDelivery(plan, events, chosen)
    expect(simulated.units).toEqual([
      { eventKey: candidate.eventKey, revision: candidate.eventKey },
    ])
    vi.setSystemTime(monday + minute)
    const mirror = await add(t, 'previous', {
      ...vote,
      copy: '-summary',
      footer: 'Second account.',
    })
    const revised = await add(t, 'previous', {
      ...vote,
      footer: 'New footer on the same minutes.',
    })
    expect(revised.evidence.versionKey).not.toBe(votes[0].evidence.versionKey)
    expect(await read(t, votes[0])).toBeNull()
    const returned = [(await read(t, mirror))!, (await read(t, revised))!]
    const rollback = context(timing, simulated.reader, 'previous')
    expect(planDelivery(returned, rollback).units).toEqual([])
    expect(
      planDelivery(returned, context(timing, one, 'previous')).units,
    ).toEqual(plan.units)
    for (const item of [...returned, candidate]) {
      expect(item.verifiedAt).toBe(monday)
      expect(
        deliveryEligibility(item, { ...rollback, sender: item.generation })
          .reason,
      ).toBe('duplicate')
      expect(
        deliveryEligibility(
          item,
          context(timing, unsubscribed, item.generation),
        ).reason,
      ).toBe('suppressed')
    }
  },
)

test.each(['replay', 'backfill'] as const)(
  '%s on the switch day stays silent despite a verified draft in both windows',
  async (mode) => {
    const t = setup()
    await start(t, 'imported', mode)
    vi.setSystemTime(monday)
    const record = await add(t, 'imported', vote)
    const item = (await read(t, record))!
    expect(item.mode).toBe(mode)
    expect((await inspectDetail(t, record))?.mail).toMatchObject({
      instantHold: 'not_live',
      weeklyHold: 'not_live',
    })
    for (const timing of ['instant', 'weekly'] as const) {
      const ctx = context(
        timing,
        reader(item.matterKey, ['outcome']),
        'imported',
      )
      expect(deliveryEligibility(item, ctx).reason).toBe('not_live')
      expect(planDelivery([item], ctx).units).toEqual([])
    }
  },
)

// Only the isolated convex-test database gets these fictional archive rows.
// No subscription or outbound table is involved in this comparison.
async function archiveReceipt(
  t: Harness,
  row: RecordFixture,
  slug: string,
  publishedAt: number,
) {
  const { evidence, text } = row
  const [contentHash, existing] = await Promise.all([
    sha256HexOfText(text),
    t.run((ctx) =>
      ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', evidence.sourceSlug))
        .unique(),
    ),
  ])
  const sourceId =
    existing?._id ??
    (await seedTestSource(t, {
      slug: evidence.sourceSlug,
      name: 'Test board',
      category: 'utility',
      rootUrl: new URL(evidence.url).origin,
      allowedHosts: [new URL(evidence.url).hostname],
      adapterType: 'html',
      jurisdictionSlug: 'louisiana',
    }))
  return t.run(async (ctx) => {
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: evidence.url,
      title: 'Archived test record',
      contentHash,
      extractedText: text,
      extractedTextTruncated: false,
      fetchedAt: publishedAt,
      status: 'extracted',
    })
    const id = await ctx.db.insert('receipts', {
      ...row.draft.receipt,
      slug,
      sourceId,
      documentId,
      publishedAt,
      trackerIds: [],
      filmedStatus: 'unfilmed',
    })
    return (await ctx.db.get('receipts', id))!
  })
}

async function link(
  t: Harness,
  archiveRow: Doc<'receipts'>,
  row: RecordFixture,
) {
  const address = { generation: row.generation, receiptSlug: archiveRow.slug }
  const before = (await t.query(historyLegacy.byReceipt, address))!
  return t.mutation(historyLegacy.link, {
    ...address,
    ...audit,
    evidenceId: row.evidence._id,
    expectedDigest: before.digest,
    passage: row.evidence.citations[1].quote,
    legacyCitationIndex: 1,
    claimKeys: before.unlinked,
  })
}
const mapping = (t: Harness, receiptId: Id<'receipts'>) =>
  t.run((ctx) => deliveryReceiptMapping(ctx, receiptId, generations))

async function reviewReplacement(
  t: Harness,
  prior: RecordFixture,
  replacement: RecordFixture,
  action: 'correction' | 'update',
) {
  const current = {
    ...audit,
    generation: replacement.generation,
    evidenceId: replacement.evidence._id,
  }
  await t.mutation(historyReview.reviewEvent, {
    ...current,
    action,
    targetEventKey: prior.eventKey,
  })
  if (replacement.draft.status === 'held')
    expect(
      await t.mutation(historyReview.reconcileJob, {
        ...current,
        jobId: replacement.jobId,
      }),
    ).toEqual({ released: 1, historical: 0 })
}

// One documented correction on two old links, one later vote and one
// archive-only record outside the public feed. No click log is needed.
test('rollback 2 keeps all four originals and blocks a silent claim replacement in either history', async () => {
  const t = setup()
  for (const generation of generations) await start(t, generation)
  await start(t, 'archived', 'replay')
  const oldDay = '2026-10-31'
  const old = await add(t, 'archived', {
    ...vote,
    number: 9099,
    postedDay: oldDay,
    meetingDay: oldDay,
    statement: 'The board approved a $5,000,000 budget for a bus garage.',
  })
  const historical = await archiveReceipt(
    t,
    old,
    'garage',
    Date.parse('2026-10-31T16:00:00Z'),
  )
  expect((await mapping(t, historical._id)).state).toBe('unlinked')

  vi.setSystemTime(liveFrom + minute)
  const number = 9102
  const original = await pair(t, {
    ...vote,
    number,
    meetingDay: '2026-12-20',
    postedDay: '2026-12-20',
  })
  const amount = await archiveReceipt(t, original[0], 'roof-budget', Date.now())
  const otherLink = await archiveReceipt(
    t,
    original[1],
    'board-vote',
    Date.now(),
  )
  await link(t, amount, original[0])
  expect((await mapping(t, amount._id)).state).toBe('unlinked')
  await link(t, amount, original[1])
  for (const row of original) await link(t, otherLink, row)
  const legacyMappings = await Promise.all([
    mapping(t, amount._id),
    mapping(t, otherLink._id),
  ])
  expect(legacyMappings.map((m) => m.state)).toEqual(['linked', 'linked'])
  expect(legacyMappings[0].units).toEqual(legacyMappings[1].units)
  const correctedReader = mapReceiptDeliveries(
    {
      ...reader(original[0].matterKey, ['outcome', 'correction']),
      delivered: [
        { timing: 'instant', receiptIds: [amount._id] },
        {
          timing: 'weekly',
          weekKey: '2026-12-14',
          receiptIds: [otherLink._id],
        },
      ],
    },
    legacyMappings,
  )!
  const originalEvent = (await read(t, original[0]))!
  for (const timing of ['instant', 'weekly'] as const)
    expect(
      deliveryEligibility(
        originalEvent,
        context(timing, correctedReader, 'previous'),
      ).reason,
    ).toBe('duplicate')

  const scheduled = await pair(t, { ...proposal, postedDay: '2026-12-20' })
  const notice = await archiveReceipt(
    t,
    scheduled[0],
    'proposed-roof-work',
    Date.now(),
  )
  for (const row of scheduled) await link(t, notice, row)
  vi.setSystemTime(monday)
  const outcome = await pair(t, vote)
  await reviewReplacement(t, scheduled[0], outcome[0], 'update')
  expect((await mapping(t, notice._id)).state).toBe('conflict')
  await reviewReplacement(t, scheduled[1], outcome[1], 'update')
  expect((await mapping(t, notice._id)).state).toBe('linked')

  const replacement = await pair(t, {
    ...vote,
    number,
    meetingDay: '2026-12-20',
    amount: 4_980_000,
    copy: '-amended',
    statement:
      'The board approved a $4,980,000 budget for the school roof. The motion passed 4:1.',
  })
  for (const row of [...original, ...replacement])
    expect(await read(t, row)).toBeNull()
  const reviewAt = monday + minute
  vi.setSystemTime(reviewAt)
  for (const i of [0, 1] as const) {
    const fresh = replacement[i]
    expect(fresh.draft.status).toBe('held')
    await reviewReplacement(t, original[i], fresh, 'correction')
    expect(await read(t, fresh, reviewAt - 1)).toBeNull()
    expect(await read(t, original[i])).toBeNull()
    const resolved = (await read(t, fresh))!
    expect(resolved).toMatchObject({
      change: 'correction',
      eventKey: original[i].eventKey,
      revision: fresh.eventKey,
      verifiedAt: reviewAt,
    })
    const later = (await read(t, outcome[i]))!
    expect(later).toMatchObject({
      change: 'outcome',
      eventKey: outcome[i].eventKey,
    })
    expect(later.eventKey).not.toBe(scheduled[i].eventKey)
    expect(await read(t, scheduled[i])).toBeNull()
  }

  for (const timing of ['instant', 'weekly'] as const) {
    const candidate = (await read(t, replacement[1]))!
    const previous = (await read(t, replacement[0]))!
    const opted = context(timing, correctedReader, 'candidate')
    const declined = context(
      timing,
      reader(candidate.matterKey, ['outcome']),
      'candidate',
    )
    const held = planDelivery([candidate], opted)
    expect(held.units).toHaveLength(1)
    expect(rehearseDelivery(held, [candidate], declined).units).toEqual([])
    const accepted = rehearseDelivery(held, [candidate], opted)
    expect(accepted.units).toEqual([
      { eventKey: original[0].eventKey, revision: replacement[0].eventKey },
    ])
    expect(
      deliveryEligibility(
        previous,
        context(timing, accepted.reader, 'previous'),
      ).reason,
    ).toBe('duplicate')
  }

  for (const row of [amount, otherLink])
    expect((await mapping(t, row._id)).state).toBe('conflict')
  const archiveRows = [amount, otherLink, notice, historical]
  for (const generation of generations) {
    const states = new Map<string, string>()
    let cursor: string | null = null
    do {
      const page: FunctionReturnType<typeof historyLegacy.audit> =
        await t.query(historyLegacy.audit, {
          generation,
          paginationOpts: { cursor, numItems: 1 },
        })
      for (const row of page.page) states.set(row.receiptSlug, row.state)
      cursor = page.isDone ? null : page.continueCursor
    } while (cursor)
    expect(Object.fromEntries(states)).toEqual({
      'roof-budget': 'conflict',
      'board-vote': 'conflict',
      'proposed-roof-work': 'linked',
      garage: 'unlinked',
    })
    for (const row of archiveRows) {
      const archiveView = (await t.query(historyLegacy.byReceipt, {
        generation,
        receiptSlug: row.slug,
      }))!
      expect(archiveView.citations).toEqual(row.citations)
      if (row === historical) {
        expect(archiveView.unlinked).toEqual(
          archiveView.claims.map((c) => c.key),
        )
        expect(archiveView.matches).toEqual([])
        continue
      }
      // Even a conflicted link retains its reviewed original and the
      // explicit correction. Do not silently redirect it to another figure.
      const id = archiveView.conflicts[0] ?? archiveView.matches[0].linkId
      const association = (await t.run((ctx) =>
        ctx.db.get('historyLegacy', id),
      ))!
      const matterKey =
        row === notice ? scheduled[0].matterKey : original[0].matterKey
      const view = (await t.query(historyViews.matter, {
        generation,
        matterKey,
      }))!
      const older = view.events.find(
        (e) => e.eventKey === association.eventKey,
      )!
      const newer = view.events.find((e) => e.eventKey === older.supersededBy)!
      expect(view.matter.currentEventKey).toBe(newer.eventKey)
      expect(newer.supersedes).toBe(older.eventKey)
      if (row === notice) {
        expect(older.action).toBe('scheduled')
        expect(newer).toMatchObject({ change: 'update', action: 'approved' })
      } else {
        expect(older.amountUsd).toBe(5_000_000)
        expect(newer).toMatchObject({
          change: 'correction',
          amountUsd: 4_980_000,
        })
      }
      for (const record of [older, newer]) {
        const proof = await t.query(historyViews.evidence, {
          generation,
          eventKey: record.eventKey,
          paginationOpts: { cursor: null, numItems: 1 },
        })
        expect(proof.page[0].citations[1].quote).toBe(record.headline)
      }
    }
  }
  for (const row of archiveRows)
    expect(await t.run((ctx) => ctx.db.get('receipts', row._id))).toEqual(row)
})

test('an inventory catch-up in a shadow, its mirror and a delayed fetch are silent inside both windows', async () => {
  const t = setup()
  const generation = 'candidate'
  for (const gen of generations) await start(t, gen)
  const inventory = async (catchUp: boolean) => {
    const { pass } = await t.mutation(backfill.begin, { generation, catchUp })
    return t.mutation(backfill.advance, { generation, pass })
  }
  expect((await inventory(false)).scanned).toBe(0)
  vi.setSystemTime(monday - 5 * minute)
  const prior = await add(t, 'previous', proposal)
  const saved = await archiveReceipt(t, prior, 'old-notice', Date.now())
  await t.run((ctx) =>
    ctx.db.patch('sourceDocuments', saved.documentId, {
      publishedDate: '2026-12-21',
    }),
  )
  vi.setSystemTime(monday - minute)
  const slow = await add(t, generation, { ...vote, number: 9105 }, 'delayed')
  const late = (await read(t, slow))!
  expect(late.firstSeenAt).toBe(monday - minute)
  expect(late.verifiedAt).toBe(monday + minute)
  expect((await inventory(true)).queued).toBe(1)
  const imported = await add(t, generation, proposal, 'queued')
  const first = (await read(t, imported))!
  expect(first).toMatchObject({
    mode: 'catchup',
    firstSeenAt: monday + minute,
    verifiedAt: monday + minute,
  })
  expect(first.eventKey).toBe(prior.eventKey)
  vi.setSystemTime(monday + 2 * minute)
  expect((await inventory(true)).matched).toBe(1)
  const rediscovered = (await read(t, imported))!
  const mirror = (await read(
    t,
    await add(t, generation, {
      ...proposal,
      copy: '-also-on-board-site',
    }),
  ))!
  expect(mirror.eventKey).toBe(first.eventKey)
  expect(mirror.mode).toBe('catchup')
  expect(rediscovered.mode).toBe('catchup')
  vi.setSystemTime(monday + 3 * minute)
  const revised = await add(t, generation, { ...proposal, footer: 'Page 1.' })
  expect((await inventory(true)).matched).toBe(1)
  const footer = (await read(t, revised))!
  expect(footer.eventKey).toBe(first.eventKey)
  expect(footer.mode).toBe('catchup')
  vi.setSystemTime(monday + 4 * minute)
  const amended = await add(t, generation, {
    ...proposal,
    number: 9106,
    fileNumber: proposal.number,
    statement:
      'The board will vote on the library budget on December 21, 2026.',
  })
  expect((await inventory(true)).matched).toBe(1)
  const added = (await read(t, amended))!
  expect(added.eventKey).not.toBe(first.eventKey)
  expect(added.mode).toBe('shadow')
  const fresh = (await read(t, await add(t, generation, vote)))!
  expect(fresh.matterKey).toBe(first.matterKey)
  for (const timing of ['instant', 'weekly'] as const) {
    const ctx = {
      ...context(
        timing,
        reader(first.matterKey, ['date', 'outcome']),
        generation,
      ),
      liveFrom: monday,
    }
    expect(
      deliveryEligibility(late, {
        ...ctx,
        reader: reader(late.matterKey, ['outcome']),
      }).reason,
    ).toBe('outside_window')
    for (const item of [first, rediscovered, mirror, footer]) {
      expect(deliveryEligibility(item, ctx).reason).toBe('not_live')
    }
    expect(
      deliveryEligibility(added, {
        ...ctx,
        reader: reader(added.matterKey, ['date']),
      }).eligible,
    ).toBe(true)
    const plan = planDelivery([first, rediscovered, mirror, fresh], ctx)
    expect(plan.units.map((u) => u.eventKey)).toEqual([fresh.eventKey])
  }
})

test('shadow catch-up, a moved hearing and an owner hold are rechecked before either handoff', async () => {
  const t = setup()
  await start(t, 'candidate')
  vi.setSystemTime(monday - minute)
  const before = await add(t, 'candidate', proposal)
  vi.setSystemTime(monday + minute)
  const copy = await add(t, 'candidate', { ...proposal, copy: '-reposted' })
  const freshCopy = (await read(t, copy))!
  expect(freshCopy.firstSeenAt).toBe(monday - minute)
  // An old posting found for the first time after the switch is also
  // catch-up. It is inside the ordinary seven-day and two-hour windows.
  const imported = await add(t, 'candidate', {
    ...vote,
    number: 9103,
    postedDay: '2026-12-20',
  })
  const old = (await read(t, imported))!
  for (const timing of ['instant', 'weekly'] as const) {
    for (const item of [old, freshCopy]) {
      const ctx = {
        ...context(
          timing,
          reader(item.matterKey, ['date', 'outcome']),
          'candidate',
        ),
        liveFrom: monday,
      }
      expect(item.verifiedAt).toBeGreaterThan(Date.now() - 2 * 60 * minute)
      expect(planDelivery([item], ctx).units).toEqual([])
    }
  }
  vi.setSystemTime(monday + 2 * minute)
  const updated = await add(t, 'candidate', {
    ...proposal,
    status: 'ongoing',
    deadline: '2026-12-22',
    statement:
      'The board postponed the school roof budget vote to December 22, 2026.',
  })
  expect(await read(t, before)).toBeNull()
  expect(await read(t, copy)).toBeNull()
  const changed = (await read(t, updated))!
  expect(changed.change).toBe('date')
  expect(changed.eventKey).not.toBe(freshCopy.eventKey)
  const pending = (['instant', 'weekly'] as const).map((timing) => {
    const ctx = {
      ...context(timing, reader(before.matterKey, ['date']), 'candidate'),
      liveFrom: monday,
    }
    const plan = planDelivery([changed, changed], ctx)
    expect(plan.units).toHaveLength(1)
    return { ctx, plan }
  })
  await t.mutation(historyReview.reviewEvent, {
    ...audit,
    generation: 'candidate',
    action: 'hold',
    evidenceId: updated.evidence._id,
  })
  const current = await read(t, updated)
  expect(current).toBeNull()
  for (const { ctx, plan } of pending)
    expect(rehearseDelivery(plan, current ? [current] : [], ctx).units).toEqual(
      [],
    )
})

test('both templates keep the same synthetic management, archive and source links before and after switching', async () => {
  const t = setup()
  for (const generation of generations) await start(t, generation)
  vi.setSystemTime(monday)
  const rows = await pair(t, vote)
  const original = await archiveReceipt(t, rows[0], 'roof-vote', monday)
  for (const row of rows) await link(t, original, row)
  const exact = await mapping(t, original._id)
  expect(exact.state).toBe('linked')
  for (const row of rows) {
    const current = (await read(t, row))!
    const detail = (await inspectDetail(t, row))!
    expect(detail.mail).toMatchObject({
      instantHold: 'not_sender',
      weeklyHold: 'not_sender',
    })
    expect(exact.units).toContainEqual({
      eventKey: current.eventKey,
      revision: current.revision,
    })
    for (const timing of ['instant', 'weekly'] as const) {
      for (const path of ['receipt/', 'email/manage/', 'email/unsubscribe/'])
        expect(detail.mail[timing]).toContain('https://preview.invalid/' + path)
      expect(detail.mail[timing]).not.toContain('https://rehearsal.invalid/')
      expect(detail.mail[timing]).toContain(row.evidence.url)
      const ctx = context(
        timing,
        reader(row.matterKey, ['outcome']),
        row.generation,
      )
      expect(deliveryEligibility(current, ctx).eligible).toBe(true)
      const receipt = toAlertReceipt(
        {
          ...row.draft.receipt,
          slug: original.slug,
          publishedAt: current.verifiedAt,
        },
        chicagoDay(ctx.asOf),
      )
      const format = timing === 'instant' ? instantBatchEmail : weeklyEmail
      const site = 'https://rehearsal.invalid'
      const preview = format(site, [receipt], 'fixture-only')
      for (const linkUrl of [
        site + '/receipt/roof-vote',
        site + '/receipt/roof-vote#correction',
        site + '/email/manage/fixture-only',
        site + '/email/unsubscribe/fixture-only',
        row.evidence.url,
      ]) {
        expect(preview.text).toContain(linkUrl)
        expect(preview.html).toContain('href="' + linkUrl + '"')
      }
    }
  }
})

test('a revoked match or changed claim closes a held plan. Missing proof never earns a new intent', async () => {
  const t = setup()
  for (const generation of generations) await start(t, generation)
  vi.setSystemTime(monday)
  const rows = await pair(t, vote)
  const original = await archiveReceipt(t, rows[0], 'old-vote', monday)
  await link(t, original, rows[0])
  const linkId = await link(t, original, rows[1])
  const next = await add(t, 'candidate', {
    ...vote,
    number: 9104,
    copy: '-separate-action',
  })
  const current = (await read(t, next))!
  const follow = reader(current.matterKey, ['outcome'])
  const ctx = {
    ...context('instant', follow, 'candidate'),
    reader: {
      ...follow,
      delivered: [{ timing: 'instant' as const, receiptIds: [original._id] }],
    },
    mappings: [await mapping(t, original._id)],
  }
  const held = planDelivery([current], ctx)
  expect(held.units).toHaveLength(1)
  await t.mutation(historyLegacy.revoke, {
    reviewer: audit.reviewer,
    reason: 'The original citation needs a second look.',
    generation: 'candidate',
    linkId,
  })
  const revoked = await mapping(t, original._id)
  expect(revoked.state).toBe('unlinked')
  expect(
    rehearseDelivery(held, [current], { ...ctx, mappings: [revoked] }).units,
  ).toEqual([])
  await link(t, original, rows[1])
  await t.run(({ db }) =>
    db.patch('receipts', original._id, {
      headline: 'Different amount in the old receipt.',
    }),
  )
  expect((await mapping(t, original._id)).state).toBe('conflict')
  await t.run(({ db }) =>
    db.patch('pipelineDrafts', next.draft._id, {
      receipt: { ...next.draft.receipt, reviewModel: 'unknown/reviewer' },
    }),
  )
  expect(await read(t, next)).toBeNull()
  await t.run(({ db }) =>
    db.patch('pipelineDrafts', next.draft._id, {
      receipt: {
        ...next.draft.receipt,
        moneyImpact: { summary: 'Changed.', amountUsd: 1 },
      },
    }),
  )
  expect(await read(t, next)).toBeNull()
})

test('conflicting amounts under a shared event key hold both senders until reconciliation', async () => {
  const t = setup()
  for (const generation of generations) await start(t, generation)
  vi.setSystemTime(monday)
  const previous = (await read(t, await add(t, 'previous', vote)))!
  const candidate = (await read(
    t,
    await add(t, 'candidate', {
      ...vote,
      amount: 4_980_000,
      statement:
        'The board approved a $4,980,000 budget for the school roof. The motion passed 4:1.',
    }),
  ))!
  expect(previous.eventKey).toBe(candidate.eventKey)
  expect(previous.materialDigest).not.toBe(candidate.materialDigest)
  for (const timing of ['instant', 'weekly'] as const) {
    for (const selected of [candidate, previous]) {
      const ctx = context(
        timing,
        reader(previous.matterKey, ['outcome']),
        selected.generation,
      )
      const held = planDelivery([selected], ctx)
      expect(held.units).toHaveLength(1)
      const overlap = [previous, candidate]
      expect(planDelivery(overlap, ctx)).toMatchObject({
        units: [],
        conflicts: 1,
      })
      expect(rehearseDelivery(held, overlap, ctx).units).toEqual([])
      const changed = { ...selected, materialDigest: 'drift' }
      expect(rehearseDelivery(held, [changed], ctx).units).toEqual([])
    }
  }
})

function scratch() {
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:8081')
  vi.stubEnv('PUBLIC_SITE_URL', 'https://restore.invalid')
  vi.stubEnv('AGENTMAIL_API_KEY', 'no-sends')
  for (const key of ['PIPELINE_SHADOW_ENABLED', 'SOURCE_MONITORING_ENABLED'])
    vi.stubEnv(key, 'false')
  for (const key of [
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'OPENAI_API_KEY',
    'PIPELINE_RELEASE_SHA256',
  ])
    vi.stubEnv(key, undefined)
}
const { releaseBuild, release } = internal.pipeline
const publicReads = api.receipts.public
const queryHead = { today: '2026-12-21', limit: 1 }
const reason = 'Check of an isolated public record sample.'

async function stageRelease(t: Harness, generation: string, count = 1) {
  await start(t, generation, 'replay')
  let slug = ''
  for (let i = 0; i < count; i++) {
    const record = await add(t, generation, {
      ...vote,
      number: vote.number + i,
    })
    if (!slug) slug = 'decision-' + record.matterKey
  }
  await t.run(async (ctx) => {
    const listings = await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', generation),
      )
      .collect()
    for (const listing of listings)
      await ctx.db.patch('pipelineListings', listing._id, {
        lastAttemptAt: monday,
        lastSuccessAt: monday,
        lastCompleteAt: monday,
      })
  })
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  let row = await t.mutation(releaseBuild.begin, {
    generation,
    rehearsal: true,
  })
  const previous = row.digest
  await expect(
    t.action(internal.pipeline.progress.build, {
      generation,
      digest: previous,
      limit: 21,
    }),
  ).rejects.toThrow('1 and 20')
  for (let n = 0; n < 24 && row.state === 'building'; n++) {
    row = await t.action(internal.pipeline.progress.build, {
      limit: 3,
      generation,
      digest: row.digest,
    })
  }
  expect(row).toMatchObject({
    state: 'ready',
    phase: 'done',
    scanned: count,
    visible: count,
    problems: [],
  })
  await expect(
    t.mutation(releaseBuild.advance, { generation, digest: previous }),
  ).rejects.toThrow(/position/)
  return { slug, row }
}
test('the same release drives feed, cards, search, public links and the sender fence, and rollback preserves a new shared link', async () => {
  scratch()
  vi.setSystemTime(monday)
  const t = setup()
  const generation = 'release-check'
  const sources = () =>
    t.query(api.sources.store.publicChecks, { place: 'louisiana' })
  const before = await sources()
  expect((await t.query(publicReads.overview, {})).hasQuestions).toBeUndefined()
  const { slug, row } = await stageRelease(t, generation, 10)
  const page = (cursor: string | null = null, endCursor?: string) =>
    t.query(publicReads.feedCards, {
      paginationOpts: {
        cursor,
        numItems: 2,
        ...(endCursor ? { endCursor } : {}),
      },
    })
  const inspect = () => t.query(publicReads.bySlug, { slug })
  expect(await inspect()).toBeNull()
  expect((await t.query(publicReads.rankedFeed, queryHead)).items).toHaveLength(
    0,
  )
  expect(await sources()).toEqual(before)
  const activate = { epoch: 0, generation, reason, expectedDigest: row.digest }
  await expect(
    t.mutation(release.activate, {
      ...activate,
      expectedDigest: '0'.repeat(64),
    }),
  ).rejects.toThrow(/cannot be released/)
  await expect(
    t.mutation(release.activate, { ...activate, epoch: 9 }),
  ).rejects.toThrow(/current switch/)
  expect(await inspect()).toBeNull()
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://demo.convex.cloud')
  await expect(t.mutation(release.activate, activate)).rejects.toThrow(
    /rehearsal/i,
  )
  scratch()
  const next = await t.mutation(release.activate, activate)
  expect(next).toMatchObject({ generation, epoch: 1, sender: 'paused' })
  const published = await sources()
  expect(published.map((s) => s.slug)).toEqual(['lpsc'])
  expect(published[0].released?.name).toBeTruthy()
  expect(await t.query(api.email.matterPublic.alertsEnabled, {})).toBe(false)
  expect(JSON.stringify(published)).not.toContain('release-check')
  expect(await inspect()).toMatchObject({
    slug,
    decision: { archived: false, tally: '4-1' },
  })
  await expect(
    t.mutation(release.resumeReleased, {
      epoch: 1,
      generation,
      reason,
      shadow: generation,
      liveFrom: monday,
    }),
  ).rejects.toThrow(/approved/)
  const first = await page()
  expect(first.page).toHaveLength(2)
  const second = await page(first.continueCursor)
  expect(new Set([...first.page, ...second.page].map((r) => r.slug)).size).toBe(
    4,
  )
  expect((await page('legacy-keyset')).page).toEqual([])
  expect((await page(null, 'legacy-keyset')).page).toEqual([])
  const head = await t.query(publicReads.rankedFeed, queryHead)
  expect(head.items).toHaveLength(1)
  expect(head.items[0]).not.toHaveProperty('recordText')
  expect(head.items[0]).not.toHaveProperty('draftId')
  const all = new Set(head.items.map((r) => r.slug))
  let cursors = head.tailCursors
  for (let i = 0; i < 7 && cursors.length; i++) {
    const tail = await t.query(publicReads.rankedFeedTail, {
      cursors,
      numItems: 2,
      today: queryHead.today,
    })
    for (const item of tail.items) {
      expect(all.has(item.slug)).toBe(false)
      all.add(item.slug)
    }
    cursors = tail.nextCursors
  }
  expect(all.size).toBe(10)
  expect(cursors).toHaveLength(0)
  expect(
    (
      await t.query(publicReads.feedCards, {
        paginationOpts: { cursor: null, numItems: 5 },
      })
    ).page,
  ).toHaveLength(5)
  expect(
    (
      await t.query(publicReads.feed, {
        paginationOpts: { cursor: null, numItems: 5 },
      })
    ).page,
  ).toHaveLength(5)
  const search = await t.query(publicReads.search, { text: 'roof' })
  expect(search).toHaveLength(10)
  expect((await t.query(publicReads.overview, {})).hasQuestions).toBe(true)
  expect((await t.query(publicReads.overview, {})).cells[0].receipts).toBe(10)
  expect(
    await t.query(publicReads.latestInJurisdiction, {
      jurisdictionSlug: 'louisiana',
      publishedSince: monday,
    }),
  ).toHaveLength(10)
  expect(
    (await t.query(internal.email.alerts.instantPlan, { now: monday })).jobs,
  ).toEqual([])
  await expect(
    t.mutation(release.resumeLegacy, { epoch: 1, reason }),
  ).rejects.toThrow(/legacy reader/)
  const reverted = await t.mutation(release.rollback, {
    generation,
    epoch: 1,
    reason,
  })
  expect(reverted).toMatchObject({ epoch: 2, sender: 'paused' })
  expect(reverted.generation).toBeUndefined()
  expect(await sources()).toEqual(before)
  expect(await page(first.continueCursor)).toMatchObject({
    page: [],
    isDone: true,
  })
  expect(await page(null, second.continueCursor)).toMatchObject({
    page: [],
    isDone: true,
  })
  expect((await t.query(publicReads.rankedFeed, queryHead)).items).toEqual([])
  expect(
    (
      await t.query(publicReads.rankedFeedTail, {
        cursors: head.tailCursors,
        numItems: 2,
        today: queryHead.today,
      })
    ).items,
  ).toEqual([])
  expect(await t.query(publicReads.search, { text: 'roof' })).toHaveLength(0)
  expect(await inspect()).toMatchObject({ slug, decision: { archived: true } })
  expect(
    (await t.mutation(release.resumeLegacy, { reason, epoch: 2 })).sender,
  ).toBe('legacy')
  expect(
    await t.run((ctx) => ctx.db.query('emailDeliveries').first()),
  ).toBeNull()
})

test('a release can roll back to an earlier retained index without staging or reactivating the wrong branch', async () => {
  scratch()
  vi.setSystemTime(monday)
  const t = setup()
  const previous = await stageRelease(t, 'keep-original')
  await t.mutation(release.activate, {
    generation: previous.row.generation,
    epoch: 0,
    expectedDigest: previous.row.digest,
    reason,
  })
  const next = await stageRelease(t, 'replace-index', 2)
  await t.mutation(release.activate, {
    generation: next.row.generation,
    epoch: 1,
    expectedDigest: next.row.digest,
    reason,
  })
  expect((await t.query(publicReads.overview, {})).cells[0].receipts).toBe(2)
  await expect(
    t.mutation(release.rollback, {
      generation: previous.row.generation,
      epoch: 2,
      reason,
    }),
  ).rejects.toThrow(/not live/)
  expect(
    await t.mutation(release.rollback, {
      generation: next.row.generation,
      epoch: 2,
      reason,
    }),
  ).toMatchObject({
    generation: previous.row.generation,
    sender: 'paused',
    epoch: 3,
  })
  expect((await t.query(publicReads.overview, {})).cells[0].receipts).toBe(1)
  expect(
    await t.query(publicReads.bySlug, { slug: previous.slug }),
  ).toMatchObject({ decision: { archived: false } })
})

test('sealing a replay cannot make it a release on a hosted deployment', async () => {
  const t = setup()
  const generation = 'never-public'
  vi.setSystemTime(monday)
  await start(t, generation, 'replay')
  await add(t, generation, vote)
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  await expect(
    t.mutation(releaseBuild.begin, { generation, rehearsal: true }),
  ).rejects.toThrow(/isolated/)
  await expect(t.mutation(releaseBuild.begin, { generation })).rejects.toThrow(
    /sealed backfill/,
  )
  expect(await t.query(release.current, {})).toBeNull()
})

test('queue.start excludes known-gap sources from allSources unless includeKnownGaps is set, while explicit sourceSlugs still allow them', async () => {
  const t = setup()
  const gapSlug = [...KNOWN_GAP_SLUGS][0]
  expect(gapSlug).toBeTruthy()
  const defaultAll = await t.mutation(queue.start, {
    generation: 'all-default',
    mode: 'backfill',
    allSources: true,
  })
  const withGaps = await t.mutation(queue.start, {
    generation: 'all-with-gaps',
    mode: 'backfill',
    allSources: true,
    includeKnownGaps: true,
  })
  const explicitGap = await t.mutation(queue.start, {
    generation: 'explicit-gap',
    mode: 'backfill',
    sourceSlugs: [gapSlug],
  })
  const [defaultRun, gapRun, explicitRun] = await t.run((ctx) =>
    Promise.all([
      ctx.db
        .query('pipelineGenerations')
        .withIndex('by_generation', (q) => q.eq('generation', 'all-default'))
        .unique(),
      ctx.db
        .query('pipelineGenerations')
        .withIndex('by_generation', (q) => q.eq('generation', 'all-with-gaps'))
        .unique(),
      ctx.db
        .query('pipelineGenerations')
        .withIndex('by_generation', (q) => q.eq('generation', 'explicit-gap'))
        .unique(),
    ]),
  )
  expect(defaultAll.sources).toBe(withGaps.sources - KNOWN_GAP_SLUGS.size)
  expect(defaultRun!.sourceSlugs.some((s) => KNOWN_GAP_SLUGS.has(s))).toBe(
    false,
  )
  expect(gapRun!.sourceSlugs).toContain(gapSlug)
  expect(explicitGap.sources).toBe(1)
  expect(explicitRun!.sourceSlugs).toEqual([gapSlug])
})

test('backfill seals with held/dead jobs and held matters, builds without legacy-claim blockers, activates without review, and serves pre-v2 links as archive', async () => {
  const t = setup()
  const generation = 'backfill-launch'
  vi.setSystemTime(monday)
  await start(t, generation, 'backfill')
  const first = await add(t, generation, vote)
  const second = await add(t, generation, { ...vote, number: 9102 })
  const legacy = await archiveReceipt(t, first, 'pre-v2-roof-budget', liveFrom)
  await t.mutation(historyReview.reviewEvent, {
    ...audit,
    generation,
    action: 'hold',
    evidenceId: second.evidence._id,
  })
  const seededJobs = await t.run(async (ctx) => {
    const scan = (await ctx.db
      .query('pipelineScans')
      .withIndex('by_generation_and_startedAt', (q) =>
        q.eq('generation', generation),
      )
      .first())!
    const base = {
      generation,
      sourceSlug: 'lpsc',
      scanId: scan._id,
      stage: 'fetch' as const,
      lane: 'current' as const,
      attempts: 1,
      dueAt: monday,
      createdAt: monday,
      updatedAt: monday,
    }
    const queuedJobId = await ctx.db.insert('pipelineJobs', {
      ...base,
      state: 'queued',
    })
    const heldJobId = await ctx.db.insert('pipelineJobs', {
      ...base,
      state: 'held',
      reason: 'upstream_500',
    })
    const deadJobId = await ctx.db.insert('pipelineJobs', {
      ...base,
      state: 'dead',
      reason: 'permanent_404',
    })
    return { scanId: scan._id, queuedJobId, deadJobId, heldJobId }
  })
  expect(seededJobs.scanId).toBeTruthy()
  expect(seededJobs.heldJobId).toBeTruthy()
  expect(seededJobs.deadJobId).toBeTruthy()
  await expect(
    t.mutation(queue.setState, { generation, state: 'sealed' }),
  ).rejects.toThrow(/Resolve all work/)
  await t.run((ctx) => ctx.db.delete('pipelineJobs', seededJobs.queuedJobId))
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  // No listing has lastCompleteAt or lastSuccessAt yet -> cannot build.
  await expect(t.mutation(releaseBuild.begin, { generation })).rejects.toThrow(
    /Complete at least one listing/,
  )
  // Mark one listing with lastSuccessAt + lastProblem/refreshPending (no lastCompleteAt)
  // and advance the clock to a different day; simplified ensureFullInventory still allows build.
  await t.run(async (ctx) => {
    const listing = (await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', generation),
      )
      .first())!
    await ctx.db.patch('pipelineListings', listing._id, {
      lastSuccessAt: monday,
      lastProblem: 'partial_fetch',
      refreshPending: true,
    })
  })
  vi.setSystemTime(monday + 48 * 60 * minute)
  let row = await t.mutation(releaseBuild.begin, { generation })
  for (let n = 0; n < 10 && row.state === 'building'; n++) {
    row = await t.mutation(releaseBuild.advance, {
      generation,
      digest: row.digest,
    })
  }
  expect(row).toMatchObject({
    state: 'ready',
    phase: 'done',
    scanned: 2,
    visible: 1,
    skipped: 1,
    problems: [],
  })
  const sampleReview = {
    commit: 'a'.repeat(40),
    report: '1'.repeat(64),
    roster: '2'.repeat(64),
    coverage: '3'.repeat(64),
    service: '4'.repeat(64),
    restore: '5'.repeat(64),
    month: '2026-11',
    parishes: ['orleans-parish'],
    remaining: 0,
  }
  await expect(
    t.mutation(release.activate, {
      generation,
      epoch: 0,
      expectedDigest: row.digest,
      reason,
      review: { ...sampleReview, commit: 'not-a-sha' },
    }),
  ).rejects.toThrow(/incomplete/)
  vi.stubEnv('PIPELINE_RELEASE_SHA256', 'f'.repeat(64))
  await expect(
    t.mutation(release.activate, {
      generation,
      epoch: 0,
      expectedDigest: row.digest,
      reason,
      review: sampleReview,
    }),
  ).rejects.toThrow(/changed/)
  const expectedHash = await releaseHash(row, 0, sampleReview)
  expect(expectedHash).toHaveLength(64)
  vi.stubEnv('PIPELINE_RELEASE_SHA256', undefined)
  const activated = await t.mutation(release.activate, {
    generation,
    epoch: 0,
    expectedDigest: row.digest,
    reason,
  })
  expect(activated).toMatchObject({ generation, epoch: 1, sender: 'paused' })
  const storedRelease = await t.query(releaseBuild.status, { generation })
  expect(storedRelease?.approvalHash).toBe(row.digest)
  const preV2 = await t.query(publicReads.bySlug, { slug: legacy.slug })
  expect(preV2?.archive).toEqual({
    state: 'archive',
    publishedAt: liveFrom,
    notices: [],
  })
  const rolledBack = await t.mutation(release.rollback, {
    generation,
    epoch: 1,
    reason,
  })
  expect(rolledBack).toMatchObject({ epoch: 2, sender: 'paused' })
  expect(rolledBack.generation).toBeUndefined()
})

test('a backfill with only held matters still blocks with empty_release', async () => {
  const t = setup()
  const generation = 'all-held'
  vi.setSystemTime(monday)
  await start(t, generation, 'backfill')
  const only = await add(t, generation, vote)
  await t.mutation(historyReview.reviewEvent, {
    ...audit,
    generation,
    action: 'hold',
    evidenceId: only.evidence._id,
  })
  await t.mutation(queue.setState, { generation, state: 'sealed' })
  await t.run(async (ctx) => {
    const listing = (await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', generation),
      )
      .first())!
    await ctx.db.patch('pipelineListings', listing._id, {
      lastCompleteAt: monday,
    })
  })
  let row = await t.mutation(releaseBuild.begin, { generation })
  for (let n = 0; n < 10 && row.state === 'building'; n++) {
    row = await t.mutation(releaseBuild.advance, {
      generation,
      digest: row.digest,
    })
  }
  expect(row).toMatchObject({
    state: 'blocked',
    phase: 'done',
    scanned: 1,
    visible: 0,
    skipped: 1,
    problems: ['empty_release'],
  })
  await expect(
    t.mutation(release.activate, {
      generation,
      epoch: 0,
      expectedDigest: row.digest,
      reason,
    }),
  ).rejects.toThrow(/cannot be released/)
})
