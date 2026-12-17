import agentmailTest from '@agentmail/convex/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { internal } from '../_generated/api'
import { chicagoDay } from '../../src/lib/chicago-day'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import { manageUrl, publicSiteBase, receiptUrl } from './alertEmails'
import { weekKeyFor } from './alertRuns'
import { encryptAddress } from './secrets'

const HMAC_KEY = btoa(String.fromCharCode(...new Uint8Array(32)))
const AES_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
const SITE = 'https://test-deployment.convex.site'

type SentMail = { to: unknown; subject: string; text: string; html: string }

function stubAgentMail() {
  const sent: SentMail[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as SentMail)
      return Response.json({ message_id: 'msg-1', thread_id: 'thread-1' })
    }),
  )
  return sent
}

type Setup = Awaited<ReturnType<typeof setup>>

async function setup() {
  const t = convexTest(schema, modules)
  agentmailTest.register(t)
  const ids = await t.run(async (ctx) => {
    const sourceId = await ctx.db.insert('sources', {
      slug: 'rapides-parish',
      name: 'Rapides',
      jurisdictionSlug: 'rapides-parish',
      category: 'parish',
      rootUrl: 'https://rppj.com',
      allowedHosts: ['rppj.com'],
      adapterType: 'html',
      cadenceHours: 24,
      status: 'active',
    })
    const documentId = await ctx.db.insert('sourceDocuments', {
      sourceId,
      url: 'https://rppj.com/agenda.pdf',
      title: 'Agenda',
      contentHash: 'h',
      extractedText: 'text',
      extractedTextTruncated: false,
      fetchedAt: 0,
      status: 'extracted',
    })
    return { sourceId, documentId }
  })
  return { t, ...ids }
}

async function addReceipt(
  { t, sourceId, documentId }: Setup,
  slug: string,
  heat: number,
  publishedAt = Date.now(),
) {
  return await t.run(
    async (ctx) =>
      await ctx.db.insert('receipts', {
        slug,
        sourceId,
        documentId,
        jurisdictionSlug: 'rapides-parish',
        category: 'taxes_fees',
        headline: `Headline ${slug}`,
        tldrBullets: ['The jury votes on a new tax.'],
        moneyImpact: { summary: `Money line ${slug}` },
        status: 'upcoming_vote',
        nextDeadline: { date: chicagoDay(publishedAt) },
        citizenHeatScore: heat,
        heatSignals: ['tax_or_millage_increase'],
        heatReason: 'Tax.',
        heatModelScore: heat,
        citations: [
          {
            quote: 'q',
            pageOrSection: 'Not stated',
            url: 'https://rppj.com/agenda.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: { hook: 'h', beats: [] },
        filmedStatus: 'unfilmed',
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'x', review: 'y' },
        publishedAt,
        searchText: slug,
      }),
  )
}

async function addSubscriber(
  { t }: Setup,
  address: string,
  cadence: 'instant' | 'weekly' | 'both',
  state: 'verified' | 'unsubscribed' = 'verified',
): Promise<Id<'emailSubscribers'>> {
  const encryptedAddress = await encryptAddress(address)
  return await t.run(async (ctx) => {
    const subscriberId = await ctx.db.insert('emailSubscribers', {
      addressHash: address,
      encryptedAddress,
      encryptionVersion: 1,
      state,
      createdAt: 0,
      updatedAt: 0,
    })
    await ctx.db.insert('follows', {
      subscriberId,
      targetType: 'jurisdiction',
      targetKey: 'rapides-parish',
      cadence,
      createdAt: 0,
      updatedAt: 0,
    })
    return subscriberId
  })
}

async function flush(t: Setup['t']) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', HMAC_KEY)
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', AES_KEY)
  vi.stubEnv('AGENTMAIL_API_KEY', 'test-agentmail-key')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'updates@example.com')
  vi.stubEnv('CONVEX_SITE_URL', SITE)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('instant alerts', () => {
  test('a hot receipt reaches its follower once, and a rerun sends nothing', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'hot-tax', 85)
    await addReceipt(env, 'routine', 40)
    await addSubscriber(env, 'follower@example.com', 'instant')
    await addSubscriber(env, 'weekly@example.com', 'weekly')
    await addSubscriber(env, 'gone@example.com', 'instant', 'unsubscribed')

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 0, skipped: 0 })
    await flush(env.t)

    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('follower@example.com')
    expect(sent[0].subject).toBe('New receipt: Headline hot-tax')
    expect(sent[0].text).toContain(`${SITE}/receipt/hot-tax`)
    expect(sent[0].text).toContain(
      'Official record: https://rppj.com/agenda.pdf',
    )
    expect(sent[0].text).toMatch(new RegExp(`${SITE}/email/manage/[\\w-]{20,}`))
    expect(sent[0].text).not.toContain('Headline routine')
    expect(sent[0].text).toContain(
      'Have a question about this record? Just reply to this email.',
    )
  })

  test('a both follower gets the instant alert too', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'hot-tax', 85)
    await addSubscriber(env, 'both@example.com', 'both')

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    await flush(env.t)
    expect(sent.map((mail) => mail.to)).toEqual(['both@example.com'])
  })

  test('several hot receipts go out as one email, hottest first, and a rerun sends nothing', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'warm-hot', 82)
    await addReceipt(env, 'hottest', 95)
    await addReceipt(env, 'hot', 88)
    await addReceipt(env, 'routine', 40)
    await addSubscriber(env, 'follower@example.com', 'instant')

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 0, skipped: 0 })
    await flush(env.t)

    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe('3 new receipts: Headline hottest')
    const text = sent[0].text
    expect(text.indexOf('Headline hottest')).toBeLessThan(
      text.indexOf('Headline hot\n'),
    )
    expect(text.indexOf('Headline hot\n')).toBeLessThan(
      text.indexOf('Headline warm-hot'),
    )
    expect(text).toContain('Money line hot')
    expect(text).toContain(`${SITE}/receipt/warm-hot`)
    expect(text).not.toContain('Headline routine')
    expect(text).toContain(
      'Reply with your question and the headline of the record you mean.',
    )
    expect(sent[0].html).toContain('Instant alert')
    expect(sent[0].html).toContain('Rapides Parish · Vote coming')
    expect(sent[0].html).toContain(`href="${SITE}/receipt/hottest"`)
    const rows = await env.t.run(
      async (ctx) => await ctx.db.query('emailDeliveries').take(10),
    )
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => row.receiptIds.length === 1)).toBe(true)
  })

  test('a receipt already sent under its own key is left out of the batch', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    const old = await addReceipt(env, 'already-sent', 95)
    await addReceipt(env, 'new-hot', 85)
    const subscriberId = await addSubscriber(
      env,
      'follower@example.com',
      'instant',
    )
    await env.t.run(async (ctx) => {
      await ctx.db.insert('emailDeliveries', {
        idempotencyKey: `instant:${subscriberId}:${old}`,
        subscriberId,
        kind: 'instant_alert',
        receiptIds: [old],
        status: 'queued',
        createdAt: 0,
        updatedAt: 0,
      })
    })

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    await flush(env.t)
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe('New receipt: Headline new-hot')
    expect(sent[0].text).not.toContain('Headline already-sent')
  })

  test('a follower by place and by tracker gets each receipt once', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    const trackerId = await env.t.run(
      async (ctx) =>
        await ctx.db.insert('trackers', {
          slug: 'rapides-taxes',
          title: 'Rapides taxes',
          jurisdictionSlug: 'rapides-parish',
          category: 'taxes_fees',
          summaryPlainEnglish: 'Taxes.',
          totalDollarsLabel: 'No running total yet',
          statusLabel: 'Watching for new records',
          updatedAt: 0,
        }),
    )
    const first = await addReceipt(env, 'hot-a', 90)
    const second = await addReceipt(env, 'hot-b', 85)
    await env.t.run(async (ctx) => {
      for (const id of [first, second]) {
        await ctx.db.patch('receipts', id, { trackerIds: [trackerId] })
      }
    })
    const subscriberId = await addSubscriber(
      env,
      'follower@example.com',
      'instant',
    )
    await env.t.run(async (ctx) => {
      await ctx.db.insert('follows', {
        subscriberId,
        targetType: 'tracker',
        targetKey: 'rapides-taxes',
        cadence: 'instant',
        createdAt: 0,
        updatedAt: 0,
      })
    })

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    await flush(env.t)
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe('2 new receipts: Headline hot-a')
    const text = sent[0].text
    expect(text.split('Headline hot-a').length - 1).toBe(1)
    expect(text.split('Headline hot-b').length - 1).toBe(1)
  })

  test('past 10 receipts, the rest wait for a later email', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    for (let i = 0; i < 12; i += 1) {
      await addReceipt(env, `hot-${i}`, 80 + i)
    }
    await addSubscriber(env, 'follower@example.com', 'instant')

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 2, skipped: 0 })
    await flush(env.t)
    expect(sent.map((mail) => mail.subject)).toEqual([
      '10 new receipts: Headline hot-11',
      '2 new receipts: Headline hot-1',
    ])
  })

  test('links, the manage link, and the logo use PUBLIC_SITE_URL', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com')
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'hot-tax', 85)
    await addSubscriber(env, 'follower@example.com', 'instant')

    await env.t.action(internal.email.alertRuns.sendInstantAlerts, {})
    await flush(env.t)
    const [mail] = sent
    expect(mail.text).toContain('https://www.publicparish.com/receipt/hot-tax')
    expect(mail.text).toMatch(
      /https:\/\/www\.publicparish\.com\/email\/manage\/[\w-]{20,}/,
    )
    expect(mail.html).toContain(
      'https://www.publicparish.com/brand/pelican-email.png',
    )
    expect(mail.text + mail.html).not.toContain(SITE)
  })

  test('an all-Louisiana follower gets hot receipts once and merges overlapping follows', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'hot-rapides', 90)
    const subscriberId = await addSubscriber(
      env,
      'everywhere@example.com',
      'instant',
    )
    await env.t.run(async (ctx) => {
      await ctx.db.insert('follows', {
        subscriberId,
        targetType: 'jurisdiction',
        targetKey: 'all',
        cadence: 'instant',
        createdAt: 0,
        updatedAt: 0,
      })
    })
    const allOnlyEncrypted = await encryptAddress('allonly@example.com')
    await env.t.run(async (ctx) => {
      const id = await ctx.db.insert('emailSubscribers', {
        addressHash: 'allonly@example.com',
        encryptedAddress: allOnlyEncrypted,
        encryptionVersion: 1,
        state: 'verified',
        createdAt: 0,
        updatedAt: 0,
      })
      await ctx.db.insert('follows', {
        subscriberId: id,
        targetType: 'jurisdiction',
        targetKey: 'all',
        cadence: 'instant',
        createdAt: 0,
        updatedAt: 0,
      })
    })

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 2, skipped: 0 })
    await flush(env.t)
    expect(sent).toHaveLength(2)
    expect(sent.map((mail) => mail.to).sort()).toEqual([
      'allonly@example.com',
      'everywhere@example.com',
    ])
  })

  test('stale historical agendas older than 14 days do not trigger instant alerts', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    const oldDocId = await env.t.run(
      async (ctx) =>
        await ctx.db.insert('sourceDocuments', {
          sourceId: env.sourceId,
          url: 'https://rppj.com/old-agenda.pdf',
          title: 'Old Agenda',
          contentHash: 'old-hash',
          extractedText: 'old text',
          extractedTextTruncated: false,
          publishedDate: '2020-01-15',
          fetchedAt: Date.now(),
          status: 'extracted',
        }),
    )
    await env.t.run(
      async (ctx) =>
        await ctx.db.insert('receipts', {
          slug: 'stale-backfill-tax',
          sourceId: env.sourceId,
          documentId: oldDocId,
          jurisdictionSlug: 'rapides-parish',
          category: 'taxes_fees',
          headline: 'Old historical tax vote',
          tldrBullets: ['Historical record.'],
          moneyImpact: { summary: '$2M' },
          status: 'approved',
          nextDeadline: {},
          citizenHeatScore: 92,
          heatSignals: ['tax_or_millage_increase'],
          heatReason: 'Tax.',
          heatModelScore: 92,
          citations: [
            {
              quote: 'q',
              pageOrSection: 'Page 1',
              url: 'https://rppj.com/old-agenda.pdf',
            },
          ],
          trackerIds: [],
          videoBrief: { hook: 'h', beats: [] },
          filmedStatus: 'unfilmed',
          reviewState: 'verified',
          extractionModel: 'google/gemini-4-neon',
          promptVersions: { extraction: 'x', review: 'y' },
          publishedAt: Date.now(),
          searchText: 'stale-backfill-tax',
        }),
    )
    await addSubscriber(env, 'follower@example.com', 'both')

    expect(
      await env.t.action(internal.email.alertRuns.sendInstantAlerts, {}),
    ).toEqual({ sent: 0, skipped: 0 })
    // Still included in the Monday weekly roundup.
    expect(
      await env.t.action(internal.email.alertRuns.sendWeeklyRoundups, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    await flush(env.t)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('Old historical tax vote')
  })

  test('paginates all-Louisiana followers past one 50-row page even when page 1 is already sent', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    const hotId = await addReceipt(env, 'big-statewide', 92)
    const encrypted = await encryptAddress('reader@example.com')
    // Seed 55 'all' subscribers and mark the first 50 already delivered so
    // page 1 produces 0 jobs and must still advance cursor to reach #51-#55.
    await env.t.run(async (ctx) => {
      for (let i = 0; i < 55; i += 1) {
        const subscriberId = await ctx.db.insert('emailSubscribers', {
          addressHash: `all-${i}`,
          encryptedAddress: encrypted,
          encryptionVersion: 1,
          state: 'verified',
          createdAt: i,
          updatedAt: i,
        })
        await ctx.db.insert('follows', {
          subscriberId,
          targetType: 'jurisdiction',
          targetKey: 'all',
          cadence: 'instant',
          createdAt: i,
          updatedAt: i,
        })
        if (i < 50) {
          await ctx.db.insert('emailDeliveries', {
            idempotencyKey: `instant:${subscriberId}:${hotId}`,
            subscriberId,
            kind: 'instant_alert',
            receiptIds: [hotId],
            status: 'queued',
            createdAt: 0,
            updatedAt: 0,
          })
        }
      }
    })

    const result = await env.t.action(
      internal.email.alertRuns.sendInstantAlerts,
      {},
    )
    await flush(env.t)
    expect(result).toEqual({ sent: 5, skipped: 0 })
    expect(sent).toHaveLength(5)
  })
})

describe('weekly roundup', () => {
  test('lists the week, hottest first, and sends once per week', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'warm', 60)
    await addReceipt(env, 'hot', 90)
    await addReceipt(env, 'old', 99, Date.now() - 8 * 24 * 60 * 60 * 1000)
    await addSubscriber(env, 'weekly@example.com', 'weekly')

    expect(
      await env.t.action(internal.email.alertRuns.sendWeeklyRoundups, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    expect(
      await env.t.action(internal.email.alertRuns.sendWeeklyRoundups, {}),
    ).toEqual({ sent: 0, skipped: 0 })
    await flush(env.t)

    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe('Your Public Parish week: 2 new receipts')
    const text = sent[0].text
    expect(text.indexOf('Headline hot')).toBeLessThan(
      text.indexOf('Headline warm'),
    )
    expect(text).not.toContain('Headline old')
    expect(text).toContain(`${SITE}/receipt/hot`)
    expect(text).toContain(
      'Reply with your question and the headline of the record you mean.',
    )
  })

  test('a both follower gets the roundup, and an instant-only one does not', async () => {
    const sent = stubAgentMail()
    const env = await setup()
    await addReceipt(env, 'warm', 60)
    await addSubscriber(env, 'both@example.com', 'both')
    await addSubscriber(env, 'instant@example.com', 'instant')

    expect(
      await env.t.action(internal.email.alertRuns.sendWeeklyRoundups, {}),
    ).toEqual({ sent: 1, skipped: 0 })
    await flush(env.t)
    expect(sent.map((mail) => mail.to)).toEqual(['both@example.com'])
  })
})

describe('receipt links', () => {
  test('point at PUBLIC_SITE_URL when it is set, else at the deployment', () => {
    vi.stubEnv('PUBLIC_SITE_URL', '')
    expect(receiptUrl(SITE, 'a b')).toBe(`${SITE}/receipt/a%20b`)
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www.publicparish.com/')
    expect(receiptUrl(SITE, 'a')).toBe('https://www.publicparish.com/receipt/a')
    expect(manageUrl(SITE, 'tok')).toBe(
      'https://www.publicparish.com/email/manage/tok',
    )
    expect(publicSiteBase(SITE)).toBe('https://www.publicparish.com')
  })
})

describe('dated notices', () => {
  const beforeMidnight = Date.parse('2026-12-17T05:59:59.999Z')
  const afterMidnight = beforeMidnight + 1

  test.each([
    ['2026-03-09T04:59:59.999Z', '2026-03-02'],
    ['2026-03-09T05:00Z', '2026-03-09'],
    ['2026-11-02T05:59:59.999Z', '2026-10-26'],
    ['2026-11-02T06:00Z', '2026-11-02'],
  ])('weekly keys change on Monday in Chicago at %s', (when, week) => {
    expect(weekKeyFor(Date.parse(when))).toBe(week)
  })

  test('tracker-only and statewide followers skip late imports before ranking', async () => {
    vi.setSystemTime(afterMidnight)
    const env = await setup()
    const now = afterMidnight
    const weekKey = '2026-12-14'
    const late = await addReceipt(env, 'late', 100)
    const current = await addReceipt(env, 'current', 80)
    const trackerSubscriber = await addSubscriber(
      env,
      'tracker@example.com',
      'both',
    )
    const statewideSubscriber = await addSubscriber(
      env,
      'all@example.com',
      'both',
    )
    await env.t.run(async (ctx) => {
      const trackerId = await ctx.db.insert('trackers', {
        slug: 'rapides-taxes',
        title: 'Rapides taxes',
        jurisdictionSlug: 'rapides-parish',
        category: 'taxes_fees',
        summaryPlainEnglish: 'Taxes.',
        totalDollarsLabel: '$43M',
        statusLabel: 'Latest: Vote coming',
        updatedAt: now,
      })
      for (const receiptId of [late, current]) {
        await ctx.db.patch('receipts', receiptId, { trackerIds: [trackerId] })
        await ctx.db.insert('trackerReceipts', {
          trackerId,
          receiptId,
          publishedAt: now,
        })
      }
      await ctx.db.patch('receipts', late, {
        nextDeadline: { date: '2026-12-16', action: 'Speak tonight' },
      })
      for (const follow of await ctx.db.query('follows').take(2)) {
        await ctx.db.patch(
          'follows',
          follow._id,
          follow.subscriberId === trackerSubscriber
            ? { targetType: 'tracker', targetKey: 'rapides-taxes' }
            : { targetType: 'jurisdiction', targetKey: 'all' },
        )
      }
    })
    for (const phase of ['targeted', 'all_both'] as const) {
      for (const plan of [
        await env.t.query(internal.email.alerts.instantPlan, { now, phase }),
        await env.t.query(internal.email.alerts.weeklyPlan, {
          now,
          weekKey,
          phase,
        }),
      ]) {
        expect(plan.jobs).toMatchObject([
          {
            subscriberId:
              phase === 'targeted' ? trackerSubscriber : statewideSubscriber,
            deliveries: [{ receiptIds: [current] }],
            receipts: [{ slug: 'current' }],
          },
        ])
        expect(JSON.stringify(plan.jobs)).not.toMatch(/Speak tonight|\$43M/)
      }
    }
  })

  test('a notice stays current for its whole Chicago day, then drops out of both plans', async () => {
    vi.setSystemTime(beforeMidnight)
    const env = await setup()
    const id = await addReceipt(env, 'board-vote', 95)
    await addSubscriber(env, 'follower@example.com', 'both')
    const instant = internal.email.alerts.instantPlan
    const weekly = internal.email.alerts.weeklyPlan
    const now = beforeMidnight
    const weekKey = '2026-12-14'
    for (const plan of [
      await env.t.query(instant, { now }),
      await env.t.query(weekly, { now, weekKey }),
    ]) {
      expect(plan.jobs[0]?.receipts[0].status).toBe(
        'Vote coming · Dec. 16, 2026',
      )
    }
    for (const plan of [
      await env.t.query(instant, { now, asOf: afterMidnight }),
      await env.t.query(weekly, { now, weekKey, asOf: afterMidnight }),
    ]) {
      expect(plan.jobs).toEqual([])
    }
    expect(await env.t.run((ctx) => ctx.db.get('receipts', id))).toMatchObject({
      status: 'upcoming_vote',
      nextDeadline: { date: '2026-12-16' },
    })
  })

  test.each(['instant_alert', 'weekly_roundup'] as const)(
    '%s drops an expired item from a held batch and keeps the other delivery key',
    async (kind) => {
      vi.setSystemTime(beforeMidnight)
      const sent = stubAgentMail()
      const env = await setup()
      const now = beforeMidnight
      const subscriberId = await addSubscriber(env, 'test@example.com', 'both')
      const expired = await addReceipt(env, 'expired', 95)
      const valid = await addReceipt(env, 'current', 85)
      await env.t.run(async (ctx) => {
        await ctx.db.patch('receipts', expired, {
          nextDeadline: { date: '2026-12-16', action: 'Speak tonight' },
        })
        await ctx.db.patch('receipts', valid, {
          nextDeadline: { date: '2026-12-17', action: 'Budget hearing' },
        })
      })
      const plan =
        kind === 'instant_alert'
          ? await env.t.query(internal.email.alerts.instantPlan, { now })
          : await env.t.query(internal.email.alerts.weeklyPlan, {
              now,
              weekKey: '2026-12-14',
            })
      expect(plan.jobs[0].receipts).toHaveLength(2)
      vi.setSystemTime(afterMidnight)
      const args = {
        kind,
        subscriberId,
        deliveries: plan.jobs[0].deliveries,
        recipient: 'test@example.com',
        managementTokenHash: 'hash',
        managementToken: 'synthetic',
      }
      expect(await env.t.mutation(internal.email.alerts.deliver, args)).toBe(
        true,
      )
      const queued = await env.t.run((ctx) =>
        ctx.db.query('emailDeliveries').take(3),
      )
      expect(queued).toMatchObject([{ receiptIds: [valid], status: 'queued' }])
      expect(await env.t.mutation(internal.email.alerts.deliver, args)).toBe(
        false,
      )
      expect(
        await env.t.run((ctx) => ctx.db.query('emailDeliveries').take(3)),
      ).toEqual(queued)
      await flush(env.t)
      expect(sent).toHaveLength(1)
      for (const body of [sent[0].html, sent[0].text]) {
        expect(body).not.toMatch(/expired|Speak tonight/)
        expect(body).toContain('Dec. 17, 2026')
        expect(body).toContain('Budget hearing')
        expect(body).toContain('/receipt/current#correction')
      }
    },
  )

  test('an all-expired held batch never enqueues or rotates the management token', async () => {
    vi.setSystemTime(beforeMidnight)
    const env = await setup()
    const subscriberId = await addSubscriber(env, 'test@example.com', 'both')
    await addReceipt(env, 'expired', 95)
    const plan = await env.t.query(internal.email.alerts.instantPlan, {
      now: beforeMidnight,
    })
    vi.setSystemTime(afterMidnight)
    const ok = await env.t.mutation(internal.email.alerts.deliver, {
      kind: 'instant_alert',
      subscriberId,
      deliveries: plan.jobs[0].deliveries,
      recipient: 'test@example.com',
      managementTokenHash: 'hash',
      managementToken: 'synthetic',
    })
    expect(ok).toBe(false)
    expect(
      await env.t.run((ctx) => ctx.db.query('emailDeliveries').first()),
    ).toBeNull()
    expect(
      (await env.t.run((ctx) => ctx.db.get('emailSubscribers', subscriberId)))
        ?.managementTokenHash,
    ).toBeUndefined()
  })

  test('late or undated notices are held, while a decision keeps its own status', async () => {
    vi.setSystemTime(afterMidnight)
    const env = await setup()
    await addSubscriber(env, 'test@example.com', 'both')
    const late = await addReceipt(env, 'late', 91)
    const missing = await addReceipt(env, 'missing', 99)
    const decision = await addReceipt(env, 'approved', 81)
    await env.t.run(async (ctx) => {
      const expired = { date: '2026-12-16', action: 'Speak tonight' }
      await ctx.db.patch('receipts', late, {
        status: 'proposed',
        nextDeadline: expired,
      })
      await ctx.db.patch('receipts', missing, {
        nextDeadline: { action: 'Vote soon' },
      })
      await ctx.db.patch('receipts', decision, {
        status: 'approved',
        nextDeadline: expired,
        tldrBullets: ['Speak tonight'],
        moneyImpact: { summary: 'Speak tonight' },
      })
    })
    const now = afterMidnight
    for (const plan of [
      await env.t.query(internal.email.alerts.instantPlan, { now }),
      await env.t.query(internal.email.alerts.weeklyPlan, {
        now,
        weekKey: '2026-12-14',
      }),
    ]) {
      expect(plan.jobs[0].receipts).toMatchObject([
        { slug: 'approved', status: expect.stringMatching(/^Approved/) },
      ])
      expect(JSON.stringify(plan.jobs[0].receipts)).not.toMatch(
        /Speak tonight|Vote soon|Vote coming/,
      )
    }
  })
})
