import agentmailTest from '@agentmail/convex/test'
import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { DELIVERY_BATCH } from './retention'
import { MANAGEMENT_TOKEN_TTL_MS, VERIFICATION_TTL_MS } from './subscriptions'

// Test keys only. 32 zero bytes and 32 bytes of 0x01, base64.
const HMAC_KEY = btoa(String.fromCharCode(...new Uint8Array(32)))
const AES_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
const ADDRESS = 'resident@example.com'
const AGENTMAIL_SEND = /\/inboxes\/[^/]+\/messages\/send$/

type SentMail = { to: unknown; text: string }

// Stubs the AgentMail API. `status` decides how the send endpoint answers.
function stubAgentMail(status: number) {
  const sent: SentMail[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (!AGENTMAIL_SEND.test(new URL(url).pathname)) {
        throw new Error(`Unexpected request to ${url}`)
      }
      const body = JSON.parse(String(init?.body)) as SentMail
      sent.push(body)
      return status === 200
        ? Response.json({ message_id: 'msg-1', thread_id: 'thread-1' })
        : new Response('rejected', { status })
    }),
  )
  return sent
}

function setup() {
  const t = convexTest(schema, modules)
  agentmailTest.register(t)
  rateLimiterTest.register(t)
  return t
}

async function sendAll(t: ReturnType<typeof setup>) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

function codeIn(mail: SentMail): string {
  const match = /code is (\d{6})/.exec(mail.text)
  if (!match) throw new Error('No code in the email.')
  return match[1]
}

async function request(t: ReturnType<typeof setup>) {
  return await t.action(api.email.subscriptions.requestEmailFollow, {
    email: ADDRESS,
    targetType: 'jurisdiction',
    targetKey: 'rapides-parish',
    cadence: 'weekly',
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', HMAC_KEY)
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', AES_KEY)
  vi.stubEnv('AGENTMAIL_API_KEY', 'test-agentmail-key')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'updates@example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://test-deployment.convex.site')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('email verification', () => {
  test('a request stores only the hash and ciphertext, and sends a code', async () => {
    const sent = stubAgentMail(200)
    const t = setup()
    const { challengeId } = await request(t)
    expect(
      await t.query(api.email.subscriptions.verificationStatus, {
        challengeId,
      }),
    ).toBe('pending')
    await sendAll(t)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe(ADDRESS)
    expect(
      await t.query(api.email.subscriptions.verificationStatus, {
        challengeId,
      }),
    ).toBe('sent')
    const subscriber = await t.run(
      async (ctx) => (await ctx.db.query('emailSubscribers').unique())!,
    )
    expect(JSON.stringify(subscriber)).not.toContain(ADDRESS)
    expect(JSON.stringify(subscriber)).not.toContain(codeIn(sent[0]))
    expect(subscriber.state).toBe('pending')
  })

  test('a rejected send reports failed, not sent', async () => {
    stubAgentMail(400)
    const t = setup()
    const { challengeId } = await request(t)
    await sendAll(t)
    expect(
      await t.query(api.email.subscriptions.verificationStatus, {
        challengeId,
      }),
    ).toBe('failed')
  })

  test('a wrong code counts an attempt, and the right code verifies', async () => {
    const sent = stubAgentMail(200)
    const t = setup()
    const { challengeId } = await request(t)
    await sendAll(t)
    const code = codeIn(sent[0])
    const wrong = code === '123456' ? '654321' : '123456'
    expect(
      await t.action(api.email.subscriptions.verifyEmailFollow, {
        challengeId,
        code: wrong,
      }),
    ).toEqual({ status: 'wrong', attemptsRemaining: 2 })
    const verified = await t.action(api.email.subscriptions.verifyEmailFollow, {
      challengeId,
      code,
    })
    expect(verified).toMatchObject({
      status: 'verified',
      follow: {
        targetType: 'jurisdiction',
        targetKey: 'rapides-parish',
        cadence: 'weekly',
      },
    })
    // The code works once.
    expect(
      await t.action(api.email.subscriptions.verifyEmailFollow, {
        challengeId,
        code,
      }),
    ).toEqual({ status: 'invalid' })
  })

  test('an expired code is refused and cleared', async () => {
    const sent = stubAgentMail(200)
    const t = setup()
    const { challengeId } = await request(t)
    await sendAll(t)
    vi.advanceTimersByTime(VERIFICATION_TTL_MS + 1)
    expect(
      await t.action(api.email.subscriptions.verifyEmailFollow, {
        challengeId,
        code: codeIn(sent[0]),
      }),
    ).toEqual({ status: 'expired' })
    const subscriber = await t.run(
      async (ctx) => (await ctx.db.query('emailSubscribers').unique())!,
    )
    expect(subscriber.verification).toBeUndefined()
    expect(subscriber.state).toBe('pending')
  })

  test('the management link stops working at expiry, whatever the client clock says', async () => {
    const sent = stubAgentMail(200)
    const t = setup()
    const { challengeId } = await request(t)
    await sendAll(t)
    const verified = await t.action(api.email.subscriptions.verifyEmailFollow, {
      challengeId,
      code: codeIn(sent[0]),
    })
    if (verified.status !== 'verified') throw new Error('Not verified.')
    const token = verified.managementToken
    expect(await t.query(api.email.management.view, { token })).toMatchObject({
      state: 'verified',
      follows: [{ targetKey: 'rapides-parish' }],
    })

    // Past expiry, before the scheduled cleanup runs, mutations already
    // refuse the link on server time.
    vi.advanceTimersByTime(MANAGEMENT_TOKEN_TTL_MS + 1)
    await expect(
      t.mutation(api.email.management.unsubscribe, { token }),
    ).rejects.toThrow('This link has expired')

    // The scheduled expiry clears the token, so the query discloses nothing.
    await t.finishInProgressScheduledFunctions()
    await sendAll(t)
    expect(await t.query(api.email.management.view, { token })).toBeNull()
    const subscriber = await t.run(
      async (ctx) => (await ctx.db.query('emailSubscribers').unique())!,
    )
    expect(subscriber.managementTokenHash).toBeUndefined()
  })
})

describe('retention', () => {
  test('drains every delivery row before deleting an unverified subscriber', async () => {
    const t = setup()
    const count = DELIVERY_BATCH + 50
    const subscriberId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('emailSubscribers', {
        addressHash: 'hash',
        encryptedAddress: 'v1.a.b',
        encryptionVersion: 1,
        state: 'pending',
        createdAt: 0,
        updatedAt: 0,
      })
      for (let index = 0; index < count; index += 1) {
        await ctx.db.insert('emailDeliveries', {
          idempotencyKey: `verification:${index}`,
          subscriberId: id,
          kind: 'verification',
          receiptIds: [],
          status: 'sent',
          createdAt: index,
          updatedAt: index,
        })
      }
      return id
    })
    const first = await t.mutation(
      internal.email.retention.removeUnverifiedSubscribers,
      {},
    )
    expect(first).toEqual({ deleted: 0, continued: true })
    await t.run(async (ctx) => {
      expect(await ctx.db.get('emailSubscribers', subscriberId)).not.toBeNull()
      expect(await ctx.db.query('emailDeliveries').collect()).toHaveLength(50)
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await t.run(async (ctx) => {
      expect(await ctx.db.get('emailSubscribers', subscriberId)).toBeNull()
      expect(await ctx.db.query('emailDeliveries').collect()).toHaveLength(0)
    })
  })
})
