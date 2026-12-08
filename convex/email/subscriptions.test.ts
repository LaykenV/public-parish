import agentmailTest from '@agentmail/convex/test'
import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import type { FunctionReturnType } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, components, internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import { DELIVERY_BATCH } from './retention'
import { MANAGEMENT_TOKEN_TTL_MS, VERIFICATION_TTL_MS } from './subscriptions'

// Test keys only. 32 zero bytes and 32 bytes of 0x01, base64.
const HMAC_KEY = btoa(String.fromCharCode(...new Uint8Array(32)))
const AES_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
const ADDRESS = 'resident@example.com'
const AGENTMAIL_SEND = /\/inboxes\/[^/]+\/messages\/send$/

type SentMail = { to: unknown; text: string; html?: string }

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

async function request(
  t: ReturnType<typeof setup>,
  cadence: 'instant' | 'weekly' | 'both' = 'weekly',
) {
  return await t.action(api.email.subscriptions.requestEmailFollow, {
    email: ADDRESS,
    targetType: 'jurisdiction',
    targetKey: 'rapides-parish',
    cadence,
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

  test('a parish with no source yet can be followed, and a made-up place cannot', async () => {
    stubAgentMail(200)
    const t = setup()
    const follow = (targetKey: string) =>
      t.action(api.email.subscriptions.requestEmailFollow, {
        email: ADDRESS,
        targetType: 'jurisdiction',
        targetKey,
        cadence: 'weekly',
      })
    const { challengeId } = await follow('st-tammany-parish')
    expect(challengeId).toEqual(expect.any(String))
    await expect(follow('harris-county')).rejects.toThrow(
      'That is not a Louisiana parish.',
    )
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

  test('a both follow verifies, and the code email points at the public site', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com')
    const sent = stubAgentMail(200)
    const t = setup()
    const { challengeId } = await request(t, 'both')
    await sendAll(t)
    expect(sent[0].html).toContain(
      'https://www.publicparish.com/brand/pelican-email.png',
    )
    expect(sent[0].html).not.toContain('test-deployment.convex.site')
    expect(
      await t.action(api.email.subscriptions.verifyEmailFollow, {
        challengeId,
        code: codeIn(sent[0]),
      }),
    ).toMatchObject({ status: 'verified', follow: { cadence: 'both' } })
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
    expect(
      await t.mutation(api.email.management.view, { token }),
    ).toMatchObject({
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
    expect(await t.mutation(api.email.management.view, { token })).toBeNull()
    const subscriber = await t.run(
      async (ctx) => (await ctx.db.query('emailSubscribers').unique())!,
    )
    expect(subscriber.managementTokenHash).toBeUndefined()
  })
})

describe('adding follows after one email check', () => {
  test('adds the remaining picks with the new token', async () => {
    const t = setup()
    await t.run(async (ctx) => {
      await ctx.db.insert('trackers', {
        slug: 'louisiana-utility-bill-hikes',
        title: 'Utility bills',
        category: 'utilities',
        jurisdictionSlug: 'louisiana',
        summaryPlainEnglish: 'Bills.',
        statusLabel: 'Watching',
        totalDollarsLabel: 'No running total yet',
        updatedAt: 0,
      })
    })
    const { token } = await verifiedToken(t)
    await t.mutation(api.email.management.addFollows, {
      token,
      cadence: 'instant',
      targets: [
        { targetType: 'jurisdiction', targetKey: 'louisiana' },
        { targetType: 'tracker', targetKey: 'louisiana-utility-bill-hikes' },
      ],
    })
    const view = await t.mutation(api.email.management.view, { token })
    expect(
      view?.follows
        .map((follow) => `${follow.targetKey}:${follow.cadence}`)
        .sort(),
    ).toEqual([
      'louisiana-utility-bill-hikes:instant',
      'louisiana:instant',
      'rapides-parish:weekly',
    ])
  })

  test('setCadence switches a follow between instant, weekly, and both', async () => {
    const t = setup()
    const { token } = await verifiedToken(t)
    const first = await t.mutation(api.email.management.view, { token })
    const followId = first!.follows[0].followId
    for (const cadence of ['both', 'instant', 'weekly'] as const) {
      await t.mutation(api.email.management.setCadence, {
        token,
        followId,
        cadence,
      })
      const view = await t.mutation(api.email.management.view, { token })
      expect(view?.follows[0].cadence).toBe(cadence)
    }
  })

  test('refuses an unknown target, too many targets, and a bad token', async () => {
    const t = setup()
    const { token } = await verifiedToken(t)
    await expect(
      t.mutation(api.email.management.addFollows, {
        token,
        cadence: 'weekly',
        targets: [{ targetType: 'tracker', targetKey: 'no-such-tracker' }],
      }),
    ).rejects.toThrow('That tracker does not exist.')
    await expect(
      t.mutation(api.email.management.addFollows, {
        token,
        cadence: 'weekly',
        targets: Array.from({ length: 13 }, () => ({
          targetType: 'jurisdiction' as const,
          targetKey: 'louisiana',
        })),
      }),
    ).rejects.toThrow('Pick up to 12')
    await expect(
      t.mutation(api.email.management.addFollows, {
        token: 'x'.repeat(40),
        cadence: 'weekly',
        targets: [],
      }),
    ).rejects.toThrow('This link has expired')
  })

  test('refuses a subscriber who has unsubscribed', async () => {
    const t = setup()
    const { token } = await verifiedToken(t)
    await t.mutation(api.email.management.unsubscribe, { token })
    await expect(
      t.mutation(api.email.management.addFollows, {
        token,
        cadence: 'weekly',
        targets: [{ targetType: 'jurisdiction', targetKey: 'louisiana' }],
      }),
    ).rejects.toThrow('Confirm your email first.')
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

async function verifiedToken(t: ReturnType<typeof setup>) {
  const sent = stubAgentMail(200)
  const { challengeId } = await request(t)
  await sendAll(t)
  const verified = await t.action(api.email.subscriptions.verifyEmailFollow, {
    challengeId,
    code: codeIn(sent[0]),
  })
  if (verified.status !== 'verified') throw new Error('Not verified.')
  return { challengeId, token: verified.managementToken }
}

type DeliveryType =
  'message.delivered' | 'message.complained' | 'message.rejected'

function deliveryEvent(id: string, type: DeliveryType, messageId = 'msg-1') {
  const payload = { inbox_id: 'updates@example.com', message_id: messageId }
  return {
    type: 'event' as const,
    event_id: id,
    event_type: type,
    ...(type === 'message.delivered'
      ? { delivery: payload }
      : type === 'message.complained'
        ? { complaint: payload }
        : { reject: payload }),
  }
}

const WEBHOOK_CONFIG = { retryAttempts: 1, initialBackoffMs: 1 }

type OutboundId = FunctionReturnType<
  typeof components.agentmail.lib.enqueueSend
>

// The stored payload of an outbound row, read through the component's own
// internal query. null when the row or its payload is gone.
async function payloadOf(
  t: ReturnType<typeof setup>,
  outboundId: OutboundId,
): Promise<unknown> {
  const row = (await t.query(
    (
      components.agentmail.lib as unknown as {
        getOutboundForSend: typeof components.agentmail.lib.getOutboundStatus
      }
    ).getOutboundForSend,
    { outboundId },
  )) as { payload?: unknown } | null
  return row?.payload ?? null
}

describe('round 2: management links check server time (R7)', () => {
  test('an expired link shows nothing, even with no expiry job scheduled', async () => {
    const t = setup()
    const { token } = await verifiedToken(t)
    // A link made before the expiry job existed: drop every scheduled job.
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system
        .query('_scheduled_functions')
        .collect()) {
        await ctx.scheduler.cancel(job._id)
      }
    })
    expect(
      await t.mutation(api.email.management.view, { token }),
    ).toMatchObject({
      state: 'verified',
    })
    vi.advanceTimersByTime(MANAGEMENT_TOKEN_TTL_MS + 1)
    expect(await t.mutation(api.email.management.view, { token })).toBeNull()
  })

  test.each(['message.complained', 'message.rejected'] as const)(
    'a %s report after delivery still reports failed',
    async (type) => {
      const t = setup()
      const { challengeId } = await verifiedToken(t)
      const status = () =>
        t.query(api.email.subscriptions.verificationStatus, { challengeId })
      await t.mutation(components.agentmail.lib.handleEvent, {
        config: WEBHOOK_CONFIG,
        event: deliveryEvent('evt-delivered', 'message.delivered'),
      })
      expect(await status()).toBe('sent')
      await t.mutation(components.agentmail.lib.handleEvent, {
        config: WEBHOOK_CONFIG,
        event: deliveryEvent('evt-late', type),
      })
      expect(await status()).toBe('failed')
    },
  )
})

describe('round 2: mail queue retention (R8)', () => {
  const HOUR = 60 * 60 * 1000

  async function sweep(t: ReturnType<typeof setup>) {
    await t.mutation(
      internal.email.retention.removeFinalizedAgentMailPayloads,
      {},
    )
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  }

  test('an old payload behind 25 recent ones is deleted, and the sweep runs until done', async () => {
    const t = setup()
    let next = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        next += 1
        return Response.json({ message_id: `msg-${next}`, thread_id: 't' })
      }),
    )
    const ids: Array<
      FunctionReturnType<typeof components.agentmail.lib.enqueueSend>
    > = []
    for (let index = 0; index < 26; index += 1) {
      ids.push(
        await t.mutation(components.agentmail.lib.enqueueSend, {
          config: WEBHOOK_CONFIG,
          inboxId: 'updates@example.com',
          kind: 'send',
          payload: { to: ADDRESS, subject: 'Code', text: `code ${index}` },
        }),
      )
    }
    await sendAll(t)
    // The newest send is delivered now. Three hours later the 25 older
    // sends get late delivery reports, which restart their clocks.
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: deliveryEvent('evt-26', 'message.delivered', 'msg-26'),
    })
    vi.advanceTimersByTime(3 * HOUR)
    for (let index = 1; index <= 25; index += 1) {
      await t.mutation(components.agentmail.lib.handleEvent, {
        config: WEBHOOK_CONFIG,
        event: deliveryEvent(
          `evt-${index}`,
          'message.delivered',
          `msg-${index}`,
        ),
      })
    }
    // Round 3: the sweep clears the payload and keeps the row's IDs and
    // status, so "present" means the payload is still there.
    const present = async () => {
      const found = []
      for (const outboundId of ids) {
        found.push((await payloadOf(t, outboundId)) !== null)
      }
      return found
    }
    await sweep(t)
    expect(await present()).toEqual([...Array(25).fill(true), false])
    // Two hours on, all 25 are past retention. The sweep keeps going in
    // batches until every one is gone.
    vi.advanceTimersByTime(2 * HOUR)
    await sweep(t)
    expect(await present()).toEqual(Array(26).fill(false))
  })

  test('a webhook redelivered after the sweep is still recognized', async () => {
    const t = setup()
    const received = {
      type: 'event' as const,
      event_id: 'evt-inbound',
      event_type: 'message.received' as const,
      message: {
        inbox_id: 'updates@example.com',
        thread_id: 'thread-9',
        message_id: 'msg-9',
        from: ADDRESS,
        to: ['updates@example.com'],
        text: 'Please stop.',
        timestamp: new Date().toISOString(),
      },
    }
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: received,
    })
    vi.advanceTimersByTime(3 * HOUR)
    await sweep(t)
    const afterSweep = await t.query(
      components.agentmail.lib.listInboundMessages,
      {},
    )
    // The raw message is gone with the sweep.
    expect(JSON.stringify(afterSweep)).not.toContain(ADDRESS)
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: received,
    })
    expect(
      await t.query(components.agentmail.lib.listInboundMessages, {}),
    ).toEqual(afterSweep)
  })
})

describe('round 3: mail after the sweep (T5)', () => {
  const HOUR = 60 * 60 * 1000
  const BIG = 'x'.repeat(397 * 1024)

  function limitedSetup() {
    const t = convexTest({ schema, modules, transactionLimits: true })
    agentmailTest.register(t)
    rateLimiterTest.register(t)
    return t
  }

  async function sweep(t: ReturnType<typeof setup>) {
    await t.mutation(
      internal.email.retention.removeFinalizedAgentMailPayloads,
      {},
    )
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  }

  function reply(index: number, text: string) {
    return {
      type: 'event' as const,
      event_id: `evt-reply-${index}`,
      event_type: 'message.received' as const,
      message: {
        inbox_id: 'updates@example.com',
        thread_id: `thread-${index}`,
        message_id: `reply-${index}`,
        from: ADDRESS,
        to: ['updates@example.com'],
        text,
        timestamp: new Date().toISOString(),
      },
    }
  }

  test('a complaint after the sweep still reports failed', async () => {
    const t = setup()
    const { challengeId } = await verifiedToken(t)
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: deliveryEvent('evt-delivered', 'message.delivered'),
    })
    vi.advanceTimersByTime(3 * HOUR)
    await sweep(t)
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: deliveryEvent('evt-late', 'message.complained'),
    })
    expect(
      await t.query(api.email.subscriptions.verificationStatus, {
        challengeId,
      }),
    ).toBe('failed')
  })

  test('a reply body is never stored', async () => {
    const t = setup()
    await t.mutation(components.agentmail.lib.handleEvent, {
      config: WEBHOOK_CONFIG,
      event: reply(1, 'Please stop sending these.'),
    })
    const stored = await t.query(
      components.agentmail.lib.listInboundMessages,
      {},
    )
    expect(JSON.stringify(stored)).not.toContain('Please stop')
  })

  test('25 large replies are swept without passing the read limit', async () => {
    const t = limitedSetup()
    for (let index = 0; index < 25; index += 1) {
      await t.mutation(components.agentmail.lib.handleEvent, {
        config: WEBHOOK_CONFIG,
        event: reply(index, BIG),
      })
    }
    vi.advanceTimersByTime(3 * HOUR)
    await sweep(t)
    expect(
      await t.query(components.agentmail.lib.listInboundMessages, {}),
    ).toEqual([])
  })

  test('45 large outbound payloads are cleared in byte-bounded runs', async () => {
    const t = limitedSetup()
    let next = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        next += 1
        return Response.json({ message_id: `big-${next}`, thread_id: 't' })
      }),
    )
    const ids: OutboundId[] = []
    for (let index = 0; index < 45; index += 1) {
      ids.push(
        await t.mutation(components.agentmail.lib.enqueueSend, {
          config: WEBHOOK_CONFIG,
          inboxId: 'updates@example.com',
          kind: 'send',
          payload: { to: ADDRESS, subject: 'Code', text: BIG },
        }),
      )
    }
    await sendAll(t)
    vi.advanceTimersByTime(3 * HOUR)
    const first = await t.mutation(
      internal.email.retention.removeFinalizedAgentMailPayloads,
      {},
    )
    // One run stops at the byte budget and schedules the next.
    expect(first.continued).toBe(true)
    expect(first.deleted).toBeLessThan(45)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    for (const outboundId of ids) {
      expect(await payloadOf(t, outboundId)).toBeNull()
      expect(
        await t.query(components.agentmail.lib.getOutboundStatus, {
          outboundId,
        }),
      ).toMatchObject({ status: 'sent' })
    }
  })

  test('the bare row and status go after 30 days', async () => {
    const t = setup()
    const { challengeId } = await verifiedToken(t)
    vi.advanceTimersByTime(3 * HOUR)
    await sweep(t)
    const status = () =>
      t.query(api.email.subscriptions.verificationStatus, { challengeId })
    expect(await status()).toBe('sent')
    vi.advanceTimersByTime(29 * 24 * HOUR)
    await sweep(t)
    expect(await status()).toBe('sent')
    vi.advanceTimersByTime(2 * 24 * HOUR)
    await sweep(t)
    expect(await status()).toBe('unavailable')
  })
})

describe('round 4: the sweep budget counts bytes (U8)', () => {
  const HOUR = 60 * 60 * 1000
  // 250,000 CJK characters: 250,000 in JavaScript string length, but
  // 750,000 bytes in UTF-8, which is what Convex counts.
  const WIDE = '中'.repeat(250_000)

  test("Sol's case: 17 multibyte payloads clear without passing the read limit", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    agentmailTest.register(t)
    rateLimiterTest.register(t)
    let next = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        next += 1
        return Response.json({ message_id: `wide-${next}`, thread_id: 't' })
      }),
    )
    const ids: OutboundId[] = []
    for (let index = 0; index < 17; index += 1) {
      ids.push(
        await t.mutation(components.agentmail.lib.enqueueSend, {
          config: WEBHOOK_CONFIG,
          inboxId: 'updates@example.com',
          kind: 'send',
          payload: { to: ADDRESS, subject: 'Code', text: WIDE },
        }),
      )
    }
    await sendAll(t)
    vi.advanceTimersByTime(3 * HOUR)
    const first = await t.mutation(
      internal.email.retention.removeFinalizedAgentMailPayloads,
      {},
    )
    expect(first.continued).toBe(true)
    expect(first.deleted).toBeLessThan(17)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    for (const outboundId of ids) {
      expect(await payloadOf(t, outboundId)).toBeNull()
    }
  })
})
