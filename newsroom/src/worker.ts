import type {
  NewsroomReviewerApi,
  NewsroomWriterApi,
} from './convexClient.js'
import { createJsonLogger, redactString } from './logger.js'
import type { Logger } from './logger.js'
import type { ModelRunner } from './models/provider.js'
import type {
  NewsroomJob,
  SourceCategory,
  WorkflowDisposition,
} from './types.js'
import { generateBodyAdapterPatch } from './workflows/adapterFactory.js'
import type {
  AdapterFactoryOutput,
  PortalProbeFetcher,
} from './workflows/adapterFactory.js'
import { runOutcomeHunterLadder } from './workflows/hunterLadder.js'
import type {
  HuntOutcomeResult,
  OutcomeSourceFetcher,
} from './workflows/hunterLadder.js'
import { ingestArchivedDocument } from './workflows/ingestDoc.js'
import type { IngestDocResult } from './workflows/ingestDoc.js'
import { runOcrPdfJob } from './workflows/ocrPdf.js'
import type { OcrProvider, RunOcrPdfResult } from './workflows/ocrPdf.js'

export { ReviewerDaemon } from './models/cleanRoomReviewer.js'
export type {
  ReviewerDaemonOptions,
  ReviewerRunOnceSummary,
} from './models/cleanRoomReviewer.js'

export interface NewsroomWorkerHandlers {
  handleJob?: (job: NewsroomJob) => Promise<unknown>
  onAdapterPatchGenerated?: (
    job: NewsroomJob,
    patch: AdapterFactoryOutput,
  ) => Promise<void> | void
}

export interface NewsroomWorkerOptions {
  workerId: string
  harnessVersion: string
  writerClient: NewsroomWriterApi
  /**
   * Optional inline reviewer client for unit tests only.
   * In production split-container mode, omit `reviewerClient` so the writer
   * process holds ONLY `V3_NEWSROOM_TOKEN` and stages reviews via Convex.
   */
  reviewerClient?: Pick<NewsroomReviewerApi, 'attest'>
  bulkRunner: ModelRunner
  frontierRunner?: ModelRunner
  reviewers?: ReadonlyArray<ModelRunner>
  outcomeSourceFetcher?: OutcomeSourceFetcher
  portalProbeFetcher?: PortalProbeFetcher
  firecrawlLocalUrl?: string
  ocrProvider?: OcrProvider
  ocrAllowedHosts?: ReadonlyArray<string>
  enablePdftotextFallback?: boolean
  handlers?: NewsroomWorkerHandlers
  logger?: Logger
  claimLimit?: number
  leaseMs?: number
  pollIntervalMs?: number
  heartbeatIntervalMs?: number
  reviewPollIntervalMs?: number
  reviewWaitTimeoutMs?: number
  baseFailureBackoffMs?: number
  maxFailureBackoffMs?: number
}

export interface RunOnceSummary {
  claimed: number
  completed: number
  failed: number
}

export function computeFailureBackoffMs(
  attempts: number,
  baseMs = 30_000,
  maxMs = 3_600_000,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempts))
  const delay = baseMs * 2 ** (safeAttempt - 1)
  return Math.min(delay, maxMs)
}

function parseJobPayload(job: NewsroomJob): Record<string, unknown> {
  if (job.payload && typeof job.payload === 'object') {
    return job.payload
  }
  if (!job.payloadJson) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(job.payloadJson)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function isWorkflowDisposition(value: unknown): value is WorkflowDisposition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const obj = value as Record<string, unknown>
  return (
    (obj.outcome === 'published' ||
      obj.outcome === 'no_actionable_items' ||
      obj.outcome === 'staged_pending_review' ||
      obj.outcome === 'rejected') &&
    typeof obj.submittedCount === 'number' &&
    typeof obj.rejectedCount === 'number'
  )
}

function extractDisposition(result: unknown): WorkflowDisposition | null {
  if (isWorkflowDisposition(result)) {
    return result
  }
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const maybe = (result as Record<string, unknown>).disposition
    if (isWorkflowDisposition(maybe)) {
      return maybe
    }
  }
  if (Array.isArray(result)) {
    const dispositions = result
      .map((item) => extractDisposition(item))
      .filter((d): d is WorkflowDisposition => d !== null)
    if (dispositions.length === 0) {
      return null
    }
    const submittedCount = dispositions.reduce(
      (sum, d) => sum + d.submittedCount,
      0,
    )
    const rejectedCount = dispositions.reduce(
      (sum, d) => sum + d.rejectedCount,
      0,
    )
    const reasons = dispositions.flatMap((d) => d.reasons ?? [])
    const hasPending = dispositions.some(
      (d) => d.outcome === 'staged_pending_review',
    )
    const hasRejected = dispositions.some((d) => d.outcome === 'rejected')
    const outcome: WorkflowDisposition['outcome'] =
      submittedCount > 0
        ? 'published'
        : rejectedCount > 0 || hasRejected
          ? 'rejected'
          : hasPending
            ? 'staged_pending_review'
            : 'no_actionable_items'
    return {
      outcome,
      ...(reasons.length > 0 ? { reasons } : {}),
      submittedCount,
      rejectedCount,
    }
  }
  return null
}

export class NewsroomWorker {
  private readonly opts: Required<
    Pick<
      NewsroomWorkerOptions,
      | 'workerId'
      | 'harnessVersion'
      | 'claimLimit'
      | 'leaseMs'
      | 'pollIntervalMs'
      | 'heartbeatIntervalMs'
      | 'baseFailureBackoffMs'
      | 'maxFailureBackoffMs'
    >
  > &
    NewsroomWorkerOptions
  private readonly logger: Logger
  private stopping = false
  private running = false
  private wakeSleep?: () => void
  private inFlightPromise: Promise<void> | null = null

  constructor(options: NewsroomWorkerOptions) {
    this.opts = {
      ...options,
      // Default to 1 job per claim so leases are tight; if claimLimit > 1,
      // all leased jobs in the batch are heartbeated together on the interval.
      claimLimit: options.claimLimit ?? 1,
      leaseMs: options.leaseMs ?? 120_000,
      pollIntervalMs: options.pollIntervalMs ?? 15_000,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 20_000,
      baseFailureBackoffMs: options.baseFailureBackoffMs ?? 30_000,
      maxFailureBackoffMs: options.maxFailureBackoffMs ?? 3_600_000,
    }
    this.logger = options.logger ?? createJsonLogger()
  }

  get isRunning(): boolean {
    return this.running
  }

  get isStopping(): boolean {
    return this.stopping
  }

  async runOnce(): Promise<RunOnceSummary> {
    const { jobs } = await this.opts.writerClient.claim({
      leaseOwner: this.opts.workerId,
      limit: this.opts.claimLimit,
      leaseMs: this.opts.leaseMs,
    })

    if (jobs.length === 0) {
      return { claimed: 0, completed: 0, failed: 0 }
    }

    // Track every leased job in this batch so even if claimLimit > 1,
    // waiting jobs #2..N are heartbeated until processed.
    const activeBatch = new Map<string, NewsroomJob>(
      jobs.map((job) => [job.jobId, job]),
    )
    const lostLeaseIds = new Set<string>()

    const batchHeartbeatTimer = setInterval(() => {
      for (const leasedJob of activeBatch.values()) {
        void this.opts.writerClient
          .heartbeat({
            jobId: leasedJob.jobId,
            leaseToken: leasedJob.leaseToken,
            leaseMs: this.opts.leaseMs,
          })
          .then((res) => {
            if (!res.ok) {
              lostLeaseIds.add(leasedJob.jobId)
              this.logger.warn('newsroom.job.lease_lost', {
                jobId: leasedJob.jobId,
                jobType: leasedJob.jobType,
              })
            }
          })
          .catch((err) => {
            this.logger.warn('newsroom.job.heartbeat_error', {
              jobId: leasedJob.jobId,
              error: err instanceof Error ? err.message : String(err),
            })
          })
      }
    }, this.opts.heartbeatIntervalMs)

    if (typeof batchHeartbeatTimer.unref === 'function') {
      batchHeartbeatTimer.unref()
    }

    let completed = 0
    let failed = 0

    try {
      for (const job of jobs) {
        if (this.stopping) {
          break
        }
        const ok = await this.processSingleJob(job, lostLeaseIds)
        activeBatch.delete(job.jobId)
        if (ok) {
          completed += 1
        } else {
          failed += 1
        }
      }
    } finally {
      clearInterval(batchHeartbeatTimer)
      activeBatch.clear()
    }

    return { claimed: jobs.length, completed, failed }
  }

  async start(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    this.stopping = false

    this.logger.info('newsroom.worker.started', {
      workerId: this.opts.workerId,
      harnessVersion: this.opts.harnessVersion,
      claimLimit: this.opts.claimLimit,
      pollIntervalMs: this.opts.pollIntervalMs,
      heartbeatIntervalMs: this.opts.heartbeatIntervalMs,
    })

    try {
      while (!this.isStopping) {
        let claimed = 0
        try {
          const cyclePromise = this.runOnce().then((summary) => {
            claimed = summary.claimed
          })
          this.inFlightPromise = cyclePromise
          await cyclePromise
        } catch (err) {
          this.logger.error('newsroom.worker.poll_error', {
            workerId: this.opts.workerId,
            error: redactString(
              err instanceof Error ? err.message : String(err),
            ),
          })
        } finally {
          this.inFlightPromise = null
        }

        if (claimed === 0) {
          await this.interruptibleSleep(this.opts.pollIntervalMs)
        }
      }
    } finally {
      this.running = false
      this.logger.info('newsroom.worker.stopped', {
        workerId: this.opts.workerId,
      })
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) {
      await this.inFlightPromise
      return
    }
    this.stopping = true
    this.logger.info('newsroom.worker.stopping', {
      workerId: this.opts.workerId,
    })
    if (this.wakeSleep) {
      this.wakeSleep()
      this.wakeSleep = undefined
    }
    if (this.inFlightPromise) {
      await this.inFlightPromise
    }
  }

  private interruptibleSleep(ms: number): Promise<void> {
    if (this.stopping || ms <= 0) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.wakeSleep = undefined
        resolve()
      }, ms)
      this.wakeSleep = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  private async processSingleJob(
    job: NewsroomJob,
    lostLeaseIds: Set<string>,
  ): Promise<boolean> {
    const startedAt = Date.now()

    this.logger.info('newsroom.job.started', {
      workerId: this.opts.workerId,
      jobId: job.jobId,
      jobType: job.jobType,
      bodySlug: job.bodySlug,
      matterKey: job.matterKey ?? null,
      sourceDocumentId: job.sourceDocumentId ?? null,
      attempts: job.attempts,
    })

    try {
      const result = await this.dispatchJob(job)
      const disposition = extractDisposition(result)

      if (
        disposition &&
        (disposition.outcome === 'rejected' ||
          (disposition.rejectedCount > 0 && disposition.submittedCount === 0))
      ) {
        const reasonText =
          disposition.reasons && disposition.reasons.length > 0
            ? disposition.reasons.join(' | ')
            : 'Candidate submission rejected by gate or clean-room review'
        throw new Error(`Workflow rejected: ${reasonText}`)
      }

      if (disposition && disposition.outcome === 'staged_pending_review') {
        const reasonText =
          disposition.reasons && disposition.reasons.length > 0
            ? disposition.reasons.join(' | ')
            : 'Staged candidate still awaiting independent clean-room review'
        throw new Error(`Review pending: ${reasonText}`)
      }

      if (lostLeaseIds.has(job.jobId)) {
        this.logger.warn('newsroom.job.completed_after_lease_loss', {
          jobId: job.jobId,
          jobType: job.jobType,
        })
      }

      const completeRes = await this.opts.writerClient.complete({
        jobId: job.jobId,
        leaseToken: job.leaseToken,
      })

      this.logger.info('newsroom.job.completed', {
        jobId: job.jobId,
        jobType: job.jobType,
        dispositionOutcome: disposition?.outcome ?? null,
        submittedCount: disposition?.submittedCount ?? null,
        rejectedCount: disposition?.rejectedCount ?? null,
        ok: completeRes.ok,
        durationMs: Date.now() - startedAt,
      })
      return true
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err)
      const safeError = redactString(rawMessage)
      const backoffMs = computeFailureBackoffMs(
        job.attempts,
        this.opts.baseFailureBackoffMs,
        this.opts.maxFailureBackoffMs,
      )

      this.logger.error('newsroom.job.failed', {
        jobId: job.jobId,
        jobType: job.jobType,
        attempts: job.attempts,
        backoffMs,
        error: safeError,
      })

      try {
        await this.opts.writerClient.fail({
          jobId: job.jobId,
          leaseToken: job.leaseToken,
          error: safeError,
          baseBackoffMs: backoffMs,
        })
      } catch (failErr) {
        this.logger.error('newsroom.job.fail_report_error', {
          jobId: job.jobId,
          error: failErr instanceof Error ? failErr.message : String(failErr),
        })
      }

      return false
    }
  }

  private async dispatchJob(job: NewsroomJob): Promise<unknown> {
    if (this.opts.handlers?.handleJob) {
      return await this.opts.handlers.handleJob(job)
    }

    const payload = parseJobPayload(job)

    switch (job.jobType) {
      case 'ingest_doc': {
        const sourceDocumentId =
          job.sourceDocumentId ??
          (typeof payload.sourceDocumentId === 'string'
            ? payload.sourceDocumentId
            : undefined)
        if (!sourceDocumentId) {
          throw new Error(
            `ingest_doc job ${job.jobId} is missing sourceDocumentId`,
          )
        }
        const result: IngestDocResult = await ingestArchivedDocument(
          {
            sourceDocumentId,
            bodySlug: job.bodySlug,
            jobId: job.jobId,
            leaseToken: job.leaseToken,
          },
          {
            writerClient: this.opts.writerClient,
            reviewerClient: this.opts.reviewerClient,
            bulkRunner: this.opts.bulkRunner,
            frontierRunner: this.opts.frontierRunner,
            reviewers: this.opts.reviewers,
            harnessVersion: this.opts.harnessVersion,
            reviewPollIntervalMs: this.opts.reviewPollIntervalMs,
            reviewWaitTimeoutMs: this.opts.reviewWaitTimeoutMs,
          },
        )
        this.logger.info('newsroom.job.extraction', {
          jobId: job.jobId,
          indexedTopics: result.indexedTopicCount,
          processed: result.processed.length,
          unresolved: result.unresolvedEscalations.length,
        })
        return result
      }

      case 'ocr_pdf': {
        const sourceDocumentId =
          job.sourceDocumentId ??
          (typeof payload.sourceDocumentId === 'string'
            ? payload.sourceDocumentId
            : typeof payload.docId === 'string'
              ? payload.docId
              : undefined)
        if (!sourceDocumentId) {
          throw new Error(
            `ocr_pdf job ${job.jobId} is missing sourceDocumentId`,
          )
        }
        const allowedHosts =
          this.opts.ocrAllowedHosts ??
          (Array.isArray(payload.allowedHosts)
            ? payload.allowedHosts.filter(
                (host): host is string =>
                  typeof host === 'string' && host.trim().length > 0,
              )
            : undefined)
        const result: RunOcrPdfResult = await runOcrPdfJob(
          {
            sourceDocumentId,
            bodySlug: job.bodySlug,
            jobId: job.jobId,
            leaseToken: job.leaseToken,
            harnessVersion: this.opts.harnessVersion,
          },
          {
            client: this.opts.writerClient,
            firecrawlLocalUrl:
              this.opts.firecrawlLocalUrl ?? process.env.FIRECRAWL_LOCAL_URL,
            allowedHosts,
            ocrProvider: this.opts.ocrProvider,
            enablePdftotextFallback:
              this.opts.enablePdftotextFallback ??
              process.env.NEWSROOM_OCR_PDFTOTEXT_FALLBACK === 'true',
            harnessVersion: this.opts.harnessVersion,
          },
        )
        this.logger.info('newsroom.job.ocr_pdf', {
          jobId: job.jobId,
          bodySlug: job.bodySlug,
          docId: result.docId,
          status: result.status,
          ocrEngine: result.status === 'completed' ? result.ocrEngine : null,
          pageCount: result.pageCount ?? null,
          enqueuedJobId:
            result.status === 'completed'
              ? (result.completion.enqueuedJobId ?? null)
              : null,
        })
        return result
      }

      case 'hunt_outcome':
      case 'reconcile_video': {
        const groupedMatterKeys = Array.isArray(payload.matterKeys)
          ? payload.matterKeys.filter(
              (key): key is string => typeof key === 'string' && key.length > 0,
            )
          : []
        const singleMatterKey =
          job.matterKey ??
          (typeof payload.matterKey === 'string'
            ? payload.matterKey
            : undefined)
        const targetMatterKeys =
          groupedMatterKeys.length > 0
            ? groupedMatterKeys
            : singleMatterKey
              ? [singleMatterKey]
              : []
        if (targetMatterKeys.length === 0) {
          throw new Error(
            `${job.jobType} job ${job.jobId} is missing matterKey`,
          )
        }
        if (!this.opts.outcomeSourceFetcher) {
          throw new Error(
            `No outcomeSourceFetcher configured for ${job.jobType} job ${job.jobId}`,
          )
        }
        const results: HuntOutcomeResult[] = []
        for (const matterKey of targetMatterKeys) {
          const result = await runOutcomeHunterLadder(
            {
              matterKey,
              bodySlug: job.bodySlug,
              jobId: job.jobId,
              leaseToken: job.leaseToken,
            },
            {
              writerClient: this.opts.writerClient,
              reviewerClient: this.opts.reviewerClient,
              sourceFetcher: this.opts.outcomeSourceFetcher,
              onPortalCheck: counts => this.logger.info('newsroom.hunt.portal', {
                bodySlug: job.bodySlug, ...counts,
              }),
              bulkRunner: this.opts.bulkRunner,
              frontierRunner: this.opts.frontierRunner ?? this.opts.bulkRunner,
              reviewers: this.opts.reviewers,
              harnessVersion: this.opts.harnessVersion,
              reviewPollIntervalMs: this.opts.reviewPollIntervalMs,
              reviewWaitTimeoutMs: this.opts.reviewWaitTimeoutMs,
            },
          )
          results.push(result)
        }
        return results.length === 1 ? results[0] : results
      }

      case 'repair_source':
      case 'scout_body': {
        if (!this.opts.portalProbeFetcher) {
          throw new Error(
            `No portalProbeFetcher configured for ${job.jobType} job ${job.jobId}`,
          )
        }
        const portalUrl =
          typeof payload.portalUrl === 'string'
            ? payload.portalUrl
            : typeof payload.url === 'string'
              ? payload.url
              : undefined
        if (!portalUrl) {
          throw new Error(
            `${job.jobType} job ${job.jobId} is missing portalUrl`,
          )
        }
        const jurisdictionSlug =
          typeof payload.jurisdictionSlug === 'string'
            ? payload.jurisdictionSlug
            : 'louisiana'
        const category =
          typeof payload.category === 'string'
            ? (payload.category as SourceCategory)
            : 'parish'
        const patch = await generateBodyAdapterPatch(
          {
            mode: job.jobType,
            bodySlug: job.bodySlug,
            displayName:
              typeof payload.displayName === 'string'
                ? payload.displayName
                : undefined,
            jurisdictionSlug,
            category,
            portalUrl,
            previousError:
              typeof payload.previousError === 'string'
                ? payload.previousError
                : undefined,
          },
          {
            probeFetcher: this.opts.portalProbeFetcher,
            modelRunner: this.opts.frontierRunner ?? this.opts.bulkRunner,
          },
        )
        if (this.opts.handlers?.onAdapterPatchGenerated) {
          await this.opts.handlers.onAdapterPatchGenerated(job, patch)
        }
        return patch
      }
    }
  }
}
