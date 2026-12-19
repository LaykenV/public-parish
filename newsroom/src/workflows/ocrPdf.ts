import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { NewsroomWriterApi } from '../convexClient.js'
import { scrapePortal } from '../firecrawlLocal.js'
import type {
  ArchivedSourceDocument,
  CompleteOcrResponse,
} from '../types.js'

const MAX_PDF_BYTES = 25 * 1024 * 1024
export const MAX_OCR_TEXT_CHARS = 450_000
const DEFAULT_PDF_FETCH_TIMEOUT_MS = 45_000
const DEFAULT_PDFTOTEXT_TIMEOUT_MS = 60_000
const DEFAULT_MIN_EXTRACTED_CHARS = 20

const CONVEX_STORAGE_HOSTS = ['*.convex.cloud', '*.convex.site'] as const

export interface OcrExtractionInput {
  doc: ArchivedSourceDocument
  targetUrl: string
  expectedPdfSha256: string
}

export interface OcrExtractionResult {
  rawText: string
  pages?: string[]
  ocrEngine: string
}

export type OcrProvider = (
  input: OcrExtractionInput,
) => Promise<OcrExtractionResult>

export type PdftotextRunner = (pdfBytes: Uint8Array) => Promise<string>

export interface RunOcrPdfInput {
  sourceDocumentId: string
  bodySlug?: string
  jobId: string
  leaseToken: string
  harnessVersion?: string
}

export interface RunOcrPdfDeps {
  client: Pick<NewsroomWriterApi, 'getDoc' | 'completeOcr'>
  firecrawlLocalUrl?: string
  allowedHosts?: ReadonlyArray<string>
  ocrProvider?: OcrProvider
  fetchFn?: typeof globalThis.fetch
  enablePdftotextFallback?: boolean
  pdftotextBinary?: string
  pdftotextRunner?: PdftotextRunner
  minExtractedChars?: number
  harnessVersion?: string
}

export type RunOcrPdfResult =
  | {
      status: 'skipped_already_ocrd'
      docId: string
      bodySlug: string
      pageCount: 0
    }
  | {
      status: 'completed'
      docId: string
      bodySlug: string
      ocrEngine: string
      pageCount?: number
      extractedText: string
      completion: CompleteOcrResponse
    }

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0:0:0:0:0:0:0:1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:') ||
    lower.startsWith('::ffff:')
  ) {
    return true
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower)
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number.parseInt(n, 10))
    if (octets.some((n) => n < 0 || n > 255)) return true
    const [a, b] = octets
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true
    }
  }
  return false
}

function hostMatchesAllowlist(
  hostname: string,
  allowedHosts: ReadonlyArray<string>,
): boolean {
  const lower = hostname.toLowerCase()
  return allowedHosts.some((entry) => {
    const normalized = entry.trim().toLowerCase()
    if (!normalized) return false
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(1)
      return (
        lower.endsWith(suffix) &&
        lower.length > suffix.length &&
        !lower.startsWith('.')
      )
    }
    return lower === normalized
  })
}

export function isSafeOcrUrl(
  rawUrl: string,
  allowedHosts?: ReadonlyArray<string>,
): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return false
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return false
    }
    if (allowedHosts && allowedHosts.length > 0) {
      return hostMatchesAllowlist(parsed.hostname, allowedHosts)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Neutralizes double square brackets inside raw text so only our explicit
 * standalone `[[Page N]]` lines can be read as locator markers by Convex.
 */
function neutralizeDoubleBrackets(text: string): string {
  return text.replace(/\[(?=\[)/g, '[ ').replace(/\](?=\])/g, '] ')
}

function normalizePageBody(text: string): string {
  return neutralizeDoubleBrackets(
    text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/**
 * Formats OCR markdown or extracted PDF text with locator markers matching
 * `convex/receipts/locators.ts`:
 * - Neutralizes ALL `[[` and `]]` in raw extracted text first so spoofed
 *   `[[Page N]]` / `[[Section ...]]` lines in raw OCR output are never trusted.
 * - Emits `[[Page N]]` ONLY when physical page boundaries exist (`explicitPages`
 *   or form-feed `\f` page breaks), preserving 1-based physical page numbers even
 *   when intermediate pages are blank (e.g. `["Cover", "", "Third page"]` emits
 *   `[[Page 1]]` and `[[Page 3]]`).
 * - Emits `[[Section 1]]` for undifferentiated markdown/text with no physical
 *   page map instead of fabricating `[[Page 1]]`.
 * - Fails closed if formatted output exceeds `MAX_OCR_TEXT_CHARS` (450,000 chars)
 *   rather than silently truncating.
 */
export function formatOcrTextWithPageMarkers(
  rawText: string,
  explicitPages?: ReadonlyArray<string>,
): { extractedText: string; pageCount?: number } {
  let extractedText = ''
  let pageCount: number | undefined

  if (explicitPages && explicitPages.length > 0) {
    const indexedPages = explicitPages
      .map((page, idx) => ({
        pageNumber: idx + 1,
        body: normalizePageBody(page),
      }))
      .filter((entry) => entry.body.length > 0)

    if (indexedPages.length === 0) {
      return { extractedText: '', pageCount: 0 }
    }

    extractedText = indexedPages
      .map((entry) => `[[Page ${entry.pageNumber}]]\n${entry.body}`)
      .join('\n\n')
    pageCount = explicitPages.length
  } else {
    const normalizedLineEndings = rawText
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')

    if (normalizedLineEndings.includes('\f')) {
      // Strip at most one trailing form-feed emitted by pdftotext after the final page.
      const trimmedTrailingFormFeed = normalizedLineEndings.replace(
        /\f[ \t\n]*$/,
        '',
      )
      const rawSegments = trimmedTrailingFormFeed.split('\f')
      const indexedPages = rawSegments
        .map((segment, idx) => ({
          pageNumber: idx + 1,
          body: normalizePageBody(segment),
        }))
        .filter((entry) => entry.body.length > 0)

      if (indexedPages.length === 0) {
        return { extractedText: '', pageCount: 0 }
      }

      extractedText = indexedPages
        .map((entry) => `[[Page ${entry.pageNumber}]]\n${entry.body}`)
        .join('\n\n')
      pageCount = rawSegments.length
    } else {
      const body = normalizePageBody(normalizedLineEndings)
      if (!body) {
        return { extractedText: '', pageCount: 0 }
      }
      extractedText = `[[Section 1]]\n${body}`
      pageCount = undefined
    }
  }

  if (extractedText.length > MAX_OCR_TEXT_CHARS) {
    throw new Error(
      `Formatted OCR text exceeds maximum allowed length of ${MAX_OCR_TEXT_CHARS} characters (got ${extractedText.length})`,
    )
  }

  return { extractedText, pageCount }
}

export async function runLocalPdftotext(
  pdfBytes: Uint8Array,
  options: { binary?: string; timeoutMs?: number } = {},
): Promise<string> {
  const binary = options.binary ?? 'pdftotext'
  const timeoutMs = options.timeoutMs ?? DEFAULT_PDFTOTEXT_TIMEOUT_MS

  return await new Promise<string>((resolve, reject) => {
    const child = spawn(binary, ['-layout', '-', '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error(`pdftotext timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_PDF_BYTES) {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          child.kill('SIGKILL')
          reject(new Error('pdftotext stdout exceeded size limit'))
        }
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) {
        stderrChunks.push(chunk)
      }
    })

    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim()
        reject(
          new Error(
            `pdftotext exited with code ${code}${stderrText ? `: ${stderrText.slice(0, 200)}` : ''}`,
          ),
        )
        return
      }
      resolve(Buffer.concat(stdoutChunks).toString('utf8'))
    })

    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits early; close/error handler reports the error.
    })
    child.stdin.end(Buffer.from(pdfBytes))
  })
}

async function downloadVerifiedPdfBytes(
  url: string,
  expectedPdfSha256: string,
  fetchFn: typeof globalThis.fetch,
): Promise<Uint8Array> {
  const response = await fetchFn(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(DEFAULT_PDF_FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`Failed to fetch archived PDF for OCR: HTTP ${response.status}`)
  }
  const arrayBuffer = await response.arrayBuffer()
  if (arrayBuffer.byteLength === 0) {
    throw new Error('Fetched archived PDF for OCR was empty')
  }
  if (arrayBuffer.byteLength > MAX_PDF_BYTES) {
    throw new Error('Fetched archived PDF exceeded maximum allowed size for OCR')
  }
  const bytes = new Uint8Array(arrayBuffer)
  const actualSha256 = createHash('sha256').update(bytes).digest('hex')
  if (actualSha256 !== expectedPdfSha256.trim().toLowerCase()) {
    throw new Error(
      `PDF SHA-256 mismatch before OCR extraction: expected ${expectedPdfSha256}, got ${actualSha256}`,
    )
  }
  return bytes
}

export function createDefaultOcrProvider(options: {
  firecrawlLocalUrl?: string
  fetchFn?: typeof globalThis.fetch
  enablePdftotextFallback?: boolean
  pdftotextBinary?: string
  pdftotextRunner?: PdftotextRunner
}): OcrProvider {
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const firecrawlBase = options.firecrawlLocalUrl?.trim()

  return async ({ doc, targetUrl, expectedPdfSha256 }) => {
    // Always verify the exact archived PDF bytes from Convex signed storage
    // against doc.pdfSha256 BEFORE invoking any OCR engine. Never scrape live doc.url.
    const verifiedPdfBytes = await downloadVerifiedPdfBytes(
      targetUrl,
      expectedPdfSha256,
      fetchFn,
    )

    const errors: string[] = []

    if (firecrawlBase) {
      try {
        const page = await scrapePortal(firecrawlBase, targetUrl, fetchFn)
        const rawText =
          page.markdown?.trim() ||
          (page.html ? stripHtmlToPlainText(page.html) : '')
        if (rawText.trim()) {
          return {
            rawText,
            ocrEngine: 'firecrawl_local',
          }
        }
        errors.push(`Firecrawl Local returned empty text for ${targetUrl}`)
      } catch (err) {
        errors.push(
          `Firecrawl Local failed for ${targetUrl}: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    } else {
      errors.push('FIRECRAWL_LOCAL_URL is not configured')
    }

    if (options.enablePdftotextFallback) {
      const runner: PdftotextRunner =
        options.pdftotextRunner ??
        ((bytes) => runLocalPdftotext(bytes, { binary: options.pdftotextBinary }))
      const rawText = await runner(verifiedPdfBytes)
      if (rawText.trim()) {
        return {
          rawText,
          ocrEngine: 'pdftotext',
        }
      }
      errors.push('pdftotext fallback returned empty text')
    }

    throw new Error(
      `OCR extraction failed for document ${doc.sourceDocumentId}: ${errors.join('; ')}`,
    )
  }
}

export async function runOcrPdfJob(
  input: RunOcrPdfInput,
  deps: RunOcrPdfDeps,
): Promise<RunOcrPdfResult> {
  const jobId = input.jobId.trim()
  const leaseToken = input.leaseToken.trim()
  if (!jobId || !leaseToken) {
    throw new Error(
      `ocr_pdf job for document "${input.sourceDocumentId}" requires non-empty jobId and leaseToken`,
    )
  }

  const { document: doc } = await deps.client.getDoc({
    sourceDocumentId: input.sourceDocumentId,
  })
  if (!doc) {
    throw new Error(
      `Source document "${input.sourceDocumentId}" not found for ocr_pdf job`,
    )
  }

  const bodySlug = input.bodySlug ?? doc.bodySlug
  if (!bodySlug) {
    throw new Error(
      `Source document "${doc.sourceDocumentId}" is missing bodySlug`,
    )
  }

  if (doc.needsOcr !== true) {
    return {
      status: 'skipped_already_ocrd',
      docId: doc.sourceDocumentId,
      bodySlug,
      pageCount: 0,
    }
  }

  const expectedPdfSha256 = doc.pdfSha256?.trim()
  if (!expectedPdfSha256) {
    throw new Error(
      `Source document "${doc.sourceDocumentId}" requires OCR but is missing pdfSha256`,
    )
  }

  const pdfAllowedHosts =
    deps.allowedHosts && deps.allowedHosts.length > 0
      ? [...deps.allowedHosts, ...CONVEX_STORAGE_HOSTS]
      : undefined
  const signedPdfUrl = typeof doc.pdfUrl === 'string' ? doc.pdfUrl.trim() : ''
  if (!signedPdfUrl || !isSafeOcrUrl(signedPdfUrl, pdfAllowedHosts)) {
    throw new Error(
      `Source document "${doc.sourceDocumentId}" requires OCR but has no allowlisted HTTPS signed pdfUrl`,
    )
  }

  const provider =
    deps.ocrProvider ??
    createDefaultOcrProvider({
      firecrawlLocalUrl: deps.firecrawlLocalUrl,
      fetchFn: deps.fetchFn,
      enablePdftotextFallback: deps.enablePdftotextFallback,
      pdftotextBinary: deps.pdftotextBinary,
      pdftotextRunner: deps.pdftotextRunner,
    })

  const extraction = await provider({
    doc,
    targetUrl: signedPdfUrl,
    expectedPdfSha256,
  })

  const { extractedText, pageCount } = formatOcrTextWithPageMarkers(
    extraction.rawText,
    extraction.pages,
  )

  const minChars = deps.minExtractedChars ?? DEFAULT_MIN_EXTRACTED_CHARS
  const bodyWithoutMarkers = extractedText
    .replace(/^\[\[(?:Page|Section) [^\]]+\]\]$/gm, '')
    .replace(/\s+/g, '')
  if (!extractedText || bodyWithoutMarkers.length < minChars) {
    throw new Error(
      `OCR extraction yielded insufficient text (${bodyWithoutMarkers.length} chars) for document "${doc.sourceDocumentId}"`,
    )
  }

  if (!deps.client.completeOcr) {
    throw new Error('Writer client does not implement completeOcr')
  }

  const harnessVersion = input.harnessVersion ?? deps.harnessVersion
  const completion = await deps.client.completeOcr({
    jobId,
    leaseToken,
    docId: doc.sourceDocumentId,
    bodySlug,
    expectedPdfSha256,
    extractedText,
    ocrEngine: extraction.ocrEngine,
    ...(pageCount !== undefined && pageCount > 0 ? { pageCount } : {}),
    ...(harnessVersion ? { harnessVersion } : {}),
  })

  return {
    status: 'completed',
    docId: doc.sourceDocumentId,
    bodySlug,
    ocrEngine: extraction.ocrEngine,
    ...(pageCount !== undefined ? { pageCount } : {}),
    extractedText,
    completion,
  }
}
