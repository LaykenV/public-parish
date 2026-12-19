import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import * as adapters from '../sources/adapters'
import { modules } from '../test.setup'
import { computeEvidenceHash, computePayloadHash, sha256Hex } from './hash'
import { classifyCompleteOcrException } from './httpApi'
import {
  inferDocKindFromListing,
  prioritizePollCandidates,
  resolvePollLimits,
  selectPrioritizedListingCandidates,
} from './poll'
import type { V3AnyDocumentId, V3CandidatePayload } from './validators'

const NOW = Date.parse('2026-12-18T14:00:00Z')
const TODAY = '2026-12-18'
const WORKER_TOKEN = 'v3-worker-secret-token-1234567890'
const REVIEWER_TOKEN = 'v3-reviewer-secret-token-0987654321'

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}
type Harness = ReturnType<typeof setup>

// Minimal valid 1-page PDF with zero text content (simulates a scanned image-only PDF).
function makeEmptyScannedPdfBytes(): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
    '4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n',
  ]
  const header = '%PDF-1.4\n'
  const offsets: number[] = []
  let body = header
  for (const obj of objects) {
    offsets.push(body.length)
    body += obj
  }
  const xrefOffset = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice())
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function publishMatterFromDoc(
  t: Harness,
  params: {
    docId: V3AnyDocumentId
    contentHash: string
    url: string
    matterKey: string
    slug: string
    title: string
    plainSummary: string
    quote: string
    category?: V3CandidatePayload['category']
    jurisdictionSlug?: V3CandidatePayload['jurisdictionSlug']
    bodySlug?: string
  },
) {
  const candidate: V3CandidatePayload = {
    matterKey: params.matterKey,
    slug: params.slug,
    bodySlug: params.bodySlug ?? 'lafayette-parish',
    jurisdictionSlug: params.jurisdictionSlug ?? 'lafayette-parish',
    category: params.category ?? 'contracts_spending',
    title: params.title,
    plainSummary: params.plainSummary,
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: '2026-12-17',
    anchorType: 'ordinance',
    anchorValue: params.matterKey.split(':')[1] ?? 'PO-100-2026',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'cit-1',
        sourceDocumentId: params.docId,
        contentHash: params.contentHash,
        quote: params.quote,
        locator: 'Page 1',
        url: params.url,
        docKind: 'minutes',
      },
    ],
    visualBlocks: [],
    priorityScore: 82,
    priorityRationale: 'Council adopted a binding parish contract.',
    alertRecommended: false,
    trackerSlugs: [],
    legacyReceiptSlugs: [],
    writerModel: 'google/gemini-4-neon',
    writerProvider: 'google',
    harnessVersion: 'v3.0.0',
  }

  const payloadHash = await computePayloadHash(candidate)
  const evidenceHash = await computeEvidenceHash([
    { sourceDocumentId: params.docId, contentHash: params.contentHash },
  ])
  await t.mutation(internal.v3.gate.recordReviewAttestation, {
    payloadHash,
    evidenceHash,
    verdict: 'approved',
    reviewerProvider: 'anthropic',
    reviewerModel: 'claude-sonnet-4',
    matterLinkConfirmed: false,
    notes: 'Verified against official record.',
    harnessVersion: 'v3.0.0',
  })
  const res = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate,
    today: TODAY,
    now: NOW,
  })
  if (!res.accepted) {
    throw new Error(`Failed to seed V3 matter: ${res.reasons.join('; ')}`)
  }
  return res
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('V3_NEWSROOM_TOKEN', WORKER_TOKEN)
  vi.stubEnv('V3_REVIEWER_TOKEN', REVIEWER_TOKEN)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('scanned PDF OCR pipeline', () => {
  test('recordPendingOcrPdf -> /doc -> /complete-ocr enforces auth, SHA-256, and enqueues ingest_doc', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const pdfBytes = makeEmptyScannedPdfBytes()
    const pdfSha256 = await sha256Bytes(pdfBytes)
    const storageId = await t.run(async (ctx) => {
      return await ctx.storage.store(
        new Blob([pdfBytes.slice()], { type: 'application/pdf' }),
      )
    })

    const pending = await t.mutation(internal.v3.watchers.recordPendingOcrPdf, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/records/scanned-minutes-2026-12.pdf',
      title: 'Lafayette Council Minutes December 2026 (Scanned)',
      docKind: 'minutes',
      ocrStorageId: storageId,
      pdfSha256,
      now: NOW,
    })

    expect(pending.status).toBe('new')
    expect(pending.needsOcr).toBe(true)
    expect(pending.contentHash).toBe(pdfSha256)
    expect(pending.jobId).not.toBeNull()

    // Verify queued ocr_pdf job payload and dedupeKey
    const queuedJob = await t.run(async (ctx) => {
      return await ctx.db.get('v3WorkQueue', pending.jobId!)
    })
    expect(queuedJob).not.toBeNull()
    expect(queuedJob?.jobType).toBe('ocr_pdf')
    expect(queuedJob?.dedupeKey).toBe(`ocr_pdf:lafayette-parish:${pdfSha256}`)
    expect(JSON.parse(queuedJob!.payloadJson)).toMatchObject({
      url: 'https://www.lafayettela.gov/records/scanned-minutes-2026-12.pdf',
      title: 'Lafayette Council Minutes December 2026 (Scanned)',
      bodySlug: 'lafayette-parish',
      docKind: 'minutes',
      pdfSha256,
    })

    // POST /api/v3/newsroom/doc returns needsOcr: true + pdfUrl + pdfSha256
    const docRes = await t.fetch('/api/v3/newsroom/doc', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sourceDocumentId: pending.sourceDocumentId }),
    })
    expect(docRes.status).toBe(200)
    const docBody = (await docRes.json()) as {
      document: {
        sourceDocumentId: string
        needsOcr?: boolean
        pdfUrl?: string
        pdfSha256?: string
        provenance?: string
        extractedText: string
      }
    }
    expect(docBody.document.sourceDocumentId).toBe(pending.sourceDocumentId)
    expect(docBody.document.needsOcr).toBe(true)
    expect(typeof docBody.document.pdfUrl).toBe('string')
    expect(docBody.document.pdfUrl!.length).toBeGreaterThan(0)
    expect(docBody.document.pdfSha256).toBe(pdfSha256)
    expect(docBody.document.provenance).toBe('server_verified')
    expect(docBody.document.extractedText).toBe('')

    // Claim the queued ocr_pdf job to obtain valid lease credentials
    const claimRes = await t.fetch('/api/v3/newsroom/claim', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ leaseOwner: 'ocr-worker-1', limit: 1 }),
    })
    expect(claimRes.status).toBe(200)
    const claimBody = (await claimRes.json()) as {
      jobs: Array<{ jobId: Id<'v3WorkQueue'>; leaseToken: string }>
    }
    expect(claimBody.jobs).toHaveLength(1)
    const { jobId, leaseToken } = claimBody.jobs[0]
    expect(jobId).toBe(pending.jobId)

    const ocrText = [
      '[[Page 1]]',
      'Lafayette Parish Council Regular Meeting Minutes - December 17, 2026.',
      'Ordinance PO-099-2026 adopted by a 5-0 vote awarding $840,000 for road overlay repairs.',
    ].join('\n')

    // Reject reviewer token with 401
    const reviewerRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REVIEWER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(reviewerRes.status).toBe(401)

    // Reject missing lease credentials with 400
    const missingLeaseRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(missingLeaseRes.status).toBe(400)

    // Reject wrong leaseToken with 409
    const wrongLeaseRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken: 'wrong-lease-token',
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(wrongLeaseRes.status).toBe(409)
    expect(await wrongLeaseRes.json()).toMatchObject({
      ok: false,
      error: 'lease_mismatch',
    })

    // Reject wrong SHA-256 with 409
    const wrongHashRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: '0'.repeat(64),
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(wrongHashRes.status).toBe(409)
    expect(await wrongHashRes.json()).toMatchObject({
      ok: false,
      error: 'sha256_mismatch',
    })

    // Reject too-short OCR text (<20 non-whitespace chars outside page marker) with 400
    const shortTextRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\ntoo short text',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(shortTextRes.status).toBe(400)
    expect(await shortTextRes.json()).toMatchObject({
      ok: false,
      error: 'invalid_extracted_text',
    })

    // Reject oversized OCR text (>450,000 chars) explicitly with 400 (never silently truncate)
    const oversizedRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: 'A'.repeat(450_001),
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(oversizedRes.status).toBe(400)
    expect(await oversizedRes.json()).toMatchObject({
      ok: false,
      error: 'invalid_extracted_text',
    })

    // Succeed with writer token, valid lease, & matching SHA-256
    const okRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
        pageCount: 1,
        harnessVersion: 'v3.1.0',
      }),
    })
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as {
      ok: boolean
      docId: Id<'sourceDocuments'>
      enqueuedJobId: Id<'v3WorkQueue'>
      contentHash: string
    }
    expect(okBody.ok).toBe(true)
    expect(okBody.docId).toBe(pending.sourceDocumentId)
    expect(okBody.contentHash).toBe(pdfSha256)

    // Verify sourceDocuments, v3DocumentMeta (distinct server_verified_ocr provenance), and enqueued ingest_doc job
    const state = await t.run(async (ctx) => {
      const doc = await ctx.db.get('sourceDocuments', pending.sourceDocumentId)
      const meta = await ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', pending.sourceDocumentId),
        )
        .unique()
      const job = await ctx.db.get('v3WorkQueue', okBody.enqueuedJobId)
      return { doc, meta, job }
    })
    expect(state.doc?.extractedText).toBe(ocrText)
    expect(state.doc?.extractedTextTruncated).toBe(false)
    expect(state.doc?.parsedPages).toBe(1)
    expect(state.doc?.contentHash).toBe(pdfSha256)
    expect(state.meta?.needsOcr).toBe(false)
    expect(state.meta?.provenance).toBe('server_verified_ocr')
    expect(state.meta?.ocrEngine).toBe('tesseract-5')
    expect(typeof state.meta?.ocrCompletedAt).toBe('number')
    expect(state.job?.jobType).toBe('ingest_doc')
    expect(state.job?.sourceDocumentId).toBe(pending.sourceDocumentId)
    expect(state.job?.dedupeKey).toBe(`ingest_doc:lafayette-parish:${pdfSha256}`)

    // Verify gate accepts official outcome + money claims backed by server_verified_ocr
    const gateRes = await publishMatterFromDoc(t, {
      docId: pending.sourceDocumentId,
      contentHash: pdfSha256,
      url: 'https://www.lafayettela.gov/records/scanned-minutes-2026-12.pdf',
      matterKey: 'lafayette-parish:ord-2026-099',
      slug: 'v3-lafayette-road-overlay-repairs-ocr',
      title: 'Lafayette Council approves $840,000 road overlay repairs',
      plainSummary:
        'The council adopted Ordinance PO-099-2026 by a 5-0 vote awarding $840,000 for road overlay repairs.',
      quote:
        'Ordinance PO-099-2026 adopted by a 5-0 vote awarding $840,000 for road overlay repairs.',
      category: 'contracts_spending',
    })
    expect(gateRes.accepted).toBe(true)

    // Subsequent /doc returns updated text, server_verified_ocr provenance, and no longer flags needsOcr
    const docAfterRes = await t.fetch('/api/v3/newsroom/doc', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sourceDocumentId: pending.sourceDocumentId }),
    })
    expect(docAfterRes.status).toBe(200)
    const docAfterBody = (await docAfterRes.json()) as {
      document: {
        extractedText: string
        needsOcr?: boolean
        provenance?: string
      }
    }
    expect(docAfterBody.document.extractedText).toBe(ocrText)
    expect(docAfterBody.document.needsOcr).toBeUndefined()
    expect(docAfterBody.document.provenance).toBe('server_verified_ocr')

    // Re-submitting complete-ocr rejects cleanly with 409 not_pending_ocr
    const repeatRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId,
        leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: ocrText,
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(repeatRes.status).toBe(409)
    expect(await repeatRes.json()).toMatchObject({
      ok: false,
      error: 'not_pending_ocr',
    })
  })

  test('complete-ocr enforces lease expiry, job scope, 20-char min alignment, 404 on missing doc/job, and never flattens unexpected errors', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const pdfBytes = makeEmptyScannedPdfBytes()
    const pdfSha256 = await sha256Bytes(pdfBytes)
    const storageId = await t.run(async (ctx) => {
      return await ctx.storage.store(
        new Blob([pdfBytes.slice()], { type: 'application/pdf' }),
      )
    })

    const pending = await t.mutation(internal.v3.watchers.recordPendingOcrPdf, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/records/scanned-short-2026.pdf',
      title: 'Lafayette Short Scanned Notice',
      docKind: 'minutes',
      ocrStorageId: storageId,
      pdfSha256,
      now: NOW,
    })

    // Also enqueue an unrelated ingest_doc job to test jobType / scope mismatch
    const otherDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/other-agenda.html',
        title: 'Other Agenda',
        extractedText: '[[Section 1]]\nRegular agenda notice for Lafayette Parish.',
        docKind: 'agenda',
        now: NOW,
      },
    )

    // Claim both jobs with short 5s lease
    const claimed = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'ocr-worker-2',
      limit: 5,
      leaseMs: 5_000,
      now: NOW,
    })
    const ocrLease = claimed.find((j) => j.jobId === pending.jobId)!
    const ingestLease = claimed.find((j) => j.jobId === otherDoc.jobId)!
    expect(ocrLease).toBeDefined()
    expect(ingestLease).toBeDefined()

    // Non-ocr_pdf jobId / mismatched docId -> 409 job_scope_mismatch
    const scopeRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId: ingestLease.jobId,
        leaseToken: ingestLease.leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\nMotion passed 5-0 unanimously.',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(scopeRes.status).toBe(409)
    expect(await scopeRes.json()).toMatchObject({
      ok: false,
      error: 'job_scope_mismatch',
    })

    // Expire the lease -> 409 lease_expired
    vi.setSystemTime(NOW + 10_000)
    const expiredRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId: ocrLease.jobId,
        leaseToken: ocrLease.leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\nMotion passed 5-0 unanimously.',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(expiredRes.status).toBe(409)
    expect(await expiredRes.json()).toMatchObject({
      ok: false,
      error: 'lease_expired',
    })

    // Extend lease and verify 24 non-whitespace chars (>=20, <40) succeeds!
    await t.run(async (ctx) => {
      await ctx.db.patch('v3WorkQueue', ocrLease.jobId, {
        leaseExpiresAt: NOW + 60_000,
      })
    })
    const shortValidRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId: ocrLease.jobId,
        leaseToken: ocrLease.leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\nMotion passed 5-0 unanimously.',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(shortValidRes.status).toBe(200)

    // Deleted jobId -> 404 not_found
    await t.run(async (ctx) => {
      await ctx.db.delete('v3WorkQueue', ocrLease.jobId)
    })
    const missingJobRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId: ocrLease.jobId,
        leaseToken: ocrLease.leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\nMotion passed 5-0 unanimously.',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(missingJobRes.status).toBe(404)
    expect(await missingJobRes.json()).toMatchObject({
      ok: false,
      error: 'not_found',
    })

    // Malformed Convex ID -> 400 invalid_complete_ocr_args
    const badIdRes = await t.fetch('/api/v3/newsroom/complete-ocr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WORKER_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jobId: 'not-a-valid-convex-id',
        leaseToken: ocrLease.leaseToken,
        docId: pending.sourceDocumentId,
        bodySlug: 'lafayette-parish',
        expectedPdfSha256: pdfSha256,
        extractedText: '[[Page 1]]\nMotion passed 5-0 unanimously.',
        ocrEngine: 'tesseract-5',
      }),
    })
    expect(badIdRes.status).toBe(400)

    // Unexpected/transient internal errors map to 500, never flattened to 400
    expect(classifyCompleteOcrException(new Error('Write conflict'))).toBe(500)
    expect(classifyCompleteOcrException(new Error('Transient timeout'))).toBe(500)
    expect(classifyCompleteOcrException('unknown failure')).toBe(500)
    expect(
      classifyCompleteOcrException(
        new Error('ArgumentValidationError: Invalid argument'),
      ),
    ).toBe(400)
  })

  test('fetchOfficialUrl stores scanned PDF bytes in storage and enqueues ocr_pdf instead of throwing', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const pdfBytes = makeEmptyScannedPdfBytes()
    const expectedSha = await sha256Bytes(pdfBytes)
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(pdfBytes.slice(), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        }),
    )

    const fetched = await t.action(internal.v3.archiveFetch.fetchOfficialUrl, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/records/scanned-order.pdf',
      docKind: 'minutes',
      title: 'Scanned Minutes PDF',
    })

    expect(fetched.archived).toBe(true)
    expect(fetched.needsOcr).toBe(true)
    expect(fetched.isPdf).toBe(true)
    expect(fetched.provenance).toBe('server_verified')
    expect(fetched.contentHash).toBe(expectedSha)
    expect(fetched.pdfSha256).toBe(expectedSha)
    expect(fetched.jobId).not.toBeNull()

    const artifact = await t.query(
      internal.v3.watchers.getOcrArtifactForNewsroom,
      { sourceDocumentId: fetched.sourceDocumentId },
    )
    expect(artifact.needsOcr).toBe(true)
    expect(artifact.pdfSha256).toBe(expectedSha)
    expect(typeof artifact.pdfUrl).toBe('string')
  })
})

describe('legacy /receipt/$slug redirect backfill', () => {
  test('links published V2 receipts to V3 matters by sourceDocumentId or normalized URL+jurisdiction, idempotently across pages', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const sharedDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-minutes.pdf?item=42&b=1',
        title: 'Lafayette Council Minutes Dec 2026',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-101-2026 adopted by a 4-1 vote awarding $950,000 for Vermilion drainage culvert repairs.',
          'Ordinance PO-102-2026 adopted by a 5-0 vote approving $310,000 for water meter replacements.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    const urlMatchedDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-11-ordinance.pdf?b=2&a=1',
        title: 'Lafayette Street Paving Ordinance',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-088-2026 adopted awarding $600,000 for parish street resurfacing.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    await publishMatterFromDoc(t, {
      docId: sharedDoc.sourceDocumentId,
      contentHash: sharedDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-minutes.pdf?item=42&b=1',
      matterKey: 'lafayette-parish:ord-2026-101',
      slug: 'v3-lafayette-drainage-culvert-repairs',
      title: 'Lafayette Council approves $950,000 drainage culvert repairs',
      plainSummary:
        'The council adopted Ordinance PO-101-2026 awarding $950,000 for Vermilion drainage culvert repairs.',
      quote:
        'Ordinance PO-101-2026 adopted by a 4-1 vote awarding $950,000 for Vermilion drainage culvert repairs.',
      category: 'coastal_infra',
    })

    await publishMatterFromDoc(t, {
      docId: sharedDoc.sourceDocumentId,
      contentHash: sharedDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-minutes.pdf?item=42&b=1',
      matterKey: 'lafayette-parish:ord-2026-102',
      slug: 'v3-lafayette-water-meter-replacements',
      title: 'Lafayette Council approves $310,000 water meter replacements',
      plainSummary:
        'The council adopted Ordinance PO-102-2026 approving $310,000 for water meter replacements.',
      quote:
        'Ordinance PO-102-2026 adopted by a 5-0 vote approving $310,000 for water meter replacements.',
      category: 'utilities',
    })

    await publishMatterFromDoc(t, {
      docId: urlMatchedDoc.sourceDocumentId,
      contentHash: urlMatchedDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-11-ordinance.pdf?b=2&a=1',
      matterKey: 'lafayette-parish:ord-2026-088',
      slug: 'v3-lafayette-street-resurfacing',
      title: 'Lafayette Council approves $600,000 street resurfacing',
      plainSummary:
        'The council adopted Ordinance PO-088-2026 awarding $600,000 for parish street resurfacing.',
      quote:
        'Ordinance PO-088-2026 adopted awarding $600,000 for parish street resurfacing.',
      category: 'contracts_spending',
    })

    // Seed V2 receipts (3 verified + 1 flagged that must be ignored)
    await t.run(async (ctx) => {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique()
      const otherDocId = await ctx.db.insert('sourceDocuments', {
        sourceId: source!._id,
        // Different doc row, different protocol/www/param order + utm param
        url: 'http://lafayettela.gov/records/2026-11-ordinance.pdf/?a=1&utm_source=portal&b=2#page=1',
        title: 'Street Paving Copy',
        contentHash: await sha256Hex('street-paving-copy'),
        extractedText: 'Street paving copy',
        extractedTextTruncated: false,
        fetchedAt: NOW,
        status: 'extracted',
      })
      const unmatchedDocId = await ctx.db.insert('sourceDocuments', {
        sourceId: source!._id,
        url: 'https://www.lafayettela.gov/records/unmatched-2024.pdf',
        title: 'Old Unmatched Record',
        contentHash: await sha256Hex('unmatched'),
        extractedText: 'Old unmatched record',
        extractedTextTruncated: false,
        fetchedAt: NOW,
        status: 'extracted',
      })

      const baseReceipt = {
        sourceId: source!._id,
        tldrBullets: ['Summary bullet'],
        moneyImpact: { summary: 'Contract award' },
        status: 'approved' as const,
        nextDeadline: {},
        heatSignals: ['contract_over_100k' as const],
        heatReason: 'Major contract',
        heatModelScore: 70,
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'v1', review: 'v1' },
        publishedAt: NOW,
        searchText: 'lafayette',
      }

      // 1. Shared sourceDocumentId with 2 V3 matters -> should pick drainage over water meter
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-lafayette-drainage-culvert',
        documentId: sharedDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'coastal_infra',
        headline: 'Lafayette approves $950,000 drainage culvert repairs',
        citizenHeatScore: 85,
        citations: [
          {
            quote: 'Vermilion drainage culvert repairs',
            pageOrSection: 'Page 1',
            url: 'https://www.lafayettela.gov/records/2026-12-minutes.pdf?item=42&b=1',
          },
        ],
        reviewState: 'verified',
      })

      // 2. Different sourceDocumentId, matched via normalized official URL + jurisdiction
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-lafayette-street-resurfacing',
        documentId: otherDocId,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Lafayette approves $600,000 street resurfacing',
        citizenHeatScore: 75,
        citations: [
          {
            quote: 'parish street resurfacing',
            pageOrSection: 'Page 1',
            url: 'http://lafayettela.gov/records/2026-11-ordinance.pdf/?a=1&utm_source=portal&b=2#page=1',
          },
        ],
        reviewState: 'verified',
      })

      // 3. Same URL as #2, but WRONG jurisdiction -> must be skipped
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-orleans-wrong-parish',
        documentId: otherDocId,
        jurisdictionSlug: 'orleans-parish',
        category: 'contracts_spending',
        headline: 'Unrelated Orleans receipt',
        citizenHeatScore: 65,
        citations: [
          {
            quote: 'parish street resurfacing',
            pageOrSection: 'Page 1',
            url: 'https://lafayettela.gov/records/2026-11-ordinance.pdf?a=1&b=2',
          },
        ],
        reviewState: 'verified',
      })

      // 4. Unmatched verified receipt -> skipped
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-lafayette-unmatched',
        documentId: unmatchedDocId,
        jurisdictionSlug: 'lafayette-parish',
        category: 'other',
        headline: 'Old routine proclamation',
        citizenHeatScore: 30,
        citations: [],
        reviewState: 'verified',
      })

      // 5. Flagged (unpublished) receipt -> must never be processed or linked
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-flagged-never-redirect',
        documentId: sharedDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'coastal_infra',
        headline: 'Flagged drainage draft',
        citizenHeatScore: 80,
        citations: [],
        reviewState: 'flagged',
      })
    })

    // Run paginated backfill with batchSize: 2
    let cursor: string | undefined
    let totalProcessed = 0
    let totalLinked = 0
    let totalSkipped = 0
    let batches = 0
    let isDone = false
    for (let step = 0; step < 10 && !isDone; step += 1) {
      const page = await t.mutation(
        internal.v3.watchers.backfillLegacyRedirects,
        {
          ...(cursor === undefined ? {} : { cursor }),
          batchSize: 2,
        },
      )
      batches += 1
      totalProcessed += page.processed
      totalLinked += page.linked
      totalSkipped += page.skipped
      if (page.isDone) {
        expect(page.nextCursor).toBeUndefined()
        isDone = true
      } else {
        expect(typeof page.nextCursor).toBe('string')
        cursor = page.nextCursor
      }
    }
    expect(isDone).toBe(true)

    expect(batches).toBeGreaterThanOrEqual(2)
    expect(totalProcessed).toBe(4) // 4 verified receipts; flagged receipt excluded
    expect(totalLinked).toBe(2)
    expect(totalSkipped).toBe(2)

    // Verify O(1) resolution via public queries
    const r1 = await t.query(api.v3.public.resolveLegacyReceiptSlug, {
      legacySlug: 'v2-lafayette-drainage-culvert',
    })
    expect(r1).toEqual({
      matterSlug: 'v3-lafayette-drainage-culvert-repairs',
      matterKey: 'lafayette-parish:ord-2026-101',
    })

    const r2 = await t.query(api.v3.public.resolveLegacyReceiptSlug, {
      legacySlug: 'v2-lafayette-street-resurfacing',
    })
    expect(r2).toEqual({
      matterSlug: 'v3-lafayette-street-resurfacing',
      matterKey: 'lafayette-parish:ord-2026-088',
    })

    expect(
      await t.query(api.v3.public.resolveLegacyReceiptSlug, {
        legacySlug: 'v2-orleans-wrong-parish',
      }),
    ).toBeNull()
    expect(
      await t.query(api.v3.public.resolveLegacyReceiptSlug, {
        legacySlug: 'v2-flagged-never-redirect',
      }),
    ).toBeNull()

    // Verify legacyReceiptSlugs was updated on v3Matters
    const matter1 = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'v2-lafayette-drainage-culvert',
    })
    expect(matter1?.matter.slug).toBe('v3-lafayette-drainage-culvert-repairs')
    expect(matter1?.matter.legacyReceiptSlugs).toContain(
      'v2-lafayette-drainage-culvert',
    )

    // Idempotency: re-running links 0 and skips all 4 without duplicating slugs
    const rerun = await t.mutation(
      internal.v3.watchers.backfillLegacyRedirects,
      { batchSize: 25 },
    )
    expect(rerun.isDone).toBe(true)
    expect(rerun.processed).toBe(4)
    expect(rerun.linked).toBe(0)
    expect(rerun.skipped).toBe(4)

    const matter1After = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'v3-lafayette-drainage-culvert-repairs',
    })
    expect(matter1After?.matter.legacyReceiptSlugs).toEqual([
      'v2-lafayette-drainage-culvert',
    ])
  })

  test('precision & eligibility: multi-item packet skips unrelated/tied receipts, cross-jurisdiction, superseded events, unpublished receipts, and inactive pipelinePublications', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const packetDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
        title: 'Lafayette Multi-Item Packet Dec 2026',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-201-2026 adopted by a 5-0 vote approving $420,000 for Ambasssador sewer pump station upgrades.',
          'Ordinance PO-202-2026 adopted by a 5-0 vote approving $250,000 for library branch roof repairs.',
          'Ordinance PO-203-2026 adopted by a 5-0 vote approving $180,000 for drainage canal dredging phase alpha.',
          'Ordinance PO-204-2026 adopted by a 5-0 vote approving $190,000 for drainage canal dredging phase beta.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    const soleMatterDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-sole-doc.pdf',
        title: 'Lafayette Sole Matter Minutes',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-210-2026 adopted by a 5-0 vote approving $715,000 for fire truck procurement.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    const supersededDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-superseded-doc.pdf',
        title: 'Lafayette Superseded Minutes',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-220-2026 adopted by a 5-0 vote approving $300,000 for bridge deck sealing.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    const replacementDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-corrected-doc.pdf',
        title: 'Lafayette Corrected Minutes',
        extractedText: [
          '[[Page 1]]',
          'Ordinance PO-220-2026 corrected by a 5-0 vote approving $300,000 for bridge deck sealing.',
        ].join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    // Multi-item packet matters
    await publishMatterFromDoc(t, {
      docId: packetDoc.sourceDocumentId,
      contentHash: packetDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
      matterKey: 'lafayette-parish:PO-201-2026',
      slug: 'v3-lafayette-sewer-pump-upgrades',
      title: 'Lafayette approves $420,000 sewer pump station upgrades',
      plainSummary:
        'Adopted Ordinance PO-201-2026 for $420,000 sewer pump station upgrades.',
      quote:
        'Ordinance PO-201-2026 adopted by a 5-0 vote approving $420,000 for Ambasssador sewer pump station upgrades.',
      category: 'utilities',
    })

    await publishMatterFromDoc(t, {
      docId: packetDoc.sourceDocumentId,
      contentHash: packetDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
      matterKey: 'lafayette-parish:PO-202-2026',
      slug: 'v3-lafayette-library-roof-repairs',
      title: 'Lafayette approves $250,000 library branch roof repairs',
      plainSummary:
        'Adopted Ordinance PO-202-2026 for $250,000 library branch roof repairs.',
      quote:
        'Ordinance PO-202-2026 adopted by a 5-0 vote approving $250,000 for library branch roof repairs.',
      category: 'contracts_spending',
    })

    // Two tied drainage canal dredging matters on the SAME sourceDocumentId
    await publishMatterFromDoc(t, {
      docId: packetDoc.sourceDocumentId,
      contentHash: packetDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
      matterKey: 'lafayette-parish:PO-203-2026',
      slug: 'v3-lafayette-drainage-canal-dredging-a',
      title: 'Lafayette approves drainage canal dredging',
      plainSummary: 'Adopted Ordinance PO-203-2026 for drainage canal dredging.',
      quote:
        'Ordinance PO-203-2026 adopted by a 5-0 vote approving $180,000 for drainage canal dredging phase alpha.',
      category: 'coastal_infra',
    })

    await publishMatterFromDoc(t, {
      docId: packetDoc.sourceDocumentId,
      contentHash: packetDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
      matterKey: 'lafayette-parish:PO-204-2026',
      slug: 'v3-lafayette-drainage-canal-dredging-b',
      title: 'Lafayette approves drainage canal dredging',
      plainSummary: 'Adopted Ordinance PO-204-2026 for drainage canal dredging.',
      quote:
        'Ordinance PO-204-2026 adopted by a 5-0 vote approving $190,000 for drainage canal dredging phase beta.',
      category: 'coastal_infra',
    })

    // Sole matter on soleMatterDoc
    await publishMatterFromDoc(t, {
      docId: soleMatterDoc.sourceDocumentId,
      contentHash: soleMatterDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-sole-doc.pdf',
      matterKey: 'lafayette-parish:PO-210-2026',
      slug: 'v3-lafayette-fire-truck-procurement',
      title: 'Lafayette approves $715,000 fire truck procurement',
      plainSummary: 'Adopted Ordinance PO-210-2026 for fire truck procurement.',
      quote:
        'Ordinance PO-210-2026 adopted by a 5-0 vote approving $715,000 for fire truck procurement.',
      category: 'contracts_spending',
    })

    // Matter whose initial event on supersededDoc is replaced by a correction event on replacementDoc
    const supersededMatterRes = await publishMatterFromDoc(t, {
      docId: supersededDoc.sourceDocumentId,
      contentHash: supersededDoc.contentHash,
      url: 'https://www.lafayettela.gov/records/2026-12-superseded-doc.pdf',
      matterKey: 'lafayette-parish:PO-220-2026',
      slug: 'v3-lafayette-bridge-deck-sealing',
      title: 'Lafayette approves $300,000 bridge deck sealing',
      plainSummary: 'Adopted Ordinance PO-220-2026 for bridge deck sealing.',
      quote:
        'Ordinance PO-220-2026 adopted by a 5-0 vote approving $300,000 for bridge deck sealing.',
      category: 'contracts_spending',
    })

    await t.run(async (ctx) => {
      // Give one tied matter higher priorityScore to prove ties are NEVER broken by priorityScore
      const tiedA = await ctx.db
        .query('v3Matters')
        .withIndex('by_slug', (q) =>
          q.eq('slug', 'v3-lafayette-drainage-canal-dredging-a'),
        )
        .unique()
      if (tiedA !== null) {
        await ctx.db.patch('v3Matters', tiedA._id, { priorityScore: 99 })
      }

      // Insert a replacement event superseding the initial event on supersededDoc
      const initialEvent = await ctx.db.get(
        'v3MatterEvents',
        supersededMatterRes.eventId,
      )
      await ctx.db.insert('v3MatterEvents', {
        matterId: initialEvent!.matterId,
        matterKey: initialEvent!.matterKey,
        eventKind: 'correction',
        eventDay: '2026-12-18',
        headline: 'Corrected bridge deck sealing record',
        plainSummary: 'Replaced superseded evidence with corrected minutes.',
        evidenceDocIds: [replacementDoc.sourceDocumentId],
        citations: [
          {
            id: 'cit-corr',
            sourceDocumentId: replacementDoc.sourceDocumentId,
            contentHash: replacementDoc.contentHash,
            quote:
              'Ordinance PO-220-2026 corrected by a 5-0 vote approving $300,000 for bridge deck sealing.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/2026-12-corrected-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: initialEvent!.writerModel,
        writerProvider: initialEvent!.writerProvider,
        reviewerModel: initialEvent!.reviewerModel,
        reviewerProvider: initialEvent!.reviewerProvider,
        payloadHash: await sha256Hex('bridge-correction-payload'),
        evidenceHash: await sha256Hex('bridge-correction-evidence'),
        reviewAttestationId: initialEvent!.reviewAttestationId,
        harnessVersion: 'v3.0.0',
        publishedAt: NOW + 1000,
        replacesEventId: initialEvent!._id,
        correctionReason: 'Replaced erroneous document link',
      })

      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique()

      const baseReceipt = {
        sourceId: source!._id,
        tldrBullets: ['Summary bullet'],
        moneyImpact: { summary: 'Contract award' },
        status: 'approved' as const,
        nextDeadline: {},
        heatSignals: ['contract_over_100k' as const],
        heatReason: 'Major contract',
        heatModelScore: 70,
        trackerIds: [],
        videoBrief: { hook: 'Hook', beats: [] },
        filmedStatus: 'unfilmed' as const,
        extractionModel: 'google/gemini-4-neon',
        promptVersions: { extraction: 'v1', review: 'v1' },
        searchText: 'lafayette',
        reviewState: 'verified' as const,
      }

      // 1. Multi-item packet exact match -> links ONLY to sewer pump upgrades
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-packet-sewer-pump',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'utilities',
        headline: 'Lafayette approves $420,000 sewer pump station upgrades',
        citizenHeatScore: 80,
        citations: [],
        publishedAt: NOW,
      })

      // 2. Multi-item packet unrelated receipt (zero overlap) -> MUST be skipped
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-packet-unrelated-zoning',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Lafayette approves tennis court lighting grant',
        citizenHeatScore: 79,
        citations: [],
        publishedAt: NOW,
      })

      // 3. Multi-item packet tied receipt -> MUST skip tie (never pick higher priorityScore)
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-packet-tied-dredging',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'coastal_infra',
        headline: 'Lafayette approves drainage canal dredging',
        citizenHeatScore: 78,
        citations: [],
        publishedAt: NOW,
      })

      // 4. Sole candidate on soleMatterDoc with ZERO overlap -> MUST NOT auto-accept
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-sole-doc-unrelated',
        documentId: soleMatterDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Lafayette approves playground mulch delivery',
        citizenHeatScore: 77,
        citations: [],
        publishedAt: NOW,
      })

      // 5. Cross-jurisdiction receipt sharing SAME sourceDocumentId AND identical headline -> MUST NOT match
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-cross-jur-sewer-pump',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'orleans-parish',
        category: 'utilities',
        headline: 'Lafayette approves $420,000 sewer pump station upgrades',
        citizenHeatScore: 76,
        citations: [],
        publishedAt: NOW,
      })

      // 6. Verified receipt with publishedAt === undefined -> MUST be skipped
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-unpublished-library-roof',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Lafayette approves $250,000 library branch roof repairs',
        citizenHeatScore: 75,
        citations: [],
      })

      // 7. Receipt pointing ONLY to supersededDoc -> MUST be skipped because that event was superseded
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-superseded-bridge-sealing',
        documentId: supersededDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        headline: 'Lafayette approves $300,000 bridge deck sealing',
        citizenHeatScore: 74,
        citations: [],
        publishedAt: NOW,
      })

      // 8. Exact ordinance anchor match works even when headline wording differs
      await ctx.db.insert('receipts', {
        ...baseReceipt,
        slug: 'v2-anchor-match-po-201',
        documentId: packetDoc.sourceDocumentId as Id<'sourceDocuments'>,
        jurisdictionSlug: 'lafayette-parish',
        category: 'utilities',
        headline: 'Council takes action on PO-201-2026',
        citizenHeatScore: 73,
        citations: [],
        publishedAt: NOW,
      })

      // Seed active vs inactive pipelinePublications generations
      const emptyOverview = {
        cells: [],
        places: [],
        sources: 1,
        trackers: [],
        capped: false,
      }
      await ctx.db.insert('pipelineSwitch', {
        key: 'read',
        epoch: 2,
        generation: 'gen-active',
        previous: 'gen-old',
        sender: 'released',
        changedAt: NOW,
      })
      await ctx.db.insert('pipelineReleases', {
        generation: 'gen-active',
        state: 'active',
        rehearsal: false,
        phase: 'done',
        assessed: 1,
        claims: 1,
        unresolved: 0,
        day: TODAY,
        startedAt: NOW - 10_000,
        finishedAt: NOW - 5_000,
        activatedAt: NOW - 5_000,
        cursor: null,
        problems: [],
        through: NOW,
        scanned: 1,
        visible: 1,
        archived: 0,
        skipped: 0,
        digest: 'active-digest',
        overview: emptyOverview,
        sourceSlugs: ['lafayette-parish'],
        channelCount: 1,
      })
      await ctx.db.insert('pipelineReleases', {
        generation: 'gen-old',
        state: 'retained',
        rehearsal: false,
        phase: 'done',
        assessed: 1,
        claims: 1,
        unresolved: 0,
        day: TODAY,
        startedAt: NOW - 20_000,
        finishedAt: NOW - 15_000,
        activatedAt: NOW - 15_000,
        cursor: null,
        problems: [],
        through: NOW - 15_000,
        scanned: 1,
        visible: 1,
        archived: 0,
        skipped: 0,
        digest: 'old-digest',
        overview: emptyOverview,
        sourceSlugs: ['lafayette-parish'],
        channelCount: 1,
      })

      const targetId = await ctx.db.insert('pipelineTargets', {
        generation: 'gen-active',
        sourceSlug: 'lafayette-parish',
        recordKey: 'laf-rec',
        bodyKey: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      })
      const pubStorageId = await ctx.storage.store(
        new Blob(['test'], { type: 'text/plain' }),
      )
      const versionId = await ctx.db.insert('pipelineVersions', {
        generation: 'gen-active',
        sourceSlug: 'lafayette-parish',
        targetId,
        versionKey: 'laf-v',
        url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
        finalUrl:
          'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
        title: 'Lafayette Multi-Item Packet Dec 2026',
        recordKind: 'minutes',
        publishedDate: TODAY,
        selection: 'upcoming',
        digest: packetDoc.contentHash,
        storageId: pubStorageId,
        contentType: 'application/pdf',
        bytes: 4,
        fetchedAt: NOW,
      })
      const readingId = await ctx.db.insert('pipelineReadings', {
        generation: 'gen-active',
        versionId,
        readerVersion: 'v1',
        startedAt: NOW,
        complete: true,
        totalPages: 1,
        pages: 1,
        totalItems: 1,
        items: 1,
        queuedThrough: 1,
        issues: [],
        sealedAt: NOW,
      })
      const itemId = await ctx.db.insert('pipelineItems', {
        generation: 'gen-active',
        readingId,
        ordinal: 1,
        label: 'Item 1',
        kind: 'item',
        itemKey: 'item-1',
        fingerprint: 'fp-1',
        status: 'ready',
        disposition: 'verified',
        evidence: 'Library roof repairs',
        itemText: 'Library roof repairs',
        digest: 'ev-digest',
        spans: [{ page: 1, start: 0, end: 20, role: 'item' }],
        issues: [],
      })
      const dummyDraftId = await ctx.db.insert('pipelineDrafts', {
        generation: 'gen-active',
        mode: 'backfill',
        itemId,
        versionId,
        matterKey: 'lafayette-parish:PO-202-2026',
        eventKey: 'evt-1',
        jurisdictionSlug: 'lafayette-parish',
        status: 'verified',
        verifiedAt: NOW,
        searchText: 'Lafayette library branch roof repairs',
        receipt: {
          jurisdictionSlug: 'lafayette-parish',
          category: 'contracts_spending',
          headline: 'Lafayette approves $250,000 library branch roof repairs',
          plainEnglishSummary: 'Adopted Ordinance PO-202-2026.',
          tldrBullets: ['Summary'],
          moneyImpact: { summary: '$250,000' },
          whoIsAffected: 'Residents',
          status: 'approved',
          nextDeadline: {},
          citizenHeatScore: 80,
          heatSignals: ['contract_over_100k'],
          heatReason: 'Contract',
          heatModelScore: 80,
          heatModelSignals: ['contract_over_100k'],
          videoBrief: { hook: 'Hook', beats: [] },
          reviewState: 'verified',
          extractionModel: 'test',
          reviewModel: 'test',
          reviewNotes: 'ok',
          promptVersions: { extraction: 'v1', review: 'v1' },
          searchText: 'Lafayette library branch roof repairs',
          citations: [
            {
              quote: 'library branch roof repairs',
              pageOrSection: 'Page 1',
              url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
            },
          ],
        },
      })

      const basePub = {
        jurisdictionSlug: 'lafayette-parish' as const,
        sourceName: 'Lafayette Parish',
        category: 'contracts_spending' as const,
        tldrBullets: ['Summary'],
        moneyImpact: { summary: '$250,000' },
        status: 'approved' as const,
        nextDeadline: {},
        citizenHeatScore: 80,
        heatSignals: ['contract_over_100k' as const],
        citations: [
          {
            quote: 'library branch roof repairs',
            pageOrSection: 'Page 1',
            url: 'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
          },
        ],
        trackerIds: [],
        publishedAt: NOW,
        question: 'Did Lafayette approve library roof repairs?',
        sourceSlug: 'lafayette-parish',
        matterKey: 'lafayette-parish:PO-202-2026',
        eventKey: 'evt-1',
        draftId: dummyDraftId,
        recordText: 'Library roof repairs',
        documentUrl:
          'https://www.lafayettela.gov/records/2026-12-multi-packet.pdf',
        originalDigest: packetDoc.contentHash,
        trackerSlugs: [],
        decision: {
          matterKey: 'lafayette-parish:PO-202-2026',
          eventKey: 'evt-1',
          question: 'Did Lafayette approve library roof repairs?',
          asOfDay: TODAY,
          recordKind: 'minutes' as const,
          updatedAt: NOW,
          archived: false,
        },
      }

      // Active generation publication -> MUST link
      await ctx.db.insert('pipelinePublications', {
        ...basePub,
        generation: 'gen-active',
        slug: 'pub-active-library-roof',
        headline: 'Lafayette approves $250,000 library branch roof repairs',
      })

      // Inactive/superseded generation publication -> MUST be skipped
      await ctx.db.insert('pipelinePublications', {
        ...basePub,
        generation: 'gen-old',
        slug: 'pub-inactive-library-roof',
        headline: 'Lafayette approves $250,000 library branch roof repairs',
      })
    })

    // Drain all pages
    let cursor: string | undefined
    let isDone = false
    for (let step = 0; step < 10 && !isDone; step += 1) {
      const page = await t.mutation(
        internal.v3.watchers.backfillLegacyRedirects,
        {
          ...(cursor === undefined ? {} : { cursor }),
        },
      )
      if (page.isDone) {
        isDone = true
      } else {
        cursor = page.nextCursor
      }
    }
    expect(isDone).toBe(true)

    // Matching multi-item packet receipt linked accurately
    expect(
      await t.query(api.v3.public.resolveLegacyReceiptSlug, {
        legacySlug: 'v2-packet-sewer-pump',
      }),
    ).toEqual({
      matterSlug: 'v3-lafayette-sewer-pump-upgrades',
      matterKey: 'lafayette-parish:PO-201-2026',
    })

    // Exact anchor match linked accurately even with terse headline
    expect(
      await t.query(api.v3.public.resolveLegacyReceiptSlug, {
        legacySlug: 'v2-anchor-match-po-201',
      }),
    ).toEqual({
      matterSlug: 'v3-lafayette-sewer-pump-upgrades',
      matterKey: 'lafayette-parish:PO-201-2026',
    })

    // Active generation pipelinePublication linked accurately
    expect(
      await t.query(api.v3.public.resolveLegacyReceiptSlug, {
        legacySlug: 'pub-active-library-roof',
      }),
    ).toEqual({
      matterSlug: 'v3-lafayette-library-roof-repairs',
      matterKey: 'lafayette-parish:PO-202-2026',
    })

    // All disqualified / ambiguous / cross-jur / superseded / unpublished / inactive slugs MUST NOT redirect
    for (const skippedSlug of [
      'v2-packet-unrelated-zoning',
      'v2-packet-tied-dredging',
      'v2-sole-doc-unrelated',
      'v2-cross-jur-sewer-pump',
      'v2-unpublished-library-roof',
      'v2-superseded-bridge-sealing',
      'pub-inactive-library-roof',
    ]) {
      expect(
        await t.query(api.v3.public.resolveLegacyReceiptSlug, {
          legacySlug: skippedSlug,
        }),
      ).toBeNull()
    }
  })
})

describe('configurable cron polling & outcome-first prioritization', () => {
  test('resolvePollLimits reads env vars, applies defaults, and lets explicit args override env', () => {
    expect(resolvePollLimits({}, {})).toEqual({
      maxBodies: 8,
      maxDocsPerBody: 3,
    })

    expect(
      resolvePollLimits(
        {},
        { V3_POLL_MAX_BODIES: '2', V3_POLL_MAX_DOCS_PER_BODY: '1' },
      ),
    ).toEqual({
      maxBodies: 2,
      maxDocsPerBody: 1,
    })

    expect(
      resolvePollLimits(
        { maxBodies: 6, maxDocsPerBody: 4 },
        { V3_POLL_MAX_BODIES: '2', V3_POLL_MAX_DOCS_PER_BODY: '1' },
      ),
    ).toEqual({
      maxBodies: 6,
      maxDocsPerBody: 4,
    })

    expect(
      resolvePollLimits(
        {},
        { V3_POLL_MAX_BODIES: '0', V3_POLL_MAX_DOCS_PER_BODY: 'not-a-number' },
      ),
    ).toEqual({
      maxBodies: 0,
      maxDocsPerBody: 3,
    })
  })

  test('prioritizePollCandidates ranks minutes, ordinances, resolutions, orders, audits, and contracts ahead of agendas', () => {
    const ordered = prioritizePollCandidates([
      {
        listingLabel: 'Agendas',
        doc: {
          url: 'https://www.lafayettela.gov/records/agenda-dec-22.pdf',
          title: 'Regular Council Agenda December 22, 2026',
          publishedDate: '2026-12-22',
        },
      },
      {
        listingLabel: 'Notices',
        doc: {
          url: 'https://www.lafayettela.gov/records/hearing-notice.pdf',
          title: 'Public Hearing Notice',
          publishedDate: '2026-12-21',
        },
      },
      {
        listingLabel: 'Other',
        doc: {
          url: 'https://www.lafayettela.gov/records/packet-misc.pdf',
          title: 'Supplemental Information',
          publishedDate: '2026-12-20',
        },
      },
      {
        listingLabel: 'Minutes',
        doc: {
          url: 'https://www.lafayettela.gov/records/minutes-dec-10.pdf',
          title: 'Regular Council Minutes December 10, 2026',
          publishedDate: '2026-12-10',
        },
      },
      {
        listingLabel: 'Ordinances',
        doc: {
          url: 'https://www.lafayettela.gov/records/ord-2026-44.pdf',
          title: 'Adopted Ordinance 2026-44',
          publishedDate: '2026-12-12',
        },
      },
      {
        listingLabel: 'Audits',
        doc: {
          url: 'https://www.lafayettela.gov/records/audit-2026.pdf',
          title: 'Annual Financial Audit Report',
          publishedDate: '2026-12-08',
        },
      },
      {
        listingLabel: 'Contracts',
        doc: {
          url: 'https://www.lafayettela.gov/records/contract-2026.pdf',
          title: 'Drainage Construction Contract',
          publishedDate: '2026-12-09',
        },
      },
      {
        listingLabel: 'Resolutions',
        doc: {
          url: 'https://www.lafayettela.gov/records/res-2026-19.pdf',
          title: 'Council Resolution 2026-19',
          publishedDate: '2026-12-11',
        },
      },
      {
        listingLabel: 'Orders',
        doc: {
          url: 'https://www.lafayettela.gov/records/order-2026-03.pdf',
          title: 'Commission Final Order 2026-03',
          publishedDate: '2026-12-07',
        },
      },
    ])

    const kinds = ordered.map((c) => c.docKind)
    // First 6 must all be outcome/binding document kinds, strictly before agenda/notice/other
    expect(kinds.slice(0, 6)).toEqual([
      'ordinance',
      'resolution',
      'minutes',
      'contract',
      'audit',
      'order',
    ])
    expect(kinds.slice(6)).toEqual(['agenda', 'notice', 'other'])
  })

  test('pollDueV3Bodies honors env throttles and fetches minutes/ordinances ahead of agendas', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    // Mark all bodies except lafayette-parish and orleans-parish as recently checked
    await t.run(async (ctx) => {
      const bodies = await ctx.db.query('v3Bodies').collect()
      for (const body of bodies) {
        if (body.slug === 'lafayette-parish') {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: NOW - 48 * 60 * 60 * 1000,
          })
        } else if (body.slug === 'orleans-parish') {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: NOW - 36 * 60 * 60 * 1000,
          })
        } else {
          await ctx.db.patch('v3Bodies', body._id, {
            lastCheckedAt: NOW - 5 * 60 * 1000,
          })
        }
      }
    })

    // V3_POLL_MAX_BODIES=0 pauses polling completely when enabled
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'true')
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v3',
      alertsMode: 'paused',
    })
    vi.stubEnv('V3_POLL_MAX_BODIES', '0')
    const paused = await t.action(internal.v3.poll.pollDueV3Bodies, {})
    expect(paused).toEqual({
      polled: 0,
      polledBodies: 0,
      archived: 0,
      enqueued: 0,
      failed: 0,
      skippedReason: 'max_bodies_zero',
    })

    // Throttle to 1 body, 2 docs per body via env vars
    vi.stubEnv('V3_POLL_MAX_BODIES', '1')
    vi.stubEnv('V3_POLL_MAX_DOCS_PER_BODY', '2')

    const agendaUrl = 'https://www.lafayettela.gov/records/agenda-upcoming.html'
    const minutesUrl = 'https://www.lafayettela.gov/records/minutes-dec.html'
    const ordinanceUrl = 'https://www.lafayettela.gov/records/ordinance-dec.html'

    vi.spyOn(adapters, 'probeSourceListings').mockResolvedValue({
      slug: 'lafayette-parish',
      failures: 0,
      sampleDocs: [],
      listings: [
        {
          kind: 'html',
          label: 'Agendas',
          found: [
            {
              url: agendaUrl,
              title: 'Upcoming Council Agenda December 22, 2026',
              publishedDate: '2026-12-22',
            },
          ],
        },
        {
          kind: 'html',
          label: 'Minutes & Ordinances',
          found: [
            {
              url: minutesUrl,
              title: 'Approved Council Minutes December 10, 2026',
              publishedDate: '2026-12-10',
            },
            {
              url: ordinanceUrl,
              title: 'Adopted Ordinance PO-2026-77',
              publishedDate: '2026-12-11',
            },
          ],
        },
      ],
    })

    const fetchedUrls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      fetchedUrls.push(url)
      return new Response(
        `<html><head><title>Record</title></head><body>Official record text for ${url} with verified vote tally 5-0.</body></html>`,
        {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        },
      )
    })

    const res = await t.action(internal.v3.poll.pollDueV3Bodies, {})
    expect(res).toEqual({
      polled: 1,
      polledBodies: 1,
      archived: 2,
      enqueued: 2,
      failed: 0,
    })
    // Even though agenda appeared first with a newer date, ordinance + minutes were fetched first
    expect(fetchedUrls).toEqual([ordinanceUrl, minutesUrl])
  })

  test('pollDueV3Bodies cron gate requires SOURCE_MONITORING_ENABLED=true and readerMode=v3 unless force or bodySlug override is passed', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const probeSpy = vi.spyOn(adapters, 'probeSourceListings').mockResolvedValue({
      slug: 'lafayette-parish',
      failures: 0,
      sampleDocs: [],
      listings: [
        {
          kind: 'html',
          label: 'Minutes',
          found: [
            {
              url: 'https://www.lafayettela.gov/records/minutes-gate-test.html',
              title: 'Council Minutes Dec 12',
              publishedDate: '2026-12-12',
            },
          ],
        },
      ],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          '<html><body>Official council minutes with vote 5-0.</body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        ),
    )

    // 1. SOURCE_MONITORING_ENABLED unset -> skipped without polling or writing sourceDocuments
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'false')
    const disabledRes = await t.action(internal.v3.poll.pollDueV3Bodies, {})
    expect(disabledRes).toMatchObject({
      polledBodies: 0,
      skippedReason: 'source_monitoring_disabled',
    })
    expect(probeSpy).not.toHaveBeenCalled()

    // 2. SOURCE_MONITORING_ENABLED=true, but readerMode is default ('v2') -> skipped
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'true')
    const v2Res = await t.action(internal.v3.poll.pollDueV3Bodies, {})
    expect(v2Res).toMatchObject({
      polledBodies: 0,
      skippedReason: 'reader_mode_not_v3',
    })
    expect(probeSpy).not.toHaveBeenCalled()

    const docsBefore = await t.run(async (ctx) =>
      ctx.db.query('sourceDocuments').collect(),
    )
    expect(docsBefore).toHaveLength(0)

    // 3. Manual CLI staging override via bodySlug works even while readerMode is 'v2'
    vi.stubEnv('SOURCE_MONITORING_ENABLED', 'false')
    const manualBodyRes = await t.action(internal.v3.poll.pollDueV3Bodies, {
      bodySlug: 'lafayette-parish',
      maxDocsPerBody: 1,
    })
    expect(manualBodyRes).toEqual({
      polled: 1,
      polledBodies: 1,
      archived: 1,
      enqueued: 1,
      failed: 0,
    })
    expect(probeSpy).toHaveBeenCalledTimes(1)

    // 4. Manual CLI override via force: true works even while SOURCE_MONITORING_ENABLED is false
    const forcedRes = await t.action(internal.v3.poll.pollDueV3Bodies, {
      force: true,
      maxBodies: 1,
      maxDocsPerBody: 1,
    })
    expect(forcedRes.polledBodies).toBe(1)
  })

  test('inferDocKindFromListing honors explicit recordKind first and classifies mixed agenda/minutes titles as agenda', () => {
    // Explicit metadata wins over free-text "minutes"
    expect(
      inferDocKindFromListing(
        'Agenda: approval of minutes',
        'https://www.lafayettela.gov/records/item-1.pdf',
        { recordKind: 'agenda' },
      ),
    ).toBe('agenda')

    // Free-text containing BOTH "agenda" and "minutes" without metadata classifies conservatively as 'agenda'
    expect(
      inferDocKindFromListing(
        'Agenda: approval of minutes',
        'https://www.lafayettela.gov/records/item-2.pdf',
      ),
    ).toBe('agenda')

    // Explicit recordKind: 'minutes' wins even when title lacks the word "minutes"
    expect(
      inferDocKindFromListing(
        'December 10 Regular Session',
        'https://www.lafayettela.gov/records/doc-99.pdf',
        { recordKind: 'minutes' },
      ),
    ).toBe('minutes')

    // Pure minutes title without agenda still classifies as 'minutes'
    expect(
      inferDocKindFromListing(
        'Approved Council Minutes December 10, 2026',
        'https://www.lafayettela.gov/records/minutes-dec.pdf',
      ),
    ).toBe('minutes')
  })

  test('selectPrioritizedListingCandidates ranks candidates BEFORE applying the 10-document per-listing cap', () => {
    const agendas = Array.from({ length: 12 }, (_, idx) => ({
      url: `https://www.lafayettela.gov/records/agenda-${idx + 1}.pdf`,
      title: `Regular Council Agenda #${idx + 1}`,
      publishedDate: `2026-12-${String(20 - idx).padStart(2, '0')}`,
      recordKind: 'agenda' as const,
    }))
    const buriedMinutes = {
      url: 'https://www.lafayettela.gov/records/minutes-buried.pdf',
      title: 'Approved Council Minutes December 5, 2026',
      publishedDate: '2026-12-05',
      recordKind: 'minutes' as const,
    }
    const buriedOrdinance = {
      url: 'https://www.lafayettela.gov/records/ordinance-buried.pdf',
      title: 'Adopted Ordinance PO-2026-88',
      publishedDate: '2026-12-06',
    }

    const ranked = selectPrioritizedListingCandidates([
      {
        label: 'All Records',
        found: [...agendas, buriedMinutes, buriedOrdinance],
      },
    ])

    expect(ranked).toHaveLength(10)
    expect(ranked[0].doc.url).toBe(buriedOrdinance.url)
    expect(ranked[1].doc.url).toBe(buriedMinutes.url)
  })

  test('listDueBodiesForPoll uses by_status_and_lastCheckedAt ascending with explicit now (zero starvation past 100 bodies)', async () => {
    const t = setup()

    // Insert 115 active bodies: first 110 were checked 10 minutes ago (not due),
    // last 5 were either never checked or checked 48h+ ago (due!).
    await t.run(async (ctx) => {
      for (let i = 0; i < 110; i += 1) {
        await ctx.db.insert('v3Bodies', {
          slug: `recent-body-${i}`,
          name: `Recent Body ${i}`,
          jurisdictionSlug: 'lafayette-parish',
          category: 'parish',
          urls: [`https://body${i}.lafayettela.gov/`],
          outcomeSources: [],
          checkIntervalHours: 24,
          expectedMinutesLagDays: 21,
          graceDays: 14,
          status: 'active',
          lastCheckedAt: NOW - 10 * 60 * 1000 + i,
        })
      }
      await ctx.db.insert('v3Bodies', {
        slug: 'starved-never-checked',
        name: 'Starved Never Checked',
        jurisdictionSlug: 'lafayette-parish',
        category: 'parish',
        urls: ['https://never.lafayettela.gov/'],
        outcomeSources: [],
        checkIntervalHours: 24,
        expectedMinutesLagDays: 21,
        graceDays: 14,
        status: 'active',
      })
      for (let i = 0; i < 4; i += 1) {
        await ctx.db.insert('v3Bodies', {
          slug: `starved-old-${i}`,
          name: `Starved Old ${i}`,
          jurisdictionSlug: 'lafayette-parish',
          category: 'parish',
          urls: [`https://old${i}.lafayettela.gov/`],
          outcomeSources: [],
          checkIntervalHours: 24,
          expectedMinutesLagDays: 21,
          graceDays: 14,
          status: 'active',
          lastCheckedAt: NOW - (72 - i) * 60 * 60 * 1000,
        })
      }
    })

    const due = await t.query(internal.v3.watchers.listDueBodiesForPoll, {
      now: NOW,
      limit: 5,
    })
    expect(due.map((b) => b.slug)).toEqual([
      'starved-never-checked',
      'starved-old-0',
      'starved-old-1',
      'starved-old-2',
      'starved-old-3',
    ])
  })

  test('pollV3Body preserves partial errors in v3Bodies.lastError even when another document archives successfully', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })

    const goodUrl = 'https://www.lafayettela.gov/records/minutes-good.html'
    const badUrl = 'https://www.lafayettela.gov/records/minutes-500.html'

    vi.spyOn(adapters, 'probeSourceListings').mockResolvedValue({
      slug: 'lafayette-parish',
      failures: 0,
      sampleDocs: [],
      listings: [
        {
          kind: 'html',
          label: 'Minutes',
          found: [
            {
              url: goodUrl,
              title: 'Approved Council Minutes Good',
              publishedDate: '2026-12-12',
            },
            {
              url: badUrl,
              title: 'Approved Council Minutes Failing',
              publishedDate: '2026-12-11',
            },
          ],
        },
      ],
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === badUrl) {
        return new Response('Upstream error', { status: 500 })
      }
      return new Response(
        '<html><body>Official council minutes with vote 5-0.</body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      )
    })

    const res = await t.action(internal.v3.poll.pollV3Body, {
      slug: 'lafayette-parish',
      maxDocs: 2,
    })
    expect(res.ok).toBe(true)
    expect(res.archived).toBe(1)
    expect(res.errors).toHaveLength(1)

    const bodyAfterPartial = await t.run(async (ctx) =>
      ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique(),
    )
    expect(bodyAfterPartial?.lastSuccessAt).toBeDefined()
    expect(bodyAfterPartial?.lastError).toContain('HTTP 500')

    // A subsequent clean poll with zero errors clears lastError
    await t.mutation(internal.v3.watchers.recordBodyPollResult, {
      bodySlug: 'lafayette-parish',
      ok: true,
      now: NOW + 1000,
    })
    const bodyAfterClean = await t.run(async (ctx) =>
      ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique(),
    )
    expect(bodyAfterClean?.lastError).toBeUndefined()
  })

  test('inferDocKindFromListing keeps agendas and notices conservative even when naming ordinances or resolutions', () => {
    expect(
      inferDocKindFromListing(
        'Meeting Agenda: proposed ordinance 2026-14',
        'https://www.lafayettela.gov/docs/agenda-2026-12-18.pdf',
      ),
    ).toBe('agenda')
    expect(
      inferDocKindFromListing(
        'Regular Meeting Agenda, Ordinance 2026-14 Public Hearing',
        'https://www.lafayettela.gov/docs/regular-meeting.pdf',
      ),
    ).toBe('agenda')
    expect(
      inferDocKindFromListing(
        'Notice of public hearing on a resolution',
        'https://www.lafayettela.gov/docs/hearing-2026-12.pdf',
      ),
    ).toBe('notice')
    expect(
      inferDocKindFromListing(
        'Minutes of Public Hearing on Ordinance 2026-14',
        'https://www.lafayettela.gov/docs/minutes-2026-12.pdf',
      ),
    ).toBe('minutes')
  })

  test('completeOcrPdf strips standalone [[Section N]] markers when enforcing minimum body characters', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, { now: NOW })
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n')
    const pdfSha256 = await sha256Hex('section-marker-min-test')
    const storageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob([pdfBytes], { type: 'application/pdf' })),
    )
    const pending = await t.mutation(internal.v3.watchers.recordPendingOcrPdf, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/docs/short-scan.pdf',
      title: 'Short Scanned Doc',
      docKind: 'minutes',
      pdfSha256,
      ocrStorageId: storageId,
      now: NOW,
    })
    const claimed = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'ocr-worker-section-test',
      limit: 1,
      leaseMs: 60_000,
    })
    expect(claimed).toHaveLength(1)
    const leased = claimed[0]

    // Only 10 real body chars once [[Section 1]] is stripped -> must be rejected as invalid.
    const res = await t.mutation(internal.v3.watchers.completeOcrPdf, {
      jobId: leased.jobId,
      leaseToken: leased.leaseToken,
      docId: pending.sourceDocumentId,
      bodySlug: 'lafayette-parish',
      expectedPdfSha256: pdfSha256,
      extractedText: '[[Section 1]]\nShort text',
      ocrEngine: 'firecrawl_local',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.kind).toBe('invalid')
    }
  })
})
