import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { modules } from '../../convex/test.setup'
import { computeEvidenceHash, computePayloadHash } from '../../convex/v3/hash'
import type { V3CandidatePayload } from '../../convex/v3/validators'
import { PARISH_SLUGS } from '../../convex/validators'

const NOW = Date.parse('2026-12-18T14:00:00Z')
const TODAY = '2026-12-18'

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}
type Harness = ReturnType<typeof setup>

async function seedAll64ParishBodies(t: Harness) {
  expect(PARISH_SLUGS).toHaveLength(64)
  await t.run(async (ctx) => {
    for (const parishSlug of PARISH_SLUGS) {
      const displayName = parishSlug
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ')
      await ctx.db.insert('v3Bodies', {
        slug: `${parishSlug}-council`,
        name: `${displayName} Governing Body`,
        jurisdictionSlug: parishSlug,
        category: 'parish',
        urls: [`https://${parishSlug}.la.gov/meetings`],
        outcomeSources: [
          {
            label: 'Official Minutes Portal',
            url: `https://${parishSlug}.la.gov/minutes`,
            kind: 'html',
          },
        ],
        checkIntervalHours: 12,
        expectedMinutesLagDays: 21,
        graceDays: 14,
        status: 'active',
      })
    }
  })
}

describe('Proof 4 — 64-Parish Fault, Lease Recovery & Cutover/Rollback Drill', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.stubEnv('ADMIN_EMAIL', 'owner@publicparish.invalid')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  test('seeds 64 parish bodies, dedupes identical doc hashes, enqueues amended PDFs, and survives hard worker crash with lease fencing', async () => {
    const t = setup()
    await seedAll64ParishBodies(t)

    const bodies = await t.query(api.v3.public.listBodies, { limit: 200 })
    expect(bodies).toHaveLength(64)
    expect(new Set(bodies.map((b) => b.jurisdictionSlug)).size).toBe(64)

    // 1. Enqueue 64-parish burst (1 doc per parish)
    const firstPassUrls: Array<{ bodySlug: string; url: string; text: string }> =
      []
    for (const parishSlug of PARISH_SLUGS) {
      const bodySlug = `${parishSlug}-council`
      const url = `https://${parishSlug}.la.gov/records/2026-12-18-agenda.pdf`
      const text = `[[Page 1]] ${bodySlug} regular session agenda for December 22, 2026 proposing $500,000 road maintenance.`
      firstPassUrls.push({ bodySlug, url, text })

      const archived = await t.mutation(
        internal.v3.watchers.archiveDiscoveredDocument,
        {
          bodySlug,
          url,
          title: `${bodySlug} Agenda`,
          extractedText: text,
          docKind: 'agenda',
          meetingDay: '2026-12-22',
          now: NOW,
        },
      )
      expect(archived.status).toBe('new')
      expect(archived.jobId).not.toBeNull()
    }

    // 2. Replay duplicate document hashes across all 64 parishes -> deduped to 0 new jobs
    for (const item of firstPassUrls) {
      const dup = await t.mutation(
        internal.v3.watchers.archiveDiscoveredDocument,
        {
          bodySlug: item.bodySlug,
          url: item.url,
          title: `${item.bodySlug} Agenda`,
          extractedText: item.text,
          docKind: 'agenda',
          meetingDay: '2026-12-22',
          now: NOW + 1_000,
        },
      )
      expect(dup.status).toBe('unchanged')
      expect(dup.jobId).toBeNull()
    }

    // Also verify direct enqueueSignal dedupes identical dedupeKey and preserves 1 job
    const directFirst = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'burst-dedupe-check:rapides-parish:hash-abc',
      jobType: 'scout_body',
      bodySlug: 'rapides-parish-council',
      priority: 40,
      harnessVersion: 'v3.0.0',
      payloadJson: JSON.stringify({ check: 1 }),
      today: TODAY,
      now: NOW,
    })
    const directReplay = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'burst-dedupe-check:rapides-parish:hash-abc',
      jobType: 'scout_body',
      bodySlug: 'rapides-parish-council',
      priority: 75,
      harnessVersion: 'v3.0.0',
      payloadJson: JSON.stringify({ check: 2 }),
      today: TODAY,
      now: NOW + 500,
    })
    expect(directFirst.enqueued).toBe(true)
    expect(directReplay.enqueued).toBe(false)
    expect(directReplay.deduped).toBe(true)
    expect(directReplay.jobId).toBe(directFirst.jobId)
    expect(directReplay.effectivePriority).toBe(75)

    // 3. Archive an AMENDED PDF at the exact same URL with a new contentHash -> new job IS enqueued
    const amendedTarget = firstPassUrls[0]
    const amendedRes = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: amendedTarget.bodySlug,
        url: amendedTarget.url,
        title: `${amendedTarget.bodySlug} Amended Agenda`,
        extractedText: `${amendedTarget.text}\nAddendum Item 2: Emergency $150,000 culvert repair added.`,
        docKind: 'agenda',
        meetingDay: '2026-12-22',
        now: NOW + 2_000,
      },
    )
    expect(amendedRes.status).toBe('amended')
    expect(amendedRes.jobId).not.toBeNull()

    // Total queue jobs should be 64 (parish burst) + 1 (direct deduped) + 1 (amended PDF) = 66
    const totalJobsBeforeClaim = await t.run(async (ctx) => {
      const jobs = await ctx.db.query('v3WorkQueue').collect()
      return jobs.length
    })
    expect(totalJobsBeforeClaim).toBe(66)

    // 4. dell-worker-1 claims all 66 jobs across batches (leaseMs = 30_000)
    const worker1Leases: Array<{
      jobId: (typeof amendedRes)['jobId']
      leaseToken: string
    }> = []
    for (;;) {
      const batch = await t.mutation(internal.v3.queue.claimLease, {
        leaseOwner: 'dell-worker-1',
        limit: 10,
        leaseMs: 30_000,
        now: NOW + 5_000,
      })
      if (batch.length === 0) break
      for (const job of batch) {
        worker1Leases.push({ jobId: job.jobId, leaseToken: job.leaseToken })
      }
    }
    expect(worker1Leases).toHaveLength(66)

    // 5. Simulate hard container crash of dell-worker-1: advance clock past leaseExpiresAt
    const afterCrashNow = NOW + 60_000

    // Stale heartbeat from crashed worker is rejected immediately
    const firstLease = worker1Leases[0]
    expect(firstLease.jobId).not.toBeNull()
    const staleHeartbeat = await t.mutation(internal.v3.queue.heartbeatLease, {
      jobId: firstLease.jobId!,
      leaseToken: firstLease.leaseToken,
      now: afterCrashNow,
    })
    expect(staleHeartbeat).toEqual({ ok: false, reason: 'lease_expired' })

    // 6. Run reclaimExpiredLeases -> all 66 expired leases return to queued (attempts: 1)
    const reclaimed = await t.mutation(
      internal.v3.queue.reclaimExpiredLeases,
      {
        now: afterCrashNow,
        limit: 100,
      },
    )
    expect(reclaimed).toEqual({ reclaimed: 66, dead: 0 })

    // 7. Lease fencing: zombie dell-worker-1 tries completeJob & failJob with stale leaseToken -> REJECTED
    const zombieComplete = await t.mutation(internal.v3.queue.completeJob, {
      jobId: firstLease.jobId!,
      leaseToken: firstLease.leaseToken,
      now: afterCrashNow + 1_000,
    })
    expect(zombieComplete).toEqual({ ok: false, reason: 'invalid_lease_token' })

    const zombieFail = await t.mutation(internal.v3.queue.failJob, {
      jobId: firstLease.jobId!,
      leaseToken: firstLease.leaseToken,
      error: 'zombie_stale_write',
      now: afterCrashNow + 1_000,
    })
    expect(zombieFail).toEqual({ ok: false, reason: 'invalid_lease_token' })

    // 8. dell-worker-2 claims and cleanly finishes every single reclaimed job (0 lost work!)
    let completedByWorker2 = 0
    for (;;) {
      const batch = await t.mutation(internal.v3.queue.claimLease, {
        leaseOwner: 'dell-worker-2',
        limit: 10,
        leaseMs: 60_000,
        now: afterCrashNow + 2_000,
      })
      if (batch.length === 0) break
      for (const job of batch) {
        expect(job.attempts).toBe(1)
        const done = await t.mutation(internal.v3.queue.completeJob, {
          jobId: job.jobId,
          leaseToken: job.leaseToken,
          now: afterCrashNow + 3_000,
        })
        expect(done.ok).toBe(true)
        completedByWorker2 += 1
      }
    }
    expect(completedByWorker2).toBe(66)

    // Verify 0 queued, 0 leased, 0 dead, 66 completed
    const finalQueueBreakdown = await t.run(async (ctx) => {
      const all = await ctx.db.query('v3WorkQueue').collect()
      return {
        total: all.length,
        completed: all.filter((j) => j.status === 'completed').length,
        queued: all.filter((j) => j.status === 'queued').length,
        leased: all.filter((j) => j.status === 'leased').length,
        dead: all.filter((j) => j.status === 'dead').length,
      }
    })
    expect(finalQueueBreakdown).toEqual({
      total: 66,
      completed: 66,
      queued: 0,
      leased: 0,
      dead: 0,
    })
  })

  test('enforces exponential backoff on repeated failures and dead-letters after maxAttempts', async () => {
    const t = setup()
    const baseBackoffMs = 10_000

    const enqueued = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'backoff-drill:rapides-parish:broken-pdf',
      jobType: 'ingest_doc',
      bodySlug: 'rapides-parish',
      maxAttempts: 3,
      harnessVersion: 'v3.0.0',
      payloadJson: JSON.stringify({ url: 'https://rppj.com/corrupt.pdf' }),
      today: TODAY,
      now: NOW,
    })
    expect(enqueued.enqueued).toBe(true)

    // Attempt 1 -> fail -> backoff = 10_000ms (2^0 * base)
    const claim1 = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-1',
      limit: 5,
      now: NOW,
    })
    expect(claim1).toHaveLength(1)
    const fail1 = await t.mutation(internal.v3.queue.failJob, {
      jobId: claim1[0].jobId,
      leaseToken: claim1[0].leaseToken,
      error: 'pdf_parse_timeout_1',
      baseBackoffMs,
      now: NOW + 1_000,
    })
    expect(fail1).toEqual({
      ok: true,
      status: 'delayed',
      attempts: 1,
      availableAt: NOW + 1_000 + 10_000,
    })

    // Cannot promote or claim before backoff expires
    const promoteTooEarly1 = await t.mutation(
      internal.v3.queue.promoteDelayedJobs,
      { now: NOW + 6_000 },
    )
    expect(promoteTooEarly1.promoted).toBe(0)
    const tooEarly1 = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-2',
      limit: 5,
      now: NOW + 6_000,
    })
    expect(tooEarly1).toHaveLength(0)

    // Attempt 2 at availableAt -> promote delayed -> fail -> backoff = 20_000ms (2^1 * base)
    const attempt2Now = NOW + 11_000
    const promote2 = await t.mutation(internal.v3.queue.promoteDelayedJobs, {
      now: attempt2Now,
    })
    expect(promote2.promoted).toBe(1)
    const claim2 = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-2',
      limit: 5,
      now: attempt2Now,
    })
    expect(claim2).toHaveLength(1)
    expect(claim2[0].attempts).toBe(1)

    const fail2 = await t.mutation(internal.v3.queue.failJob, {
      jobId: claim2[0].jobId,
      leaseToken: claim2[0].leaseToken,
      error: 'pdf_parse_timeout_2',
      baseBackoffMs,
      now: attempt2Now + 1_000,
    })
    expect(fail2).toEqual({
      ok: true,
      status: 'delayed',
      attempts: 2,
      availableAt: attempt2Now + 1_000 + 20_000,
    })

    // Cannot promote or claim before 20s exponential backoff expires
    const promoteTooEarly2 = await t.mutation(
      internal.v3.queue.promoteDelayedJobs,
      { now: attempt2Now + 15_000 },
    )
    expect(promoteTooEarly2.promoted).toBe(0)
    const tooEarly2 = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-2',
      limit: 5,
      now: attempt2Now + 15_000,
    })
    expect(tooEarly2).toHaveLength(0)

    // Attempt 3 at availableAt -> promote delayed -> fail -> transitions to dead letter
    const attempt3Now = attempt2Now + 21_000
    const promote3 = await t.mutation(internal.v3.queue.promoteDelayedJobs, {
      now: attempt3Now,
    })
    expect(promote3.promoted).toBe(1)
    const claim3 = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-2',
      limit: 5,
      now: attempt3Now,
    })
    expect(claim3).toHaveLength(1)
    expect(claim3[0].attempts).toBe(2)

    const fail3 = await t.mutation(internal.v3.queue.failJob, {
      jobId: claim3[0].jobId,
      leaseToken: claim3[0].leaseToken,
      error: 'pdf_parse_permanent_failure',
      baseBackoffMs,
      now: attempt3Now + 1_000,
    })
    expect(fail3).toEqual({
      ok: true,
      status: 'dead',
      attempts: 3,
    })

    // Dead job is persisted with lastError and never claimed again
    const deadJob = await t.query(internal.v3.queue.getQueueJob, {
      jobId: enqueued.jobId,
    })
    expect(deadJob?.status).toBe('dead')
    expect(deadJob?.attempts).toBe(3)
    expect(deadJob?.lastError).toBe('pdf_parse_permanent_failure')

    const claimAfterDead = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-worker-2',
      limit: 5,
      now: attempt3Now + 1_000_000,
    })
    expect(claimAfterDead).toHaveLength(0)
  })

  test('verifies legacy /receipt/$slug O(1) redirect and v3CutoverConfig clean flip v2 -> v3 -> rollback v2', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const doc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/cutover-minutes.pdf',
        title: 'Lafayette Cutover Minutes',
        extractedText:
          '[[Page 1]]\nOrdinance CO-099-2026 adopted 5-0 approving $2,400,000 for Lafayette water main replacements.',
        docKind: 'minutes',
        now: NOW,
      },
    )

    const candidate: V3CandidatePayload = {
      matterKey: 'lafayette-parish:ord-co-099-2026',
      slug: 'lafayette-water-main-co-099-2026',
      bodySlug: 'lafayette-parish',
      jurisdictionSlug: 'lafayette-parish',
      category: 'coastal_infra',
      title: 'Lafayette Council adopts $2,400,000 water main replacement ordinance',
      plainSummary:
        'Council members voted 5-0 to adopt Ordinance CO-099-2026 approving $2,400,000 for Lafayette water main replacements.',
      proposedState: 'outcome_verified',
      eventKind: 'adopted',
      eventDay: '2026-12-17',
      anchorType: 'ordinance',
      anchorValue: 'CO-099-2026',
      sourceBasis: 'official_record',
      citations: [
        {
          id: 'cit-co-99',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Ordinance CO-099-2026 adopted 5-0 approving $2,400,000 for Lafayette water main replacements.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/cutover-minutes.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [
        {
          kind: 'money_breakdown',
          title: 'Water main project',
          items: [
            {
              label: 'Water main replacements',
              amountUsd: 2_400_000,
              amountDisplay: '$2,400,000',
              phase: 'awarded',
              citationId: 'cit-co-99',
            },
          ],
        },
      ],
      priorityScore: 85,
      priorityRationale: 'Multi-million-dollar water infrastructure adoption.',
      alertRecommended: true,
      trackerSlugs: ['lafayette-water'],
      legacyReceiptSlugs: [
        'v2-lafayette-water-main-replacement-2026',
        'v2-lafayette-co-099-alias',
      ],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    }

    const payloadHash = await computePayloadHash(candidate)
    const evidenceHash = await computeEvidenceHash(
      candidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )
    await t.mutation(internal.v3.gate.recordReviewAttestation, {
      payloadHash,
      evidenceHash,
      verdict: 'approved',
      reviewerProvider: 'anthropic',
      reviewerModel: 'claude-sonnet-4',
      matterLinkConfirmed: false,
      notes: 'Cutover drill verified.',
      harnessVersion: 'v3.0.0',
    })

    const submitted = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate,
      today: TODAY,
      now: NOW,
    })
    expect(submitted.accepted).toBe(true)

    // 1. Verify O(1) legacy /receipt/$slug redirects
    const redirectPrimary = await t.query(
      api.v3.public.resolveLegacyReceiptSlug,
      {
        legacySlug: 'v2-lafayette-water-main-replacement-2026',
      },
    )
    expect(redirectPrimary).toEqual({
      matterSlug: 'lafayette-water-main-co-099-2026',
      matterKey: 'lafayette-parish:ord-co-099-2026',
    })

    const redirectAlias = await t.query(
      api.v3.public.resolveLegacyReceiptSlug,
      {
        legacySlug: 'v2-lafayette-co-099-alias',
      },
    )
    expect(redirectAlias).toEqual({
      matterSlug: 'lafayette-water-main-co-099-2026',
      matterKey: 'lafayette-parish:ord-co-099-2026',
    })

    const missingSlug = await t.query(api.v3.public.resolveLegacyReceiptSlug, {
      legacySlug: 'non-existent-v2-receipt-slug',
    })
    expect(missingSlug).toBeNull()

    // 2. Verify v3CutoverConfig defaults to v2/paused and rejects unauthenticated writes
    const initialConfig = await t.query(api.v3.public.getCutoverConfig, {})
    expect(initialConfig).toMatchObject({
      readerMode: 'v2',
      alertsMode: 'paused',
    })

    await expect(
      t.mutation(api.v3.public.setCutoverConfig, {
        readerMode: 'v3',
        alertsMode: 'paused',
      }),
    ).rejects.toThrow()

    // 3. Owner flips v2 -> v3 (paused alerts -> v3_live) -> instant rollback to v2
    const ownerId = await t.run(async (ctx) =>
      ctx.db.insert('users', {
        googleAccountId: 'google-owner-cutover',
        email: 'owner@publicparish.invalid',
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
        lastSignedInAt: NOW,
      }),
    )
    const asOwner = t.withIdentity({ subject: ownerId })

    const flippedShadow = await asOwner.mutation(
      api.v3.public.setCutoverConfig,
      {
        readerMode: 'v3',
        alertsMode: 'paused',
      },
    )
    expect(flippedShadow.readerMode).toBe('v3')
    expect(flippedShadow.alertsMode).toBe('paused')

    const flippedLive = await asOwner.mutation(
      api.v3.public.setCutoverConfig,
      {
        readerMode: 'v3',
        alertsMode: 'v3_live',
      },
    )
    expect(flippedLive.readerMode).toBe('v3')
    expect(flippedLive.alertsMode).toBe('v3_live')

    const liveStatus = await asOwner.query(
      api.v3.public.studioNewsroomStatus,
      {},
    )
    expect(liveStatus.cutoverConfig.readerMode).toBe('v3')
    expect(liveStatus.cutoverConfig.alertsMode).toBe('v3_live')

    // Instant rollback to v2 via internal or owner mutation
    const rolledBack = await t.mutation(
      internal.v3.public.setCutoverConfigInternal,
      {
        readerMode: 'v2',
        alertsMode: 'paused',
      },
    )
    expect(rolledBack.readerMode).toBe('v2')
    expect(rolledBack.alertsMode).toBe('paused')

    const postRollbackConfig = await t.query(
      api.v3.public.getCutoverConfig,
      {},
    )
    expect(postRollbackConfig.readerMode).toBe('v2')
    expect(postRollbackConfig.alertsMode).toBe('paused')
  })
})
