import type {
  ArchiveDocRequest,
  ArchiveDocResponse,
  AttestResponse,
  ClaimJobsRequest,
  ClaimJobsResponse,
  ClaimReviewsRequest,
  ClaimReviewsResponse,
  CleanRoomAttestationRequest,
  CompleteJobRequest,
  CompleteOcrRequest,
  CompleteOcrResponse,
  FailJobRequest,
  FetchOfficialUrlRequest,
  FetchOfficialUrlResponse,
  GetDocRequest,
  GetDocResponse,
  HeartbeatRequest,
  ListMattersRequest,
  ListMattersResponse,
  ReviewStatusRequest,
  ReviewStatusResponse,
  StageReviewRequest,
  StageReviewResponse,
  StagedReviewItem,
  SubmitCandidateRequest,
  SubmitCandidateResponse,
  V3CandidatePayload,
  V3OutcomeSource,
} from './types.js'

export interface BaseConvexClientOptions {
  siteUrl: string
  fetchFn?: typeof globalThis.fetch
  timeoutMs?: number
  maxRetries?: number
  baseRetryDelayMs?: number
  sleepFn?: (ms: number) => Promise<void>
}

export interface ConvexNewsroomClientOptions extends BaseConvexClientOptions {
  newsroomToken?: string
  reviewerToken?: string
}

export interface WriterClientOptions extends BaseConvexClientOptions {
  newsroomToken: string
}

export interface ReviewerClientOptions extends BaseConvexClientOptions {
  reviewerToken: string
}

export class ConvexHttpError extends Error {
  readonly status: number
  readonly endpoint: string
  readonly responseBody: string

  constructor(endpoint: string, status: number, responseBody: string) {
    super(
      `Convex V3 HTTP ${status} on ${endpoint}: ${responseBody.slice(0, 300)}`,
    )
    this.name = 'ConvexHttpError'
    this.status = status
    this.endpoint = endpoint
    this.responseBody = responseBody
  }
}

export interface OkResponse {
  ok: boolean
}

export interface NewsroomWriterApi {
  claim: (req: ClaimJobsRequest) => Promise<ClaimJobsResponse>
  heartbeat: (req: HeartbeatRequest) => Promise<OkResponse>
  complete: (req: CompleteJobRequest) => Promise<OkResponse>
  fail: (req: FailJobRequest) => Promise<OkResponse>
  archiveDoc: (req: ArchiveDocRequest) => Promise<ArchiveDocResponse>
  fetchOfficialUrl: (
    req: FetchOfficialUrlRequest,
  ) => Promise<FetchOfficialUrlResponse>
  completeOcr?: (req: CompleteOcrRequest) => Promise<CompleteOcrResponse>
  listMatters: (req: ListMattersRequest) => Promise<ListMattersResponse>
  getDoc: (req: GetDocRequest) => Promise<GetDocResponse>
  stageReview: (req: StageReviewRequest) => Promise<StageReviewResponse>
  getReviewStatus: (req: ReviewStatusRequest) => Promise<ReviewStatusResponse>
  submitCandidate: (
    req: SubmitCandidateRequest,
  ) => Promise<SubmitCandidateResponse>
}

export interface NewsroomReviewerApi {
  claimReviews: (req: ClaimReviewsRequest) => Promise<ClaimReviewsResponse>
  getDoc: (req: GetDocRequest) => Promise<GetDocResponse>
  listMatters: (req: ListMattersRequest) => Promise<ListMattersResponse>
  attest: (req: CleanRoomAttestationRequest) => Promise<AttestResponse>
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeVideoSources(
  raw: unknown,
): V3OutcomeSource[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const normalized: V3OutcomeSource[] = []
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const url = entry.trim()
      if (!url) continue
      let label = 'Official Meeting Video'
      try {
        label = `Meeting Video (${new URL(url).hostname})`
      } catch {
        // Keep fallback label; downstream allowlist validates URLs fail-closed.
      }
      normalized.push({ label, url, kind: 'video' })
    } else if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>).url === 'string'
    ) {
      const obj = entry as Record<string, unknown>
      normalized.push({
        label:
          typeof obj.label === 'string' && obj.label.trim().length > 0
            ? obj.label
            : 'Official Meeting Video',
        url: obj.url as string,
        kind:
          typeof obj.kind === 'string' && obj.kind.trim().length > 0
            ? obj.kind
            : 'video',
      })
    }
  }
  return normalized
}

function normalizeMattersResponse(
  data: ListMattersResponse,
): ListMattersResponse {
  const matters = (Array.isArray(data.matters) ? data.matters : []).map(
    (raw) => {
      const record = raw as typeof raw & {
        _id?: string
        videoSources?: unknown
        allowedVideoHosts?: unknown
      }
      const videoSources = normalizeVideoSources(record.videoSources)
      return {
        ...record,
        matterId: record.matterId || record._id || record.matterKey,
        outcomeSources: Array.isArray(record.outcomeSources)
          ? record.outcomeSources
          : [],
        allowedHosts: Array.isArray(record.allowedHosts)
          ? record.allowedHosts
          : undefined,
        allowedVideoHosts: Array.isArray(record.allowedVideoHosts)
          ? record.allowedVideoHosts.filter(
              (host): host is string => typeof host === 'string',
            )
          : undefined,
        ...(videoSources !== undefined ? { videoSources } : {}),
        expectedMinutesLagDays:
          typeof record.expectedMinutesLagDays === 'number'
            ? record.expectedMinutesLagDays
            : undefined,
        graceDays:
          typeof record.graceDays === 'number' ? record.graceDays : undefined,
      }
    },
  )
  return {
    matters,
    ...(data.events !== undefined ? { events: data.events } : {}),
  }
}

export class ConvexNewsroomClient
  implements NewsroomWriterApi, NewsroomReviewerApi
{
  private readonly baseUrl: string
  private readonly newsroomToken?: string
  private readonly reviewerToken?: string
  private readonly fetchFn: typeof globalThis.fetch
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number
  private readonly sleepFn: (ms: number) => Promise<void>

  constructor(options: ConvexNewsroomClientOptions) {
    if (!options.siteUrl) {
      throw new Error('CONVEX_SITE_URL is required')
    }
    if (
      options.newsroomToken &&
      options.reviewerToken &&
      options.newsroomToken === options.reviewerToken
    ) {
      throw new Error(
        'Security violation: V3_REVIEWER_TOKEN must be strictly separate from V3_NEWSROOM_TOKEN',
      )
    }
    this.baseUrl = options.siteUrl.replace(/\/+$/, '')
    this.newsroomToken = options.newsroomToken
    this.reviewerToken = options.reviewerToken
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.maxRetries = options.maxRetries ?? 3
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 250
    this.sleepFn = options.sleepFn ?? defaultSleep
  }

  protected async postJson<TResponse>(
    endpoint: string,
    body: unknown,
    credentialKind: 'newsroom' | 'reviewer',
    allowedErrorStatuses: ReadonlyArray<number> = [],
  ): Promise<{ status: number; data: TResponse }> {
    const token =
      credentialKind === 'reviewer' ? this.reviewerToken : this.newsroomToken

    if (!token) {
      const envName =
        credentialKind === 'reviewer' ? 'V3_REVIEWER_TOKEN' : 'V3_NEWSROOM_TOKEN'
      throw new Error(
        `Missing required bearer credential ${envName} for ${endpoint}`,
      )
    }

    const url = `${this.baseUrl}${endpoint}`
    let lastError: unknown

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)

      try {
        const response = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        })

        clearTimeout(timer)

        if (!response.ok && !allowedErrorStatuses.includes(response.status)) {
          const text = await response.text().catch(() => '')
          const err = new ConvexHttpError(endpoint, response.status, text)
          if (isRetryableStatus(response.status) && attempt < this.maxRetries) {
            lastError = err
            await this.sleepFn(this.baseRetryDelayMs * 2 ** attempt)
            continue
          }
          throw err
        }

        const data = (await response.json()) as TResponse
        return { status: response.status, data }
      } catch (err) {
        clearTimeout(timer)
        if (err instanceof ConvexHttpError) {
          throw err
        }
        lastError = err
        if (attempt < this.maxRetries) {
          await this.sleepFn(this.baseRetryDelayMs * 2 ** attempt)
          continue
        }
        throw err
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`Request failed for ${endpoint}`)
  }

  private resolveReadCredential(): 'newsroom' | 'reviewer' {
    return this.newsroomToken ? 'newsroom' : 'reviewer'
  }

  async claim(req: ClaimJobsRequest): Promise<ClaimJobsResponse> {
    const { data } = await this.postJson<ClaimJobsResponse>(
      '/api/v3/newsroom/claim',
      req,
      'newsroom',
    )
    return data
  }

  async heartbeat(req: HeartbeatRequest): Promise<OkResponse> {
    const { data } = await this.postJson<OkResponse>(
      '/api/v3/newsroom/heartbeat',
      req,
      'newsroom',
      [409],
    )
    return data
  }

  async complete(req: CompleteJobRequest): Promise<OkResponse> {
    const { data } = await this.postJson<OkResponse>(
      '/api/v3/newsroom/complete',
      req,
      'newsroom',
      [409],
    )
    return data
  }

  async fail(req: FailJobRequest): Promise<OkResponse> {
    const { data } = await this.postJson<OkResponse>(
      '/api/v3/newsroom/fail',
      req,
      'newsroom',
      [409],
    )
    return data
  }

  async archiveDoc(req: ArchiveDocRequest): Promise<ArchiveDocResponse> {
    const { data } = await this.postJson<ArchiveDocResponse>(
      '/api/v3/newsroom/archive-doc',
      req,
      'newsroom',
    )
    return {
      ...data,
      ...(data.changed === undefined && data.status !== undefined
        ? { changed: data.status !== 'unchanged' }
        : {}),
    }
  }

  async fetchOfficialUrl(
    req: FetchOfficialUrlRequest,
  ): Promise<FetchOfficialUrlResponse> {
    const { data } = await this.postJson<FetchOfficialUrlResponse>(
      '/api/v3/newsroom/fetch-official-url',
      req,
      'newsroom',
    )
    return {
      ...data,
      ...(data.changed === undefined && data.status !== undefined
        ? { changed: data.status !== 'unchanged' }
        : {}),
    }
  }

  async completeOcr(req: CompleteOcrRequest): Promise<CompleteOcrResponse> {
    if (!req.jobId.trim() || !req.leaseToken.trim()) {
      throw new Error('completeOcr requires non-empty jobId and leaseToken')
    }
    const { data } = await this.postJson<CompleteOcrResponse>(
      '/api/v3/newsroom/complete-ocr',
      req,
      'newsroom',
    )
    return data
  }

  async listMatters(req: ListMattersRequest): Promise<ListMattersResponse> {
    const { data } = await this.postJson<ListMattersResponse>(
      '/api/v3/newsroom/matters',
      req,
      this.resolveReadCredential(),
    )
    return normalizeMattersResponse(data)
  }

  async getDoc(req: GetDocRequest): Promise<GetDocResponse> {
    const { status, data } = await this.postJson<
      GetDocResponse & { error?: string }
    >('/api/v3/newsroom/doc', req, this.resolveReadCredential(), [404])
    if (status === 404) {
      return { document: null }
    }
    return { document: data.document ?? null }
  }

  async stageReview(req: StageReviewRequest): Promise<StageReviewResponse> {
    const { data } = await this.postJson<StageReviewResponse>(
      '/api/v3/newsroom/stage-review',
      req,
      'newsroom',
    )
    return data
  }

  async getReviewStatus(
    req: ReviewStatusRequest,
  ): Promise<ReviewStatusResponse> {
    const { status, data } = await this.postJson<{
      found?: boolean
      status?: string | null
      verdict?: 'approved' | 'rejected' | null
      attestationId?: string | null
      reviewerProvider?: string | null
      reviewerModel?: string | null
      matterLinkConfirmed?: boolean | null
      notes?: string | null
      error?: string
    }>('/api/v3/newsroom/review-status', req, 'newsroom', [404])
    if (status === 404 || data.found === false) {
      return { status: 'not_found' }
    }
    const rawStatus = data.status
    const derivedStatus: ReviewStatusResponse['status'] =
      data.verdict === 'approved' ||
      rawStatus === 'attested' ||
      rawStatus === 'approved'
        ? 'approved'
        : data.verdict === 'rejected' || rawStatus === 'rejected'
          ? 'rejected'
          : rawStatus === 'claimed'
            ? 'claimed'
            : rawStatus === 'not_found'
              ? 'not_found'
              : 'pending'
    return {
      status: derivedStatus,
      verdict: data.verdict ?? undefined,
      attestationId: data.attestationId ?? undefined,
      reviewerProvider: data.reviewerProvider ?? undefined,
      reviewerModel: data.reviewerModel ?? undefined,
      matterLinkConfirmed: data.matterLinkConfirmed ?? undefined,
      notes: data.notes ?? undefined,
    }
  }

  /**
   * Clean-room reviewer queue claim endpoint.
   * Uses V3_REVIEWER_TOKEN exclusively — never V3_NEWSROOM_TOKEN.
   */
  async claimReviews(req: ClaimReviewsRequest): Promise<ClaimReviewsResponse> {
    const { data } = await this.postJson<{
      reviews?: Array<
        Partial<StagedReviewItem> & {
          candidateJson?: string
        }
      >
    }>('/api/v3/newsroom/claim-review', req, 'reviewer')
    const rawReviews = Array.isArray(data.reviews) ? data.reviews : []
    const reviews: StagedReviewItem[] = []
    for (const item of rawReviews) {
      let candidate = item.candidate
      if (!candidate && typeof item.candidateJson === 'string') {
        try {
          candidate = JSON.parse(item.candidateJson) as V3CandidatePayload
        } catch {
          continue
        }
      }
      if (
        !candidate ||
        !item.reviewId ||
        !item.payloadHash ||
        !item.evidenceHash ||
        !item.bodySlug
      ) {
        continue
      }
      reviews.push({
        reviewId: item.reviewId,
        payloadHash: item.payloadHash,
        evidenceHash: item.evidenceHash,
        candidate,
        jobId: item.jobId,
        bodySlug: item.bodySlug,
        stagedAt: item.stagedAt,
        leaseToken: item.leaseToken,
      })
    }
    return { reviews }
  }

  /**
   * Clean-room attestation endpoint.
   * Uses V3_REVIEWER_TOKEN exclusively — never V3_NEWSROOM_TOKEN.
   */
  async attest(req: CleanRoomAttestationRequest): Promise<AttestResponse> {
    const { data } = await this.postJson<AttestResponse>(
      '/api/v3/newsroom/attest',
      req,
      'reviewer',
    )
    return data
  }

  async submitCandidate(
    req: SubmitCandidateRequest,
  ): Promise<SubmitCandidateResponse> {
    if (!req.jobId.trim() || !req.leaseToken.trim()) {
      throw new Error(
        'submitCandidate requires non-empty jobId and leaseToken',
      )
    }
    const payload: SubmitCandidateRequest = {
      candidate: req.candidate,
      jobId: req.jobId,
      leaseToken: req.leaseToken,
    }
    const { data } = await this.postJson<
      Partial<SubmitCandidateResponse> & { accepted?: boolean }
    >('/api/v3/newsroom/submit', payload, 'newsroom', [422])
    const outcome: 'accepted' | 'rejected' =
      data.outcome ?? (data.accepted ? 'accepted' : 'rejected')
    return {
      outcome,
      accepted: data.accepted ?? outcome === 'accepted',
      matterId: data.matterId,
      eventId: data.eventId,
      correctionId: data.correctionId,
      payloadHash: data.payloadHash,
      evidenceHash: data.evidenceHash,
      reasons: Array.isArray(data.reasons) ? data.reasons : [],
    }
  }
}

/**
 * Isolated writer-process Convex client.
 * Holds ONLY `V3_NEWSROOM_TOKEN` and exposes only writer endpoints
 * (cannot claim reviews or post clean-room attestations).
 */
export class WriterClient implements NewsroomWriterApi {
  private readonly inner: ConvexNewsroomClient

  constructor(options: WriterClientOptions) {
    if (!options.newsroomToken.trim()) {
      throw new Error('V3_NEWSROOM_TOKEN is required for WriterClient')
    }
    this.inner = new ConvexNewsroomClient({
      siteUrl: options.siteUrl,
      newsroomToken: options.newsroomToken,
      fetchFn: options.fetchFn,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      baseRetryDelayMs: options.baseRetryDelayMs,
      sleepFn: options.sleepFn,
    })
  }

  claim(req: ClaimJobsRequest): Promise<ClaimJobsResponse> {
    return this.inner.claim(req)
  }

  heartbeat(req: HeartbeatRequest): Promise<OkResponse> {
    return this.inner.heartbeat(req)
  }

  complete(req: CompleteJobRequest): Promise<OkResponse> {
    return this.inner.complete(req)
  }

  fail(req: FailJobRequest): Promise<OkResponse> {
    return this.inner.fail(req)
  }

  archiveDoc(req: ArchiveDocRequest): Promise<ArchiveDocResponse> {
    return this.inner.archiveDoc(req)
  }

  fetchOfficialUrl(
    req: FetchOfficialUrlRequest,
  ): Promise<FetchOfficialUrlResponse> {
    return this.inner.fetchOfficialUrl(req)
  }

  completeOcr(req: CompleteOcrRequest): Promise<CompleteOcrResponse> {
    return this.inner.completeOcr(req)
  }

  listMatters(req: ListMattersRequest): Promise<ListMattersResponse> {
    return this.inner.listMatters(req)
  }

  getDoc(req: GetDocRequest): Promise<GetDocResponse> {
    return this.inner.getDoc(req)
  }

  stageReview(req: StageReviewRequest): Promise<StageReviewResponse> {
    return this.inner.stageReview(req)
  }

  getReviewStatus(req: ReviewStatusRequest): Promise<ReviewStatusResponse> {
    return this.inner.getReviewStatus(req)
  }

  submitCandidate(
    req: SubmitCandidateRequest,
  ): Promise<SubmitCandidateResponse> {
    return this.inner.submitCandidate(req)
  }
}

/**
 * Isolated clean-room reviewer-process Convex client.
 * Holds ONLY `V3_REVIEWER_TOKEN` and exposes only reviewer endpoints
 * (`claimReviews`, `getDoc`, `listMatters`, `attest`).
 */
export class ReviewerClient implements NewsroomReviewerApi {
  private readonly inner: ConvexNewsroomClient

  constructor(options: ReviewerClientOptions) {
    if (!options.reviewerToken.trim()) {
      throw new Error('V3_REVIEWER_TOKEN is required for ReviewerClient')
    }
    this.inner = new ConvexNewsroomClient({
      siteUrl: options.siteUrl,
      reviewerToken: options.reviewerToken,
      fetchFn: options.fetchFn,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      baseRetryDelayMs: options.baseRetryDelayMs,
      sleepFn: options.sleepFn,
    })
  }

  claimReviews(req: ClaimReviewsRequest): Promise<ClaimReviewsResponse> {
    return this.inner.claimReviews(req)
  }

  getDoc(req: GetDocRequest): Promise<GetDocResponse> {
    return this.inner.getDoc(req)
  }

  listMatters(req: ListMattersRequest): Promise<ListMattersResponse> {
    return this.inner.listMatters(req)
  }

  attest(req: CleanRoomAttestationRequest): Promise<AttestResponse> {
    return this.inner.attest(req)
  }
}
