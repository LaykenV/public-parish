import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../_generated/api'
import {
  deliveryEligibility,
  planDelivery,
  rehearseDelivery,
} from '../pipeline/delivery'
import type {
  DeliveryContext,
  DeliveryEvent,
  DeliveryFollow,
} from '../pipeline/delivery'
import schema from '../schema'
import { modules } from '../test.setup'
import { hashAccessToken } from './secrets'

const now = Date.parse('2026-12-21T14:00:00Z')
const matterKey = 'a'.repeat(64)
const token = 'synthetic-question-management-link'
const { management } = api.email

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', btoa('0'.repeat(32)))
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network')))
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const managementTokenHash = await hashAccessToken(token)
  const subscriberId = await t.run((ctx) =>
    ctx.db.insert('emailSubscribers', {
      addressHash: 'fixture',
      encryptedAddress: 'fixture',
      encryptionVersion: 1,
      state: 'verified',
      verifiedAt: now - 100,
      managementTokenHash,
      managementTokenExpiresAt: now + 10000,
      createdAt: now - 100,
      updatedAt: now - 100,
    }),
  )
  return { t, subscriberId }
}

// Exercise the actual gate with a private row. Other signup tests substitute
// an approved answer so they can exercise both sides of the switch.
test('a private history row alone never authorizes a new follow', async () => {
  const { t } = await setup()
  await t.run((ctx) =>
    ctx.db.insert('historyMatters', {
      generation: 'private',
      matterKey,
      bodyKey: 'school-board',
      jurisdictionSlug: 'orleans-parish',
      question: 'Will the bus stop move?',
      state: 'scheduled',
    }),
  )
  await expect(
    t.mutation(management.addFollows, {
      token,
      cadence: 'weekly',
      targets: [
        { targetType: 'matter', targetKey: matterKey, changes: ['outcome'] },
      ],
    }),
  ).rejects.toThrow('not available to follow')
  expect(await t.mutation(management.view, { token })).toEqual({
    state: 'verified',
    follows: [],
  })
})

async function stageQuestions(t: Awaited<ReturnType<typeof setup>>['t']) {
  const archivedKey = 'b'.repeat(64)
  const generation = 'candidate'
  const day = '2026-12-21'
  const question = 'Will the bus stop move?'
  const documentUrl = 'https://fixture.invalid/agenda'
  const releaseId = await t.run(async (ctx) => {
    for (const key of [matterKey, archivedKey]) {
      // Only the publication is available. There is no private draft to read.
      const draftId = ctx.db.normalizeId('pipelineDrafts', '1pipelineDrafts')!
      const eventKey = 'notice-' + key
      await ctx.db.insert('pipelinePublications', {
        generation,
        question,
        matterKey: key,
        eventKey,
        draftId,
        slug: 'decision-' + key,
        jurisdictionSlug: 'orleans-parish',
        sourceSlug: 'school-board',
        sourceName: 'School board',
        recordText: 'Vote on moving the bus stop.',
        documentUrl,
        originalDigest: 'fixture',
        category: 'other',
        headline: question,
        tldrBullets: ['A vote is scheduled.'],
        moneyImpact: { summary: 'No cost given.' },
        status: 'upcoming_vote',
        nextDeadline: { date: day },
        citizenHeatScore: 20,
        heatSignals: ['routine'],
        citations: [
          {
            quote: 'Vote on moving the bus stop.',
            pageOrSection: '1',
            url: documentUrl,
          },
        ],
        trackerIds: [],
        trackerSlugs: [],
        publishedAt: now - 150,
        decision: {
          matterKey: key,
          eventKey,
          question,
          asOfDay: day,
          recordKind: 'agenda',
          updatedAt: now - 150,
          archived: key === archivedKey,
        },
      })
    }
    return ctx.db.insert('pipelineReleases', {
      generation,
      state: 'ready',
      rehearsal: false,
      phase: 'done',
      assessed: 0,
      claims: 0,
      unresolved: 0,
      channelCount: 0,
      day,
      startedAt: now - 200,
      finishedAt: now - 120,
      through: now - 120,
      cursor: null,
      problems: [],
      scanned: 2,
      visible: 1,
      archived: 1,
      skipped: 0,
      digest: 'fixture',
      sourceSlugs: ['school-board'],
      overview: {
        cells: [],
        places: [],
        sources: 1,
        trackers: [],
        capped: false,
      },
    })
  })
  return { archivedKey, generation, question, releaseId }
}

test('a saved question uses current choices and delivery history in both synthetic generations', async () => {
  const { t, subscriberId } = await setup()
  const { generation, archivedKey, question, releaseId } =
    await stageQuestions(t)
  const add = (targetKey: string) =>
    t.mutation(management.addFollows, {
      token,
      cadence: 'instant',
      targets: [{ targetType: 'matter', targetKey, changes: ['outcome'] }],
    })
  await expect(add(matterKey)).rejects.toThrow('not available to follow')
  const switchId = await t.run(async (ctx) => {
    await ctx.db.patch('pipelineReleases', releaseId, {
      state: 'active',
      activatedAt: now - 110,
      approvalHash: 'fixture',
    })
    return ctx.db.insert('pipelineSwitch', {
      key: 'read',
      generation,
      sender: 'paused',
      epoch: 1,
      changedAt: now - 110,
    })
  })
  await expect(add(archivedKey)).rejects.toThrow('not available to follow')
  vi.setSystemTime(now - 100)
  await add(matterKey)
  vi.setSystemTime(now)
  const saved = await t.mutation(management.view, { token })
  expect(saved?.follows).toMatchObject([{ targetKey: matterKey, question }])
  const { followId } = saved!.follows[0]

  // Project only the synthetic choices into the private planner.
  async function context(sender: string): Promise<DeliveryContext> {
    const { state, follows } = await t.run(async (ctx) => {
      const reader = await ctx.db.get('emailSubscribers', subscriberId)
      const row = await ctx.db.get('follows', followId)
      const choices: DeliveryFollow[] = []
      if (row?.targetType === 'matter') {
        choices.push({
          targetType: row.targetType,
          targetKey: row.targetKey,
          cadence: row.cadence,
          since: row.updatedAt,
          changes: row.changes,
        })
      }
      return { state: reader!.state, follows: choices }
    })
    return {
      timing: 'instant',
      asOf: now + 100,
      liveFrom: now - 200,
      sender,
      mappings: [],
      reader: { slot: 1, state, follows, delivered: [] },
    }
  }
  const vote: DeliveryEvent = {
    generation: 'candidate',
    mode: 'shadow',
    eventKey: 'vote',
    revision: 'vote',
    matterKey,
    change: 'outcome',
    current: true,
    firstSeenAt: now - 10,
    verifiedAt: now - 5,
    trackerSlugs: [],
    receipt: {
      jurisdictionSlug: 'orleans-parish',
      status: 'approved',
      reviewState: 'verified',
      citizenHeatScore: 20,
      nextDeadline: {},
    },
  }
  const prior = { ...vote, generation: 'previous' }
  const candidate = await context('candidate')
  const proposed = planDelivery([vote, prior], candidate)
  const simulated = rehearseDelivery(proposed, [vote, prior], candidate)
  expect(simulated.units).toEqual([{ eventKey: 'vote', revision: 'vote' }])
  await t.run(async (ctx) => {
    await ctx.db.patch('pipelineReleases', releaseId, { state: 'rolled_back' })
    await ctx.db.patch('pipelineSwitch', switchId, {
      generation: undefined,
      previous: generation,
      sender: 'legacy',
      epoch: 2,
      changedAt: now,
    })
  })
  await expect(add(matterKey)).rejects.toThrow('not available to follow')
  expect(await t.mutation(management.view, { token })).toEqual(saved)
  const rollback = await context('previous')
  expect(deliveryEligibility(prior, rollback).eligible).toBe(true)
  expect(
    planDelivery([prior], { ...rollback, reader: simulated.reader }).units,
  ).toEqual([])

  const correction = {
    ...prior,
    change: 'correction' as const,
    revision: 'recount',
    firstSeenAt: now + 1,
    verifiedAt: now + 2,
  }
  expect(deliveryEligibility(correction, rollback).reason).toBe('not_followed')
  await t.mutation(management.setMatterPreferences, {
    token,
    followId,
    changes: ['correction'],
    cadence: 'weekly',
  })
  const changed = await context('previous')
  expect(deliveryEligibility(correction, changed).reason).toBe('not_followed')
  const weekly = { ...changed, timing: 'weekly' as const }
  const plan = planDelivery([correction], weekly)
  expect(plan.units).toHaveLength(1)
  await t.mutation(management.unsubscribe, { token })
  expect(
    rehearseDelivery(plan, [correction], {
      ...weekly,
      reader: (await context('previous')).reader,
    }).units,
  ).toEqual([])
  expect(
    await t.run((ctx) => ctx.db.query('emailDeliveries').first()),
  ).toBeNull()
})
