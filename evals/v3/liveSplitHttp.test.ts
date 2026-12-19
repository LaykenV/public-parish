// @vitest-environment node
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { modules } from '../../convex/test.setup'
import { addDaysIso, chicagoTodayFromMs } from '../../convex/v3/time'
import {
  ReviewerClient,
  WriterClient,
} from '../../newsroom/src/convexClient'
import type { Logger } from '../../newsroom/src/logger'
import { ReviewerDaemon } from '../../newsroom/src/models/cleanRoomReviewer'
import type {
  ModelRunner,
  StructuredModelRequest,
  StructuredModelResult,
} from '../../newsroom/src/models/provider'
import type {
  ArchivedSourceDocument,
  V3CandidatePayload,
} from '../../newsroom/src/types'
import { NewsroomWorker } from '../../newsroom/src/worker'
import type { BulkExtractionResponse } from '../../newsroom/src/workflows/ingestDoc'

const WORKER_TOKEN = 'v3-live-http-writer-token-secret-1111'
const REVIEWER_TOKEN = 'v3-live-http-reviewer-token-secret-2222'
const HARNESS_VERSION = 'v3.0.0'

const SILENT_LOGGER: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

interface RecordedHttpCall {
  method: string
  path: string
  authRole: 'writer' | 'reviewer' | 'other' | 'none'
  status: number
}

interface LoopbackConvexBridge {
  baseUrl: string
  calls: RecordedHttpCall[]
  close: () => Promise<void>
}

function classifyBearerToken(authHeader: string | null): RecordedHttpCall['authRole'] {
  if (!authHeader) return 'none'
  if (authHeader === `Bearer ${WORKER_TOKEN}`) return 'writer'
  if (authHeader === `Bearer ${REVIEWER_TOKEN}`) return 'reviewer'
  return 'other'
}

async function startLoopbackBridge(
  t: ReturnType<typeof convexTest>,
): Promise<LoopbackConvexBridge> {
  const calls: RecordedHttpCall[] = []

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
        }
        const bodyText = Buffer.concat(chunks).toString('utf8')
        const headers = new Headers()
        for (const [key, value] of Object.entries(req.headers)) {
          if (value === undefined) continue
          if (Array.isArray(value)) {
            for (const entry of value) {
              headers.append(key, entry)
            }
          } else {
            headers.set(key, value)
          }
        }

        const method = req.method ?? 'GET'
        const pathAndQuery = req.url ?? '/'
        const hasBody =
          method !== 'GET' && method !== 'HEAD' && bodyText.length > 0

        const convexRes = await t.fetch(pathAndQuery, {
          method,
          headers,
          ...(hasBody ? { body: bodyText } : {}),
        })

        calls.push({
          method,
          path: pathAndQuery.split('?')[0] ?? pathAndQuery,
          authRole: classifyBearerToken(headers.get('authorization')),
          status: convexRes.status,
        })

        const payload = Buffer.from(await convexRes.arrayBuffer())
        const responseHeaders: Record<string, string> = {}
        convexRes.headers.forEach((val, key) => {
          responseHeaders[key] = val
        })
        res.writeHead(convexRes.status, responseHeaders)
        res.end(payload)
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    calls,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    },
  }
}

function createDeterministicRunner<TResponse>(params: {
  model: string
  provider: string
  providerFamily: ModelRunner['providerFamily']
  respond: (request: StructuredModelRequest) => TResponse
}): ModelRunner {
  return {
    model: params.model,
    provider: params.provider,
    providerFamily: params.providerFamily,
    runStructured: async <T>(
      request: StructuredModelRequest,
    ): Promise<StructuredModelResult<T>> => {
      const data = params.respond(request) as unknown as T
      return {
        data,
        model: params.model,
        provider: params.provider,
        providerFamily: params.providerFamily,
        rawText: JSON.stringify(data),
      }
    },
  }
}

function makeMinutesCandidateDraft(params: {
  sourceDocumentId: string
  contentHash: string
  url: string
  eventDay: string
}): Omit<
  V3CandidatePayload,
  'writerModel' | 'writerProvider' | 'harnessVersion'
> {
  return {
    matterKey: 'lafayette-parish:ord-live-http-2026-142',
    slug: 'lafayette-live-http-drainage-2026',
    bodySlug: 'lafayette-parish',
    jurisdictionSlug: 'lafayette-parish',
    category: 'contracts_spending',
    title: 'Lafayette Council adopts $1,250,000 drainage contract',
    plainSummary:
      'Council adopted Ordinance PO-142-2026 by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors for Lafayette Parish drainage improvements.',
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: params.eventDay,
    anchorType: 'ordinance',
    anchorValue: 'PO-142-2026',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'cit-1',
        sourceDocumentId: params.sourceDocumentId,
        contentHash: params.contentHash,
        quote:
          'Ordinance PO-142-2026 was adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors for Lafayette Parish drainage improvements.',
        locator: 'Page 2',
        url: params.url,
        docKind: 'minutes',
      },
    ],
    visualBlocks: [
      {
        kind: 'money_breakdown',
        title: 'Drainage contract award',
        items: [
          {
            label: 'Bayou Civil Contractors drainage work',
            amountUsd: 1_250_000,
            amountDisplay: '$1,250,000',
            phase: 'awarded',
            citationId: 'cit-1',
          },
        ],
      },
      {
        kind: 'vote_breakdown',
        outcome: 'passed',
        yes: 4,
        no: 1,
        summary: 'Adopted 4-1.',
        citationId: 'cit-1',
      },
    ],
    priorityScore: 88,
    priorityRationale: 'Verified $1,250,000 drainage contract adoption.',
    alertRecommended: true,
    trackerSlugs: ['lafayette-drainage'],
  }
}

describe('Real Split-Process Loopback HTTP Integration (WriterClient/NewsroomWorker <-> ReviewerClient/ReviewerDaemon <-> Convex HTTP)', () => {
  const bridgesToClose: LoopbackConvexBridge[] = []

  beforeEach(() => {
    vi.stubEnv('V3_NEWSROOM_TOKEN', WORKER_TOKEN)
    vi.stubEnv('V3_REVIEWER_TOKEN', REVIEWER_TOKEN)
  })

  afterEach(async () => {
    while (bridgesToClose.length > 0) {
      const bridge = bridgesToClose.pop()
      if (bridge) {
        await bridge.close()
      }
    }
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  test('1. Happy path end-to-end over real 127.0.0.1 TCP HTTP publishes verified matter + Typed Visual Blocks', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const bridge = await startLoopbackBridge(t)
    bridgesToClose.push(bridge)

    const today = chicagoTodayFromMs(Date.now())
    const yesterday = addDaysIso(today, -1)
    const minutesUrl =
      'https://www.lafayettela.gov/records/live-split-http-minutes.pdf'
    const minutesText =
      '[[Page 2]]\nOrdinance PO-142-2026 was adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors for Lafayette Parish drainage improvements.'

    const archived = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: minutesUrl,
        title: 'Lafayette Council Official Minutes',
        extractedText: minutesText,
        docKind: 'minutes',
        provenance: 'server_verified',
      },
    )
    expect(archived.status).toBe('new')
    expect(archived.jobId).not.toBeNull()

    // Real isolated WriterClient (holds ONLY V3_NEWSROOM_TOKEN) & real globalThis.fetch
    const writerClient = new WriterClient({
      siteUrl: bridge.baseUrl,
      newsroomToken: WORKER_TOKEN,
      fetchFn: globalThis.fetch,
      timeoutMs: 10_000,
      maxRetries: 1,
      baseRetryDelayMs: 25,
    })

    // Real isolated ReviewerClient (holds ONLY V3_REVIEWER_TOKEN) & real globalThis.fetch
    const reviewerClient = new ReviewerClient({
      siteUrl: bridge.baseUrl,
      reviewerToken: REVIEWER_TOKEN,
      fetchFn: globalThis.fetch,
      timeoutMs: 10_000,
      maxRetries: 1,
      baseRetryDelayMs: 25,
    })

    // Deterministic writer ModelRunner (deepseek) — zero paid API calls
    const bulkRunner = createDeterministicRunner<BulkExtractionResponse>({
      model: 'deepseek/deepseek-v4-flash',
      provider: 'openrouter:deepseek',
      providerFamily: 'deepseek',
      respond: (request) => {
        const parsed = JSON.parse(request.userPrompt) as {
          document: {
            sourceDocumentId: string
            contentHash: string
            url: string
          }
        }
        return {
          needsEscalation: false,
          items: [
            {
              confidence: 0.96,
              candidate: makeMinutesCandidateDraft({
                sourceDocumentId: parsed.document.sourceDocumentId,
                contentHash: parsed.document.contentHash,
                url: parsed.document.url,
                eventDay: yesterday,
              }),
            },
          ],
        }
      },
    })

    // Deterministic cross-provider clean-room reviewer ModelRunner (meta !== deepseek)
    const reviewerRunner = createDeterministicRunner({
      model: 'meta/muse-ember-1.1',
      provider: 'openrouter:meta',
      providerFamily: 'meta',
      respond: (request) => {
        const payload = JSON.parse(request.userPrompt) as {
          candidate: V3CandidatePayload
          archivedEvidenceDocs: Array<ArchivedSourceDocument & { text: string }>
        }
        expect(payload.archivedEvidenceDocs).toHaveLength(1)
        expect(payload.archivedEvidenceDocs[0].text).toContain(
          'Ordinance PO-142-2026',
        )
        return {
          verdict: 'approved' as const,
          matterLinkConfirmed: false,
          notes:
            'Independently verified verbatim quote, $1,250,000 award, and 4-1 vote against archived minutes.',
          issues: [],
        }
      },
    })

    // Split-process NewsroomWorker: NO reviewerClient injected (cannot attest directly)
    const worker = new NewsroomWorker({
      workerId: 'live-http-writer-1',
      harnessVersion: HARNESS_VERSION,
      writerClient,
      bulkRunner,
      logger: SILENT_LOGGER,
      claimLimit: 1,
      leaseMs: 30_000,
      heartbeatIntervalMs: 10_000,
      reviewPollIntervalMs: 30,
      reviewWaitTimeoutMs: 10_000,
    })

    // Independent ReviewerDaemon: holds ONLY ReviewerClient (V3_REVIEWER_TOKEN)
    const reviewerDaemon = new ReviewerDaemon({
      reviewerId: 'live-http-reviewer-1',
      harnessVersion: HARNESS_VERSION,
      reviewerClient,
      reviewers: [reviewerRunner],
      logger: SILENT_LOGGER,
      claimLimit: 1,
      pollIntervalMs: 30,
      leaseMs: 30_000,
    })

    const reviewerLoopPromise = reviewerDaemon.start()
    let workerSummary: Awaited<ReturnType<NewsroomWorker['runOnce']>>
    try {
      workerSummary = await worker.runOnce()
    } finally {
      await reviewerDaemon.stop()
      await reviewerLoopPromise
    }

    expect(workerSummary).toEqual({
      claimed: 1,
      completed: 1,
      failed: 0,
    })

    // Confirm queue job transitioned to completed
    const queueJob = await t.query(internal.v3.queue.getQueueJob, {
      jobId: archived.jobId!,
    })
    expect(queueJob?.status).toBe('completed')

    // Confirm live matter & Typed Visual Blocks are published in public Convex queries
    const feed = await t.query(api.v3.public.listFeed, {
      today,
      jurisdictionSlug: 'lafayette-parish',
      limit: 10,
    })
    expect(feed).toHaveLength(1)
    expect(feed[0].matterKey).toBe('lafayette-parish:ord-live-http-2026-142')
    expect(feed[0].state).toBe('outcome_verified')

    const detail = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-live-http-drainage-2026',
    })
    expect(detail).not.toBeNull()
    expect(detail!.events).toHaveLength(1)
    const blockKinds = detail!.events[0].visualBlocks.map((b) => b.kind)
    expect(blockKinds).toEqual(['money_breakdown', 'vote_breakdown'])
    expect(detail!.events[0].writerProvider).toBe('openrouter:deepseek')
    expect(detail!.events[0].reviewerProvider).toBe('openrouter:meta')

    // Verify exact split-process HTTP wire endpoints and token isolation on the real loopback server
    const hasCall = (
      path: string,
      authRole: RecordedHttpCall['authRole'],
      status = 200,
    ) =>
      bridge.calls.some(
        (c) =>
          c.method === 'POST' &&
          c.path === path &&
          c.authRole === authRole &&
          c.status === status,
      )

    expect(hasCall('/api/v3/newsroom/claim', 'writer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/doc', 'writer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/stage-review', 'writer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/review-status', 'writer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/claim-review', 'reviewer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/doc', 'reviewer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/attest', 'reviewer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/submit', 'writer', 200)).toBe(true)
    expect(hasCall('/api/v3/newsroom/complete', 'writer', 200)).toBe(true)
  })

  test('2. Credential isolation (HTTP 401) and poisoned candidate rejection (reviewer + Truth Gate -> /fail -> delayed, 0 published rows)', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const bridge = await startLoopbackBridge(t)
    bridgesToClose.push(bridge)

    const today = chicagoTodayFromMs(Date.now())
    const yesterday = addDaysIso(today, -1)

    const writerClient = new WriterClient({
      siteUrl: bridge.baseUrl,
      newsroomToken: WORKER_TOKEN,
      fetchFn: globalThis.fetch,
      timeoutMs: 10_000,
      maxRetries: 0,
    })
    const reviewerClient = new ReviewerClient({
      siteUrl: bridge.baseUrl,
      reviewerToken: REVIEWER_TOKEN,
      fetchFn: globalThis.fetch,
      timeoutMs: 10_000,
      maxRetries: 0,
    })

    // 2A. API surface + live HTTP wire credential isolation
    expect('claimReviews' in writerClient).toBe(false)
    expect('attest' in writerClient).toBe(false)
    expect('claim' in reviewerClient).toBe(false)
    expect('submitCandidate' in reviewerClient).toBe(false)

    // Writer token calling reviewer-only endpoints over real HTTP -> 401
    const writerClaimReviewRes = await globalThis.fetch(
      `${bridge.baseUrl}/api/v3/newsroom/claim-review`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${WORKER_TOKEN}`,
        },
        body: JSON.stringify({ reviewerId: 'rogue-writer' }),
      },
    )
    expect(writerClaimReviewRes.status).toBe(401)

    const writerAttestRes = await globalThis.fetch(
      `${bridge.baseUrl}/api/v3/newsroom/attest`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${WORKER_TOKEN}`,
        },
        body: JSON.stringify({
          payloadHash: 'a'.repeat(64),
          evidenceHash: 'b'.repeat(64),
          verdict: 'approved',
          reviewerProvider: 'openrouter:meta',
          reviewerModel: 'meta/muse-ember-1.1',
          matterLinkConfirmed: false,
          notes: 'Forged writer self-attestation',
          harnessVersion: HARNESS_VERSION,
        }),
      },
    )
    expect(writerAttestRes.status).toBe(401)

    // Reviewer token calling writer-only endpoints over real HTTP -> 401
    const reviewerClaimJobRes = await globalThis.fetch(
      `${bridge.baseUrl}/api/v3/newsroom/claim`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${REVIEWER_TOKEN}`,
        },
        body: JSON.stringify({ leaseOwner: 'rogue-reviewer' }),
      },
    )
    expect(reviewerClaimJobRes.status).toBe(401)

    // 2B. Poisoned candidate #1: tampered figure/quote rejected by independent clean-room ReviewerDaemon -> worker calls /fail -> delayed
    const tamperedDocUrl =
      'https://www.lafayettela.gov/records/live-http-poisoned-minutes.pdf'
    const tamperedArchived = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: tamperedDocUrl,
        title: 'Lafayette Council Minutes (Tampered Figure Test)',
        extractedText:
          '[[Page 2]]\nOrdinance PO-201-2026 was adopted by a 4-1 vote awarding $125,000 for culvert repair.',
        docKind: 'minutes',
        provenance: 'server_verified',
      },
    )
    expect(tamperedArchived.jobId).not.toBeNull()

    const poisonedBulkRunner = createDeterministicRunner<BulkExtractionResponse>(
      {
        model: 'deepseek/deepseek-v4-flash',
        provider: 'openrouter:deepseek',
        providerFamily: 'deepseek',
        respond: (request) => {
          const parsed = JSON.parse(request.userPrompt) as {
            document: {
              sourceDocumentId: string
              contentHash: string
              url: string
            }
          }
          return {
            needsEscalation: false,
            items: [
              {
                confidence: 0.95,
                candidate: {
                  ...makeMinutesCandidateDraft({
                    sourceDocumentId: parsed.document.sourceDocumentId,
                    contentHash: parsed.document.contentHash,
                    url: parsed.document.url,
                    eventDay: yesterday,
                  }),
                  matterKey: 'lafayette-parish:ord-poison-tampered-201',
                  slug: 'lafayette-poison-tampered-201',
                  title: 'Lafayette Council adopts $12,500,000 culvert contract',
                  plainSummary:
                    'Council adopted Ordinance PO-201-2026 awarding $12,500,000 for culvert repair.',
                  citations: [
                    {
                      id: 'cit-1',
                      sourceDocumentId: parsed.document.sourceDocumentId,
                      contentHash: parsed.document.contentHash,
                      // Poisoned: inflated $125,000 -> $12,500,000 not present in source doc
                      quote:
                        'Ordinance PO-201-2026 was adopted by a 4-1 vote awarding $12,500,000 for culvert repair.',
                      locator: 'Page 2',
                      url: parsed.document.url,
                      docKind: 'minutes',
                    },
                  ],
                  visualBlocks: [
                    {
                      kind: 'money_breakdown',
                      title: 'Tampered culvert award',
                      items: [
                        {
                          label: 'Culvert repair',
                          amountUsd: 12_500_000,
                          amountDisplay: '$12,500,000',
                          phase: 'awarded',
                          citationId: 'cit-1',
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          }
        },
      },
    )

    const strictReviewerRunner = createDeterministicRunner({
      model: 'meta/muse-ember-1.1',
      provider: 'openrouter:meta',
      providerFamily: 'meta',
      respond: () => ({
        verdict: 'rejected' as const,
        matterLinkConfirmed: false,
        notes: 'Figure mismatch: source states $125,000, candidate claims $12,500,000.',
        issues: [
          {
            code: 'figure_mismatch' as const,
            severity: 'error' as const,
            message: 'Candidate inflated $125,000 to $12,500,000.',
          },
        ],
      }),
    })

    const worker1 = new NewsroomWorker({
      workerId: 'live-http-writer-poison-1',
      harnessVersion: HARNESS_VERSION,
      writerClient,
      bulkRunner: poisonedBulkRunner,
      logger: SILENT_LOGGER,
      claimLimit: 1,
      leaseMs: 30_000,
      heartbeatIntervalMs: 10_000,
      reviewPollIntervalMs: 30,
      reviewWaitTimeoutMs: 10_000,
      baseFailureBackoffMs: 5_000,
    })

    const reviewerDaemon1 = new ReviewerDaemon({
      reviewerId: 'live-http-reviewer-poison-1',
      harnessVersion: HARNESS_VERSION,
      reviewerClient,
      reviewers: [strictReviewerRunner],
      logger: SILENT_LOGGER,
      claimLimit: 1,
      pollIntervalMs: 30,
      leaseMs: 30_000,
    })

    const reviewerLoop1 = reviewerDaemon1.start()
    let summary1: Awaited<ReturnType<NewsroomWorker['runOnce']>>
    try {
      summary1 = await worker1.runOnce()
    } finally {
      await reviewerDaemon1.stop()
      await reviewerLoop1
    }

    expect(summary1).toEqual({ claimed: 1, completed: 0, failed: 1 })
    const job1 = await t.query(internal.v3.queue.getQueueJob, {
      jobId: tamperedArchived.jobId!,
    })
    expect(job1?.status).toBe('delayed')
    expect(job1?.attempts).toBe(1)
    expect(job1?.lastError).toMatch(/rejected/i)

    // 2C. Poisoned candidate #2: agenda claiming `outcome_verified` even if reviewer approves ->
    // Convex Truth Gate rejects with HTTP 422 on /submit -> worker calls /fail -> delayed, 0 published rows
    const agendaUrl =
      'https://www.lafayettela.gov/records/live-http-poisoned-agenda.pdf'
    const agendaArchived = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: agendaUrl,
        title: 'Lafayette Council Upcoming Agenda',
        extractedText:
          '[[Page 1]]\nItem 7: Proposed $500,000 pump station purchase under Ordinance PO-202-2026.',
        docKind: 'agenda',
        provenance: 'server_verified',
      },
    )
    expect(agendaArchived.jobId).not.toBeNull()

    const agendaPoisonBulkRunner =
      createDeterministicRunner<BulkExtractionResponse>({
        model: 'deepseek/deepseek-v4-flash',
        provider: 'openrouter:deepseek',
        providerFamily: 'deepseek',
        respond: (request) => {
          const parsed = JSON.parse(request.userPrompt) as {
            document: {
              sourceDocumentId: string
              contentHash: string
              url: string
            }
          }
          return {
            needsEscalation: false,
            items: [
              {
                confidence: 0.94,
                candidate: {
                  ...makeMinutesCandidateDraft({
                    sourceDocumentId: parsed.document.sourceDocumentId,
                    contentHash: parsed.document.contentHash,
                    url: parsed.document.url,
                    eventDay: yesterday,
                  }),
                  matterKey: 'lafayette-parish:ord-poison-agenda-202',
                  slug: 'lafayette-poison-agenda-202',
                  title: 'Lafayette Council approves $500,000 pump station',
                  plainSummary:
                    'Proposed $500,000 pump station purchase under Ordinance PO-202-2026.',
                  proposedState: 'outcome_verified',
                  eventKind: 'adopted',
                  citations: [
                    {
                      id: 'cit-1',
                      sourceDocumentId: parsed.document.sourceDocumentId,
                      contentHash: parsed.document.contentHash,
                      quote:
                        'Item 7: Proposed $500,000 pump station purchase under Ordinance PO-202-2026.',
                      locator: 'Page 1',
                      url: parsed.document.url,
                      docKind: 'agenda',
                    },
                  ],
                  visualBlocks: [
                    {
                      kind: 'money_breakdown',
                      title: 'Pump station proposal',
                      items: [
                        {
                          label: 'Pump station purchase',
                          amountUsd: 500_000,
                          amountDisplay: '$500,000',
                          phase: 'proposed',
                          citationId: 'cit-1',
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          }
        },
      })

    // Simulate a compromised/lenient reviewer approving the agenda outcome claim
    const lenientReviewerRunner = createDeterministicRunner({
      model: 'meta/muse-ember-1.1',
      provider: 'openrouter:meta',
      providerFamily: 'meta',
      respond: () => ({
        verdict: 'approved' as const,
        matterLinkConfirmed: false,
        notes: 'Simulated compromised reviewer approval.',
        issues: [],
      }),
    })

    const worker2 = new NewsroomWorker({
      workerId: 'live-http-writer-poison-2',
      harnessVersion: HARNESS_VERSION,
      writerClient,
      bulkRunner: agendaPoisonBulkRunner,
      logger: SILENT_LOGGER,
      claimLimit: 1,
      leaseMs: 30_000,
      heartbeatIntervalMs: 10_000,
      reviewPollIntervalMs: 30,
      reviewWaitTimeoutMs: 10_000,
      baseFailureBackoffMs: 5_000,
    })

    const reviewerDaemon2 = new ReviewerDaemon({
      reviewerId: 'live-http-reviewer-poison-2',
      harnessVersion: HARNESS_VERSION,
      reviewerClient,
      reviewers: [lenientReviewerRunner],
      logger: SILENT_LOGGER,
      claimLimit: 1,
      pollIntervalMs: 30,
      leaseMs: 30_000,
    })

    const reviewerLoop2 = reviewerDaemon2.start()
    let summary2: Awaited<ReturnType<NewsroomWorker['runOnce']>>
    try {
      summary2 = await worker2.runOnce()
    } finally {
      await reviewerDaemon2.stop()
      await reviewerLoop2
    }

    expect(summary2).toEqual({ claimed: 1, completed: 0, failed: 1 })
    const job2 = await t.query(internal.v3.queue.getQueueJob, {
      jobId: agendaArchived.jobId!,
    })
    expect(job2?.status).toBe('delayed')
    expect(job2?.attempts).toBe(1)

    // Verify HTTP 422 from Convex Truth Gate and HTTP 200 on /fail (and zero /complete calls)
    expect(
      bridge.calls.some(
        (c) =>
          c.path === '/api/v3/newsroom/submit' &&
          c.authRole === 'writer' &&
          c.status === 422,
      ),
    ).toBe(true)
    expect(
      bridge.calls.filter(
        (c) =>
          c.path === '/api/v3/newsroom/fail' &&
          c.authRole === 'writer' &&
          c.status === 200,
      ),
    ).toHaveLength(2)
    expect(
      bridge.calls.some((c) => c.path === '/api/v3/newsroom/complete'),
    ).toBe(false)

    // Confirm ZERO rows published to public feed or v3Matters
    const feed = await t.query(api.v3.public.listFeed, {
      today,
      limit: 25,
    })
    expect(feed).toHaveLength(0)

    const matterCount = await t.run(async (ctx) => {
      const matters = await ctx.db.query('v3Matters').collect()
      return matters.length
    })
    expect(matterCount).toBe(0)
  })
})
