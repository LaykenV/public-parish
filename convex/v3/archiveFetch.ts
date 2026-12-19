'use node'

import { v } from 'convex/values'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { internalAction } from '../_generated/server'
import { readPacket } from '../pipeline/reading'
import { markerLine, neutralizeMarkers } from '../receipts/locators'
import { USER_AGENT } from '../sources/http'
import { extractPdfText } from '../sources/pdfText'
import type { V3AnyDocumentId } from './validators'
import { v3AnyDocumentId, v3DocKind } from './validators'
import { isValidHttpsUrl, matchesAllowedHttpsHost } from './watchers'

const FETCH_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024 // 25 MiB

async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice())
  const view = new Uint8Array(digest)
  let hex = ''
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  )
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    })
    .replace(/&#x([a-f0-9]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ''
    })
}

function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (match === null) return null
  const cleaned = decodeHtmlEntities(match[1])
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 0 ? cleaned.slice(0, 200) : null
}

function stripHtmlToPlainText(html: string): string {
  const withoutBlocks = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<\/(?:p|div|section|article|main|header|footer|li|tr|h[1-6]|table|blockquote|pre)>/gi,
      '\n',
    )
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')

  const decoded = decodeHtmlEntities(withoutBlocks)
  return decoded
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

function looksLikeHtml(contentType: string, text: string): boolean {
  if (/text\/html|application\/xhtml/i.test(contentType)) return true
  return /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(text)
}

function fallbackTitleFromUrl(url: string, bodyName: string, docKind: string): string {
  try {
    const parsed = new URL(url)
    const segment = parsed.pathname
      .split('/')
      .filter(Boolean)
      .pop()
    if (segment) {
      const cleaned = decodeURIComponent(segment)
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/[-_+]+/g, ' ')
        .trim()
      if (cleaned.length > 0) {
        return cleaned.slice(0, 200)
      }
    }
  } catch {
    // Fall back to body name + docKind
  }
  return `${bodyName} ${docKind}`
}

async function fetchAllowlistedBytes(
  initialUrl: string,
  allowedHosts: ReadonlyArray<string>,
): Promise<{ finalUrl: string; contentType: string; bytes: Uint8Array }> {
  let currentUrl = initialUrl

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (
      !isValidHttpsUrl(currentUrl) ||
      !matchesAllowedHttpsHost(currentUrl, allowedHosts)
    ) {
      throw new Error(
        `URL "${currentUrl}" is not on an allowed official https host.`,
      )
    }

    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/pdf, text/html, text/plain;q=0.9, */*;q=0.5',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get('location') !== null
    ) {
      const location = response.headers.get('location')!
      currentUrl = new URL(location, currentUrl).toString()
      continue
    }

    if (!response.ok) {
      throw new Error(
        `Official fetch failed with HTTP ${response.status} for "${currentUrl}".`,
      )
    }

    const contentLengthHeader = response.headers.get('content-length')
    if (contentLengthHeader !== null) {
      const declaredLen = Number(contentLengthHeader)
      if (Number.isFinite(declaredLen) && declaredLen > MAX_RESPONSE_BYTES) {
        throw new Error(
          `Official document exceeds ${MAX_RESPONSE_BYTES} byte limit.`,
        )
      }
    }

    const buf = await response.arrayBuffer()
    if (buf.byteLength === 0) {
      throw new Error(`Official fetch returned empty body for "${currentUrl}".`)
    }
    if (buf.byteLength > MAX_RESPONSE_BYTES) {
      throw new Error(
        `Official document exceeds ${MAX_RESPONSE_BYTES} byte limit.`,
      )
    }

    return {
      finalUrl: currentUrl,
      contentType: response.headers.get('content-type') ?? '',
      bytes: new Uint8Array(buf),
    }
  }

  throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECTS}).`)
}

// The fast reader stops after 20 pages or 80k characters. Never pass
// that prefix off as the complete record, even when it contains usable text.
async function readOfficialPdfOrNeedsOcr(
  bytes: Uint8Array,
  sourceSlug: string,
  title: string,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const preview = await extractPdfText(bytes)
  const previewText = preview.text.trim()
  // Even one sparse page can hide a scanned exhibit behind a page number.
  // The packet reader distinguishes scans from short native text.
  if (
    !preview.truncated &&
    !preview.needsOcrFallback &&
    preview.emptyPages === 0 &&
    previewText.length > 0
  ) {
    return { ok: true, text: previewText }
  }

  const packet = await readPacket(bytes, {
    contentType: 'application/pdf',
    sourceSlug,
    title,
  })
  if (!packet.complete || !packet.pages.some((page) => page.text.trim())) {
    return { ok: false }
  }
  const fullText = packet.pages
    .map((page) => markerLine('Page', String(page.number)) + '\n' + page.text)
    .join('\n\n')
    .trim()
  if (fullText.length === 0) {
    return { ok: false }
  }
  return { ok: true, text: fullText }
}

export async function readOfficialPdf(
  bytes: Uint8Array,
  sourceSlug: string,
  title: string,
): Promise<string> {
  const result = await readOfficialPdfOrNeedsOcr(bytes, sourceSlug, title)
  if (!result.ok) {
    throw new Error('Incomplete PDF requires review before archival.')
  }
  return result.text
}

export const fetchOfficialUrl = internalAction({
  args: {
    bodySlug: v.string(),
    url: v.string(),
    docKind: v3DocKind,
    title: v.optional(v.string()),
    publishedDate: v.optional(v.string()),
    meetingDay: v.optional(v.string()),
    matterKey: v.optional(v.string()),
    harnessVersion: v.optional(v.string()),
    priority: v.optional(v.number()),
  },
  returns: v.object({
    archived: v.boolean(),
    needsOcr: v.boolean(),
    sourceDocumentId: v3AnyDocumentId,
    contentHash: v.string(),
    status: v.union(
      v.literal('new'),
      v.literal('amended'),
      v.literal('unchanged'),
    ),
    jobId: v.union(v.id('v3WorkQueue'), v.null()),
    provenance: v.literal('server_verified'),
    finalUrl: v.string(),
    isPdf: v.boolean(),
    bytesLength: v.number(),
    extractedChars: v.number(),
    pdfSha256: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const contract = await ctx.runQuery(
      internal.v3.watchers.getBodyContractForFetch,
      { bodySlug: args.bodySlug },
    )
    if (contract === null) {
      throw new Error(
        `Unknown bodySlug "${args.bodySlug}". Seed v3Bodies first.`,
      )
    }

    if (
      !isValidHttpsUrl(args.url) ||
      !matchesAllowedHttpsHost(args.url, contract.allowedHosts)
    ) {
      throw new Error(
        `URL "${args.url}" is not an allowed official https host for body "${args.bodySlug}".`,
      )
    }

    const fetched = await fetchAllowlistedBytes(args.url, contract.allowedHosts)
    const contentHash = await sha256BytesHex(fetched.bytes)

    const isPdf = isPdfBytes(fetched.bytes)
    let extractedText: string
    let inferredTitle: string | null = null

    if (isPdf) {
      const pdfRead = await readOfficialPdfOrNeedsOcr(
        fetched.bytes,
        args.bodySlug,
        args.title ?? contract.name,
      )
      if (!pdfRead.ok) {
        const ocrStorageId = await ctx.storage.store(
          new Blob([fetched.bytes.slice()], { type: 'application/pdf' }),
        )
        const pendingTitle =
          args.title !== undefined && args.title.trim().length > 0
            ? args.title.trim()
            : fallbackTitleFromUrl(fetched.finalUrl, contract.name, args.docKind)
        const pending: {
          sourceDocumentId: Id<'sourceDocuments'>
          contentHash: string
          status: 'new' | 'amended' | 'unchanged'
          jobId: Id<'v3WorkQueue'> | null
          needsOcr: boolean
        } = await ctx.runMutation(internal.v3.watchers.recordPendingOcrPdf, {
          bodySlug: args.bodySlug,
          url: fetched.finalUrl,
          title: pendingTitle,
          docKind: args.docKind,
          ocrStorageId,
          pdfSha256: contentHash,
          ...(args.publishedDate === undefined
            ? {}
            : { publishedDate: args.publishedDate }),
          ...(args.meetingDay === undefined
            ? {}
            : { meetingDay: args.meetingDay }),
          ...(args.matterKey === undefined
            ? {}
            : { matterKey: args.matterKey }),
          ...(args.harnessVersion === undefined
            ? {}
            : { harnessVersion: args.harnessVersion }),
          ...(args.priority === undefined ? {} : { priority: args.priority }),
        })

        return {
          archived: true,
          needsOcr: pending.needsOcr,
          sourceDocumentId: pending.sourceDocumentId,
          contentHash: pending.contentHash,
          status: pending.status,
          jobId: pending.jobId,
          provenance: 'server_verified' as const,
          finalUrl: fetched.finalUrl,
          isPdf: true,
          bytesLength: fetched.bytes.byteLength,
          extractedChars: 0,
          pdfSha256: contentHash,
        }
      }
      extractedText = pdfRead.text
    } else {
      const rawText = new TextDecoder('utf-8', { fatal: false }).decode(
        fetched.bytes,
      )
      const isHtml = looksLikeHtml(fetched.contentType, rawText)
      if (isHtml) {
        inferredTitle = extractHtmlTitle(rawText)
      }
      const cleaned = isHtml
        ? stripHtmlToPlainText(rawText)
        : rawText.replace(/\r\n?/g, '\n').trim()
      if (cleaned.length === 0) {
        throw new Error(
          `Text extraction produced empty text for "${fetched.finalUrl}".`,
        )
      }
      const neutralized = neutralizeMarkers(cleaned)
      extractedText = `${markerLine('Section', '1')}\n${neutralized}`
    }

    const title =
      args.title !== undefined && args.title.trim().length > 0
        ? args.title.trim()
        : inferredTitle ??
          fallbackTitleFromUrl(fetched.finalUrl, contract.name, args.docKind)

    const archived: {
      sourceDocumentId: V3AnyDocumentId
      contentHash: string
      status: 'new' | 'amended' | 'unchanged'
      jobId: Id<'v3WorkQueue'> | null
    } = await ctx.runMutation(internal.v3.watchers.archiveDiscoveredDocument, {
      bodySlug: args.bodySlug,
      url: fetched.finalUrl,
      title,
      extractedText,
      contentHash,
      docKind: args.docKind,
      provenance: 'server_verified',
      ...(args.publishedDate === undefined
        ? {}
        : { publishedDate: args.publishedDate }),
      ...(args.meetingDay === undefined ? {} : { meetingDay: args.meetingDay }),
      ...(args.matterKey === undefined ? {} : { matterKey: args.matterKey }),
      ...(args.harnessVersion === undefined
        ? {}
        : { harnessVersion: args.harnessVersion }),
      ...(args.priority === undefined ? {} : { priority: args.priority }),
    })

    return {
      archived: true,
      needsOcr: false,
      sourceDocumentId: archived.sourceDocumentId,
      contentHash: archived.contentHash,
      status: archived.status,
      jobId: archived.jobId,
      provenance: 'server_verified' as const,
      finalUrl: fetched.finalUrl,
      isPdf,
      bytesLength: fetched.bytes.byteLength,
      extractedChars: extractedText.length,
    }
  },
})
