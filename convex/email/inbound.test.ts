import agentmailTest from '@agentmail/convex/test'
import rateLimiterTest from '@convex-dev/rate-limiter/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { internal } from '../_generated/api'
import schema from '../schema'
import { modules } from '../test.setup'
import {
  hasMeaningfulQuestion,
  scrubInboundQuestionPii,
} from './inbound'
import {
  BACKGROUND_NOTE,
  FOLLOW_UP_LINE,
  askFallbackEmail,
  askReplyEmail,
  automatedReason,
  extractQuestion,
  htmlToText,
  isUnsubscribeCommand,
  receiptHeadlineFromSubject,
  senderAddress,
  stripQuoted,
  subjectMatchesHeadline,
} from './inboundMail'
import { encryptAddress, hashAddress } from './secrets'

const HMAC_KEY = btoa(String.fromCharCode(...new Uint8Array(32)))
const AES_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
const SITE = 'https://test-deployment.convex.site'
const PUBLIC = 'https://www.publicparish.com'
const INBOX = 'alerts@publicparish.com'
const REPORTS = 'reports@publicparish.com'
const RESIDENT = 'resident@example.com'
const HEADLINE = 'Entergy bills go up $5 a month'
const RECORD = [
  '[[Page 1]]',
  'LOUISIANA PUBLIC SERVICE COMMISSION',
  'The Commission approved the rate increase for Entergy Louisiana customers.',
  'Residential bills rise by $5 a month starting January 1, 2027.',
].join('\n')

type Reply = { url: string; body: Record<string, unknown> }
type ModelAnswer = Record<string, unknown> | 'fail'

// Stubs both AgentMail and the model gateway. `answer` decides what the
// model says, given the request body.
function stubNetwork(answer: (body: string) => ModelAnswer) {
  const replies: Array<Reply> = []
  const modelCalls: Array<string> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = String(init?.body ?? '')
      if (url.includes('agentmail')) {
        replies.push({ url, body: JSON.parse(body) as Record<string, unknown> })
        return Response.json({ message_id: 'out-1', thread_id: 'thread-1' })
      }
      modelCalls.push(body)
      const parsed = answer(body)
      if (parsed === 'fail') return new Response('down', { status: 500 })
      const req = JSON.parse(body) as { model?: string }
      return Response.json({
        id: 'gen-1',
        model: req.model ?? 'gemini-4-hydrogen',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(parsed) },
          },
        ],
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 200,
          total_tokens: 1_200,
        },
      })
    }),
  )
  return { replies, modelCalls }
}

const generalAnswer = (slugs: Array<string> = ['entergy-rate-increase']) =>
  ({
    answer: 'Entergy bills go up about $5 a month after the commission vote.',
    covered: true,
    usedSlugs: slugs,
  }) as const

async function setup() {
  const t = convexTest(schema, modules)
  agentmailTest.register(t)
  rateLimiterTest.register(t)
  const encryptedAddress = await encryptAddress(RESIDENT)
  const addressHash = await hashAddress(RESIDENT)
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('aiSpendingAllowances', {
      scope: 'ask',
      allowanceMicros: 2_000_000,
      chargedMicros: 0,
      enabled: true,
      expiresAt: Date.now() + 86_400_000,
      updatedAt: 0,
    })
    const sourceId = await ctx.db.insert('sources', {
      slug: 'lpsc',
      name: 'LPSC',
      jurisdictionSlug: 'louisiana',
      category: 'utility',
      rootUrl: 'https://lpsc.louisiana.gov',
      allowedHosts: ['lpsc.louisiana.gov'],
      adapterType: 'html',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://lpsc.louisiana.gov/docs/oct.pdf',
      title: 'Minutes',
      contentHash: 'h',
      extractedText: RECORD,
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    const receiptId = await ctx.db.insert('receipts', {
      slug: 'entergy-rate-increase',
      sourceId,
      documentId,
      jurisdictionSlug: 'louisiana',
      category: 'utilities',
      headline: HEADLINE,
      tldrBullets: ['The commission approved a rate increase.'],
      moneyImpact: { amountUsd: 5, summary: 'About $5 more a month.' },
      status: 'approved',
      nextDeadline: {},
      citizenHeatScore: 90,
      heatSignals: ['utility_rate_hike'],
      heatReason: 'Rate hike.',
      heatModelScore: 90,
      citations: [
        {
          quote:
            'Residential bills rise by $5 a month starting January 1, 2027.',
          pageOrSection: 'Page 1',
          url: 'https://lpsc.louisiana.gov/docs/oct.pdf',
        },
      ],
      trackerIds: [],
      videoBrief: { hook: 'h', beats: [] },
      filmedStatus: 'unfilmed',
      reviewState: 'verified',
      extractionModel: 'google/gemini-4-neon',
      promptVersions: { extraction: 'x', review: 'y' },
      publishedAt: Date.now(),
      searchText: 'Entergy bills go up rate increase electric',
    })
    const subscriberId = await ctx.db.insert('emailSubscribers', {
      addressHash,
      encryptedAddress,
      encryptionVersion: 1,
      state: 'verified',
      createdAt: 0,
      updatedAt: 0,
    })
    await ctx.db.insert('follows', {
      subscriberId,
      targetType: 'jurisdiction',
      targetKey: 'louisiana',
      cadence: 'both',
      createdAt: 0,
      updatedAt: 0,
    })
    return { receiptId, subscriberId }
  })
  return { t, ...ids }
}

type Harness = Awaited<ReturnType<typeof setup>>

let counter = 0
function message(fields: Record<string, unknown> = {}) {
  counter += 1
  return {
    inbox_id: INBOX,
    thread_id: 'thread-1',
    message_id: `<msg-${counter}@example.com>`,
    from: `Resident <${RESIDENT}>`,
    to: [INBOX],
    subject: 'Re: Your Public Parish week: 2 new receipts',
    text: 'How much will my Entergy bill go up?\n\nOn Mon, Dec 7, 2026 at 9:00 AM Public Parish <alerts@publicparish.com> wrote:\n> This week: 2 new receipts.',
    timestamp: '2026-12-07T15:00:00Z',
    ...fields,
  }
}

async function receive(
  t: Harness['t'],
  payload: Record<string, unknown>,
  eventId = `evt-${String(payload.message_id)}`,
) {
  await t.mutation(internal.email.inbound.onMessageReceived, {
    message: payload,
    thread: { subject: payload.subject },
    eventId,
  })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

const events = (t: Harness['t']) =>
  t.run(async (ctx) => await ctx.db.query('inboundEmailEvents').collect())

const deliveries = (t: Harness['t']) =>
  t.run(async (ctx) => await ctx.db.query('emailDeliveries').collect())

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', HMAC_KEY)
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', AES_KEY)
  vi.stubEnv('AGENTMAIL_API_KEY', 'test-agentmail-key')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', INBOX)
  vi.stubEnv('AGENTMAIL_REPORTS_INBOX_ID', REPORTS)
  vi.stubEnv('CONVEX_SITE_URL', SITE)
  vi.stubEnv('PUBLIC_SITE_URL', PUBLIC)
  vi.stubEnv('MODEL_PRIMARY_ID', 'google/gemini-4-neon')
  vi.stubEnv('MODEL_STANDARD_ID', 'google/gemini-4-hydrogen')
  vi.stubEnv('MODEL_REVIEW_ID', 'meta/muse-ember-1.1')
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-openrouter-key')
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('reply to ask', () => {
  test('a subscriber question gets one threaded answer with its receipt', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    const payload = message()
    await receive(env.t, payload)

    expect(modelCalls).toHaveLength(1)
    // The quoted alert never reaches the model.
    expect(modelCalls[0]).toContain('How much will my Entergy bill go up?')
    expect(modelCalls[0]).not.toContain('This week: 2 new receipts')
    expect(replies).toHaveLength(1)
    const [reply] = replies
    expect(decodeURIComponent(reply.url)).toBe(
      `https://api.agentmail.to/v0/inboxes/${INBOX}/messages/${payload.message_id}/reply`,
    )
    expect(reply.body.to).toBe(RESIDENT)
    expect(reply.body.labels).toEqual(['public-parish', 'ask-reply'])
    const text = String(reply.body.text)
    expect(text).toContain('Entergy bills go up about $5 a month')
    expect(text).toContain(HEADLINE)
    expect(text).toContain(`${PUBLIC}/receipt/entergy-rate-increase`)
    expect(text).toContain(
      'Official record: https://lpsc.louisiana.gov/docs/oct.pdf',
    )
    expect(text).toContain(FOLLOW_UP_LINE)
    expect(text).not.toContain(BACKGROUND_NOTE)
    expect(String(reply.body.html)).toContain(
      `${PUBLIC}/brand/pelican-email.png`,
    )

    const [event] = await events(env.t)
    expect(event).toMatchObject({ outcome: 'replied' })
    expect((await deliveries(env.t)).map((row) => row.kind)).toEqual([
      'ask_reply',
    ])
    // No address is stored, in the event, the delivery, or the Ask log.
    const stored = await env.t.run(async (ctx) =>
      JSON.stringify([
        await ctx.db.query('inboundEmailEvents').collect(),
        await ctx.db.query('emailDeliveries').collect(),
        await ctx.db.query('askLogs').collect(),
      ]),
    )
    expect(stored).not.toContain(RESIDENT)
  })

  test('a webhook retry never asks or replies twice', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    const payload = message()
    await receive(env.t, payload, 'evt-a')
    await receive(env.t, payload, 'evt-a')
    await receive(env.t, payload, 'evt-b')
    await receive(env.t, message(), 'evt-a')
    expect(modelCalls).toHaveLength(1)
    expect(replies).toHaveLength(1)
    expect(await events(env.t)).toHaveLength(1)
  })

  test('mail to another inbox, from Public Parish, or from a robot is ignored', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await receive(env.t, message({ inbox_id: REPORTS }))
    await receive(env.t, message({ from: `Public Parish <${INBOX}>` }))
    await receive(env.t, message({ from: REPORTS }))
    await receive(env.t, message({ from: '' }))
    await receive(env.t, message({ from: 'MAILER-DAEMON@mx.example.com' }))
    await receive(env.t, message({ from: 'no-reply@example.com' }))
    await receive(
      env.t,
      message({ subject: 'Automatic reply: New receipt: x' }),
    )
    await receive(env.t, message({ subject: 'Out of Office: back Monday' }))
    await receive(
      env.t,
      message({ subject: 'Delivery Status Notification (Failure)' }),
    )
    await receive(
      env.t,
      message({ headers: { 'Auto-Submitted': 'auto-replied' } }),
    )
    expect(modelCalls).toHaveLength(0)
    expect(replies).toHaveLength(0)
    expect((await events(env.t)).map((row) => row.reason)).toEqual([
      'other_inbox',
      'own_address',
      'own_address',
      'no_sender',
      'automated_sender',
      'automated_sender',
      'auto_reply',
      'auto_reply',
      'auto_reply',
      'auto_reply',
    ])
  })

  test('someone who is not a verified subscriber gets no answer', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await receive(env.t, message({ from: 'stranger@example.com' }))
    expect(modelCalls).toHaveLength(0)
    expect(replies).toHaveLength(0)
    expect((await events(env.t))[0]).toMatchObject({
      outcome: 'ignored',
      reason: 'not_subscribed',
    })
  })

  test('a sender gets five answers an hour, then silence', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    // The limiter picks a random start for its one-hour window, and
    // receive() runs every timer, which moves the fake clock about 90
    // seconds a message. Left alone, the sixth message sometimes landed in
    // a new window and got an answer. Start the window at its worst point
    // and put the clock back after each message, so all six share it.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.9999)
    const start = Date.now()
    try {
      for (let index = 0; index < 6; index += 1) {
        await receive(env.t, message())
        vi.setSystemTime(start)
      }
    } finally {
      random.mockRestore()
    }
    expect(modelCalls).toHaveLength(5)
    expect(replies).toHaveLength(5)
    expect((await events(env.t)).map((row) => row.outcome)).toEqual([
      'replied',
      'replied',
      'replied',
      'replied',
      'replied',
      'rate_limited',
    ])
  })

  test('an empty reply costs nothing', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await receive(env.t, message({ text: '> quoted only\n> nothing new' }))
    expect(modelCalls).toHaveLength(0)
    expect(replies).toHaveLength(0)
    expect((await events(env.t))[0]).toMatchObject({ reason: 'empty' })
  })

  test('"unsubscribe" stops all email and confirms, with no model call', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await receive(
      env.t,
      message({ text: 'Unsubscribe\n\nSent from my iPhone' }),
    )
    expect(modelCalls).toHaveLength(0)
    expect(replies).toHaveLength(1)
    expect(String(replies[0].body.text)).toContain('You are unsubscribed')
    const state = await env.t.run(async (ctx) => ({
      subscriber: await ctx.db.get('emailSubscribers', env.subscriberId),
      follows: await ctx.db.query('follows').collect(),
    }))
    expect(state.subscriber?.state).toBe('unsubscribed')
    expect(state.follows).toHaveLength(0)
    expect((await events(env.t))[0].outcome).toBe('unsubscribed')
    // A later question from the same address is no longer answered.
    await receive(env.t, message())
    expect(replies).toHaveLength(1)
  })

  test('a reply to an instant alert asks about that receipt and its record', async () => {
    const { replies, modelCalls } = stubNetwork((body) =>
      body.includes('ask_record_answer')
        ? {
            answer:
              'Residential bills rise by $5 a month starting January 1, 2027.',
            covered: true,
            quotes: [
              'Residential bills rise by $5 a month starting January 1, 2027.',
            ],
          }
        : 'fail',
    )
    const env = await setup()
    await env.t.run(async (ctx) => {
      await ctx.db.insert('emailDeliveries', {
        idempotencyKey: `instant:${env.subscriberId}:${env.receiptId}`,
        subscriberId: env.subscriberId,
        kind: 'instant_alert',
        receiptIds: [env.receiptId],
        status: 'queued',
        createdAt: 0,
        updatedAt: 0,
      })
    })
    await receive(
      env.t,
      message({
        subject: `RE: Fwd: New receipt: ${HEADLINE}`,
        text: 'When does it start?',
      }),
    )
    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]).toContain('Residential bills rise by $5 a month')
    const text = String(replies[0].body.text)
    expect(text).toContain('starting January 1, 2027')
    expect(text).toContain(`${PUBLIC}/receipt/entergy-rate-increase`)
    const [event] = await events(env.t)
    expect(event.receiptId).toBe(env.receiptId)
    expect(
      (await deliveries(env.t)).find((row) => row.kind === 'ask_reply')
        ?.receiptIds,
    ).toEqual([env.receiptId])
  })

  test('a civic answer says it is background, not a record', async () => {
    const { replies } = stubNetwork(() => ({
      answer: 'In Louisiana, the Public Service Commission sets utility rates.',
      covered: true,
      usedSlugs: [],
    }))
    const env = await setup()
    await receive(env.t, message({ text: 'Who sets power rates?' }))
    const text = String(replies[0].body.text)
    expect(text).toContain('In Louisiana, the Public Service Commission')
    expect(text).toContain(BACKGROUND_NOTE)
    expect(text).not.toContain('Records cited')
  })

  test('a model outage sends the calm fallback with the Ask link', async () => {
    const { replies } = stubNetwork(() => 'fail')
    const env = await setup()
    await receive(env.t, message())
    expect(replies).toHaveLength(1)
    expect(String(replies[0].body.text)).toContain(`${PUBLIC}/ask`)
    expect((await events(env.t))[0]).toMatchObject({
      outcome: 'replied',
      reason: 'fallback',
    })
  })

  test('the dev deployment does not reply to an outside address', async () => {
    vi.stubEnv('CONVEX_SITE_URL', 'https://woozy-wren-227.convex.site')
    const { replies } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await receive(env.t, message())
    expect(replies).toHaveLength(0)
    expect((await events(env.t))[0]).toMatchObject({
      outcome: 'failed',
      reason: 'not_sent',
    })
    expect((await deliveries(env.t))[0]).toMatchObject({
      kind: 'ask_reply',
      status: 'failed',
    })
  })
})

describe('reading an inbound message', () => {
  test('senderAddress takes the address out of a display name', () => {
    expect(senderAddress('Jane Doe <Jane@Example.com>')).toBe(
      'jane@example.com',
    )
    expect(senderAddress('jane@example.com')).toBe('jane@example.com')
    expect(senderAddress(['jane@example.com'])).toBe('jane@example.com')
    expect(senderAddress('')).toBeNull()
    expect(senderAddress('not an address')).toBeNull()
    expect(senderAddress(undefined)).toBeNull()
  })

  test('automatedReason spots robots and our own inboxes', () => {
    const own = [INBOX]
    expect(automatedReason({}, INBOX, own)).toBe('own_address')
    expect(automatedReason({}, 'postmaster@x.com', own)).toBe(
      'automated_sender',
    )
    expect(automatedReason({}, 'bounces+123@x.com', own)).toBe(
      'automated_sender',
    )
    expect(
      automatedReason({ headers: { precedence: 'bulk' } }, RESIDENT, own),
    ).toBe('auto_reply')
    expect(
      automatedReason({ headers: { 'auto-submitted': 'no' } }, RESIDENT, own),
    ).toBeNull()
    expect(
      automatedReason({ labels: ['received', 'spam'] }, RESIDENT, own),
    ).toBe('spam')
    expect(
      automatedReason({ subject: 'Re: New receipt: x' }, RESIDENT, own),
    ).toBeNull()
  })

  test('stripQuoted drops quoted mail and signatures', () => {
    expect(
      stripQuoted(
        'What is ITEP?\n\nOn Mon, Dec 7, 2026 at 9:00 AM Public Parish <\nalerts@publicparish.com> wrote:\n> old',
      ),
    ).toBe('What is ITEP?')
    expect(stripQuoted('Who pays?\n> quoted\nThanks')).toBe('Who pays?\nThanks')
    expect(stripQuoted('Who pays?\n-----Original Message-----\nold')).toBe(
      'Who pays?',
    )
    expect(stripQuoted('Who pays?\n-- \nJane Doe\n555-1234')).toBe('Who pays?')
    expect(
      stripQuoted(
        'Who pays?\n\nFrom: Public Parish <alerts@publicparish.com>\nSent: Monday\nold',
      ),
    ).toBe('Who pays?')
    expect(stripQuoted('From: what I read, who pays?')).toBe(
      'From: what I read, who pays?',
    )
    expect(stripQuoted('Who pays?\n\nSent from my iPhone')).toBe('Who pays?')
  })

  test('extractQuestion prefers extracted_text, then text, then HTML', () => {
    expect(
      extractQuestion({
        extracted_text: 'From AgentMail?',
        text: 'Other\n> x',
      }),
    ).toBe('From AgentMail?')
    expect(extractQuestion({ text: 'Plain?\n> quoted' })).toBe('Plain?')
    expect(
      extractQuestion({
        html: '<div>Is this <b>final</b>?</div><blockquote>old alert</blockquote>',
      }),
    ).toBe('Is this final?')
    expect(
      extractQuestion({ text: 'word '.repeat(100) }).length,
    ).toBeLessThanOrEqual(300)
  })

  test('htmlToText keeps line breaks and decodes entities', () => {
    expect(htmlToText('<p>A &amp; B</p><p>C&nbsp;D</p>').trim()).toBe(
      'A & B\nC D',
    )
  })

  test('isUnsubscribeCommand only matches the bare command', () => {
    for (const text of ['unsubscribe', 'STOP', 'Cancel.', 'unsubscribe me']) {
      expect(isUnsubscribeCommand(text)).toBe(true)
    }
    for (const text of [
      'how do I stop the tax break?',
      'cancel the vote?',
      '',
    ]) {
      expect(isUnsubscribeCommand(text)).toBe(false)
    }
  })

  test('receipt subjects match through reply prefixes and the 150-character cut', () => {
    expect(receiptHeadlineFromSubject('Re: RE: New receipt: Big tax')).toBe(
      'Big tax',
    )
    expect(receiptHeadlineFromSubject('Fwd: New receipt:   Big   tax')).toBe(
      'Big tax',
    )
    expect(receiptHeadlineFromSubject('Re: Your Public Parish week')).toBeNull()
    expect(receiptHeadlineFromSubject(undefined)).toBeNull()
    const long = 'A'.repeat(200)
    const sent = `New receipt: ${long}`.slice(0, 150)
    const fromSubject = receiptHeadlineFromSubject(`Re: ${sent}`)!
    expect(subjectMatchesHeadline(fromSubject, long)).toBe(true)
    expect(subjectMatchesHeadline(fromSubject, 'B'.repeat(200))).toBe(false)
    expect(subjectMatchesHeadline('Big tax', 'Big tax break')).toBe(false)
  })
})

describe('reply emails', () => {
  const citation = {
    slug: 's',
    headline: 'Parish raises the sales tax',
    receiptUrl: `${PUBLIC}/receipt/s`,
    pdfUrl: 'https://parish.gov/agenda.pdf',
    quote: 'q',
  }

  test('an answer with records lists each one, in text and HTML', () => {
    const email = askReplyEmail(PUBLIC, 'Who pays?', {
      outcome: 'answered',
      answer: 'Shoppers pay one more cent per dollar.',
      citations: [citation],
    })
    expect(email.text).toBe(
      [
        'Shoppers pay one more cent per dollar.',
        '',
        'Records cited:',
        '',
        `Parish raises the sales tax\nReceipt: ${PUBLIC}/receipt/s\nOfficial record: https://parish.gov/agenda.pdf\nReport an error: ${PUBLIC}/receipt/s#correction`,
        '',
        'You asked: "Who pays?"',
        '',
        FOLLOW_UP_LINE,
      ].join('\n'),
    )
    expect(email.html).toContain('Shoppers pay one more cent per dollar.')
    expect(email.html).toContain(`href="${PUBLIC}/receipt/s"`)
    expect(email.html).toContain('Read the receipt')
    expect(email.html).toContain('Have a follow-up question?')
  })

  test('a reply drafted after midnight drops the invitation and keeps the evidence links', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.parse('2026-12-17T06:00:00Z'))
      const email = askReplyEmail(PUBLIC, 'When is the meeting?', {
        outcome: 'answered',
        answer: 'Vote coming. Sign up to speak tonight.',
        citations: [
          {
            ...citation,
            schedule: {
              status: 'upcoming_vote',
              publishedAt: Date.parse('2026-12-15T12:00Z'),
              nextDeadline: { date: '2026-12-16' },
            },
          },
        ],
      })
      for (const body of [email.text, email.html]) {
        expect(body).toContain('Was scheduled for Dec. 16, 2026')
        expect(body).toContain('verified the result.')
        expect(body).toContain(citation.pdfUrl)
        expect(body).toContain(citation.receiptUrl + '#correction')
        expect(body).not.toMatch(/Vote coming|Sign up to speak/)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test('a refusal shows no background note', () => {
    const email = askReplyEmail(PUBLIC, 'Weather?', {
      outcome: 'refused',
      answer: 'Public Parish answers questions about Louisiana government.',
      citations: [],
    })
    expect(email.text).not.toContain(BACKGROUND_NOTE)
    expect(email.text).toContain(`${PUBLIC}/ask`)
    expect(email.html).toContain(`href="${PUBLIC}/ask"`)
  })

  test('the fallback points at the Ask page', () => {
    const email = askFallbackEmail(PUBLIC)
    expect(email.text).toContain(`${PUBLIC}/ask`)
    expect(email.html).toContain('Ask on Public Parish')
  })
})

describe('v3 reply to ask', () => {
  async function seedV3AlertMatter(
    env: Harness,
    input: {
      slug: string
      matterKey: string
      title: string
      state: 'outcome_verified' | 'awaiting_record'
      scheduledDay?: string
      docText: string
      docUrl: string
      quote: string
      recordInstantDelivery?: boolean
    },
  ) {
    await env.t.run(async (ctx) => {
      await ctx.db.insert('v3CutoverConfig', {
        key: 'default',
        readerMode: 'v3',
        alertsMode: 'v3_live',
        updatedAt: Date.now(),
      })
      const source = (await ctx.db.query('sources').first())!
      await ctx.db.insert('v3Bodies', {
        slug: 'lafayette-parish',
        name: 'Lafayette Parish Council',
        jurisdictionSlug: 'lafayette-parish',
        category: 'parish',
        urls: [input.docUrl],
        outcomeSources: [],
        checkIntervalHours: 24,
        expectedMinutesLagDays: 7,
        graceDays: 3,
        status: 'active',
      })
      const docId = await ctx.db.insert('sourceDocuments', {
        sourceId: source._id,
        url: input.docUrl,
        title: input.title,
        contentHash: `hash-${input.slug}`,
        extractedText: input.docText,
        extractedTextTruncated: false,
        fetchedAt: Date.now(),
        status: 'extracted',
      })
      const attestationId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: `p-${input.slug}`,
        evidenceHash: `e-${input.slug}`,
        verdict: 'approved',
        reviewerProvider: 'openrouter',
        reviewerModel: 'meta/muse-ember-1.1',
        matterLinkConfirmed: true,
        notes: 'Verified',
        harnessVersion: 'v3-test',
        createdAt: Date.now(),
      })
      const matterId = await ctx.db.insert('v3Matters', {
        matterKey: input.matterKey,
        slug: input.slug,
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        category: 'coastal_infra',
        title: input.title,
        plainSummary: input.title,
        state: input.state,
        anchorType: 'ordinance',
        anchorValue: 'ORD-2026-55',
        ...(input.scheduledDay ? { scheduledDay: input.scheduledDay } : {}),
        latestEventDay: '2026-12-18',
        sourceBasis: 'official_record',
        priorityScore: 90,
        priorityRationale: 'High impact',
        alertEligible: true,
        checkedSources: [{ name: 'Council', url: input.docUrl, checkedAt: 1 }],
        lastCheckedAt: Date.now(),
        trackerSlugs: [],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3-test',
        updatedAt: Date.now(),
        searchText: `${input.title} ${input.quote}`,
      })
      const eventId = await ctx.db.insert('v3MatterEvents', {
        matterId,
        matterKey: input.matterKey,
        eventKind:
          input.state === 'outcome_verified' ? 'adopted' : 'hearing_scheduled',
        eventDay: '2026-12-18',
        headline: input.title,
        plainSummary: input.title,
        evidenceDocIds: [docId],
        citations: [
          {
            id: 'c1',
            sourceDocumentId: docId,
            contentHash: `hash-${input.slug}`,
            quote: input.quote,
            locator: 'Page 1',
            url: input.docUrl,
            docKind: input.state === 'outcome_verified' ? 'minutes' : 'agenda',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'google/gemini-4-neon',
        writerProvider: 'google',
        reviewerModel: 'meta/muse-ember-1.1',
        reviewerProvider: 'openrouter',
        payloadHash: `p-${input.slug}`,
        evidenceHash: `e-${input.slug}`,
        reviewAttestationId: attestationId,
        harnessVersion: 'v3-test',
        publishedAt: Date.now(),
      })
      await ctx.db.patch('v3Matters', matterId, { latestEventId: eventId })
      if (input.recordInstantDelivery) {
        await ctx.db.insert('emailDeliveries', {
          idempotencyKey: `v3:instant:${env.subscriberId}:${input.matterKey}:${eventId}`,
          subscriberId: env.subscriberId,
          kind: 'instant_alert',
          receiptIds: [],
          status: 'sent',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      }
    })
  }

  test('a reply to a V3 instant alert resolves matterSlug and links /matter/<slug> without leaking PII', async () => {
    const quote =
      'The Lafayette Parish Council adopted a $4,800,000 culvert repair contract on December 14, 2026.'
    const docUrl = 'https://www.lafayettela.gov/minutes/dec-14-2026.pdf'
    const { replies, modelCalls } = stubNetwork(() => ({
      answer: quote,
      covered: true,
      quotes: [quote],
    }))
    const env = await setup()
    await seedV3AlertMatter(env, {
      slug: 'lafayette-culvert-contract',
      matterKey: 'lafayette-parish:ord-2026-55',
      title: 'Lafayette approves $4.8 million culvert repair contract',
      state: 'outcome_verified',
      docText: `[[Page 1]]\nLAFAYETTE PARISH COUNCIL MINUTES\n${quote}`,
      docUrl,
      quote,
      recordInstantDelivery: true,
    })

    const payload = message({
      subject:
        'Re: New update: Lafayette approves $4.8 million culvert repair contract',
      text: [
        'How much is the culvert repair contract?',
        '',
        'On Mon, Dec 14, 2026 at 9:00 AM Public Parish <alerts@publicparish.com> wrote:',
        `> Read the matter: ${PUBLIC}/matter/lafayette-culvert-contract`,
        `> Official record: ${docUrl}`,
      ].join('\n'),
    })
    await receive(env.t, payload)

    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]).toContain('lafayette-culvert-contract')
    expect(modelCalls[0]).not.toContain(RESIDENT)
    expect(replies).toHaveLength(1)
    const [reply] = replies
    const text = String(reply.body.text)
    const html = String(reply.body.html)
    expect(text).toContain('$4,800,000')
    expect(text).toContain('(Page 1)')
    expect(text).toContain(`${PUBLIC}/matter/lafayette-culvert-contract`)
    expect(text).toContain(`Official record: ${docUrl}`)
    expect(html).toContain(`href="${PUBLIC}/matter/lafayette-culvert-contract"`)
    expect(html).toContain('(Page 1)')

    const stored = await env.t.run(async (ctx) =>
      JSON.stringify([
        await ctx.db.query('inboundEmailEvents').collect(),
        await ctx.db.query('emailDeliveries').collect(),
        await ctx.db.query('askLogs').collect(),
      ]),
    )
    expect(stored).not.toContain(RESIDENT)
  })

  test('a reply quoting a /matter/<slug> link for an awaiting_record matter resolves it and never claims a vote happened', async () => {
    const agendaQuote =
      'Agenda item 3 proposes a $2,200,000 bridge repair for December 11, 2026.'
    const docUrl = 'https://www.lafayettela.gov/agendas/dec-11-2026.pdf'
    const { replies, modelCalls } = stubNetwork(() => ({
      answer: 'The council passed the $2,200,000 bridge repair unanimously.',
      covered: true,
      quotes: [agendaQuote],
    }))
    const env = await setup()
    await seedV3AlertMatter(env, {
      slug: 'lafayette-bridge-agenda',
      matterKey: 'lafayette-parish:ord-2026-77',
      title: 'Lafayette considers $2.2 million bridge repair',
      state: 'awaiting_record',
      scheduledDay: '2026-12-11',
      docText: `[[Page 1]]\nLAFAYETTE AGENDA\n${agendaQuote}`,
      docUrl,
      quote: agendaQuote,
      recordInstantDelivery: false,
    })

    const payload = message({
      subject: 'Re: Question about this alert',
      text: [
        'Did the bridge repair pass?',
        '',
        'On Thu, Dec 10, 2026 Public Parish <alerts@publicparish.com> wrote:',
        `> Read the matter: ${PUBLIC}/matter/lafayette-bridge-agenda`,
      ].join('\n'),
    })
    await receive(env.t, payload)

    expect(modelCalls).toHaveLength(1)
    expect(replies).toHaveLength(1)
    const text = String(replies[0].body.text)
    expect(text).toContain('Awaiting official record')
    expect(text).toContain("We haven't verified the result.")
    expect(text).not.toMatch(/passed|unanimously/i)
    expect(text).toContain(`${PUBLIC}/matter/lafayette-bridge-agenda`)
  })

  test('when rolled back to V2, inbound replies ignore V3 matter links and fall through to V2 handling', async () => {
    const v3Quote =
      'The Lafayette Parish Council adopted a $4,800,000 culvert repair contract.'
    const v3Url = 'https://www.lafayettela.gov/minutes/dec-14-2026.pdf'
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()
    await seedV3AlertMatter(env, {
      slug: 'lafayette-culvert-v2-rollback',
      matterKey: 'lafayette-parish:ord-2026-55',
      title: 'Lafayette approves $4.8 million culvert repair contract',
      state: 'outcome_verified',
      docText: `[[Page 1]]\n${v3Quote}`,
      docUrl: v3Url,
      quote: v3Quote,
      recordInstantDelivery: true,
    })

    // Roll readerMode back to v2 before the inbound reply arrives.
    await env.t.run(async (ctx) => {
      const config = await ctx.db
        .query('v3CutoverConfig')
        .withIndex('by_key', (q) => q.eq('key', 'default'))
        .unique()
      await ctx.db.patch('v3CutoverConfig', config!._id, {
        readerMode: 'v2',
        updatedAt: Date.now(),
      })
    })

    const payload = message({
      subject:
        'Re: New update: Lafayette approves $4.8 million culvert repair contract',
      text: [
        'How much will my Entergy bill go up?',
        '',
        'On Mon, Dec 14, 2026 Public Parish <alerts@publicparish.com> wrote:',
        `> Read the matter: ${PUBLIC}/matter/lafayette-culvert-v2-rollback`,
      ].join('\n'),
    })
    await receive(env.t, payload)

    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]).not.toContain('lafayette-culvert-v2-rollback')
    expect(modelCalls[0]).toContain('entergy-rate-increase')
    expect(replies).toHaveLength(1)
    const text = String(replies[0].body.text)
    expect(text).toContain(`${PUBLIC}/receipt/entergy-rate-increase`)
    expect(text).not.toContain('lafayette-culvert-v2-rollback')
  })
})

describe('inbound question PII scrubbing', () => {
  test('redacts inline email addresses and US phone numbers while preserving dollars, dates, and dockets', () => {
    const cleaned = scrubInboundQuestionPii(
      'What happened to Ordinance ORD-2026-42 ($4,200,000) on 2026-12-18 or docket U-37425 and 20260133-ITE? Reach me at jane.doe+la@example.com or (337) 555-0199 or +1 225-555-0142 or 555-0188.',
    )
    expect(cleaned).not.toContain('jane.doe+la@example.com')
    expect(cleaned).not.toContain('337')
    expect(cleaned).not.toContain('225')
    expect(cleaned).not.toContain('555-0199')
    expect(cleaned).not.toContain('555-0142')
    expect(cleaned).not.toContain('555-0188')
    expect(cleaned).toContain('[redacted]')
    expect(cleaned).toContain('ORD-2026-42')
    expect(cleaned).toContain('$4,200,000')
    expect(cleaned).toContain('2026-12-18')
    expect(cleaned).toContain('U-37425')
    expect(cleaned).toContain('20260133-ITE')
    expect(hasMeaningfulQuestion(cleaned)).toBe(true)

    const piiOnly = scrubInboundQuestionPii(
      'jane.doe@example.com (337) 555-0199',
    )
    expect(hasMeaningfulQuestion(piiOnly)).toBe(false)

    // Bare 10-digit phone number followed by a comma/punctuation must also be scrubbed
    const bareWithComma = scrubInboundQuestionPii(
      'Call 3375550199, please. What is the schedule?',
    )
    expect(bareWithComma).not.toContain('3375550199')
    expect(bareWithComma).toContain('[redacted]')
    expect(bareWithComma).toContain('What is the schedule?')
  })

  test('inline email address and phone number in a reply never reach Ask, askLogs, or stored records', async () => {
    const inlineEmail = 'personal.resident+test@example.org'
    const inlinePhone = '(337) 555-0199'
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()

    const payload = message({
      text: `How much will my Entergy bill go up for $5 on 2027-01-01 docket U-37425? Call me at ${inlinePhone} or email ${inlineEmail}.`,
    })
    await receive(env.t, payload)

    expect(modelCalls).toHaveLength(1)
    expect(modelCalls[0]).toContain('$5')
    expect(modelCalls[0]).toContain('2027-01-01')
    expect(modelCalls[0]).toContain('U-37425')
    expect(modelCalls[0]).not.toContain(inlineEmail)
    expect(modelCalls[0]).not.toContain(inlinePhone)
    expect(modelCalls[0]).not.toContain('555-0199')

    expect(replies).toHaveLength(1)
    const replyBody = `${String(replies[0].body.text)}\n${String(replies[0].body.html)}`
    expect(replyBody).not.toContain(inlineEmail)
    expect(replyBody).not.toContain(inlinePhone)
    expect(replyBody).not.toContain('555-0199')

    const stored = await env.t.run(async (ctx) =>
      JSON.stringify([
        await ctx.db.query('askLogs').collect(),
        await ctx.db.query('inboundEmailEvents').collect(),
        await ctx.db.query('emailDeliveries').collect(),
      ]),
    )
    expect(stored).not.toContain(inlineEmail)
    expect(stored).not.toContain(inlinePhone)
    expect(stored).not.toContain('555-0199')
    expect(stored).not.toContain(RESIDENT)
  })

  test('a reply containing only inline PII is declined with no Ask call or askLogs entry', async () => {
    const { replies, modelCalls } = stubNetwork(() => generalAnswer())
    const env = await setup()

    await receive(
      env.t,
      message({
        text: 'personal.resident@example.org (337) 555-0199',
      }),
    )

    expect(modelCalls).toHaveLength(0)
    expect(replies).toHaveLength(0)
    expect((await events(env.t))[0]).toMatchObject({
      outcome: 'ignored',
      reason: 'empty',
    })
    const askLogs = await env.t.run(
      async (ctx) => await ctx.db.query('askLogs').collect(),
    )
    expect(askLogs).toHaveLength(0)
  })
})
