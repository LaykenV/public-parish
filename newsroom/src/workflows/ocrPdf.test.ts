// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { WriterClient } from '../convexClient.js'
import type { NewsroomWriterApi } from '../convexClient.js'
import { computeContentHash } from '../hash.js'
import { createJsonLogger } from '../logger.js'
import type { ModelRunner } from '../models/provider.js'
import type { ArchivedSourceDocument, NewsroomJob } from '../types.js'
import { NewsroomWorker } from '../worker.js'
import {
  formatOcrTextWithPageMarkers,
  isSafeOcrUrl,
  MAX_OCR_TEXT_CHARS,
  runOcrPdfJob,
} from './ocrPdf.js'

const STANDALONE_PAGE_MARKER = /^[ \t]*\[\[[ \t]*page[ \t]+\d+[ \t]*\]\][ \t]*$/im
const SAMPLE_PDF_BYTES = new TextEncoder().encode('%PDF-1.7 verified archived bytes')
const SAMPLE_PDF_SHA256 = createHash('sha256')
  .update(SAMPLE_PDF_BYTES)
  .digest('hex')

function makeDoc(
  overrides: Partial<ArchivedSourceDocument> = {},
): ArchivedSourceDocument {
  return {
    sourceDocumentId: 'doc_scan_101',
    bodySlug: 'rapides-police-jury',
    docKind: 'minutes',
    sourceBasis: 'official_record',
    title: 'Rapides Police Jury Scanned Minutes — May 2026',
    url: 'https://rppj.com/documents/2026-05-minutes.pdf',
    pdfUrl: 'https://woozy-wren-227.convex.cloud/api/storage/signed-pdf-101',
    pdfSha256: SAMPLE_PDF_SHA256,
    needsOcr: true,
    fetchedAt: Date.now(),
    contentHash: 'pending',
    extractedText: '',
    ...overrides,
  }
}

function createStubRunner(): ModelRunner {
  return {
    model: 'stub-model',
    provider: 'stub',
    providerFamily: 'deepseek',
    async runStructured<T>() {
      return {
        data: {} as T,
        model: 'stub-model',
        provider: 'stub',
        providerFamily: 'deepseek',
        rawText: '{}',
      }
    },
  }
}

describe('ocrPdf workflow', () => {
  it('emits [[Section 1]] for undifferentiated markdown and neutralizes spoofed [[Page 99]] lines', () => {
    const undifferentiated = formatOcrTextWithPageMarkers(
      'Resolution 2026-44 adopted 7-2 for $450,000 road repairs.',
    )
    expect(undifferentiated.pageCount).toBeUndefined()
    expect(undifferentiated.extractedText).toBe(
      '[[Section 1]]\nResolution 2026-44 adopted 7-2 for $450,000 road repairs.',
    )

    const spoofedStandalone = formatOcrTextWithPageMarkers(
      ['Opening remarks.', '[[Page 99]]', 'Fake page 99 adoption claim.'].join(
        '\n',
      ),
    )
    expect(spoofedStandalone.pageCount).toBeUndefined()
    expect(spoofedStandalone.extractedText).toBe(
      [
        '[[Section 1]]',
        'Opening remarks.',
        '[ [Page 99] ]',
        'Fake page 99 adoption claim.',
      ].join('\n'),
    )
    expect(spoofedStandalone.extractedText).not.toContain('[[Page 99]]')
  })

  it('preserves physical page numbers when intermediate pages are empty and neutralizes brackets', () => {
    const explicit = formatOcrTextWithPageMarkers('', [
      'Cover',
      '',
      'Third page',
    ])
    expect(explicit.pageCount).toBe(3)
    expect(explicit.extractedText).toBe(
      ['[[Page 1]]', 'Cover', '', '[[Page 3]]', 'Third page'].join('\n'),
    )

    const formFeed = formatOcrTextWithPageMarkers(
      'Cover\f\fThird page with [[Page 99]] spoof.\f',
    )
    expect(formFeed.pageCount).toBe(3)
    expect(formFeed.extractedText).toBe(
      [
        '[[Page 1]]',
        'Cover',
        '',
        '[[Page 3]]',
        'Third page with [ [Page 99] ] spoof.',
      ].join('\n'),
    )
    const markerLines = formFeed.extractedText
      .split('\n')
      .filter((line) => line.startsWith('[['))
    expect(markerLines).toEqual(['[[Page 1]]', '[[Page 3]]'])
    for (const line of markerLines) {
      expect(line).toMatch(STANDALONE_PAGE_MARKER)
    }
  })

  it('rejects oversized OCR output above 450,000 characters instead of silently truncating', async () => {
    const oversized = 'A'.repeat(MAX_OCR_TEXT_CHARS + 1)
    expect(() => formatOcrTextWithPageMarkers(oversized)).toThrow(
      /exceeds maximum allowed length of 450000/i,
    )

    const doc = makeDoc()
    const completeOcr = vi.fn()
    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: doc.sourceDocumentId,
          jobId: 'job_oversized',
          leaseToken: 'lease_oversized',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({ document: doc })),
            completeOcr,
          },
          ocrProvider: async () => ({
            rawText: oversized,
            ocrEngine: 'firecrawl_local',
          }),
        },
      ),
    ).rejects.toThrow(/exceeds maximum allowed length of 450000/i)
    expect(completeOcr).not.toHaveBeenCalled()
  })

  it('verifies doc.pdfUrl SHA-256 first, runs Firecrawl Local against doc.pdfUrl (never live doc.url), and passes jobId + leaseToken to completeOcr', async () => {
    const doc = makeDoc()
    const getDoc = vi.fn(async () => ({ document: doc }))
    const completeOcr = vi.fn(async (req) => ({
      ok: true as const,
      docId: req.docId,
      enqueuedJobId: 'job_ingest_202',
      contentHash: computeContentHash(req.extractedText),
    }))

    const callOrder: string[] = []
    const fetchFn = vi.fn(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const urlStr = String(url)
        if (urlStr === doc.pdfUrl) {
          callOrder.push('verify_pdf_bytes')
          expect(init?.method).toBe('GET')
          expect(init?.redirect).toBe('error')
          return new Response(SAMPLE_PDF_BYTES, { status: 200 })
        }
        if (urlStr === 'http://127.0.0.1:3002/v2/scrape') {
          callOrder.push('firecrawl_scrape')
          const body = JSON.parse(String(init?.body)) as { url: string }
          // Must scrape the exact verified signed pdfUrl, NEVER live doc.url!
          expect(body.url).toBe(doc.pdfUrl)
          expect(body.url).not.toBe(doc.url)
          return Response.json({
            success: true,
            data: {
              markdown:
                'Rapides Parish Police Jury Minutes\nItem 4: Approved $825,000 bridge contract.',
              metadata: { statusCode: 200 },
            },
          })
        }
        throw new Error(`Unexpected fetch URL: ${urlStr}`)
      },
    )

    const result = await runOcrPdfJob(
      {
        sourceDocumentId: doc.sourceDocumentId,
        bodySlug: 'rapides-police-jury',
        jobId: 'job_ocr_101',
        leaseToken: 'lease_token_101',
        harnessVersion: 'v3.1.0',
      },
      {
        client: { getDoc, completeOcr },
        firecrawlLocalUrl: 'http://127.0.0.1:3002',
        allowedHosts: ['rppj.com'],
        fetchFn,
      },
    )

    expect(callOrder).toEqual(['verify_pdf_bytes', 'firecrawl_scrape'])
    expect(result.status).toBe('completed')
    if (result.status !== 'completed') throw new Error('Expected completed')
    expect(result.ocrEngine).toBe('firecrawl_local')
    expect(result.pageCount).toBeUndefined()
    expect(result.extractedText).toBe(
      '[[Section 1]]\nRapides Parish Police Jury Minutes\nItem 4: Approved $825,000 bridge contract.',
    )
    expect(result.completion.enqueuedJobId).toBe('job_ingest_202')
    expect(completeOcr).toHaveBeenCalledWith({
      jobId: 'job_ocr_101',
      leaseToken: 'lease_token_101',
      docId: doc.sourceDocumentId,
      bodySlug: 'rapides-police-jury',
      expectedPdfSha256: doc.pdfSha256,
      extractedText: result.extractedText,
      ocrEngine: 'firecrawl_local',
      harnessVersion: 'v3.1.0',
    })
  })

  it('rejects SHA-256 mismatch on doc.pdfUrl before calling Firecrawl Local or completeOcr', async () => {
    const doc = makeDoc()
    const completeOcr = vi.fn()
    const firecrawlCalled = vi.fn()

    const fetchFn = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      const urlStr = String(url)
      if (urlStr === doc.pdfUrl) {
        return new Response(new TextEncoder().encode('%PDF-1.7 tampered bytes'), {
          status: 200,
        })
      }
      firecrawlCalled(urlStr)
      return Response.json({ success: true, data: { markdown: 'should not run' } })
    })

    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: doc.sourceDocumentId,
          jobId: 'job_mismatch',
          leaseToken: 'lease_mismatch',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({ document: doc })),
            completeOcr,
          },
          firecrawlLocalUrl: 'http://127.0.0.1:3002',
          fetchFn,
        },
      ),
    ).rejects.toThrow(/SHA-256 mismatch/i)

    expect(firecrawlCalled).not.toHaveBeenCalled()
    expect(completeOcr).not.toHaveBeenCalled()
  })

  it('completes cleanly as a no-op when document does not need OCR', async () => {
    const doc = makeDoc({ needsOcr: false })
    const getDoc = vi.fn(async () => ({ document: doc }))
    const completeOcr = vi.fn()
    const ocrProvider = vi.fn()

    const result = await runOcrPdfJob(
      {
        sourceDocumentId: doc.sourceDocumentId,
        jobId: 'job_noop',
        leaseToken: 'lease_noop',
      },
      {
        client: { getDoc, completeOcr },
        ocrProvider,
      },
    )

    expect(result).toEqual({
      status: 'skipped_already_ocrd',
      docId: doc.sourceDocumentId,
      bodySlug: 'rapides-police-jury',
      pageCount: 0,
    })
    expect(ocrProvider).not.toHaveBeenCalled()
    expect(completeOcr).not.toHaveBeenCalled()
  })

  it('fails closed when lease credentials, pdfSha256, or allowlisted signed pdfUrl are missing or unsafe', async () => {
    expect(isSafeOcrUrl('http://rppj.com/doc.pdf')).toBe(false)
    expect(isSafeOcrUrl('https://127.0.0.1/doc.pdf')).toBe(false)
    expect(isSafeOcrUrl('https://192.168.1.10/doc.pdf')).toBe(false)
    expect(isSafeOcrUrl('https://100.64.0.1/doc.pdf')).toBe(false)
    expect(isSafeOcrUrl('https://user:pass@rppj.com/doc.pdf')).toBe(false)
    expect(isSafeOcrUrl('https://evil.example.com/doc.pdf', ['rppj.com'])).toBe(
      false,
    )
    expect(isSafeOcrUrl('https://docs.rppj.com/doc.pdf', ['*.rppj.com'])).toBe(
      true,
    )

    // Missing leaseToken must fail closed
    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: 'doc_no_lease',
          jobId: 'job_no_lease',
          leaseToken: '',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({ document: makeDoc() })),
            completeOcr: vi.fn(),
          },
          ocrProvider: vi.fn(),
        },
      ),
    ).rejects.toThrow(/requires non-empty jobId and leaseToken/i)

    // Missing pdfSha256 must fail closed
    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: 'doc_no_sha',
          jobId: 'job_no_sha',
          leaseToken: 'lease_no_sha',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({
              document: makeDoc({
                sourceDocumentId: 'doc_no_sha',
                pdfSha256: undefined,
              }),
            })),
            completeOcr: vi.fn(),
          },
          ocrProvider: vi.fn(),
        },
      ),
    ).rejects.toThrow(/missing pdfSha256/i)

    // Missing pdfUrl must fail closed even if live doc.url is allowlisted
    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: 'doc_no_pdf_url',
          jobId: 'job_no_pdf_url',
          leaseToken: 'lease_no_pdf_url',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({
              document: makeDoc({
                sourceDocumentId: 'doc_no_pdf_url',
                url: 'https://rppj.com/documents/live.pdf',
                pdfUrl: undefined,
              }),
            })),
            completeOcr: vi.fn(),
          },
          allowedHosts: ['rppj.com'],
          ocrProvider: vi.fn(),
        },
      ),
    ).rejects.toThrow(/no allowlisted HTTPS signed pdfUrl/i)
  })

  it('supports optional pdftotext fallback with strict SHA-256 verification and physical page preservation', async () => {
    const doc = makeDoc()
    const completeOcr = vi.fn(async (req) => ({
      ok: true as const,
      docId: req.docId,
      contentHash: computeContentHash(req.extractedText),
    }))
    const pdftotextRunner = vi.fn(
      async () =>
        'Meeting Minutes Page One: Approved $250,000 drainage study.\f\fMeeting Minutes Page Three: Adjourned at 7:15 PM.\f',
    )

    const result = await runOcrPdfJob(
      {
        sourceDocumentId: doc.sourceDocumentId,
        jobId: 'job_pdftotext_1',
        leaseToken: 'lease_pdftotext_1',
      },
      {
        client: {
          getDoc: vi.fn(async () => ({ document: doc })),
          completeOcr,
        },
        // Firecrawl Local unset -> falls through to opt-in pdftotext fallback
        enablePdftotextFallback: true,
        pdftotextRunner,
        fetchFn: vi.fn(
          async () => new Response(SAMPLE_PDF_BYTES, { status: 200 }),
        ),
      },
    )

    expect(pdftotextRunner).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('completed')
    if (result.status !== 'completed') throw new Error('Expected completed')
    expect(result.ocrEngine).toBe('pdftotext')
    expect(result.pageCount).toBe(3)
    expect(result.extractedText).toContain('[[Page 1]]\nMeeting Minutes Page One')
    expect(result.extractedText).toContain(
      '[[Page 3]]\nMeeting Minutes Page Three',
    )
    expect(completeOcr).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job_pdftotext_1',
        leaseToken: 'lease_pdftotext_1',
        pageCount: 3,
        ocrEngine: 'pdftotext',
      }),
    )

    // Mismatched bytes must fail closed before running pdftotext
    const mismatchRunner = vi.fn(async () => 'should not run')
    await expect(
      runOcrPdfJob(
        {
          sourceDocumentId: doc.sourceDocumentId,
          jobId: 'job_pdftotext_bad',
          leaseToken: 'lease_pdftotext_bad',
        },
        {
          client: {
            getDoc: vi.fn(async () => ({ document: doc })),
            completeOcr: vi.fn(),
          },
          enablePdftotextFallback: true,
          pdftotextRunner: mismatchRunner,
          fetchFn: vi.fn(
            async () =>
              new Response(new TextEncoder().encode('tampered bytes'), {
                status: 200,
              }),
          ),
        },
      ),
    ).rejects.toThrow(/SHA-256 mismatch/i)
    expect(mismatchRunner).not.toHaveBeenCalled()
  })

  it('dispatches ocr_pdf jobs through NewsroomWorker with lease binding and posts complete-ocr via WriterClient', async () => {
    const doc = makeDoc()
    const job: NewsroomJob = {
      jobId: 'job_ocr_55',
      jobType: 'ocr_pdf',
      bodySlug: 'rapides-police-jury',
      sourceDocumentId: doc.sourceDocumentId,
      leaseToken: 'lease_ocr_55',
      leaseExpiresAt: Date.now() + 60_000,
      attempts: 1,
    }

    const completeOcr = vi.fn(async (req) => ({
      ok: true as const,
      docId: req.docId,
      enqueuedJobId: 'job_ingest_56',
      contentHash: computeContentHash(req.extractedText),
    }))
    const complete = vi.fn(async () => ({ ok: true }))
    const fail = vi.fn(async () => ({ ok: true }))

    const writerClient: NewsroomWriterApi = {
      claim: vi.fn(async () => ({ jobs: [job] })),
      heartbeat: vi.fn(async () => ({ ok: true })),
      complete,
      fail,
      archiveDoc: vi.fn(async () => ({
        sourceDocumentId: 'doc_1',
        contentHash: 'h',
        status: 'new' as const,
        jobId: 'job_1',
        changed: true,
      })),
      fetchOfficialUrl: vi.fn(async () => ({
        sourceDocumentId: 'doc_1',
        contentHash: 'h',
        status: 'new' as const,
        jobId: 'job_1',
        archived: true,
        needsOcr: false,
        changed: true,
      })),
      completeOcr,
      listMatters: vi.fn(async () => ({ matters: [] })),
      getDoc: vi.fn(async () => ({ document: doc })),
      stageReview: vi.fn(async () => ({ status: 'pending' as const })),
      getReviewStatus: vi.fn(async () => ({ status: 'approved' as const })),
      submitCandidate: vi.fn(async () => ({
        outcome: 'accepted' as const,
        reasons: [],
      })),
    }

    const worker = new NewsroomWorker({
      workerId: 'worker-ocr-test',
      harnessVersion: 'v3.2.0',
      writerClient,
      bulkRunner: createStubRunner(),
      ocrProvider: async () => ({
        rawText:
          'Ordinance 2026-88 adopted 6-1 to fund $1,400,000 water tower replacement.',
        ocrEngine: 'firecrawl_local',
      }),
      logger: createJsonLogger(() => {}),
    })

    const summary = await worker.runOnce()
    expect(summary).toEqual({ claimed: 1, completed: 1, failed: 0 })
    expect(completeOcr).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job_ocr_55',
        leaseToken: 'lease_ocr_55',
        docId: doc.sourceDocumentId,
        bodySlug: 'rapides-police-jury',
        expectedPdfSha256: doc.pdfSha256,
        extractedText:
          '[[Section 1]]\nOrdinance 2026-88 adopted 6-1 to fund $1,400,000 water tower replacement.',
        ocrEngine: 'firecrawl_local',
        harnessVersion: 'v3.2.0',
      }),
    )
    expect(complete).toHaveBeenCalledWith({
      jobId: 'job_ocr_55',
      leaseToken: 'lease_ocr_55',
    })
    expect(fail).not.toHaveBeenCalled()

    // Also verify WriterClient.completeOcr wires the exact HTTP route + bearer token + lease fields
    const httpFetch = vi.fn(async () =>
      Response.json({
        ok: true,
        docId: doc.sourceDocumentId,
        enqueuedJobId: 'job_ingest_57',
        contentHash: 'abc123',
      }),
    )
    const client = new WriterClient({
      siteUrl: 'https://woozy-wren-227.convex.site',
      newsroomToken: 'secret-writer-token-123456',
      fetchFn: httpFetch,
    })
    const res = await client.completeOcr({
      jobId: 'job_ocr_55',
      leaseToken: 'lease_ocr_55',
      docId: doc.sourceDocumentId,
      bodySlug: 'rapides-police-jury',
      expectedPdfSha256: doc.pdfSha256!,
      extractedText: '[[Page 1]]\nAdopted 6-1.',
      ocrEngine: 'firecrawl_local',
      pageCount: 1,
      harnessVersion: 'v3.2.0',
    })
    expect(res).toEqual({
      ok: true,
      docId: doc.sourceDocumentId,
      enqueuedJobId: 'job_ingest_57',
      contentHash: 'abc123',
    })
    expect(httpFetch).toHaveBeenCalledWith(
      'https://woozy-wren-227.convex.site/api/v3/newsroom/complete-ocr',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer secret-writer-token-123456',
        }),
        body: JSON.stringify({
          jobId: 'job_ocr_55',
          leaseToken: 'lease_ocr_55',
          docId: doc.sourceDocumentId,
          bodySlug: 'rapides-police-jury',
          expectedPdfSha256: doc.pdfSha256!,
          extractedText: '[[Page 1]]\nAdopted 6-1.',
          ocrEngine: 'firecrawl_local',
          pageCount: 1,
          harnessVersion: 'v3.2.0',
        }),
      }),
    )

    // Empty lease credentials must be rejected by WriterClient.completeOcr
    await expect(
      client.completeOcr({
        jobId: '',
        leaseToken: 'lease_ocr_55',
        docId: doc.sourceDocumentId,
        bodySlug: 'rapides-police-jury',
        expectedPdfSha256: doc.pdfSha256!,
        extractedText: '[[Page 1]]\nAdopted 6-1.',
        ocrEngine: 'firecrawl_local',
      }),
    ).rejects.toThrow(/requires non-empty jobId and leaseToken/i)
  })
})
