'use node'

import { createHash } from 'node:crypto'
import type { FunctionReturnType } from 'convex/server'
import { v } from 'convex/values'
import { internal } from '../_generated/api'
import { env, internalAction } from '../_generated/server'
import type { ActionCtx } from '../_generated/server'
import {
  BLOCKED_PAGE,
  isPdfBytes,
  MAX_PDF_BYTES,
  PayloadTooLargeError,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../sources/http'
import {
  paidEligibilityHold,
  sameListingContext,
  shouldForceExtract,
} from './policy'
import { configuration } from './catalog'
import { discoverListing } from './discovery'
import { chicagoDay } from '../../src/lib/chicago-day'
import { MAX_OCR_ARCHIVE_BYTES, ocrFromArchive, readPacket } from './reading'
import { completeForReview, MAX_PACKET_PAGES } from './segments'
import { claim } from './tables'
import type { Ticket } from './work'

type Context = NonNullable<
  FunctionReturnType<typeof internal.pipeline.queue.inspect>
>
type PipelineError = {
  outcome: 'held' | 'retry'
  reason: string
  retryAfterMs?: number
}
const api = internal.pipeline
const UNSAFE_LOC_RE = /outside this source.s allowed hosts|exceeded .*redirects/
const TIMEOUT_RE = /timeout|timed out|aborted/i
const DIGITS_RE = /^\d+$/
const PDF_EXT_RE = /\.pdf(?:$|[?#])/i
const PDF_MIME_RE = /application\/pdf/i

// Limit each transaction by both the document count and the request bytes.
// The largest single page is bounded separately by the reader.
function* batches<T>(
  values: T[],
  size: number,
  pageCount: (row: T) => number = () => 0,
) {
  let batch: T[] = []
  let bytes = 0,
    pages = 0
  for (const row of values) {
    const n = Buffer.byteLength(JSON.stringify(row))
    if (
      batch.length &&
      (bytes + n > 380_000 ||
        batch.length === size ||
        pages + pageCount(row) > 144)
    ) {
      yield batch
      bytes = 0
      pages = 0
      batch = []
    }
    batch.push(row)
    bytes += n
    pages += pageCount(row)
  }
  if (batch.length) yield batch
}
function failure(error: unknown, stage: string): PipelineError {
  if (error instanceof PayloadTooLargeError)
    return { outcome: 'held', reason: 'oversized_file' }
  if (error instanceof Error && UNSAFE_LOC_RE.test(error.message))
    return { outcome: 'held', reason: 'unsafe_location' }
  if (error instanceof Error && TIMEOUT_RE.test(error.name + ' ' + error.message))
    return { outcome: 'retry', reason: stage + '_timeout' }
  // Never persist raw provider messages, signed URLs or stack traces.
  return { outcome: 'retry', reason: stage + '_failed' }
}

async function list(
  ctx: ActionCtx,
  ticket: Ticket,
  { run, scan, job }: Context,
) {
  const config = configuration(job.sourceSlug)
  const index = Number(scan.listingKey.split(':').at(-1))
  const day = run.mode === 'shadow' ? chicagoDay(Date.now()) : run.asOfDay
  const { documents, incomplete } = await discoverListing(config, index, day)
  let count = 0
  for (const batch of batches(documents, 40)) {
    count += batch.length
    const accepted: boolean = await ctx.runMutation(api.archive.discoverBatch, {
      ...ticket,
      documents: batch,
      last: count === documents.length,
      incomplete,
    })
    if (!accepted) return
  }
  if (!documents.length)
    await ctx.runMutation(api.archive.discoverBatch, {
      ...ticket,
      documents: [],
      last: true,
      incomplete: true,
    })
}

async function fetchOriginal(
  ctx: ActionCtx,
  ticket: Ticket,
  { job, observation, target, version }: Context,
) {
  if (!observation || !target) throw new Error('Missing packet.')
  const config = configuration(job.sourceSlug)
  // Rehash periodically even when the server keeps returning the same ETag.
  const conditional =
    version &&
    sameListingContext(version, observation) &&
    target.url === observation.url &&
    target.currentReadingId &&
    target.lastFullAt &&
    Date.now() - target.lastFullAt < 24 * 3_600_000
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
  if (conditional && target.etag) headers['If-None-Match'] = target.etag
  if (conditional && target.lastModified)
    headers['If-Modified-Since'] = target.lastModified
  const { response, finalUrl } = await fetchAllowed(
    observation.url,
    { headers },
    config.allowedHosts,
    45_000,
  )
  if (response.status === 304 && conditional) {
    await ctx.runMutation(api.archive.acceptFetch, {
      ...ticket,
      expectedVersion: version._id,
    })
    return
  }
  if (!response.ok || response.status === 206) {
    const retry =
      [408, 425, 429].includes(response.status) || response.status >= 500
    const retryAfter = response.headers.get('retry-after')
    const delay = retryAfter
      ? DIGITS_RE.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now()
      : 0
    await response.body?.cancel()
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      outcome: retry ? 'retry' : 'held',
      reason: 'http_' + response.status,
      retryAfterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0,
    })
    return
  }
  const bytes = await readBoundedBytes(response, finalUrl, MAX_PDF_BYTES)
  const pdf = isPdfBytes(bytes)
  const contentType = pdf
    ? 'application/pdf'
    : (response.headers.get('content-type') ?? '').slice(0, 160)
  if (
    !bytes.length ||
    (!pdf &&
      (BLOCKED_PAGE.test(new TextDecoder().decode(bytes.slice(0, 8000))) ||
        PDF_EXT_RE.test(observation.url) ||
        PDF_MIME_RE.test(contentType)))
  ) {
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      outcome: 'held',
      reason: 'missing_or_blocked_record',
    })
    return
  }
  const digest = createHash('sha256').update(bytes).digest('hex')
  const storageId = await ctx.storage.store(
    new Blob([Uint8Array.from(bytes)], { type: contentType }),
  )
  // Only discard this worker's own upload after an unambiguous no-op.
  // A lost mutation response could mean the archive did commit.
  const accepted: { stored: boolean } = await ctx.runMutation(
    api.archive.acceptFetch,
    {
      ...ticket,
      expectedVersion: version?._id ?? null,
      raw: {
        storageId,
        contentType,
        finalUrl,
        bytes: bytes.byteLength,
        digest,
      },
      etag: response.headers.get('etag') ?? undefined,
      lastModified: response.headers.get('last-modified') ?? undefined,
    },
  )
  if (!accepted.stored) await ctx.storage.delete(storageId)
}

async function read(ctx: ActionCtx, ticket: Ticket, { job, version }: Context) {
  if (!version) throw new Error('Missing version.')
  const blob = await ctx.storage.get(version.storageId)
  if (!blob || blob.size !== version.bytes || blob.size > MAX_PDF_BYTES) {
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      outcome: 'held',
      reason: 'missing_original',
    })
    return
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== version.digest) {
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      outcome: 'held',
      reason: 'digest_mismatch',
    })
    return
  }
  let ocr: ReturnType<typeof ocrFromArchive> | undefined
  let ocrDigest: string | undefined
  if (job.ocrStorageId) {
    const archive = await ctx.storage.get(job.ocrStorageId)
    try {
      if (!archive || archive.size > MAX_OCR_ARCHIVE_BYTES)
        throw new Error('Missing OCR archive.')
      const text = await archive.text()
      ocr = ocrFromArchive(bytes, JSON.parse(text))
      ocrDigest = createHash('sha256').update(text).digest('hex')
    } catch {
      await ctx.runMutation(api.queue.fail, {
        ...ticket,
        outcome: 'held',
        reason: 'invalid_ocr_archive',
      })
      return
    }
  }
  const packet = await readPacket(bytes, {
    sourceSlug: job.sourceSlug,
    contentType: version.contentType,
    title: version.title,
    ocr,
    maxOcrPages: MAX_PACKET_PAGES,
  })
  const { readerVersion, digest, totalPages } = packet
  const complete = completeForReview(packet, job.sourceSlug, version.recordKind)
  const start = await ctx.runMutation(api.packets.begin, {
    ...ticket,
    readerVersion,
    digest,
    totalPages,
    totalItems: packet.items.length,
    issues: complete ? [] : packet.issues,
    complete,
    ocrDigest,
  })
  if (!start) return
  const input = { ...ticket, readingId: start.readingId }
  for (const pages of batches(packet.pages.slice(start.pages), 32)) {
    if (!(await ctx.runMutation(api.packets.savePages, { ...input, pages })))
      return
  }
  for (const items of batches(
    packet.items.slice(start.items),
    16,
    (item) => item.spans.length,
  )) {
    if (!(await ctx.runMutation(api.packets.saveItems, { ...input, items })))
      return
  }
  for (let i = 0; i <= Math.ceil(packet.items.length / 16); i++) {
    const finished: boolean | null = await ctx.runMutation(
      api.packets.finish,
      input,
    )
    if (finished !== false) return
  }
  throw new Error('Unfinished review batches.')
}

async function review(
  ctx: ActionCtx,
  ticket: Ticket,
  { job, version, item, run, reading, target }: Context,
) {
  if (!version || !item || !reading?.sealedAt)
    throw new Error('Missing source item.')
  const forceExtract = shouldForceExtract(
    version.selection,
    target?.unresolved,
    job.lane === 'followup',
    {
      paidUpcomingOnly: run.paidUpcomingOnly,
      paidSinceDay: run.paidSinceDay,
    },
  )
  const today = chicagoDay(Date.now())
  const asOfDay =
    run.mode === 'shadow' || today > run.asOfDay ? today : run.asOfDay
  const archiveReason =
    target?.currentVersionId !== version._id ||
    target.currentReadingId !== reading._id
      ? 'superseded_input'
      : run.mode === 'replay'
        ? null
        : paidEligibilityHold(
            version,
            {
              includeUndated: run.includeUndatedPaid,
              includeContext: run.includeContextPaid,
              paidUpcomingOnly: run.paidUpcomingOnly,
              paidSinceDay: run.paidSinceDay,
            },
            {
              unresolved: target.unresolved,
              isFollowup: job.lane === 'followup',
              asOfDay,
            },
          )
  if (archiveReason) {
    // The mutation checks currency again after any concurrent version change.
    await ctx.runMutation(api.results.accept, {
      ...ticket,
      result: {
        disposition: 'archived',
        reason: archiveReason,
        verified: [],
        flagged: [],
        fingerprint: item.fingerprint,
      },
    })
    return
  }
  const source = configuration(job.sourceSlug)
  const result = await ctx.runAction(api.models.run, {
    ...ticket,
    generation: run.generation,
    itemKey: item.itemKey,
    versionKey: version.versionKey,
    sourceSlug: source.slug,
    sourceName: source.name,
    sourceCategory: source.category,
    jurisdictionSlug: source.jurisdictionSlug,
    title: version.title,
    url: version.url,
    publishedDate: version.postedDay ?? version.publishedDate,
    recordKind: version.recordKind,
    text: item.evidence,
    itemText: item.itemText,
    itemFingerprint: item.fingerprint,
    readerVersion: reading.readerVersion,
    forceExtract,
    allowPaid: run.allowPaid && run.mode !== 'replay',
  })
  await ctx.runMutation(api.results.accept, { ...ticket, result })
}
async function execute(ctx: ActionCtx, ticket: Ticket): Promise<boolean> {
  const data: Context | null = await ctx.runQuery(api.queue.inspect, {
    ...ticket,
    now: Date.now(),
  })
  if (!data) return false
  const { job, run } = data
  if (run.automatic && env.PIPELINE_SHADOW_ENABLED !== 'true') {
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      outcome: 'held',
      reason: 'monitor_off',
    })
    return false
  }
  try {
    if (
      run.mode === 'replay' &&
      (job.stage === 'discover' || job.stage === 'fetch')
    ) {
      await ctx.runMutation(api.queue.fail, {
        ...ticket,
        outcome: 'held',
        reason: 'offline_mode',
      })
    } else
      switch (job.stage) {
        case 'discover':
          await list(ctx, ticket, data)
          break
        case 'fetch':
          await fetchOriginal(ctx, ticket, data)
          break
        case 'read':
          await read(ctx, ticket, data)
          break
        case 'model':
          await review(ctx, ticket, data)
          break
      }
  } catch (error) {
    await ctx.runMutation(api.queue.fail, {
      ...ticket,
      ...failure(error, job.stage),
    })
  }
  if (run.automatic)
    await ctx.runMutation(api.queue.refill, { generation: run.generation })
  return true
}
export const process = internalAction({
  args: claim.fields,
  returns: v.boolean(),
  handler: execute,
})
// A bounded operator step. This also exercises the exact worker in isolation.
export const step = internalAction({
  args: { generation: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const ticket: Ticket | null = await ctx.runMutation(
      api.queue.claimNext,
      args,
    )
    return ticket ? await execute(ctx, ticket) : false
  },
})
