import type { HttpRouter } from 'convex/server'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { env, httpAction } from '../_generated/server'
import { sha256Hex } from './hash'
import type {
  V3CandidatePayload,
  V3DocKind,
  V3MatterState,
  V3ReviewVerdict,
} from './validators'
import {
  V3_DOC_KINDS,
  V3_MATTER_STATES,
  V3_REVIEW_VERDICTS,
} from './validators'

const MIN_TOKEN_LENGTH = 16
const DOC_KIND_SET = new Set<string>(V3_DOC_KINDS)
const MATTER_STATE_SET = new Set<string>(V3_MATTER_STATES)
const REVIEW_VERDICT_SET = new Set<string>(V3_REVIEW_VERDICTS)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

async function constantTimeEqual(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(expected)])
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function bearerToken(request: Request): string {
  const header = request.headers.get('Authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

async function verifyNewsroomAuth(request: Request): Promise<boolean> {
  const expected = env.V3_NEWSROOM_TOKEN?.trim() ?? ''
  const given = bearerToken(request)
  if (expected.length < MIN_TOKEN_LENGTH || given.length === 0) return false
  return await constantTimeEqual(given, expected)
}

async function verifyReviewerAuth(request: Request): Promise<boolean> {
  const expected = env.V3_REVIEWER_TOKEN?.trim() ?? ''
  const workerToken = env.V3_NEWSROOM_TOKEN?.trim() ?? ''
  const given = bearerToken(request)
  if (expected.length < MIN_TOKEN_LENGTH || given.length === 0) return false
  // Reviewer token must be distinct from the newsroom worker token.
  if (
    workerToken.length > 0 &&
    (await constantTimeEqual(expected, workerToken))
  ) {
    return false
  }
  return await constantTimeEqual(given, expected)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(
  obj: Record<string, unknown>,
  key: string,
): string | null {
  const value = obj[key]
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
): { ok: true; value: string | undefined } | { ok: false } {
  const value = obj[key]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value === 'string') return { ok: true, value }
  return { ok: false }
}

function readOptionalNumber(
  obj: Record<string, unknown>,
  key: string,
): { ok: true; value: number | undefined } | { ok: false } {
  const value = obj[key]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { ok: true, value }
  }
  return { ok: false }
}

async function parseJsonObject(
  request: Request,
): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }
> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return {
      ok: false,
      response: jsonResponse(400, { error: 'invalid_json' }),
    }
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      response: jsonResponse(400, { error: 'expected_json_object' }),
    }
  }
  return { ok: true, body: raw }
}

export const claim = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const leaseOwner = readString(parsed.body, 'leaseOwner')
  const limit = readOptionalNumber(parsed.body, 'limit')
  const leaseMs = readOptionalNumber(parsed.body, 'leaseMs')
  if (leaseOwner === null || !limit.ok || !leaseMs.ok) {
    return jsonResponse(400, { error: 'invalid_claim_args' })
  }

  try {
    const jobs = await ctx.runMutation(internal.v3.queue.claimLease, {
      leaseOwner,
      ...(limit.value === undefined ? {} : { limit: limit.value }),
      ...(leaseMs.value === undefined ? {} : { leaseMs: leaseMs.value }),
    })
    return jsonResponse(200, { jobs })
  } catch {
    return jsonResponse(500, { error: 'claim_failed' })
  }
})

export const heartbeat = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const jobId = readString(parsed.body, 'jobId')
  const leaseToken = readString(parsed.body, 'leaseToken')
  const leaseMs = readOptionalNumber(parsed.body, 'leaseMs')
  if (jobId === null || leaseToken === null || !leaseMs.ok) {
    return jsonResponse(400, { error: 'invalid_heartbeat_args' })
  }

  try {
    const result = await ctx.runMutation(internal.v3.queue.heartbeatLease, {
      jobId: jobId as Id<'v3WorkQueue'>,
      leaseToken,
      ...(leaseMs.value === undefined ? {} : { leaseMs: leaseMs.value }),
    })
    return jsonResponse(result.ok ? 200 : 409, result)
  } catch {
    return jsonResponse(400, { error: 'invalid_job_id' })
  }
})

export const complete = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const jobId = readString(parsed.body, 'jobId')
  const leaseToken = readString(parsed.body, 'leaseToken')
  if (jobId === null || leaseToken === null) {
    return jsonResponse(400, { error: 'invalid_complete_args' })
  }

  try {
    const result = await ctx.runMutation(internal.v3.queue.completeJob, {
      jobId: jobId as Id<'v3WorkQueue'>,
      leaseToken,
    })
    return jsonResponse(result.ok ? 200 : 409, result)
  } catch {
    return jsonResponse(400, { error: 'invalid_job_id' })
  }
})

export const fail = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const jobId = readString(parsed.body, 'jobId')
  const leaseToken = readString(parsed.body, 'leaseToken')
  const error = readString(parsed.body, 'error')
  const baseBackoffMs = readOptionalNumber(parsed.body, 'baseBackoffMs')
  if (
    jobId === null ||
    leaseToken === null ||
    error === null ||
    !baseBackoffMs.ok
  ) {
    return jsonResponse(400, { error: 'invalid_fail_args' })
  }

  try {
    const result = await ctx.runMutation(internal.v3.queue.failJob, {
      jobId: jobId as Id<'v3WorkQueue'>,
      leaseToken,
      error,
      ...(baseBackoffMs.value === undefined
        ? {}
        : { baseBackoffMs: baseBackoffMs.value }),
    })
    return jsonResponse(result.ok ? 200 : 409, result)
  } catch {
    return jsonResponse(400, { error: 'invalid_job_id' })
  }
})

export const archiveDoc = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const bodySlug = readString(parsed.body, 'bodySlug')
  const url = readString(parsed.body, 'url')
  const title = readString(parsed.body, 'title')
  const extractedText =
    typeof parsed.body.extractedText === 'string'
      ? parsed.body.extractedText
      : null
  const docKindRaw = readString(parsed.body, 'docKind')
  const publishedDate = readOptionalString(parsed.body, 'publishedDate')
  const meetingDay = readOptionalString(parsed.body, 'meetingDay')
  const matterKey = readOptionalString(parsed.body, 'matterKey')
  const harnessVersion = readOptionalString(parsed.body, 'harnessVersion')
  const priority = readOptionalNumber(parsed.body, 'priority')

  if (
    bodySlug === null ||
    url === null ||
    title === null ||
    extractedText === null ||
    docKindRaw === null ||
    !DOC_KIND_SET.has(docKindRaw) ||
    !publishedDate.ok ||
    !meetingDay.ok ||
    !matterKey.ok ||
    !harnessVersion.ok ||
    !priority.ok
  ) {
    return jsonResponse(400, { error: 'invalid_archive_doc_args' })
  }

  try {
    const result = await ctx.runMutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug,
        url,
        title,
        extractedText,
        docKind: docKindRaw as V3DocKind,
        // HTTP worker submissions are always marked worker_supplied.
        provenance: 'worker_supplied',
        ...(publishedDate.value === undefined
          ? {}
          : { publishedDate: publishedDate.value }),
        ...(meetingDay.value === undefined
          ? {}
          : { meetingDay: meetingDay.value }),
        ...(matterKey.value === undefined
          ? {}
          : { matterKey: matterKey.value }),
        ...(harnessVersion.value === undefined
          ? {}
          : { harnessVersion: harnessVersion.value }),
        ...(priority.value === undefined ? {} : { priority: priority.value }),
      },
    )
    return jsonResponse(200, result)
  } catch {
    return jsonResponse(400, { error: 'archive_failed' })
  }
})

export const fetchOfficialUrl = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const bodySlug = readString(parsed.body, 'bodySlug')
  const url = readString(parsed.body, 'url')
  const docKindRaw = readString(parsed.body, 'docKind')
  const title = readOptionalString(parsed.body, 'title')
  const publishedDate = readOptionalString(parsed.body, 'publishedDate')
  const meetingDay = readOptionalString(parsed.body, 'meetingDay')
  const matterKey = readOptionalString(parsed.body, 'matterKey')
  const harnessVersion = readOptionalString(parsed.body, 'harnessVersion')
  const priority = readOptionalNumber(parsed.body, 'priority')

  if (
    bodySlug === null ||
    url === null ||
    docKindRaw === null ||
    !DOC_KIND_SET.has(docKindRaw) ||
    !title.ok ||
    !publishedDate.ok ||
    !meetingDay.ok ||
    !matterKey.ok ||
    !harnessVersion.ok ||
    !priority.ok
  ) {
    return jsonResponse(400, { error: 'invalid_fetch_official_url_args' })
  }

  try {
    const result = await ctx.runAction(
      internal.v3.archiveFetch.fetchOfficialUrl,
      {
        bodySlug,
        url,
        docKind: docKindRaw as V3DocKind,
        ...(title.value === undefined ? {} : { title: title.value }),
        ...(publishedDate.value === undefined
          ? {}
          : { publishedDate: publishedDate.value }),
        ...(meetingDay.value === undefined
          ? {}
          : { meetingDay: meetingDay.value }),
        ...(matterKey.value === undefined ? {} : { matterKey: matterKey.value }),
        ...(harnessVersion.value === undefined
          ? {}
          : { harnessVersion: harnessVersion.value }),
        ...(priority.value === undefined ? {} : { priority: priority.value }),
      },
    )
    return jsonResponse(200, result)
  } catch (err) {
    return jsonResponse(400, {
      error: 'fetch_official_url_failed',
      message: err instanceof Error ? err.message : 'Official URL fetch failed',
    })
  }
})

export const stageReview = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  let rawCandidate: unknown = parsed.body.candidate
  if (rawCandidate === undefined && typeof parsed.body.candidateJson === 'string') {
    try {
      rawCandidate = JSON.parse(parsed.body.candidateJson) as unknown
    } catch {
      return jsonResponse(400, { error: 'invalid_candidate_json' })
    }
  }
  const payloadHash = readOptionalString(parsed.body, 'payloadHash')
  const evidenceHash = readOptionalString(parsed.body, 'evidenceHash')
  const jobId = readOptionalString(parsed.body, 'jobId')

  if (
    !isRecord(rawCandidate) ||
    !payloadHash.ok ||
    !evidenceHash.ok ||
    !jobId.ok
  ) {
    return jsonResponse(400, { error: 'invalid_stage_review_args' })
  }

  try {
    const result = await ctx.runMutation(
      internal.v3.queue.stagePendingReview,
      {
        candidate: rawCandidate as unknown as V3CandidatePayload,
        ...(payloadHash.value === undefined
          ? {}
          : { payloadHash: payloadHash.value }),
        ...(evidenceHash.value === undefined
          ? {}
          : { evidenceHash: evidenceHash.value }),
        ...(jobId.value === undefined
          ? {}
          : { jobId: jobId.value as Id<'v3WorkQueue'> }),
      },
    )
    return jsonResponse(200, result)
  } catch {
    return jsonResponse(400, { error: 'stage_review_failed' })
  }
})

export const claimReview = httpAction(async (ctx, request) => {
  if (!(await verifyReviewerAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const claimedBy =
    readString(parsed.body, 'claimedBy') ??
    readString(parsed.body, 'reviewerId') ??
    readString(parsed.body, 'leaseOwner')
  const limit = readOptionalNumber(parsed.body, 'limit')
  const leaseMs = readOptionalNumber(parsed.body, 'leaseMs')
  if (claimedBy === null || !limit.ok || !leaseMs.ok) {
    return jsonResponse(400, { error: 'invalid_claim_review_args' })
  }

  try {
    const reviews = await ctx.runMutation(
      internal.v3.queue.claimPendingReviews,
      {
        claimedBy,
        ...(limit.value === undefined ? {} : { limit: limit.value }),
        ...(leaseMs.value === undefined ? {} : { leaseMs: leaseMs.value }),
      },
    )
    return jsonResponse(200, { reviews })
  } catch {
    return jsonResponse(500, { error: 'claim_review_failed' })
  }
})

export const reviewStatus = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const payloadHash = readString(parsed.body, 'payloadHash')
  const evidenceHash = readString(parsed.body, 'evidenceHash')
  if (payloadHash === null || evidenceHash === null) {
    return jsonResponse(400, { error: 'invalid_review_status_args' })
  }

  try {
    const result = await ctx.runQuery(internal.v3.queue.getReviewStatus, {
      payloadHash,
      evidenceHash,
    })
    return jsonResponse(200, result)
  } catch {
    return jsonResponse(500, { error: 'review_status_failed' })
  }
})

export const attest = httpAction(async (ctx, request) => {
  if (!(await verifyReviewerAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const payloadHash = readString(parsed.body, 'payloadHash')
  const evidenceHash = readString(parsed.body, 'evidenceHash')
  const verdictRaw = readString(parsed.body, 'verdict')
  const reviewerProvider = readString(parsed.body, 'reviewerProvider')
  const reviewerModel = readString(parsed.body, 'reviewerModel')
  const matterLinkConfirmed = parsed.body.matterLinkConfirmed
  const notes =
    typeof parsed.body.notes === 'string' ? parsed.body.notes : null
  const harnessVersion = readString(parsed.body, 'harnessVersion')

  if (
    payloadHash === null ||
    evidenceHash === null ||
    verdictRaw === null ||
    !REVIEW_VERDICT_SET.has(verdictRaw) ||
    reviewerProvider === null ||
    reviewerModel === null ||
    typeof matterLinkConfirmed !== 'boolean' ||
    notes === null ||
    harnessVersion === null
  ) {
    return jsonResponse(400, { error: 'invalid_attest_args' })
  }

  try {
    const result = await ctx.runMutation(
      internal.v3.gate.recordReviewAttestation,
      {
        payloadHash,
        evidenceHash,
        verdict: verdictRaw as V3ReviewVerdict,
        reviewerProvider,
        reviewerModel,
        matterLinkConfirmed,
        notes,
        harnessVersion,
      },
    )
    return jsonResponse(200, result)
  } catch {
    return jsonResponse(500, { error: 'attest_failed' })
  }
})

export const submit = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const rawCandidate = parsed.body.candidate
  const jobId = readString(parsed.body, 'jobId')
  const leaseToken = readString(parsed.body, 'leaseToken')
  if (!isRecord(rawCandidate)) {
    return jsonResponse(400, { error: 'invalid_submit_args' })
  }
  if (jobId === null || leaseToken === null) {
    return jsonResponse(400, { error: 'missing_lease_credentials' })
  }

  // Basic top-level shape check before Convex argument validator runs.
  if (
    typeof rawCandidate.matterKey !== 'string' ||
    typeof rawCandidate.slug !== 'string' ||
    typeof rawCandidate.bodySlug !== 'string' ||
    typeof rawCandidate.title !== 'string' ||
    typeof rawCandidate.plainSummary !== 'string' ||
    !Array.isArray(rawCandidate.citations) ||
    !Array.isArray(rawCandidate.visualBlocks)
  ) {
    return jsonResponse(400, { error: 'invalid_candidate_shape' })
  }

  try {
    // Never accept client-supplied `today` overrides over HTTP; server derives Chicago date.
    const result = await ctx.runMutation(internal.v3.gate.submitCandidate, {
      candidate: rawCandidate as unknown as V3CandidatePayload,
      jobId: jobId as Id<'v3WorkQueue'>,
      leaseToken,
    })
    return jsonResponse(result.accepted ? 200 : 422, result)
  } catch {
    return jsonResponse(400, { error: 'invalid_candidate' })
  }
})

export const matters = httpAction(async (ctx, request) => {
  if (
    !(await verifyNewsroomAuth(request)) &&
    !(await verifyReviewerAuth(request))
  ) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const matterKey = readOptionalString(parsed.body, 'matterKey')
  const bodySlug = readOptionalString(parsed.body, 'bodySlug')
  const state = readOptionalString(parsed.body, 'state')
  const limit = readOptionalNumber(parsed.body, 'limit')

  if (
    !matterKey.ok ||
    !bodySlug.ok ||
    !state.ok ||
    !limit.ok ||
    (state.value !== undefined && !MATTER_STATE_SET.has(state.value))
  ) {
    return jsonResponse(400, { error: 'invalid_matters_query' })
  }

  try {
    const result = await ctx.runQuery(
      internal.v3.public.lookupMattersForNewsroom,
      {
        ...(matterKey.value === undefined ? {} : { matterKey: matterKey.value }),
        ...(bodySlug.value === undefined ? {} : { bodySlug: bodySlug.value }),
        ...(state.value === undefined
          ? {}
          : { state: state.value as V3MatterState }),
        ...(limit.value === undefined ? {} : { limit: limit.value }),
      },
    )
    return jsonResponse(200, result)
  } catch {
    return jsonResponse(500, { error: 'matters_lookup_failed' })
  }
})

export const doc = httpAction(async (ctx, request) => {
  if (
    !(await verifyNewsroomAuth(request)) &&
    !(await verifyReviewerAuth(request))
  ) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const sourceDocumentId = readString(parsed.body, 'sourceDocumentId')
  if (sourceDocumentId === null) {
    return jsonResponse(400, { error: 'invalid_doc_args' })
  }

  try {
    const document = await ctx.runQuery(
      internal.v3.public.getSourceDocumentForNewsroom,
      { sourceDocumentId },
    )
    if (document === null) {
      return jsonResponse(404, { error: 'document_not_found' })
    }
    const ocrArtifact = await ctx.runQuery(
      internal.v3.watchers.getOcrArtifactForNewsroom,
      { sourceDocumentId },
    )
    const enrichedDocument = ocrArtifact.needsOcr
      ? {
          ...document,
          needsOcr: true,
          ...(ocrArtifact.pdfUrl === undefined
            ? {}
            : { pdfUrl: ocrArtifact.pdfUrl }),
          ...(ocrArtifact.pdfSha256 === undefined
            ? {}
            : { pdfSha256: ocrArtifact.pdfSha256 }),
        }
      : document
    return jsonResponse(200, { document: enrichedDocument })
  } catch {
    return jsonResponse(500, { error: 'doc_lookup_failed' })
  }
})

export function classifyCompleteOcrException(err: unknown): 400 | 500 {
  if (!(err instanceof Error)) return 500
  const msg = err.message
  if (
    msg.includes('ArgumentValidationError') ||
    msg.includes('Validator error') ||
    msg.includes('Invalid argument') ||
    msg.includes('Unable to decode ID') ||
    msg.includes('Found ID from table')
  ) {
    return 400
  }
  return 500
}

export const completeOcr = httpAction(async (ctx, request) => {
  if (!(await verifyNewsroomAuth(request))) {
    return jsonResponse(401, { error: 'unauthorized' })
  }
  const parsed = await parseJsonObject(request)
  if (!parsed.ok) return parsed.response

  const jobId = readString(parsed.body, 'jobId')
  const leaseToken = readString(parsed.body, 'leaseToken')
  const docId = readString(parsed.body, 'docId')
  const bodySlug = readString(parsed.body, 'bodySlug')
  const expectedPdfSha256 = readString(parsed.body, 'expectedPdfSha256')
  const extractedText =
    typeof parsed.body.extractedText === 'string'
      ? parsed.body.extractedText
      : null
  const ocrEngine = readString(parsed.body, 'ocrEngine')
  const pageCount = readOptionalNumber(parsed.body, 'pageCount')
  const harnessVersion = readOptionalString(parsed.body, 'harnessVersion')

  if (
    jobId === null ||
    leaseToken === null ||
    docId === null ||
    bodySlug === null ||
    expectedPdfSha256 === null ||
    extractedText === null ||
    ocrEngine === null ||
    !pageCount.ok ||
    !harnessVersion.ok
  ) {
    return jsonResponse(400, { ok: false, error: 'invalid_complete_ocr_args' })
  }

  if (
    extractedText.length > 450_000 ||
    new TextEncoder().encode(extractedText).byteLength > 900_000
  ) {
    return jsonResponse(400, {
      ok: false,
      error: 'invalid_extracted_text',
      message:
        'OCR extractedText exceeds maximum allowed size (450,000 characters / 900,000 bytes).',
    })
  }

  try {
    const result = await ctx.runMutation(internal.v3.watchers.completeOcrPdf, {
      jobId: jobId as Id<'v3WorkQueue'>,
      leaseToken,
      docId: docId as Id<'sourceDocuments'>,
      bodySlug,
      expectedPdfSha256,
      extractedText,
      ocrEngine,
      ...(pageCount.value === undefined ? {} : { pageCount: pageCount.value }),
      ...(harnessVersion.value === undefined
        ? {}
        : { harnessVersion: harnessVersion.value }),
    })
    if (result.ok) {
      return jsonResponse(200, result)
    }
    const status =
      result.kind === 'not_found'
        ? 404
        : result.kind === 'invalid'
          ? 400
          : 409
    return jsonResponse(status, {
      ok: false,
      error: result.code,
      message: result.message,
    })
  } catch (err) {
    if (classifyCompleteOcrException(err) === 400) {
      return jsonResponse(400, { ok: false, error: 'invalid_complete_ocr_args' })
    }
    return jsonResponse(500, { ok: false, error: 'complete_ocr_failed' })
  }
})

export function registerV3NewsroomRoutes(http: HttpRouter): void {
  http.route({
    path: '/api/v3/newsroom/claim',
    method: 'POST',
    handler: claim,
  })
  http.route({
    path: '/api/v3/newsroom/heartbeat',
    method: 'POST',
    handler: heartbeat,
  })
  http.route({
    path: '/api/v3/newsroom/complete',
    method: 'POST',
    handler: complete,
  })
  http.route({
    path: '/api/v3/newsroom/fail',
    method: 'POST',
    handler: fail,
  })
  http.route({
    path: '/api/v3/newsroom/archive-doc',
    method: 'POST',
    handler: archiveDoc,
  })
  http.route({
    path: '/api/v3/newsroom/fetch-official-url',
    method: 'POST',
    handler: fetchOfficialUrl,
  })
  http.route({
    path: '/api/v3/newsroom/stage-review',
    method: 'POST',
    handler: stageReview,
  })
  http.route({
    path: '/api/v3/newsroom/claim-review',
    method: 'POST',
    handler: claimReview,
  })
  http.route({
    path: '/api/v3/newsroom/review-status',
    method: 'POST',
    handler: reviewStatus,
  })
  http.route({
    path: '/api/v3/newsroom/attest',
    method: 'POST',
    handler: attest,
  })
  http.route({
    path: '/api/v3/newsroom/submit',
    method: 'POST',
    handler: submit,
  })
  http.route({
    path: '/api/v3/newsroom/matters',
    method: 'POST',
    handler: matters,
  })
  http.route({
    path: '/api/v3/newsroom/doc',
    method: 'POST',
    handler: doc,
  })
  http.route({
    path: '/api/v3/newsroom/complete-ocr',
    method: 'POST',
    handler: completeOcr,
  })
}
