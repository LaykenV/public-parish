import type { OutboundId } from '@agentmail/convex'
import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import type { FunctionArgs } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { PARISH_SLUGS } from '../validators'
import type { FollowCadence, MatterChange } from '../validators'
import { agentmail } from './agentmail'
import { activePublicQuestion } from './matterPublic'
import { hashAccessToken, hashAddress } from './secrets'
import type { FollowTarget } from './subscriptions'
import {
  MANAGEMENT_TOKEN_TTL_MS,
  MAX_FOLLOWS_PER_SUBSCRIBER,
  VERIFICATION_TTL_MS,
} from './subscriptions'

vi.mock('./matterPublic', () => ({ activePublicQuestion: vi.fn() }))

const { management, subscriptions } = api.email
const email = 'reader@example.invalid'
const matterKey = 'school-route'
const question = 'Will the board change this bus route?'
const current = vi.mocked(activePublicQuestion)
const now = Date.parse('2026-12-21T14:00:00Z')
const oldToken = 'synthetic-earlier-management-link'
const oldExpiry = now + 24 * 60 * 60 * 1000

function target(
  changes: MatterChange[] = ['date', 'outcome'],
  key = matterKey,
) {
  return { targetType: 'matter' as const, targetKey: key, changes }
}

function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true })
  rateLimiterTest.register(t)
  return t
}
type Harness = ReturnType<typeof setup>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', btoa('0'.repeat(32)))
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', btoa('1'.repeat(32)))
  vi.stubEnv('CONVEX_SITE_URL', 'https://fixture.invalid')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'updates@example.invalid')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network')))
  vi.spyOn(agentmail, 'sendMessage').mockResolvedValue('fixture' as OutboundId)
  current.mockReset().mockResolvedValue({ matterKey, question })
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function request(
  t: Harness,
  choice: FollowTarget = target(),
  cadence: FollowCadence = 'both',
  address = email,
) {
  const sent = vi.mocked(agentmail.sendMessage).mock.calls.length
  const result = await t.action(subscriptions.requestEmailFollow, {
    email: address,
    ...choice,
    cadence,
  })
  expect(agentmail.sendMessage).toHaveBeenCalledTimes(sent + 1)
  const message = vi.mocked(agentmail.sendMessage).mock.lastCall?.[2]
  const code = /code is (\d{6})/.exec(message?.text ?? '')?.[1]
  if (!code) throw new Error('Missing synthetic code')
  return { challengeId: result.challengeId, code }
}

async function verify(t: Harness, proof: Awaited<ReturnType<typeof request>>) {
  const result = await t.action(subscriptions.verifyEmailFollow, proof)
  if (result.status !== 'verified') throw new Error('Verification failed')
  return { token: result.managementToken, follow: result.follow }
}

async function subscriber(t: Harness) {
  const addressHash = await hashAddress(email)
  return await t.run(async (ctx) =>
    ctx.db
      .query('emailSubscribers')
      .withIndex('by_addressHash', (q) => q.eq('addressHash', addressHash))
      .unique(),
  )
}

function settings(t: Harness, token = oldToken) {
  return t.mutation(management.view, { token })
}

// A working pre-switch link and three existing choices with different timing.
async function earlierReader(t: Harness) {
  const addressHash = await hashAddress(email)
  const managementTokenHash = await hashAccessToken(oldToken)
  return t.run(async (ctx) => {
    const subscriberId = await ctx.db.insert('emailSubscribers', {
      addressHash,
      encryptedAddress: 'fixture-ciphertext',
      encryptionVersion: 1,
      state: 'verified',
      verifiedAt: 2,
      managementTokenHash,
      managementTokenExpiresAt: oldExpiry,
      createdAt: 1,
      updatedAt: 2,
    })
    for (const [targetType, targetKey, cadence] of [
      ['jurisdiction', 'rapides-parish', 'weekly'],
      ['jurisdiction', 'orleans-parish', 'instant'],
      ['tracker', 'school-buses', 'both'],
    ] as const) {
      await ctx.db.insert('follows', {
        subscriberId,
        targetType,
        targetKey,
        cadence,
        createdAt: 3,
        updatedAt: 3,
      })
    }
    return subscriberId
  })
}

describe('confirming one public question', () => {
  test('only a valid code saves explicit choices and opens the existing settings page', async () => {
    const t = setup()
    const proof = await request(t, target(['correction', 'date']), 'weekly')
    const pending = await subscriber(t)
    expect(pending).toMatchObject({
      state: 'pending',
      verification: {
        ...target(['correction', 'date']),
        cadence: 'weekly',
        challengeId: proof.challengeId,
        expiresAt: now + VERIFICATION_TTL_MS,
      },
    })
    expect(JSON.stringify(pending)).not.toContain(email)
    expect(pending?.verification?.codeHash).not.toBe(proof.code)
    expect(pending?.managementTokenHash).toBeUndefined()
    expect(await t.run((ctx) => ctx.db.query('follows').first())).toBeNull()
    expect(
      await t.action(subscriptions.verifyEmailFollow, {
        ...proof,
        code: '000000',
      }),
    ).toEqual({ status: 'wrong', attemptsRemaining: 2 })

    const { token, follow } = await verify(t, proof)
    expect(follow).toEqual({
      followId: expect.any(String),
      ...target(['date', 'correction']),
      question,
      cadence: 'weekly',
    })
    expect(await settings(t, token)).toEqual({
      state: 'verified',
      follows: [follow],
    })
    expect(await subscriber(t)).toMatchObject({
      state: 'verified',
      managementTokenHash: await hashAccessToken(token),
      managementTokenExpiresAt: now + MANAGEMENT_TOKEN_TTL_MS,
    })
    expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
      status: 'invalid',
    })
    expect(current).toHaveBeenCalledTimes(2)
    expect(agentmail.sendMessage).toHaveBeenCalledTimes(1)
    const verification = vi.mocked(agentmail.sendMessage).mock.lastCall![2]
    for (const body of [verification.text, verification.html]) {
      expect(body).toContain('Question alerts are paused.')
      expect(body).not.toContain('start getting alerts')
      expect(body).not.toContain(question)
      expect(body).not.toContain(matterKey)
    }
    const deliveries = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').take(2),
    )
    expect(deliveries.map((delivery) => delivery.kind)).toEqual([
      'verification',
    ])
  })

  test('rejects hidden, redirected and invalid questions before a code or account is created', async () => {
    const t = setup()
    for (const answer of [
      null,
      { matterKey: 'another-vote', question },
      { matterKey, question: ' ' },
    ]) {
      current.mockResolvedValueOnce(answer)
      await expect(request(t)).rejects.toThrow('not available to follow')
    }
    for (const key of ['', ' school-route', 'x'.repeat(257)])
      await expect(request(t, target(['date'], key))).rejects.toThrow(
        'not available to follow',
      )
    expect(await subscriber(t)).toBeNull()
    expect(agentmail.sendMessage).not.toHaveBeenCalled()
  })

  test('rejects missing, empty, repeated and invented choices and client-supplied labels or generations', async () => {
    const t = setup()
    const base = { targetType: 'matter', targetKey: matterKey }
    for (const choice of [
      base,
      target([]),
      target(['date', 'date']),
      { ...base, changes: ['news'] },
      { ...target(), question: 'Different question' },
      { ...target(), generation: 'preview' },
      { ...target(), targetType: 'jurisdiction', targetKey: 'orleans-parish' },
      { ...target(), targetType: 'tracker', targetKey: 'school-buses' },
    ]) {
      const input = { email, ...choice, cadence: 'instant' } as FunctionArgs<
        typeof subscriptions.requestEmailFollow
      >
      await expect(
        t.action(subscriptions.requestEmailFollow, input),
      ).rejects.toThrow()
    }
    expect(agentmail.sendMessage).not.toHaveBeenCalled()
    expect(await subscriber(t)).toBeNull()
  })

  test('withdrawal between request and proof invalidates the code even if the question comes back', async () => {
    const t = setup()
    await earlierReader(t)
    const before = await settings(t)
    const proof = await request(t)
    current.mockResolvedValueOnce(null)
    expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
      status: 'invalid',
    })
    expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
      status: 'invalid',
    })
    expect(await settings(t)).toEqual(before)
    expect((await subscriber(t))?.verification).toBeUndefined()
  })

  test('a pending request cannot change an address, rotate a link or take over past choices', async () => {
    const t = setup()
    await earlierReader(t)
    const before = await settings(t)
    const first = await request(t, target(['correction']))
    const second = await request(
      t,
      target(['outcome']),
      'instant',
      ' READER@EXAMPLE.INVALID ',
    )
    expect(await t.action(subscriptions.verifyEmailFollow, first)).toEqual({
      status: 'invalid',
    })
    expect(await settings(t)).toEqual(before)
    expect(await subscriber(t)).toMatchObject({
      encryptedAddress: 'fixture-ciphertext',
      state: 'verified',
      verifiedAt: 2,
      managementTokenExpiresAt: oldExpiry,
    })
    const { token, follow } = await verify(t, second)
    expect(follow).toMatchObject({ ...target(['outcome']), cadence: 'instant' })
    expect(await settings(t)).toBeNull()
    const saved = await settings(t, token)
    expect(
      saved?.follows.filter((item) => item.targetType !== 'matter'),
    ).toEqual(before?.follows)
    expect(saved?.follows).toHaveLength(4)
    expect((await subscriber(t))?.verifiedAt).toBe(2)
  })

  test('an ambiguous address or token never merges two sets of choices', async () => {
    const t = setup()
    await earlierReader(t)
    await earlierReader(t)
    const read = () => t.run((ctx) => ctx.db.query('emailSubscribers').take(3))
    const before = await read()
    const challenge = await t.action(subscriptions.requestEmailFollow, {
      email,
      ...target(),
      cadence: 'both',
    })
    expect(challenge.accepted).toBe(true)
    expect(agentmail.sendMessage).not.toHaveBeenCalled()
    expect(await settings(t)).toBeNull()
    expect(await read()).toEqual(before)
  })

  test('a second account imported after the request blocks redemption', async () => {
    const t = setup()
    await earlierReader(t)
    const proof = await request(t)
    await earlierReader(t)
    const rows = () => t.run((ctx) => ctx.db.query('follows').take(10))
    const before = await rows()
    expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
      status: 'invalid',
    })
    expect(await rows()).toEqual(before)
  })

  test('parish and question requests share the address limit and preserve the last usable code', async () => {
    const t = setup()
    for (let i = 0; i < 4; i++) await request(t)
    const parish = {
      targetType: 'jurisdiction' as const,
      targetKey: 'rapides-parish',
    }
    const proof = await request(t, parish, 'weekly')
    const limited = await t.action(subscriptions.requestEmailFollow, {
      email,
      ...target(),
      cadence: 'instant',
    })
    expect(limited.accepted).toBe(true)
    expect(agentmail.sendMessage).toHaveBeenCalledTimes(5)
    expect(vi.mocked(agentmail.sendMessage).mock.lastCall![2].html).toContain(
      'start getting alerts',
    )
    const { token, follow } = await verify(t, proof)
    expect(follow).toMatchObject({ ...parish, cadence: 'weekly' })
    expect((await settings(t, token))?.follows).toEqual([follow])
  })

  test.each(['pending', 'unsubscribed'] as const)(
    'a code for a question cannot turn dormant %s choices back on',
    async (state) => {
      const t = setup()
      const id = await earlierReader(t)
      await t.run((ctx) => ctx.db.patch('emailSubscribers', id, { state }))
      const proof = await request(t)
      expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
        status: 'invalid',
      })
      expect((await subscriber(t))?.state).toBe(state)
      expect(
        await t.run((ctx) => ctx.db.query('follows').take(4)),
      ).toHaveLength(3)
    },
  )
})

describe('managing questions across generations', () => {
  test('an earlier link adds a question once, then edits and removes it after rollback', async () => {
    const t = setup()
    await earlierReader(t)
    const original = await settings(t)
    const add = (changes: MatterChange[]) =>
      t.mutation(management.addFollows, {
        token: oldToken,
        targets: [target(changes)],
        cadence: 'weekly',
      })
    await add(['date', 'outcome'])
    const first = (await settings(t))!.follows.find(
      (row) => row.targetType === 'matter',
    )!
    const { followId } = first
    const stored = () => t.run((ctx) => ctx.db.get('follows', followId))
    const consent = await stored()
    vi.advanceTimersByTime(1000)
    await add(['outcome', 'date'])
    expect(await stored()).toEqual(consent)
    current.mockResolvedValue({
      matterKey,
      question: 'Will the school bus route change?',
    })
    await add(['correction'])
    expect(await stored()).toMatchObject({
      _id: followId,
      createdAt: now,
      updatedAt: now + 1000,
      changes: ['correction'],
      question: 'Will the school bus route change?',
    })

    // Roll back to a generation without this question.
    current.mockReset().mockResolvedValue(null)
    const link = { token: oldToken, followId }
    await t.mutation(management.setMatterPreferences, {
      ...link,
      cadence: 'instant',
      changes: ['outcome', 'date'],
    })
    await t.mutation(management.setCadence, { ...link, cadence: 'both' })
    const after = await settings(t)
    expect(after?.follows.filter((row) => row.targetType === 'matter')).toEqual(
      [
        {
          ...first,
          question: 'Will the school bus route change?',
          changes: ['date', 'outcome'],
          cadence: 'both',
        },
      ],
    )
    expect((await subscriber(t))?.managementTokenExpiresAt).toBe(oldExpiry)
    await t.mutation(management.removeFollow, link)
    await t.mutation(management.removeFollow, link)
    expect(await settings(t)).toEqual(original)
    expect(current).not.toHaveBeenCalled()
    await expect(add(['outcome'])).rejects.toThrow('not available to follow')
    expect(await stored()).toBeNull()
    expect(agentmail.sendMessage).not.toHaveBeenCalled()
  })

  test('a duplicate question or an unavailable target rolls the whole batch back', async () => {
    const t = setup()
    await earlierReader(t)
    const before = await settings(t)
    const add = (targets: FollowTarget[]) =>
      t.mutation(management.addFollows, {
        token: oldToken,
        cadence: 'both',
        targets,
      })
    await expect(
      add([target(['date']), target(['correction'])]),
    ).rejects.toThrow('only once')
    await expect(
      add([
        { targetType: 'jurisdiction', targetKey: 'orleans-parish' },
        target(['date'], 'unapproved'),
      ]),
    ).rejects.toThrow('not available to follow')
    expect(await settings(t)).toEqual(before)
  })

  test('conflicting imported follows stay separate until the owner removes one', async () => {
    const t = setup()
    const subscriberId = await earlierReader(t)
    await t.run(async (ctx) => {
      for (const change of ['date', 'correction'] as const) {
        await ctx.db.insert('follows', {
          subscriberId,
          ...target([change]),
          question,
          cadence: 'weekly',
          createdAt: 1,
          updatedAt: 2,
        })
      }
    })
    const before = await settings(t)
    await expect(
      t.mutation(management.addFollows, {
        token: oldToken,
        targets: [target()],
        cadence: 'both',
      }),
    ).rejects.toThrow('two copies')
    expect(await settings(t)).toEqual(before)
    const copies = before!.follows.filter((row) => row.targetType === 'matter')
    await t.mutation(management.removeFollow, {
      token: oldToken,
      followId: copies[0].followId,
    })
    expect(
      (await settings(t))?.follows.filter((row) => row.targetType === 'matter'),
    ).toEqual([copies[1]])
  })

  test('only the verified owner can change one question, never a parish or another reader’s choice', async () => {
    const t = setup()
    await earlierReader(t)
    const original = await settings(t)
    const { token, follow } = await verify(
      t,
      await request(t, target(), 'instant', 'neighbor@example.invalid'),
    )
    const change = {
      token: oldToken,
      followId: follow.followId,
      changes: ['correction'] as MatterChange[],
      cadence: 'both' as const,
    }
    await expect(
      t.mutation(management.setMatterPreferences, change),
    ).rejects.toThrow('That alert is gone')
    await expect(
      t.mutation(management.setCadence, {
        token: oldToken,
        followId: follow.followId,
        cadence: 'weekly',
      }),
    ).rejects.toThrow('That alert is gone')
    await t.mutation(management.removeFollow, {
      token: oldToken,
      followId: follow.followId,
    })
    for (const row of original!.follows) {
      await expect(
        t.mutation(management.setMatterPreferences, {
          ...change,
          followId: row.followId,
        }),
      ).rejects.toThrow('That question is gone')
    }
    for (const changes of [[], ['date', 'date']] as MatterChange[][]) {
      await expect(
        t.mutation(management.setMatterPreferences, {
          ...change,
          token,
          changes,
        }),
      ).rejects.toThrow('Pick at least one')
    }
    expect(await settings(t, token)).toEqual({
      state: 'verified',
      follows: [follow],
    })
    expect(await settings(t)).toEqual(original)

    vi.setSystemTime(now + MANAGEMENT_TOKEN_TTL_MS)
    await expect(
      t.mutation(management.setMatterPreferences, { ...change, token }),
    ).rejects.toThrow('link has expired')
    expect(await settings(t, token)).toBeNull()
  })

  test('one question shares the existing limit without displacing another parish', async () => {
    const t = setup()
    const { token, follow } = await verify(t, await request(t))
    const places = PARISH_SLUGS.slice(0, MAX_FOLLOWS_PER_SUBSCRIBER - 1).map(
      (targetKey) => ({ targetKey, targetType: 'jurisdiction' as const }),
    )
    for (let i = 0; i < places.length; i += 12) {
      await t.mutation(management.addFollows, {
        token,
        targets: places.slice(i, i + 12),
        cadence: 'weekly',
      })
    }
    await t.mutation(management.addFollows, {
      token,
      targets: [target(['correction'])],
      cadence: 'both',
    })
    const full = await settings(t, token)
    expect(full?.follows).toHaveLength(MAX_FOLLOWS_PER_SUBSCRIBER)
    expect(full?.follows).toContainEqual({ ...follow, changes: ['correction'] })
    current.mockResolvedValueOnce({
      matterKey: 'new',
      question: 'Will the board buy a new bus?',
    })
    await expect(
      t.mutation(management.addFollows, {
        token,
        targets: [target(['outcome'], 'new')],
        cadence: 'instant',
      }),
    ).rejects.toThrow('follow up to')
    expect(await settings(t, token)).toEqual(full)
    await t.mutation(management.unsubscribe, { token })
    expect(await settings(t, token)).toEqual({
      state: 'unsubscribed',
      follows: [],
    })
  })
})

describe('keeping the latest consent', () => {
  test('a new opt-in after unsubscribe restores only the newly confirmed choice', async () => {
    const t = setup()
    await earlierReader(t)
    await t.mutation(management.addFollows, {
      token: oldToken,
      targets: [target(['correction'])],
      cadence: 'both',
    })
    await t.mutation(management.unsubscribe, { token: oldToken })
    const proof = await request(t, target(['date']), 'weekly')
    expect(await settings(t)).toEqual({ state: 'unsubscribed', follows: [] })
    const { token, follow } = await verify(t, proof)
    expect(follow).toMatchObject({ ...target(['date']), cadence: 'weekly' })
    expect(await settings(t, token)).toEqual({
      state: 'verified',
      follows: [follow],
    })
    expect(await settings(t)).toBeNull()
  })

  test.each(['edit', 'remove'] as const)(
    'a stale code cannot undo a later %s',
    async (operation) => {
      const t = setup()
      const { token, follow } = await verify(t, await request(t))
      const proof = await request(t, target(['correction']))
      const link = { token, followId: follow.followId }
      if (operation === 'remove')
        await t.mutation(management.removeFollow, link)
      else
        await t.mutation(management.setMatterPreferences, {
          ...link,
          cadence: 'weekly',
          changes: ['outcome'],
        })
      const saved = await settings(t, token)
      expect(await t.action(subscriptions.verifyEmailFollow, proof)).toEqual({
        status: 'invalid',
      })
      expect(await settings(t, token)).toEqual(saved)
    },
  )

  test.each(['management', 'delivery'] as const)(
    'an earlier %s link still stops every follow and pending code after rollback',
    async (path) => {
      const t = setup()
      const subscriberId = await earlierReader(t)
      const deliveryToken = 'synthetic-old-unsubscribe-link'
      const unsubscribeTokenHash = await hashAccessToken(deliveryToken)
      await t.run((ctx) =>
        ctx.db.insert('emailDeliveries', {
          subscriberId,
          idempotencyKey: 'old',
          kind: 'weekly_roundup',
          status: 'sent',
          receiptIds: [],
          unsubscribeTokenHash,
          createdAt: 1,
          updatedAt: 2,
        }),
      )
      await t.mutation(management.addFollows, {
        token: oldToken,
        targets: [target()],
        cadence: 'weekly',
      })
      const outstanding = await request(t, target(['date']))
      current.mockResolvedValue(null)
      if (path === 'delivery') {
        expect(
          await t.mutation(management.unsubscribeFromDelivery, {
            token: deliveryToken,
          }),
        ).toBe(true)
      } else await t.mutation(management.unsubscribe, { token: oldToken })
      expect(
        await t.action(subscriptions.verifyEmailFollow, outstanding),
      ).toEqual({ status: 'invalid' })
      expect(await settings(t)).toEqual({ state: 'unsubscribed', follows: [] })
      current.mockResolvedValue({ matterKey, question })
      await expect(
        t.mutation(management.addFollows, {
          token: oldToken,
          targets: [target()],
          cadence: 'weekly',
        }),
      ).rejects.toThrow('Confirm your email first')
      const retry = await request(t)
      for (const status of ['wrong', 'wrong', 'exhausted']) {
        expect(
          await t.action(subscriptions.verifyEmailFollow, {
            ...retry,
            code: '000000',
          }),
        ).toMatchObject({ status })
      }
      expect(await t.action(subscriptions.verifyEmailFollow, retry)).toEqual({
        status: 'exhausted',
      })
      expect(await subscriber(t)).toMatchObject({
        state: 'unsubscribed',
        unsubscribedAt: now,
      })
      expect(await settings(t)).toEqual({ state: 'unsubscribed', follows: [] })
    },
  )
})

test('the instant and weekly receipt planners ignore question keys even if they match a place', async () => {
  const t = setup()
  const parish = 'rapides-parish'
  current.mockImplementation(async (_ctx, key) => ({
    matterKey: key,
    question,
  }))
  const { token } = await verify(
    t,
    await request(t, target(['outcome'], parish)),
  )
  await t.mutation(management.addFollows, {
    token,
    targets: [target(['correction'], 'all')],
    cadence: 'both',
  })
  await t.run(async (ctx) => {
    const url = 'https://fixture.invalid/results.pdf'
    const sourceId = await ctx.db.insert('sources', {
      slug: 'school-board',
      name: 'School board',
      jurisdictionSlug: parish,
      category: 'school_board',
      rootUrl: url,
      allowedHosts: ['fixture.invalid'],
      adapterType: 'html',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url,
      title: 'Vote',
      contentHash: 'fixture',
      extractedText: 'Approved.',
      extractedTextTruncated: false,
      fetchedAt: now,
      status: 'extracted',
    })
    await ctx.db.insert('receipts', {
      sourceId,
      documentId,
      slug: 'vote',
      jurisdictionSlug: parish,
      category: 'taxes_fees',
      headline: 'The board approved a tax increase.',
      tldrBullets: ['Approved.'],
      moneyImpact: { summary: 'Higher taxes.' },
      status: 'approved',
      nextDeadline: {},
      citizenHeatScore: 85,
      heatSignals: ['tax_or_millage_increase'],
      heatReason: 'Tax.',
      heatModelScore: 85,
      citations: [{ quote: 'Approved.', pageOrSection: '1', url }],
      trackerIds: [],
      videoBrief: { hook: 'Tax', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'fixture',
      promptVersions: { extraction: 'x', review: 'y' },
      publishedAt: now,
      searchText: 'tax',
    })
  })
  const counts = async () => {
    const totals = { instant: 0, weekly: 0 }
    for (const phase of ['targeted', 'all_primary', 'all_both'] as const) {
      const instant = await t.query(internal.email.alerts.instantPlan, {
        now,
        phase,
      })
      const weekly = await t.query(internal.email.alerts.weeklyPlan, {
        now,
        phase,
        weekKey: '2026-12-21',
      })
      totals.instant += instant.jobs.length
      totals.weekly += weekly.jobs.length
    }
    return totals
  }
  expect(await counts()).toEqual({ instant: 0, weekly: 0 })
  await t.mutation(management.addFollows, {
    token,
    cadence: 'both',
    targets: [{ targetType: 'jurisdiction', targetKey: parish }],
  })
  expect(await counts()).toEqual({ instant: 1, weekly: 1 })
  expect(agentmail.sendMessage).toHaveBeenCalledTimes(1)
})
