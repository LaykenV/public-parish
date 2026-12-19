// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseCliArgs, verifyAndSelectFrontierRunner } from './cli.js'
import type { NewsroomReviewerApi, NewsroomWriterApi } from './convexClient.js'
import { computeContentHash } from './hash.js'
import { createJsonLogger } from './logger.js'
import { ClaudeCodeRunner, CodexCliRunner } from './models/frontierTier.js'
import type { ModelRunner } from './models/provider.js'
import type { NewsroomJob } from './types.js'
import { computeFailureBackoffMs, NewsroomWorker } from './worker.js'

function createStubRunner(
  provider = 'deepseek',
  model = 'deepseek/deepseek-v4-flash',
  providerFamily: ModelRunner['providerFamily'] = 'deepseek',
  data: unknown = {},
): ModelRunner {
  return {
    model,
    provider,
    providerFamily,
    async runStructured<T>() {
      return {
        data: data as T,
        model,
        provider,
        providerFamily,
        rawText: JSON.stringify(data),
      }
    },
  }
}

function createMockClients(overrides: Partial<NewsroomWriterApi> = {}): {
  writerClient: NewsroomWriterApi
  reviewerClient: Pick<NewsroomReviewerApi, 'attest'>
} {
  const writerClient: NewsroomWriterApi = {
    claim: vi.fn(async () => ({ jobs: [] })),
    heartbeat: vi.fn(async () => ({ ok: true })),
    complete: vi.fn(async () => ({ ok: true })),
    fail: vi.fn(async () => ({ ok: true })),
    archiveDoc: vi.fn(async () => ({
      sourceDocumentId: 'doc_1',
      contentHash: 'hash',
      changed: true,
    })),
    fetchOfficialUrl: vi.fn(async () => ({
      sourceDocumentId: 'doc_1',
      contentHash: 'hash',
      changed: true,
    })),
    listMatters: vi.fn(async () => ({ matters: [] })),
    getDoc: vi.fn(async () => ({ document: null })),
    stageReview: vi.fn(async () => ({
      reviewId: 'rev_1',
      status: 'pending' as const,
    })),
    getReviewStatus: vi.fn(async () => ({
      status: 'approved' as const,
      verdict: 'approved' as const,
      attestationId: 'att_1',
    })),
    submitCandidate: vi.fn(async () => ({
      outcome: 'accepted' as const,
      reasons: [],
    })),
    ...overrides,
  }
  const reviewerClient: Pick<NewsroomReviewerApi, 'attest'> = {
    attest: vi.fn(async () => ({ attestationId: 'att_1' })),
  }
  return { writerClient, reviewerClient }
}

describe('worker daemon, lease heartbeats, fail-on-reject, frontier readiness, and CLI args', () => {
  it('defaults claimLimit to 1 and heartbeats all leased jobs in a multi-job batch', async () => {
    const job1: NewsroomJob = {
      jobId: 'job_hb_1',
      jobType: 'ingest_doc',
      bodySlug: 'orleans-council',
      sourceDocumentId: 'doc_1',
      leaseToken: 'lease_secret_abc',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 1,
    }
    const job2: NewsroomJob = {
      jobId: 'job_hb_2',
      jobType: 'ingest_doc',
      bodySlug: 'orleans-council',
      sourceDocumentId: 'doc_2',
      leaseToken: 'lease_secret_def',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 1,
    }

    const claimSpy = vi.fn(async () => ({ jobs: [job1] }))
    const { writerClient } = createMockClients({ claim: claimSpy })
    const defaultWorker = new NewsroomWorker({
      workerId: 'worker-default-limit',
      harnessVersion: 'v3.0.0',
      writerClient,
      bulkRunner: createStubRunner(),
      heartbeatIntervalMs: 25,
      logger: createJsonLogger(() => {}),
      handlers: {
        async handleJob() {
          return {
            outcome: 'no_actionable_items',
            submittedCount: 0,
            rejectedCount: 0,
          }
        },
      },
    })
    await defaultWorker.runOnce()
    expect(claimSpy).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }))

    // Multi-job batch: verify job2 is ALSO heartbeated while job1 is running!
    const heartbeatedIds = new Set<string>()
    const { writerClient: batchClient } = createMockClients({
      claim: vi.fn(async () => ({ jobs: [job1, job2] })),
      heartbeat: vi.fn(async (req) => {
        heartbeatedIds.add(req.jobId)
        return { ok: true }
      }),
    })

    const logs: string[] = []
    const batchWorker = new NewsroomWorker({
      workerId: 'worker-batch-1',
      harnessVersion: 'v3.0.0',
      writerClient: batchClient,
      bulkRunner: createStubRunner(),
      claimLimit: 2,
      heartbeatIntervalMs: 20,
      logger: createJsonLogger((line) => logs.push(line)),
      handlers: {
        async handleJob(job) {
          if (job.jobId === 'job_hb_1') {
            await new Promise((resolve) => setTimeout(resolve, 75))
          }
        },
      },
    })

    const summary = await batchWorker.runOnce()
    expect(summary).toEqual({ claimed: 2, completed: 2, failed: 0 })
    expect(heartbeatedIds.has('job_hb_1')).toBe(true)
    expect(heartbeatedIds.has('job_hb_2')).toBe(true)
    expect(batchClient.complete).toHaveBeenCalledWith({
      jobId: 'job_hb_1',
      leaseToken: 'lease_secret_abc',
    })

    const hbCountAfter = vi.mocked(batchClient.heartbeat).mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(vi.mocked(batchClient.heartbeat).mock.calls.length).toBe(
      hbCountAfter,
    )
    expect(logs.join('\n')).not.toContain('lease_secret_abc')
    expect(logs.join('\n')).not.toContain('lease_secret_def')
  })

  it('calls failJob (NEVER completeJob) when gate rejects a candidate submission', async () => {
    const docText =
      'Page 2: The Council voted 5-0 to adopt Ordinance 2026-99 for $1,000,000 drainage work.'
    const docHash = computeContentHash(docText)

    const job: NewsroomJob = {
      jobId: 'job_gate_rejected',
      jobType: 'ingest_doc',
      bodySlug: 'orleans-council',
      sourceDocumentId: 'doc_gate_rej',
      leaseToken: 'lease_gate_rej',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 1,
    }

    const { writerClient, reviewerClient } = createMockClients({
      claim: vi.fn(async () => ({ jobs: [job] })),
      getDoc: vi.fn(async () => ({
        document: {
          sourceDocumentId: 'doc_gate_rej',
          bodySlug: 'orleans-council',
          docKind: 'minutes' as const,
          sourceBasis: 'official_record' as const,
          title: 'Council Minutes',
          url: 'https://council.example.gov/minutes.pdf',
          fetchedAt: Date.now(),
          contentHash: docHash,
          extractedText: docText,
        },
      })),
      submitCandidate: vi.fn(async () => ({
        outcome: 'rejected' as const,
        accepted: false,
        reasons: ['Server gate rejected: missing official minutes locator'],
      })),
    })

    const bulkRunner = createStubRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      {
        needsEscalation: false,
        items: [
          {
            confidence: 0.95,
            candidate: {
              matterKey: 'orleans-council:ord-2026-99',
              slug: 'orleans-drainage-2026-99',
              bodySlug: 'orleans-council',
              jurisdictionSlug: 'orleans-parish',
              category: 'contracts_spending',
              title: 'Council adopts $1M drainage ordinance',
              plainSummary: 'Ordinance 2026-99 passed 5-0.',
              proposedState: 'upcoming',
              eventKind: 'notice',
              eventDay: '2026-05-19',
              anchorType: 'ordinance',
              anchorValue: 'Ordinance 2026-99',
              sourceBasis: 'official_record',
              citations: [
                {
                  id: 'c1',
                  sourceDocumentId: 'doc_gate_rej',
                  contentHash: docHash,
                  quote:
                    'The Council voted 5-0 to adopt Ordinance 2026-99 for $1,000,000 drainage work.',
                  locator: 'Page 2',
                  url: 'https://council.example.gov/minutes.pdf',
                  docKind: 'minutes',
                },
              ],
              visualBlocks: [],
              priorityScore: 50,
              priorityRationale: 'Drainage work.',
              alertRecommended: false,
              trackerSlugs: [],
            },
          },
        ],
      },
    )

    const worker = new NewsroomWorker({
      workerId: 'worker-gate-reject',
      harnessVersion: 'v3.0.0',
      writerClient,
      reviewerClient,
      bulkRunner,
      reviewers: [
        createStubRunner('meta', 'meta/muse-ember-1.1', 'meta', {
          verdict: 'approved',
          matterLinkConfirmed: true,
          notes: 'Clean-room ok',
          issues: [],
        }),
      ],
      logger: createJsonLogger(() => {}),
    })

    const summary = await worker.runOnce()
    expect(summary).toEqual({ claimed: 1, completed: 0, failed: 1 })
    expect(writerClient.complete).not.toHaveBeenCalled()
    expect(writerClient.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job_gate_rejected',
        leaseToken: 'lease_gate_rej',
        error: expect.stringContaining(
          'Server gate rejected: missing official minutes locator',
        ),
      }),
    )
  })

  it('reports job failures with exponential backoff and redacts tokens in error logs', async () => {
    expect(computeFailureBackoffMs(1, 10_000, 100_000)).toBe(10_000)
    expect(computeFailureBackoffMs(2, 10_000, 100_000)).toBe(20_000)
    expect(computeFailureBackoffMs(3, 10_000, 100_000)).toBe(40_000)
    expect(computeFailureBackoffMs(10, 10_000, 100_000)).toBe(100_000)

    const job: NewsroomJob = {
      jobId: 'job_fail_1',
      jobType: 'hunt_outcome',
      bodySlug: 'ebr-metro',
      matterKey: 'ebr:ord-1',
      leaseToken: 'lease_tok_999',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 3,
    }

    const { writerClient } = createMockClients({
      claim: vi.fn(async () => ({ jobs: [job] })),
    })

    const logs: string[] = []
    const worker = new NewsroomWorker({
      workerId: 'worker-test-2',
      harnessVersion: 'v3.0.0',
      writerClient,
      bulkRunner: createStubRunner(),
      baseFailureBackoffMs: 15_000,
      maxFailureBackoffMs: 300_000,
      logger: createJsonLogger((line) => logs.push(line)),
      handlers: {
        async handleJob() {
          throw new Error(
            'Upstream failed with Authorization: Bearer super-secret-token-xyz',
          )
        },
      },
    })

    const summary = await worker.runOnce()
    expect(summary).toEqual({ claimed: 1, completed: 0, failed: 1 })
    expect(writerClient.fail).toHaveBeenCalledWith({
      jobId: 'job_fail_1',
      leaseToken: 'lease_tok_999',
      error: 'Upstream failed with Authorization: [REDACTED]',
      baseBackoffMs: 60_000,
    })
    expect(logs.join('\n')).not.toContain('super-secret-token-xyz')
  })

  it('shuts down gracefully while an in-flight job finishes', async () => {
    const job: NewsroomJob = {
      jobId: 'job_graceful_1',
      jobType: 'ingest_doc',
      bodySlug: 'orleans-council',
      sourceDocumentId: 'doc_1',
      leaseToken: 'lease_graceful',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 1,
    }

    let claimCalls = 0
    const { writerClient } = createMockClients({
      claim: vi.fn(async () => {
        claimCalls += 1
        return { jobs: claimCalls === 1 ? [job] : [] }
      }),
    })

    let releaseJob!: () => void
    const jobRunning = new Promise<void>((resolve) => {
      releaseJob = resolve
    })
    let jobStartedResolve!: () => void
    const jobStarted = new Promise<void>((resolve) => {
      jobStartedResolve = resolve
    })

    const worker = new NewsroomWorker({
      workerId: 'worker-graceful',
      harnessVersion: 'v3.0.0',
      writerClient,
      bulkRunner: createStubRunner(),
      pollIntervalMs: 5_000,
      heartbeatIntervalMs: 5_000,
      logger: createJsonLogger(() => {}),
      handlers: {
        async handleJob() {
          jobStartedResolve()
          await jobRunning
        },
      },
    })

    const loopPromise = worker.start()
    await jobStarted

    const stopPromise = worker.stop()
    expect(worker.isStopping).toBe(true)

    releaseJob()
    await Promise.all([stopPromise, loopPromise])

    expect(worker.isRunning).toBe(false)
    expect(writerClient.complete).toHaveBeenCalledTimes(1)
    expect(claimCalls).toBe(1)
  })

  it('selects available frontier runner (Claude or Codex) via verifyRuntimeReady and fails fast when explicit CLI is missing', async () => {
    const missingClaude = new ClaudeCodeRunner({
      executor: async () => {
        throw new Error('spawn claude ENOENT')
      },
    })
    const readyCodex = new CodexCliRunner({
      executor: async () => ({
        stdout: 'codex 1.0.0',
        stderr: '',
        exitCode: 0,
      }),
    })

    const autoSelected = await verifyAndSelectFrontierRunner(
      [missingClaude, readyCodex],
      'auto',
    )
    expect(autoSelected.frontierRunner).toBe(readyCodex)
    expect(autoSelected.frontierRunner?.provider).toBe('openai')

    await expect(
      verifyAndSelectFrontierRunner([missingClaude, readyCodex], 'claude'),
    ).rejects.toThrow(/failed startup readiness check/i)
  })

  it('parses CLI commands including reviewer and flags cleanly', () => {
    expect(parseCliArgs(['start'])).toEqual({
      command: 'start',
      target: undefined,
      flags: {},
    })
    expect(parseCliArgs(['reviewer'])).toEqual({
      command: 'reviewer',
      target: undefined,
      flags: {},
    })
    expect(parseCliArgs(['run-once'])).toEqual({
      command: 'run-once',
      target: undefined,
      flags: {},
    })
    expect(
      parseCliArgs([
        'scout',
        'lafayette-parish-council',
        '--url',
        'https://lafayette.example.gov/meetings',
        '--jurisdiction=lafayette-parish',
      ]),
    ).toEqual({
      command: 'scout',
      target: 'lafayette-parish-council',
      flags: {
        url: 'https://lafayette.example.gov/meetings',
        jurisdiction: 'lafayette-parish',
      },
    })
    expect(
      parseCliArgs([
        'hunt',
        'lafayette:ord-2026-42',
        '--body',
        'lafayette-council',
        '--job-id',
        'job_1',
        '--lease-token',
        'tok_1',
      ]),
    ).toEqual({
      command: 'hunt',
      target: 'lafayette:ord-2026-42',
      flags: {
        body: 'lafayette-council',
        'job-id': 'job_1',
        'lease-token': 'tok_1',
      },
    })
  })
})
