import type { OutboundId } from '@agentmail/convex'
import agentmailTest from '@agentmail/convex/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { agentmail } from '../email/agentmail'
import {
  encryptAddress,
  hashAccessToken,
  hashAddress,
  normalizeEmail,
} from '../email/secrets'
import { consent } from '../pipeline/liveDeliveryConsent'
import schema from '../schema'
import { modules } from '../test.setup'
import type { JurisdictionSlug, MatterChange } from '../validators'
import { ALL_JURISDICTIONS_KEY } from '../validators'
import type { V3EventKind, V3MatterState } from './validators'

const HMAC_KEY = btoa(String.fromCharCode(...new Uint8Array(32)))
const AES_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
const SITE = 'https://test-deployment.convex.site'
const TODAY = '2026-12-21' // Monday
const NOW = Date.parse('2026-12-21T14:00:00Z')

type SentMail = {
  to: unknown
  subject: string
  text: string
  html: string
  labels?: string[]
}

function stubAgentMail() {
  const sent: SentMail[] = []
  let seq = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      seq += 1
      sent.push(JSON.parse(String(init?.body)) as SentMail)
      return Response.json({
        message_id: `msg-${seq}`,
        thread_id: `thread-${seq}`,
      })
    }),
  )
  return sent
}

type TestHarness = ReturnType<typeof setupHarness>

function setupHarness() {
  const t = convexTest(schema, modules)
  agentmailTest.register(t)
  return t
}

async function flush(t: TestHarness) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

async function setCutover(
  t: TestHarness,
  readerMode: 'v2' | 'v3',
  alertsMode: 'paused' | 'v3_live',
) {
  await t.mutation(internal.v3.public.setCutoverConfigInternal, {
    readerMode,
    alertsMode,
  })
}

async function addSubscriber(
  t: TestHarness,
  address: string,
  options: {
    state?: 'verified' | 'unsubscribed' | 'pending'
    unsubscribedAt?: number
    managementTokenHash?: string
    follows?: Array<
      | {
          targetType: 'jurisdiction' | 'tracker'
          targetKey: string
          cadence: 'instant' | 'weekly' | 'both'
        }
      | {
          targetType: 'matter'
          targetKey: string
          question: string
          changes: Array<MatterChange>
          cadence: 'instant' | 'weekly' | 'both'
        }
    >
  } = {},
): Promise<{ subscriberId: Id<'emailSubscribers'>; addressHash: string }> {
  const normalized = normalizeEmail(address)
  const [encryptedAddress, addressHash] = await Promise.all([
    encryptAddress(normalized),
    hashAddress(normalized),
  ])
  const state = options.state ?? 'verified'
  const subscriberId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('emailSubscribers', {
      addressHash,
      encryptedAddress,
      encryptionVersion: 1,
      state,
      verifiedAt: state === 'verified' ? NOW - 86_400_000 : undefined,
      unsubscribedAt:
        options.unsubscribedAt ??
        (state === 'unsubscribed' ? NOW - 10_000 : undefined),
      managementTokenHash: options.managementTokenHash,
      managementTokenExpiresAt: options.managementTokenHash
        ? NOW + 86_400_000
        : undefined,
      createdAt: NOW - 86_400_000,
      updatedAt: NOW - 10_000,
    })
    for (const follow of options.follows ?? []) {
      if (follow.targetType === 'matter') {
        await ctx.db.insert('follows', {
          subscriberId: id,
          targetType: 'matter',
          targetKey: follow.targetKey,
          question: follow.question,
          changes: follow.changes,
          cadence: follow.cadence,
          createdAt: NOW - 86_400_000,
          updatedAt: NOW - 86_400_000,
        })
      } else {
        await ctx.db.insert('follows', {
          subscriberId: id,
          targetType: follow.targetType,
          targetKey: follow.targetKey,
          cadence: follow.cadence,
          createdAt: NOW - 86_400_000,
          updatedAt: NOW - 86_400_000,
        })
      }
    }
    return id
  })
  return { subscriberId, addressHash }
}

async function addV3MatterWithEvent(
  t: TestHarness,
  overrides: {
    matterKey: string
    slug: string
    title: string
    plainSummary?: string
    jurisdictionSlug?: JurisdictionSlug
    state?: V3MatterState
    scheduledDay?: string
    alertEligible?: boolean
    priorityScore?: number
    trackerSlugs?: Array<string>
    eventKind?: V3EventKind
    eventDay?: string
    publishedAt?: number
    citationUrl?: string
    withEvent?: boolean
  },
): Promise<{
  matterId: Id<'v3Matters'>
  eventId?: Id<'v3MatterEvents'>
}> {
  return await t.run(async (ctx) => {
    const jurisdictionSlug = overrides.jurisdictionSlug ?? 'lafayette-parish'
    const publishedAt = overrides.publishedAt ?? NOW
    const matterId = await ctx.db.insert('v3Matters', {
      matterKey: overrides.matterKey,
      slug: overrides.slug,
      bodySlug: jurisdictionSlug,
      jurisdictionSlug,
      category: 'contracts_spending',
      title: overrides.title,
      plainSummary:
        overrides.plainSummary ?? `Summary for ${overrides.title}.`,
      state: overrides.state ?? 'upcoming',
      anchorType: 'ordinance',
      anchorValue: 'ORD-2026-10',
      scheduledDay:
        overrides.scheduledDay ??
        ((overrides.state ?? 'upcoming') === 'upcoming'
          ? '2026-12-23'
          : undefined),
      latestEventDay: overrides.eventDay ?? TODAY,
      sourceBasis: 'official_record',
      priorityScore: overrides.priorityScore ?? 85,
      priorityRationale: 'High-impact local decision.',
      alertEligible: overrides.alertEligible ?? true,
      checkedSources: [],
      lastCheckedAt: publishedAt,
      trackerSlugs: overrides.trackerSlugs ?? [],
      legacyReceiptSlugs: [],
      harnessVersion: 'v3.0.0',
      updatedAt: publishedAt,
      searchText: overrides.title,
    })

    if (overrides.withEvent === false) {
      return { matterId }
    }

    const docId = await ctx.db.insert('v3WorkerDocuments', {
      bodySlug: jurisdictionSlug,
      jurisdictionSlug,
      url:
        overrides.citationUrl ??
        `https://www.lafayettela.gov/records/${overrides.slug}.pdf`,
      title: `Official record for ${overrides.slug}`,
      contentHash: `hash-${overrides.slug}`,
      extractedText: `[[Page 1]]\n${overrides.title}`,
      docKind: 'minutes',
      archivedAt: publishedAt,
    })
    const attestationId = await ctx.db.insert('v3ReviewAttestations', {
      payloadHash: `payload-${overrides.slug}`,
      evidenceHash: `evidence-${overrides.slug}`,
      verdict: 'approved',
      reviewerProvider: 'anthropic',
      reviewerModel: 'claude-sonnet-4',
      matterLinkConfirmed: false,
      notes: 'Verified.',
      harnessVersion: 'v3.0.0',
      createdAt: publishedAt,
    })
    const eventId = await ctx.db.insert('v3MatterEvents', {
      matterId,
      matterKey: overrides.matterKey,
      eventKind: overrides.eventKind ?? 'hearing_scheduled',
      eventDay: overrides.eventDay ?? TODAY,
      headline: overrides.title,
      plainSummary:
        overrides.plainSummary ?? `Summary for ${overrides.title}.`,
      evidenceDocIds: [docId],
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: docId,
          contentHash: `hash-${overrides.slug}`,
          quote: overrides.title,
          locator: 'Page 1',
          url:
            overrides.citationUrl ??
            `https://www.lafayettela.gov/records/${overrides.slug}.pdf`,
          docKind: 'minutes',
        },
      ],
      visualBlocks: [],
      sourceBasis: 'official_record',
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'openrouter:deepseek',
      reviewerModel: 'claude-sonnet-4',
      reviewerProvider: 'anthropic',
      payloadHash: `payload-${overrides.slug}`,
      evidenceHash: `evidence-${overrides.slug}`,
      reviewAttestationId: attestationId,
      harnessVersion: 'v3.0.0',
      publishedAt,
    })
    await ctx.db.patch('v3Matters', matterId, { latestEventId: eventId })
    return { matterId, eventId }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', HMAC_KEY)
  vi.stubEnv('EMAIL_ENCRYPTION_KEY', AES_KEY)
  vi.stubEnv('AGENTMAIL_API_KEY', 'test-agentmail-key')
  vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'updates@example.com')
  vi.stubEnv('CONVEX_SITE_URL', SITE)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('V3 alerts pipeline', () => {
  test('1. Paused or missing cutover config returns skippedReason: paused with 0 AgentMail calls', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await addSubscriber(t, 'reader@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:paused-1',
      slug: 'lafayette-paused-1',
      title: 'Lafayette Council considers drainage millage',
    })

    // Missing v3CutoverConfig fails closed
    const missingRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(missingRes).toEqual({
      queued: 0,
      skipped: 0,
      failed: 0,
      eligibleMatters: 0,
      skippedReason: 'paused',
    })

    // Explicit alertsMode: 'paused' fails closed
    await setCutover(t, 'v3', 'paused')
    const pausedRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(pausedRes).toEqual({
      queued: 0,
      skipped: 0,
      failed: 0,
      eligibleMatters: 0,
      skippedReason: 'paused',
    })

    await flush(t)
    expect(sent).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(
      await t.run((ctx) => ctx.db.query('emailDeliveries').collect()),
    ).toHaveLength(0)
  })

  test('2. Instant alert invokes AgentMail with /matter/$slug, citation URL, Manage & Unsubscribe links, records outboundId, and rotates managementTokenHash', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const initialManageHash = await hashAccessToken('old-token-value-1234567890')
    const { subscriberId } = await addSubscriber(t, 'citizen@example.com', {
      managementTokenHash: initialManageHash,
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:drainage-2026',
      slug: 'lafayette-drainage-2026',
      title: 'Lafayette Council schedules $1.5M drainage vote',
      plainSummary:
        'Council will vote December 23 on a $1.5M drainage contract.',
      citationUrl: 'https://www.lafayettela.gov/records/drainage-2026.pdf',
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res).toEqual({
      queued: 1,
      skipped: 0,
      failed: 0,
      eligibleMatters: 1,
    })

    // Before AgentMail finishes HTTP send, emailDeliveries status is 'queued' (not 'sent')
    const deliveriesBeforeFlush = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').collect(),
    )
    expect(deliveriesBeforeFlush).toHaveLength(1)
    expect(deliveriesBeforeFlush[0].status).toBe('queued')
    expect(deliveriesBeforeFlush[0].outboundId).toBeTruthy()
    expect(deliveriesBeforeFlush[0].unsubscribeTokenHash).toBeTruthy()

    // Management token rotated
    const subAfter = await t.run((ctx) =>
      ctx.db.get('emailSubscribers', subscriberId),
    )
    expect(subAfter?.managementTokenHash).toBeTruthy()
    expect(subAfter?.managementTokenHash).not.toBe(initialManageHash)

    // Acknowledgement row created for V2/V3 reconciler
    const acks = await t.run((ctx) =>
      ctx.db.query('pipelineDeliveryAcknowledgements').collect(),
    )
    expect(acks).toHaveLength(1)
    expect(acks[0].outboundId).toBe(deliveriesBeforeFlush[0].outboundId)
    expect(acks[0].retired).toBe(false)

    // Flush scheduled AgentMail HTTP send and inspect payload + links.
    await flush(t)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('citizen@example.com')
    expect(sent[0].labels).toEqual(['public-parish', 'instant_alert', 'v3'])
    expect(sent[0].text).toContain(`${SITE}/matter/lafayette-drainage-2026`)
    expect(sent[0].html).toContain(
      `href="${SITE}/matter/lafayette-drainage-2026"`,
    )
    expect(sent[0].text).toContain(
      'Official record: https://www.lafayettela.gov/records/drainage-2026.pdf',
    )
    expect(sent[0].html).toContain(
      'href="https://www.lafayettela.gov/records/drainage-2026.pdf"',
    )

    const manageMatch = sent[0].text.match(
      new RegExp(`${SITE}/email/manage/([A-Za-z0-9_-]{43})`),
    )
    const unsubMatch = sent[0].text.match(
      new RegExp(`${SITE}/email/unsubscribe/([A-Za-z0-9_-]{43})`),
    )
    expect(manageMatch?.[1]).toBeTruthy()
    expect(unsubMatch?.[1]).toBeTruthy()
    expect(manageMatch?.[1]).not.toBe(unsubMatch?.[1])
    expect(sent[0].html).toContain('Manage alerts')
    expect(sent[0].html).toContain('Unsubscribe')

    // Confirm rotated managementTokenHash matched the emitted manage link token
    expect(subAfter?.managementTokenHash).toBe(
      await hashAccessToken(manageMatch![1]),
    )
    // Confirm one-click unsubscribe link works end-to-end
    expect(
      await t.mutation(api.email.management.unsubscribeFromDelivery, {
        token: unsubMatch![1],
      }),
    ).toBe(true)
    const unsubbed = await t.run((ctx) =>
      ctx.db.get('emailSubscribers', subscriberId),
    )
    expect(unsubbed?.state).toBe('unsubscribed')
  })

  test('3. Weekly roundup groups multiple matters into 1 digest, deduplicates by weekKey, and skips instant-only followers', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    await addSubscriber(t, 'weekly@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'weekly',
        },
      ],
    })
    await addSubscriber(t, 'both@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: ALL_JURISDICTIONS_KEY,
          cadence: 'both',
        },
      ],
    })
    await addSubscriber(t, 'instant-only@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })

    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:m-high',
      slug: 'lafayette-high',
      title: 'Lafayette approves $4M bridge repair',
      state: 'outcome_verified',
      priorityScore: 94,
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:m-mid',
      slug: 'lafayette-mid',
      title: 'Lafayette defers zoning amendment',
      state: 'deferred',
      priorityScore: 76,
    })

    const first = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(first).toEqual({
      queued: 2,
      skipped: 0,
      failed: 0,
      eligibleMatters: 2,
    })

    await flush(t)
    expect(sent).toHaveLength(2)
    const recipients = sent.map((m) => m.to).sort()
    expect(recipients).toEqual(['both@example.com', 'weekly@example.com'])
    for (const mail of sent) {
      expect(mail.subject).toBe('Your Public Parish week: 2 updates')
      expect(mail.labels).toEqual(['public-parish', 'weekly_roundup', 'v3'])
      expect(mail.text).toContain(`${SITE}/matter/lafayette-high`)
      expect(mail.text).toContain(`${SITE}/matter/lafayette-mid`)
      expect(mail.text.indexOf('Lafayette approves $4M bridge repair')).toBeLessThan(
        mail.text.indexOf('Lafayette defers zoning amendment'),
      )
    }

    // Same weekKey rerun sends 0 duplicates
    const second = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 60_000,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(second).toEqual({
      queued: 0,
      skipped: 0,
      failed: 0,
      eligibleMatters: 2,
    })
    expect(sent).toHaveLength(2)
  })

  test('4. Reconciliation transitions queued -> sent on AgentMail delivery, and suppresses + marks failed on bounce', async () => {
    stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const { subscriberId, addressHash } = await addSubscriber(
      t,
      'reconcile@example.com',
      {
        follows: [
          {
            targetType: 'jurisdiction',
            targetKey: 'lafayette-parish',
            cadence: 'instant',
          },
        ],
      },
    )
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:rec-1',
      slug: 'lafayette-rec-1',
      title: 'Lafayette schedules sewer rate hearing',
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res.queued).toBe(1)

    // Before nextAt (NOW + 60s), nothing is due yet.
    const notYetDue = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: NOW + 1_000 },
    )
    expect(notYetDue).toEqual({ checked: 0, updated: 0 })

    // Once due (NOW + 61s) before AgentMail finishes sending, status is still 'pending' -> does not mark sent
    const pendingAt = NOW + 61_000
    const beforeSend = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: pendingAt },
    )
    expect(beforeSend).toEqual({ checked: 1, updated: 0 })
    let delivery = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').unique(),
    )
    expect(delivery?.status).toBe('queued')

    // Flush AgentMail send -> component status becomes 'sent' -> next check (1h after pending) marks delivery 'sent'
    await flush(t)
    const sentCheckAt = pendingAt + 60 * 60_000
    const afterSend = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: sentCheckAt },
    )
    expect(afterSend).toEqual({ checked: 1, updated: 1 })
    delivery = await t.run((ctx) => ctx.db.query('emailDeliveries').unique())
    expect(delivery?.status).toBe('sent')

    // Late bounce reported by AgentMail at the 12h follow-up -> marks failed AND inserts pipelineDeliveryHolds
    const statusSpy = vi.spyOn(agentmail, 'status').mockResolvedValue({
      status: 'bounced',
      agentmailMessageId: 'msg-1',
      threadId: 'thread-1',
      errorMessage: '550 User unknown',
    })
    const afterBounce = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: sentCheckAt + 12 * 60 * 60_000 },
    )
    expect(afterBounce).toEqual({ checked: 1, updated: 1 })
    statusSpy.mockRestore()

    delivery = await t.run((ctx) => ctx.db.query('emailDeliveries').unique())
    expect(delivery?.status).toBe('failed')
    expect(delivery?.error).toContain('bounced')

    const hold = await t.run((ctx) =>
      ctx.db
        .query('pipelineDeliveryHolds')
        .withIndex('by_addressHash', (q) => q.eq('addressHash', addressHash))
        .unique(),
    )
    expect(hold).toMatchObject({
      subscriberId,
      addressHash,
      reason: 'bounced',
    })
  })

  test('5. Opt-outs (unsubscribed / unsubscribedAt) and pipelineDeliveryHolds receive ZERO emails', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    await addSubscriber(t, 'unsub@example.com', {
      state: 'unsubscribed',
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addSubscriber(t, 'unsub-at@example.com', {
      state: 'verified',
      unsubscribedAt: NOW - 5_000,
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    const held = await addSubscriber(t, 'held@example.com', {
      state: 'verified',
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('pipelineDeliveryHolds', {
        subscriberId: held.subscriberId,
        addressHash: held.addressHash,
        reason: 'complained',
        heldAt: NOW - 1_000,
      })
    })

    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:optout-1',
      slug: 'lafayette-optout-1',
      title: 'Lafayette votes on road resurfacing',
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res).toEqual({
      queued: 0,
      skipped: 0,
      failed: 0,
      eligibleMatters: 1,
    })

    await flush(t)
    expect(sent).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('6. Deduplication: second instant run on same event sends 0; new event on same matter DOES notify', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    await addSubscriber(t, 'dedupe@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    const { matterId } = await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:dedupe-1',
      slug: 'lafayette-dedupe-1',
      title: 'Lafayette introduces tax millage renewal',
      state: 'upcoming',
    })

    const run1 = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(run1.queued).toBe(1)
    await flush(t)
    expect(sent).toHaveLength(1)

    // Re-running on same event queues 0 duplicates
    const run2 = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 60_000,
      today: TODAY,
      cadence: 'instant',
    })
    expect(run2.queued).toBe(0)
    await flush(t)
    expect(sent).toHaveLength(1)

    // New event (verified outcome) on the same matter DOES notify
    await t.run(async (ctx) => {
      const docId = await ctx.db.insert('v3WorkerDocuments', {
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/dedupe-outcome.pdf',
        title: 'Minutes Dec 23',
        contentHash: 'hash-dedupe-outcome',
        extractedText: '[[Page 2]]\nMillage renewal adopted 5-0.',
        docKind: 'minutes',
        archivedAt: NOW + 120_000,
      })
      const attId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: 'payload-dedupe-2',
        evidenceHash: 'evidence-dedupe-2',
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: true,
        notes: 'Verified adoption.',
        harnessVersion: 'v3.0.0',
        createdAt: NOW + 120_000,
      })
      const event2Id = await ctx.db.insert('v3MatterEvents', {
        matterId,
        matterKey: 'lafayette-parish:dedupe-1',
        eventKind: 'adopted',
        eventDay: '2026-12-23',
        headline: 'Lafayette adopts tax millage renewal 5-0',
        plainSummary: 'Council adopted the millage renewal by a 5-0 vote.',
        evidenceDocIds: [docId],
        citations: [
          {
            id: 'cit-2',
            sourceDocumentId: docId,
            contentHash: 'hash-dedupe-outcome',
            quote: 'Millage renewal adopted 5-0.',
            locator: 'Page 2',
            url: 'https://www.lafayettela.gov/records/dedupe-outcome.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'openrouter:deepseek',
        reviewerModel: 'claude-sonnet-4',
        reviewerProvider: 'anthropic',
        payloadHash: 'payload-dedupe-2',
        evidenceHash: 'evidence-dedupe-2',
        reviewAttestationId: attId,
        harnessVersion: 'v3.0.0',
        publishedAt: NOW + 120_000,
      })
      await ctx.db.patch('v3Matters', matterId, {
        state: 'outcome_verified',
        latestEventId: event2Id,
        latestEventDay: '2026-12-23',
        updatedAt: NOW + 120_000,
      })
    })

    const run3 = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 180_000,
      today: TODAY,
      cadence: 'instant',
    })
    expect(run3.queued).toBe(1)
    await flush(t)
    expect(sent).toHaveLength(2)
    expect(sent[1].subject).toContain('Lafayette adopts tax millage renewal 5-0')
    expect(sent[1].text).toContain('Verified outcome')
  })

  test('7. Dev recipient guard on woozy-wren-227 blocks real emails, makes 0 AgentMail calls, and writes status: failed', async () => {
    const sent = stubAgentMail()
    vi.stubEnv('CONVEX_SITE_URL', 'https://woozy-wren-227.convex.site')
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const initialManageHash = await hashAccessToken('keep-existing-manage-token')
    const { subscriberId } = await addSubscriber(t, 'real-resident@gmail.com', {
      managementTokenHash: initialManageHash,
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:dev-guard-1',
      slug: 'lafayette-dev-guard-1',
      title: 'Lafayette drainage hearing',
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res).toEqual({
      queued: 0,
      skipped: 0,
      failed: 1,
      eligibleMatters: 1,
    })

    await flush(t)
    expect(sent).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()

    const deliveries = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').collect(),
    )
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0].status).toBe('failed')
    expect(deliveries[0].error).toBe(
      'This deployment does not mail that recipient.',
    )
    expect(deliveries[0].outboundId).toBeUndefined()

    // Management token was NOT rotated
    const sub = await t.run((ctx) =>
      ctx.db.get('emailSubscribers', subscriberId),
    )
    expect(sub?.managementTokenHash).toBe(initialManageHash)
  })

  test('8. Retry safety: AgentMail enqueue error rolls back transaction without rotating managementTokenHash or writing emailDeliveries, and subsequent run succeeds', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const originalManageHash = await hashAccessToken('stable-manage-token-12345')
    const { subscriberId } = await addSubscriber(t, 'retry@example.com', {
      managementTokenHash: originalManageHash,
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:retry-1',
      slug: 'lafayette-retry-1',
      title: 'Lafayette approves library roof contract',
    })

    // First attempt: AgentMail sendMessage throws
    const failSpy = vi
      .spyOn(agentmail, 'sendMessage')
      .mockRejectedValueOnce(new Error('AgentMail component unavailable'))

    const first = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(first).toEqual({
      queued: 0,
      skipped: 0,
      failed: 1,
      eligibleMatters: 1,
    })

    // Transaction rolled back: no emailDeliveries row and managementTokenHash untouched
    expect(
      await t.run((ctx) => ctx.db.query('emailDeliveries').collect()),
    ).toHaveLength(0)
    expect(
      (await t.run((ctx) => ctx.db.get('emailSubscribers', subscriberId)))
        ?.managementTokenHash,
    ).toBe(originalManageHash)
    failSpy.mockRestore()

    // Second attempt succeeds cleanly
    const second = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 30_000,
      today: TODAY,
      cadence: 'instant',
    })
    expect(second).toEqual({
      queued: 1,
      skipped: 0,
      failed: 0,
      eligibleMatters: 1,
    })

    const subAfter = await t.run((ctx) =>
      ctx.db.get('emailSubscribers', subscriberId),
    )
    expect(subAfter?.managementTokenHash).not.toBe(originalManageHash)

    await flush(t)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('retry@example.com')
  })

  test('9. Rollback (alertsMode: paused / readerMode: v2) immediately stops V3 sends', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const { subscriberId } = await addSubscriber(t, 'rollback@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    const { matterId } = await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:rollback-1',
      slug: 'lafayette-rollback-1',
      title: 'Lafayette drainage hearing before rollback',
    })

    // Plan succeeds while v3_live
    const plan = await t.query(internal.v3.alerts.planV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
      weekKey: TODAY,
    })
    expect(plan.jobs).toHaveLength(1)

    // Roll back BEFORE deliverV3Alert executes -> deliverV3Alert skips safely!
    await setCutover(t, 'v2', 'paused')
    expect(await t.query(internal.v3.alerts.isV3ReaderActive, {})).toBe(false)

    const tokenA = 'A'.repeat(43)
    const tokenB = 'B'.repeat(43)
    const deliverOutcome = await t.mutation(internal.v3.alerts.deliverV3Alert, {
      subscriberId,
      cadence: 'instant',
      deliveryKeys: plan.jobs[0].deliveryKeys,
      matterIds: [matterId],
      recipient: 'rollback@example.com',
      managementToken: tokenA,
      unsubscribeToken: tokenB,
      managementTokenHash: await hashAccessToken(tokenA),
      unsubscribeTokenHash: await hashAccessToken(tokenB),
      now: NOW + 1_000,
      today: TODAY,
    })
    expect(deliverOutcome).toEqual({ status: 'skipped', reason: 'paused' })

    // Dispatch also fails closed
    const dispatchRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 2_000,
      today: TODAY,
      cadence: 'instant',
    })
    expect(dispatchRes).toEqual({
      queued: 0,
      skipped: 0,
      failed: 0,
      eligibleMatters: 0,
      skippedReason: 'paused',
    })

    await flush(t)
    expect(sent).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('10. Matter follows honor changes (date/outcome/correction), never alert private states, and cap emails at 10 matters', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    // Matter follow watching only 'outcome' should NOT get 'upcoming'
    await addSubscriber(t, 'outcome-watcher@example.com', {
      follows: [
        {
          targetType: 'matter',
          targetKey: 'lafayette-parish:m-upcoming',
          question: 'Will the council approve the road bond?',
          changes: ['outcome'],
          cadence: 'instant',
        },
        {
          targetType: 'matter',
          targetKey: 'lafayette-parish:m-corrected',
          question: 'Did the vote tally change?',
          changes: ['correction'],
          cadence: 'instant',
        },
      ],
    })
    await addSubscriber(t, 'date-watcher@example.com', {
      follows: [
        {
          targetType: 'matter',
          targetKey: 'lafayette-parish:m-upcoming',
          question: 'Will the council approve the road bond?',
          changes: ['date'],
          cadence: 'instant',
        },
      ],
    })
    // Tracker follower gets up to 10 matters capped per email
    await addSubscriber(t, 'tracker-cap@example.com', {
      follows: [
        {
          targetType: 'tracker',
          targetKey: 'big-tracker',
          cadence: 'instant',
        },
      ],
    })

    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:m-upcoming',
      slug: 'lafayette-m-upcoming',
      title: 'Road bond hearing scheduled',
      state: 'upcoming',
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:m-corrected',
      slug: 'lafayette-m-corrected',
      title: 'Corrected vote tally on drainage ordinance',
      state: 'outcome_verified',
      eventKind: 'correction',
    })

    // Non-public states MUST NEVER alert even if alertEligible: true
    for (const hiddenState of [
      'awaiting_record',
      'record_missing',
      'in_committee',
    ] as const) {
      await addV3MatterWithEvent(t, {
        matterKey: `lafayette-parish:hidden-${hiddenState}`,
        slug: `lafayette-hidden-${hiddenState}`,
        title: `Hidden ${hiddenState}`,
        state: hiddenState,
        alertEligible: true,
        trackerSlugs: ['big-tracker'],
      })
    }

    // 12 eligible matters in 'big-tracker' -> capped to 10 in one email
    for (let i = 1; i <= 12; i += 1) {
      await addV3MatterWithEvent(t, {
        matterKey: `lafayette-parish:cap-${i}`,
        slug: `lafayette-cap-${i}`,
        title: `Capped item ${i}`,
        state: 'outcome_verified',
        priorityScore: 80 + i,
        trackerSlugs: ['big-tracker'],
      })
    }

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res.queued).toBe(3)
    await flush(t)

    const outcomeMail = sent.find((m) => m.to === 'outcome-watcher@example.com')
    expect(outcomeMail).toBeDefined()
    expect(outcomeMail!.subject).toContain('Correction:')
    expect(outcomeMail!.text).toContain('Corrected vote tally on drainage ordinance')
    expect(outcomeMail!.text).not.toContain('Road bond hearing scheduled')

    const dateMail = sent.find((m) => m.to === 'date-watcher@example.com')
    expect(dateMail).toBeDefined()
    expect(dateMail!.text).toContain('Road bond hearing scheduled')

    const capMail = sent.find((m) => m.to === 'tracker-cap@example.com')
    expect(capMail).toBeDefined()
    expect(capMail!.subject).toContain('10 updates:')
    expect(capMail!.text).not.toContain('Hidden awaiting_record')
    expect(capMail!.text).not.toContain('Hidden record_missing')
    expect(capMail!.text).not.toContain('Hidden in_committee')
    // Highest priority items (12 down to 3) included; lowest priority items (1, 2) excluded by 10-matter cap
    expect(capMail!.text).toContain('Capped item 12')
    expect(capMail!.text).not.toContain('Capped item 1\n')
    expect(capMail!.text).not.toContain('Capped item 2\n')

    // Also verify sendMessage rejects empty outboundId (sanity)
    expect(
      (
        await t.run((ctx) =>
          ctx.db
            .query('emailDeliveries')
            .collect(),
        )
      ).every((row) => Boolean(row.outboundId as OutboundId)),
    ).toBe(true)
  })

  test('11. Mutual exclusion: rejects readerMode=v2 + alertsMode=v3_live, fails closed in V3, and blocks legacy email/alerts:deliver during readerMode=v3', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()

    // setCutoverConfigInternal rejects invalid combination
    await expect(
      t.mutation(internal.v3.public.setCutoverConfigInternal, {
        readerMode: 'v2',
        alertsMode: 'v3_live',
      }),
    ).rejects.toThrow('alertsMode "v3_live" requires readerMode "v3"')

    const { subscriberId } = await addSubscriber(t, 'mutex@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:mutex-1',
      slug: 'lafayette-mutex-1',
      title: 'Lafayette drainage hearing',
    })

    // Even if DB somehow holds readerMode='v2' with alertsMode='v3_live', V3 fails closed
    await t.run(async (ctx) => {
      await ctx.db.insert('v3CutoverConfig', {
        key: 'default',
        readerMode: 'v2',
        alertsMode: 'v3_live',
        alertsEnabledAt: NOW,
        updatedAt: NOW,
      })
    })
    const v3DuringV2 = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(v3DuringV2).toMatchObject({ queued: 0, skippedReason: 'paused' })

    // Flip to readerMode='v3' -> legacy convex/email/alerts.ts:deliver returns false transactionally
    await setCutover(t, 'v3', 'paused')
    const receiptId = await t.run(async (ctx) => {
      const sourceId = await ctx.db.insert('sources', {
        slug: 'lafayette-parish',
        name: 'Lafayette Council',
        jurisdictionSlug: 'lafayette-parish',
        category: 'parish',
        rootUrl: 'https://www.lafayettela.gov',
        allowedHosts: ['www.lafayettela.gov'],
        adapterType: 'html',
        cadenceHours: 24,
        status: 'active',
      })
      const documentId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.lafayettela.gov/records/legacy-r1.pdf',
        title: 'Legacy Doc',
        contentHash: 'legacy-r1-hash',
        extractedText: '[[Page 1]]\nLegacy receipt text.',
        extractedTextTruncated: false,
        publishedDate: TODAY,
        fetchedAt: NOW,
        status: 'extracted',
      })
      return await ctx.db.insert('receipts', {
        slug: 'legacy-r1',
        sourceId,
        documentId,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Legacy receipt during V3',
        plainEnglishSummary: 'Should never send while readerMode=v3.',
        tldrBullets: ['Blocked during V3'],
        moneyImpact: { summary: '$1M', amountUsd: 1_000_000 },
        status: 'approved',
        nextDeadline: {},
        citizenHeatScore: 90,
        heatSignals: ['contract_over_100k'],
        heatReason: 'High value',
        heatModelScore: 90,
        citations: [
          {
            quote: 'Legacy receipt text.',
            pageOrSection: 'Page 1',
            url: 'https://www.lafayettela.gov/records/legacy-r1.pdf',
          },
        ],
        trackerIds: [],
        videoBrief: {
          hook: 'h',
          beats: [{ text: 'b', citationIndex: 0 }],
        },
        filmedStatus: 'unfilmed',
        reviewState: 'verified',
        extractionModel: 'google/gemini-4-neon',
        reviewModel: 'meta/muse-ember-1.1',
        promptVersions: { extraction: '1', review: '1' },
        publishedAt: NOW,
        searchText: 'Legacy receipt during V3',
      })
    })

    const legacyToken = 'L'.repeat(43)
    const legacyDelivered = await t.mutation(internal.email.alerts.deliver, {
      deliveries: [
        {
          idempotencyKey: `instant:${subscriberId}:${receiptId}`,
          receiptIds: [receiptId],
        },
      ],
      subscriberId,
      kind: 'instant_alert',
      recipient: 'mutex@example.com',
      managementToken: legacyToken,
      managementTokenHash: await hashAccessToken(legacyToken),
    })
    expect(legacyDelivered).toBe(false)
    await flush(t)
    expect(sent).toHaveLength(0)
  })

  test('12. Instant freshness windows prevent historical backfill bursts (pre-alertsEnabledAt, >2h old, or >14d stale) while fresh post-enable events send', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()

    await addSubscriber(t, 'fresh-instant@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })

    // Backfill event published 1 minute BEFORE v3_live is enabled
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:pre-enable',
      slug: 'lafayette-pre-enable',
      title: 'Historical backfill published before v3_live enabled',
      state: 'outcome_verified',
      eventDay: TODAY,
      publishedAt: NOW - 60_000,
    })

    // Enable v3_live at NOW (sets alertsEnabledAt = NOW)
    await setCutover(t, 'v3', 'v3_live')
    const cfg = await t.query(api.v3.public.getCutoverConfig, {})
    expect(cfg.alertsEnabledAt).toBe(NOW)

    // Historical event with eventDay > 14 days old (even if published now)
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:stale-day',
      slug: 'lafayette-stale-day',
      title: 'Old November minutes backfilled today',
      state: 'outcome_verified',
      eventDay: '2026-11-30',
      publishedAt: NOW + 1_000,
    })

    // Event published 3 hours before dispatch (outside 2h instant window)
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:older-than-2h',
      slug: 'lafayette-older-than-2h',
      title: 'Event published 3 hours ago',
      state: 'outcome_verified',
      eventDay: TODAY,
      publishedAt: NOW + 1_000,
    })

    // Fresh event published AFTER alertsEnabledAt and within 2h of dispatch
    const dispatchTime = NOW + 3 * 60 * 60 * 1000 + 60_000
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:fresh-post-enable',
      slug: 'lafayette-fresh-post-enable',
      title: 'Fresh post-enable drainage vote',
      state: 'outcome_verified',
      eventDay: TODAY,
      publishedAt: dispatchTime - 10 * 60 * 1000,
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: dispatchTime,
      today: TODAY,
      cadence: 'instant',
    })
    expect(res).toEqual({
      queued: 1,
      skipped: 0,
      failed: 0,
      eligibleMatters: 1,
    })
    await flush(t)
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toContain('Fresh post-enable drainage vote')
    expect(sent[0].text).not.toContain('Historical backfill')
    expect(sent[0].text).not.toContain('Old November minutes')
    expect(sent[0].text).not.toContain('Event published 3 hours ago')
  })

  test('13. Weekly roundup excludes unchanged resolved outcomes older than 7 days while keeping recent outcomes and upcoming 7-day hearings', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    await addSubscriber(t, 'weekly-fresh@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'weekly',
        },
      ],
    })

    const dayMs = 24 * 60 * 60 * 1000
    // Old resolved outcome (published 10 days ago) -> MUST NOT repeat on Monday
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:old-outcome',
      slug: 'lafayette-old-outcome',
      title: 'Old October road contract',
      state: 'outcome_verified',
      eventDay: '2026-12-10',
      publishedAt: NOW - 10 * dayMs,
    })

    // Recent resolved outcome (published 3 days ago) -> INCLUDED
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:recent-outcome',
      slug: 'lafayette-recent-outcome',
      title: 'Recent water plant contract',
      state: 'outcome_verified',
      eventDay: '2026-12-18',
      publishedAt: NOW - 3 * dayMs,
    })

    // Upcoming hearing within 7 days (even if published 10 days ago) -> INCLUDED
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:upcoming-hearing',
      slug: 'lafayette-upcoming-hearing',
      title: 'Upcoming budget hearing this Wednesday',
      state: 'upcoming',
      scheduledDay: '2026-12-23',
      eventDay: '2026-12-11',
      publishedAt: NOW - 10 * dayMs,
    })

    const res = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(res).toEqual({
      queued: 1,
      skipped: 0,
      failed: 0,
      eligibleMatters: 2,
    })
    await flush(t)
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('Recent water plant contract')
    expect(sent[0].text).toContain('Upcoming budget hearing this Wednesday')
    expect(sent[0].text).not.toContain('Old October road contract')

    // Confirm shared V2/V3 weekly key format weekly:<subscriberId>:<weekKey>
    const delivery = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').unique(),
    )
    expect(delivery?.idempotencyKey).toMatch(/^weekly:.+:2026-12-21$/)
  })

  test('14. Transactional follow removal skips delivery, continuation paginates >limit subscribers, and weekly transient failure retries in 1 hour', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    // Part A: Follow removed between planning and deliverV3Alert -> skipped transactionally
    const { subscriberId: removedSubId } = await addSubscriber(
      t,
      'removed-follow@example.com',
      {
        follows: [
          {
            targetType: 'jurisdiction',
            targetKey: 'lafayette-parish',
            cadence: 'instant',
          },
        ],
      },
    )
    const { matterId } = await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:follow-check',
      slug: 'lafayette-follow-check',
      title: 'Lafayette drainage hearing for follow check',
    })

    const plan = await t.query(internal.v3.alerts.planV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
      weekKey: TODAY,
    })
    expect(plan.jobs).toHaveLength(1)

    // Delete the subscriber's follow before deliverV3Alert executes
    await t.run(async (ctx) => {
      const follows = await ctx.db
        .query('follows')
        .withIndex('by_subscriberId_and_targetType_and_targetKey', (q) =>
          q.eq('subscriberId', removedSubId),
        )
        .collect()
      for (const f of follows) {
        await ctx.db.delete('follows', f._id)
      }
    })

    const tok1 = 'C'.repeat(43)
    const tok2 = 'D'.repeat(43)
    const skippedRes = await t.mutation(internal.v3.alerts.deliverV3Alert, {
      subscriberId: removedSubId,
      cadence: 'instant',
      deliveryKeys: plan.jobs[0].deliveryKeys,
      matterIds: [matterId],
      recipient: 'removed-follow@example.com',
      managementToken: tok1,
      unsubscribeToken: tok2,
      managementTokenHash: await hashAccessToken(tok1),
      unsubscribeTokenHash: await hashAccessToken(tok2),
      now: NOW + 1_000,
      today: TODAY,
    })
    expect(skippedRes).toEqual({ status: 'skipped', reason: 'no_matching_follow' })
    await flush(t)
    expect(sent).toHaveLength(0)

    // Part B: Pagination continuation delivers all 5 subscribers when limit=2
    for (let i = 1; i <= 5; i += 1) {
      await addSubscriber(t, `batch-${i}@example.com`, {
        follows: [
          {
            targetType: 'jurisdiction',
            targetKey: 'lafayette-parish',
            cadence: 'instant',
          },
        ],
      })
    }
    const batch0 = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
      limit: 2,
    })
    expect(batch0.queued).toBe(2)
    await flush(t)
    expect(sent).toHaveLength(5)

    // Part C: Transient weekly Monday failure schedules 1-hour retry preserving weekKey and recovers
    await addSubscriber(t, 'weekly-retry@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'weekly',
        },
      ],
    })
    const failOnce = vi
      .spyOn(agentmail, 'sendMessage')
      .mockRejectedValueOnce(new Error('Transient AgentMail outage'))

    const weeklyFirst = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(weeklyFirst.failed).toBe(1)
    expect(weeklyFirst.queued).toBe(0)
    failOnce.mockRestore()

    // Flush timers -> 1-hour scheduled retry executes and succeeds!
    await flush(t)
    const weeklyMail = sent.find((m) => m.to === 'weekly-retry@example.com')
    expect(weeklyMail).toBeDefined()
    expect(weeklyMail!.subject).toContain('Your Public Parish week')

    // Part D: Intervening new event between plan and deliverV3Alert writes fresh event idempotency key
    const { subscriberId: freshKeySubId } = await addSubscriber(
      t,
      'fresh-key@example.com',
      {
        follows: [
          {
            targetType: 'jurisdiction',
            targetKey: 'rapides-parish',
            cadence: 'instant',
          },
        ],
      },
    )
    const { matterId: freshMatterId } = await addV3MatterWithEvent(t, {
      matterKey: 'rapides-parish:fresh-key-1',
      slug: 'rapides-fresh-key-1',
      jurisdictionSlug: 'rapides-parish',
      title: 'Rapides introduces drainage resolution',
      state: 'upcoming',
    })
    const stalePlan = await t.query(internal.v3.alerts.planV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
      weekKey: TODAY,
    })
    const freshKeyJob = stalePlan.jobs.find(
      (j) => j.subscriberId === freshKeySubId,
    )!
    expect(freshKeyJob).toBeDefined()

    // Intervening event updates latestEventId before deliverV3Alert executes
    const event2Id = await t.run(async (ctx) => {
      const docId = await ctx.db.insert('v3WorkerDocuments', {
        bodySlug: 'rapides-parish',
        jurisdictionSlug: 'rapides-parish',
        url: 'https://www.rppj.com/records/fresh-key-2.pdf',
        title: 'Rapides Minutes',
        contentHash: 'hash-fresh-key-2',
        extractedText: '[[Page 1]]\nRapides adopted the resolution 8-1.',
        docKind: 'minutes',
        archivedAt: NOW + 5_000,
      })
      const attId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: 'payload-fresh-key-2',
        evidenceHash: 'evidence-fresh-key-2',
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: true,
        notes: 'Verified.',
        harnessVersion: 'v3.0.0',
        createdAt: NOW + 5_000,
      })
      const evId = await ctx.db.insert('v3MatterEvents', {
        matterId: freshMatterId,
        matterKey: 'rapides-parish:fresh-key-1',
        eventKind: 'adopted',
        eventDay: TODAY,
        headline: 'Rapides adopts drainage resolution 8-1',
        plainSummary: 'Police Jury adopted the resolution 8-1.',
        evidenceDocIds: [docId],
        citations: [
          {
            id: 'cit-fk2',
            sourceDocumentId: docId,
            contentHash: 'hash-fresh-key-2',
            quote: 'Rapides adopted the resolution 8-1.',
            locator: 'Page 1',
            url: 'https://www.rppj.com/records/fresh-key-2.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'openrouter:deepseek',
        reviewerModel: 'claude-sonnet-4',
        reviewerProvider: 'anthropic',
        payloadHash: 'payload-fresh-key-2',
        evidenceHash: 'evidence-fresh-key-2',
        reviewAttestationId: attId,
        harnessVersion: 'v3.0.0',
        publishedAt: NOW + 5_000,
      })
      await ctx.db.patch('v3Matters', freshMatterId, {
        state: 'outcome_verified',
        latestEventId: evId,
        updatedAt: NOW + 5_000,
      })
      return evId
    })

    const tok3 = 'E'.repeat(43)
    const tok4 = 'F'.repeat(43)
    const freshOutcome = await t.mutation(internal.v3.alerts.deliverV3Alert, {
      subscriberId: freshKeySubId,
      cadence: 'instant',
      deliveryKeys: freshKeyJob.deliveryKeys, // stale event 1 key
      matterIds: [freshMatterId],
      recipient: 'fresh-key@example.com',
      managementToken: tok3,
      unsubscribeToken: tok4,
      managementTokenHash: await hashAccessToken(tok3),
      unsubscribeTokenHash: await hashAccessToken(tok4),
      now: NOW + 6_000,
      today: TODAY,
    })
    expect(freshOutcome.status).toBe('queued')

    const freshDeliveryRow = await t.run(async (ctx) =>
      ctx.db
        .query('emailDeliveries')
        .withIndex('by_idempotencyKey', (q) =>
          q.eq(
            'idempotencyKey',
            `v3:instant:${freshKeySubId}:rapides-parish:fresh-key-1:${event2Id}`,
          ),
        )
        .unique(),
    )
    expect(freshDeliveryRow).not.toBeNull()
    await flush(t)
  })

  test('15. Reconciler processes all due V2+V3 acks without starvation across 45 older V2 acks and retires missing-delivery acks', async () => {
    stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    // Seed 45 older due V2 acks (created earlier with earlier nextAt)
    const { subscriberId: v2SubId, addressHash: v2Hash } = await addSubscriber(
      t,
      'v2-bulk@example.com',
    )
    const statusSpy = vi.spyOn(agentmail, 'status').mockResolvedValue({
      status: 'sent',
      agentmailMessageId: 'msg-reconcile',
      threadId: 'thread-reconcile',
      errorMessage: null,
    })

    await t.run(async (ctx) => {
      for (let i = 0; i < 45; i += 1) {
        const deliveryId = await ctx.db.insert('emailDeliveries', {
          idempotencyKey: `released:instant:v2-box-${i}`,
          subscriberId: v2SubId,
          kind: 'instant_alert',
          receiptIds: [],
          outboundId: `out-v2-${i}`,
          status: 'queued',
          createdAt: NOW - 100_000 + i,
          updatedAt: NOW - 100_000 + i,
        })
        await ctx.db.insert('pipelineDeliveryAcknowledgements', {
          subscriberId: v2SubId,
          addressHash: v2Hash,
          deliveryId,
          outboundId: `out-v2-${i}`,
          nextAt: NOW - 50_000 + i,
          retired: false,
        })
      }
    })

    // Seed 1 orphaned ack whose emailDeliveries row was deleted
    const orphanAckId = await t.run(async (ctx) => {
      const tempDeliveryId = await ctx.db.insert('emailDeliveries', {
        idempotencyKey: 'v3:instant:orphan-temp',
        subscriberId: v2SubId,
        kind: 'instant_alert',
        receiptIds: [],
        outboundId: 'out-orphan',
        status: 'queued',
        createdAt: NOW - 60_000,
        updatedAt: NOW - 60_000,
      })
      const ackId = await ctx.db.insert('pipelineDeliveryAcknowledgements', {
        subscriberId: v2SubId,
        addressHash: v2Hash,
        deliveryId: tempDeliveryId,
        outboundId: 'out-orphan',
        nextAt: NOW - 60_000,
        retired: false,
      })
      await ctx.db.delete('emailDeliveries', tempDeliveryId)
      return ackId
    })

    // Now dispatch 1 real V3 alert (its ack has a LATER nextAt = NOW + 60_000)
    await addSubscriber(t, 'v3-starve-check@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:starve-1',
      slug: 'lafayette-starve-1',
      title: 'Lafayette reconciler starvation test',
    })
    const dispatched = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(dispatched.queued).toBe(1)

    // Reconcile at NOW + 65_000 -> continuation drains all 45 V2 acks + orphan ack + V3 ack
    const firstBatch = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: NOW + 65_000 },
    )
    expect(firstBatch.checked).toBe(40)
    await flush(t)
    statusSpy.mockRestore()

    // Orphan ack retired cleanly with nextAt cleared
    const orphanAck = await t.run((ctx) =>
      ctx.db.get('pipelineDeliveryAcknowledgements', orphanAckId),
    )
    expect(orphanAck?.retired).toBe(true)
    expect(orphanAck?.nextAt).toBeUndefined()

    // The V3 delivery transitioned cleanly from queued -> sent (NOT starved by 45 V2 acks!)
    const v3Delivery = await t.run(async (ctx) => {
      const all = await ctx.db.query('emailDeliveries').collect()
      return all.find((r) => r.idempotencyKey.startsWith('v3:instant:'))
    })
    expect(v3Delivery?.status).toBe('sent')
  })

  test('16. Rollback V3 -> V2 preserves liveDeliveryConsent for subscribers with V3 instant and shared weekly rows', async () => {
    stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    const { subscriberId } = await addSubscriber(t, 'rollback-v2@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'both',
        },
      ],
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:v2-compat-1',
      slug: 'lafayette-v2-compat-1',
      title: 'Lafayette drainage hearing before V2 rollback',
    })

    // Send BOTH a V3 instant alert and a V3 weekly roundup
    const instantRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(instantRes.queued).toBe(1)
    await flush(t)

    const weeklyRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 10_000,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(weeklyRes.queued).toBe(1)
    await flush(t)

    // Roll back to V2
    await setCutover(t, 'v2', 'paused')

    // Verify V2 liveDeliveryConsent.consent() succeeds cleanly AND records the shared weekly weekKey
    const permit = await t.run(async (ctx) => {
      const permitId = await ctx.db.insert('pipelineDeliveryPermits', {
        epoch: 1,
        generation: 'gen-v2',
        shadow: 'shadow-v2',
        liveFrom: NOW - 86_400_000,
        authorizedAt: NOW - 86_400_000,
        releaseApproval: 'rel-1',
        approval: 'app-1',
        shadowThrough: NOW - 86_400_000,
        shadowPass: 1,
      })
      return (await ctx.db.get('pipelineDeliveryPermits', permitId))!
    })

    const consentResult = await t.run(async (ctx) =>
      consent(ctx, permit, subscriberId, NOW + 20_000),
    )
    expect(consentResult).not.toBeNull()
    expect(consentResult!.reader.state).toBe('verified')
    expect(
      consentResult!.reader.delivered.some(
        (d) => d.timing === 'weekly' && d.weekKey === '2026-12-21',
      ),
    ).toBe(true)
  })

  test('17. Alert priority floors gate instant emails at >=80 and weekly roundups at >=65 (including upcoming hearings)', async () => {
    const sent = stubAgentMail()
    const t = setupHarness()
    await setCutover(t, 'v3', 'v3_live')

    await addSubscriber(t, 'instant-floor@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'instant',
        },
      ],
    })
    await addSubscriber(t, 'weekly-floor@example.com', {
      follows: [
        {
          targetType: 'jurisdiction',
          targetKey: 'lafayette-parish',
          cadence: 'weekly',
        },
      ],
    })

    // Below 65: excluded from BOTH instant and weekly (even if upcoming tomorrow or alertEligible=true)
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-low-upcoming',
      slug: 'lafayette-floor-low-upcoming',
      title: 'Low-priority single-lot variance tomorrow',
      state: 'upcoming',
      scheduledDay: '2026-12-22',
      priorityScore: 55,
      alertEligible: true,
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-low-outcome',
      slug: 'lafayette-floor-low-outcome',
      title: 'Low-priority routine fleet buy approved',
      state: 'outcome_verified',
      priorityScore: 60,
      alertEligible: true,
    })

    // 65..79: included in weekly roundup, excluded from instant alerts
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-mid-upcoming',
      slug: 'lafayette-floor-mid-upcoming',
      title: 'Mid-priority ordinance hearing tomorrow',
      state: 'upcoming',
      scheduledDay: '2026-12-22',
      priorityScore: 72,
      alertEligible: false,
    })
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-mid-outcome',
      slug: 'lafayette-floor-mid-outcome',
      title: 'Mid-priority public service contract approved',
      state: 'outcome_verified',
      priorityScore: 74,
      alertEligible: true,
    })

    // >= 80 but alertEligible=false upcoming hearing tomorrow: excluded from instant, included in weekly
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-high-ineligible-upcoming',
      slug: 'lafayette-floor-high-ineligible-upcoming',
      title: 'High-score upcoming hearing with alertEligible false',
      state: 'upcoming',
      scheduledDay: '2026-12-22',
      priorityScore: 84,
      alertEligible: false,
    })

    // >= 80 with alertEligible=true: included in BOTH instant and weekly
    await addV3MatterWithEvent(t, {
      matterKey: 'lafayette-parish:floor-high-outcome',
      slug: 'lafayette-floor-high-outcome',
      title: 'Major parish millage vote passed',
      state: 'outcome_verified',
      priorityScore: 86,
      alertEligible: true,
    })

    const instantRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(instantRes.queued).toBe(1)
    await flush(t)

    const instantMail = sent.find((m) => m.to === 'instant-floor@example.com')
    expect(instantMail).toBeDefined()
    expect(instantMail!.text).toContain('Major parish millage vote passed')
    expect(instantMail!.text).not.toContain('Low-priority')
    expect(instantMail!.text).not.toContain('Mid-priority')
    expect(instantMail!.text).not.toContain(
      'High-score upcoming hearing with alertEligible false',
    )

    const weeklyRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 10_000,
      today: TODAY,
      cadence: 'weekly',
      weekKey: '2026-12-21',
    })
    expect(weeklyRes.queued).toBe(1)
    await flush(t)

    const weeklyMail = sent.find((m) => m.to === 'weekly-floor@example.com')
    expect(weeklyMail).toBeDefined()
    expect(weeklyMail!.text).toContain('Major parish millage vote passed')
    expect(weeklyMail!.text).toContain(
      'High-score upcoming hearing with alertEligible false',
    )
    expect(weeklyMail!.text).toContain('Mid-priority public service contract approved')
    expect(weeklyMail!.text).toContain('Mid-priority ordinance hearing tomorrow')
    expect(weeklyMail!.text).not.toContain('Low-priority')
  })
})
