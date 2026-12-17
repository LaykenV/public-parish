import { combinedMeetingDay } from './coverage/councilAgenda'
import { chicagoDay } from './followups'
import { selectForBackfill } from './policy'
import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { internalMutation } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import {
  assembleEvidence,
  MAX_PACKET_ITEMS,
  MAX_PACKET_PAGES,
  primaryEvidence,
  READER_VERSION,
} from './segments'
import type { PacketPage } from './segments'
import { claim, itemData, pageData } from './tables'
import { bump, insertJob, owns, settle } from './work'
import type { Job, Ticket } from './work'

const progress = v.object({
  readingId: v.id('pipelineReadings'),
  pages: v.number(),
  items: v.number(),
  queuedThrough: v.number(),
})
function cursor(row: Doc<'pipelineReadings'>) {
  return {
    readingId: row._id,
    pages: row.pages,
    items: row.items,
    queuedThrough: row.queuedThrough,
  }
}

export const begin = internalMutation({
  args: {
    ...claim.fields,
    readerVersion: v.string(),
    digest: v.string(),
    ocrDigest: v.optional(v.string()),
    totalPages: v.number(),
    totalItems: v.number(),
    issues: v.array(v.string()),
    complete: v.boolean(),
  },
  returns: v.union(v.null(), progress),
  handler: async (ctx, args) => {
    const now = Date.now()
    const active = await owns(ctx, args, 'read', now)
    if (!active) return null
    const { job } = active
    if (
      !job.versionId ||
      !job.targetId ||
      args.readerVersion !== READER_VERSION ||
      !Number.isSafeInteger(args.totalPages) ||
      args.totalPages < 0 ||
      !Number.isSafeInteger(args.totalItems) ||
      args.totalItems < 0 ||
      args.totalItems > MAX_PACKET_ITEMS ||
      Boolean(args.ocrDigest) !== Boolean(job.ocrStorageId)
    )
      throw new Error('Invalid packet identity.')
    const version = await ctx.db.get('pipelineVersions', job.versionId)
    if (
      !version ||
      version.digest !== args.digest ||
      version.targetId !== job.targetId
    )
      throw new Error('Digest of archived packet changed.')
    const prior = await ctx.db
      .query('pipelineReadings')
      .withIndex('by_versionId_and_readerVersion_and_ocrDigest', (q) =>
        q
          .eq('versionId', version._id)
          .eq('readerVersion', args.readerVersion)
          .eq('ocrDigest', args.ocrDigest),
      )
      .unique()
    if (prior) {
      if (
        prior.totalPages !== args.totalPages ||
        prior.totalItems !== args.totalItems ||
        prior.complete !== args.complete
      ) {
        throw new Error('Reading differs under the same reader version.')
      }
      if (prior.ocrStorageId !== job.ocrStorageId) {
        // A repeated upload of the exact same transcript already has a
        // retained storage reference. Continue against that original.
        await ctx.db.patch('pipelineJobs', job._id, {
          ocrStorageId: prior.ocrStorageId,
        })
      }
      return cursor(prior)
    }
    const readingId = await ctx.db.insert('pipelineReadings', {
      generation: job.generation,
      versionId: version._id,
      readerVersion: args.readerVersion,
      ocrDigest: args.ocrDigest,
      ocrStorageId: job.ocrStorageId,
      startedAt: now,
      totalPages: args.totalPages,
      totalItems: args.totalItems,
      pages: 0,
      items: 0,
      complete:
        args.complete &&
        args.issues.length === 0 &&
        args.totalPages > 0 &&
        args.totalItems > 0,
      issues: args.issues.slice(0, 100).map((issue) => issue.slice(0, 200)),
      queuedThrough: 0,
    })
    return { readingId, pages: 0, items: 0, queuedThrough: 0 }
  },
})

async function session(
  ctx: MutationCtx,
  args: Ticket & { readingId: Id<'pipelineReadings'> },
  now: number,
) {
  const active = await owns(ctx, args, 'read', now)
  if (!active) return null
  const reading = await ctx.db.get('pipelineReadings', args.readingId)
  if (
    !reading ||
    reading.versionId !== active.job.versionId ||
    reading.ocrStorageId !== active.job.ocrStorageId
  )
    throw new Error('Reading does not belong to this worker.')
  return { job: active.job, run: active.run, reading }
}

export const savePages = internalMutation({
  args: {
    ...claim.fields,
    readingId: v.id('pipelineReadings'),
    pages: v.array(pageData),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const verified = await session(ctx, args, Date.now())
    if (!verified) return false
    const { reading } = verified
    if (
      reading.sealedAt ||
      args.pages.length > 32 ||
      reading.pages + args.pages.length >
        Math.min(MAX_PACKET_PAGES, reading.totalPages)
    )
      throw new Error('Invalid page batch.')
    let index = reading.pages
    for (const page of args.pages) {
      if (
        page.number !== ++index ||
        (await sha256HexOfText(page.text)) !== page.digest ||
        (page.locator !== 'Page ' + page.number &&
          page.locator !== 'Section ' + page.number) ||
        (reading.complete && (page.method === 'blocked' || page.issues.length))
      )
        throw new Error('Invalid page or digest.')
      await ctx.db.insert('pipelinePages', { readingId: reading._id, ...page })
    }
    await ctx.db.patch('pipelineReadings', reading._id, { pages: index })
    return true
  },
})

export const saveItems = internalMutation({
  args: {
    ...claim.fields,
    readingId: v.id('pipelineReadings'),
    items: v.array(itemData),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const verified = await session(ctx, args, Date.now())
    if (!verified) return false
    const { job, reading } = verified
    if (
      reading.sealedAt ||
      args.items.length > 16 ||
      reading.items + args.items.length > reading.totalItems
    )
      throw new Error('Invalid item batch.')
    // Preserve legible paragraphs for inspection, but do not pay for a
    // draft the release cannot use. A new OCR read gets fresh item keys.
    // A detached replay may exercise the legible portions without spending.
    const incomplete = verified.run.mode !== 'replay' && !reading.complete
    const pages: PacketPage[] = []
    let ordinal = reading.items
    for (const item of args.items) {
      if (
        item.ordinal !== ++ordinal ||
        !item.spans.length ||
        item.spans.length > 128 ||
        (reading.complete && (item.status === 'held' || item.issues.length))
      )
        throw new Error('Unaccounted evidence.')
      for (const span of item.spans) {
        if (pages[span.page - 1]) continue
        const page = await ctx.db
          .query('pipelinePages')
          .withIndex('by_readingId_and_number', (q) =>
            q.eq('readingId', reading._id).eq('number', span.page),
          )
          .unique()
        if (!page) throw new Error('Evidence is missing its source page.')
        pages[span.page - 1] = page
      }
      if (
        assembleEvidence(pages, item.spans) !== item.evidence ||
        (await sha256HexOfText(item.evidence)) !== item.digest
      )
        throw new Error('Evidence differs from the archived pages.')
      const itemKey = await sha256HexOfText(
        JSON.stringify([reading._id, ordinal, item.digest]),
      )
      await ctx.db.insert('pipelineItems', {
        ...item,
        readingId: reading._id,
        generation: job.generation,
        itemKey,
        itemText: primaryEvidence(item),
        disposition: incomplete || item.status === 'held' ? 'held' : 'pending',
        reason:
          item.issues.join(', ').slice(0, 200) ||
          (incomplete ? 'incomplete_packet' : undefined),
      })
    }
    await ctx.db.patch('pipelineReadings', reading._id, { items: ordinal })
    return true
  },
})

async function fanOut(
  ctx: MutationCtx,
  job: Job,
  reading: Doc<'pipelineReadings'>,
  now: number,
) {
  const rows = await ctx.db
    .query('pipelineItems')
    .withIndex('by_readingId_and_ordinal', (q) =>
      q.eq('readingId', reading._id).gt('ordinal', reading.queuedThrough),
    )
    .take(16)
  let queuedThrough = reading.queuedThrough,
    pending = 0
  for (const item of rows) {
    if (item.ordinal !== ++queuedThrough)
      throw new Error('Missing item during review fan-out.')
    if (item.status === 'held' || item.disposition !== 'pending') continue
    await insertJob(
      ctx,
      {
        generation: job.generation,
        sourceSlug: job.sourceSlug,
        stage: 'model',
        lane: job.lane,
        scanId: job.scanId,
        targetId: job.targetId,
        versionId: job.versionId,
        itemId: item._id,
      },
      now,
    )
    pending++
  }
  if (pending) await bump(ctx, job.scanId, { pending }, now)
  await ctx.db.patch('pipelineReadings', reading._id, { queuedThrough })
  return queuedThrough
}

// Only fan out when all expected work is accounted for. An incomplete packet
// can still have readable items, but never earns a complete listing check.
export const finish = internalMutation({
  args: { ...claim.fields, readingId: v.id('pipelineReadings') },
  returns: v.union(v.null(), v.boolean()),
  handler: async (ctx, args) => {
    const now = Date.now()
    const verified = await session(ctx, args, now)
    if (!verified) return null
    const { job, reading } = verified
    if (
      !job.targetId ||
      reading.items !== reading.totalItems ||
      (reading.complete && reading.pages !== reading.totalPages)
    )
      throw new Error('Finish the packet inventory first.')
    if (!reading.sealedAt) {
      if (
        job.sourceSlug === 'lafayette-upcoming' &&
        reading.pages <= 24 &&
        reading.complete
      ) {
        const version = await ctx.db.get('pipelineVersions', reading.versionId)
        const run = await ctx.db
          .query('pipelineGenerations')
          .withIndex('by_generation', (q) => q.eq('generation', job.generation))
          .unique()
        if (!version || !run) throw new Error('Missing combined packet.')
        const pages = await ctx.db
          .query('pipelinePages')
          .withIndex('by_readingId_and_number', (q) =>
            q.eq('readingId', reading._id),
          )
          .take(24)
        const meetingDay = combinedMeetingDay(pages)
        if (meetingDay && !version.meetingDay) {
          const day = run.mode === 'shadow' ? chicagoDay(now) : run.asOfDay
          await ctx.db.patch('pipelineVersions', version._id, {
            meetingDay,
            inferredMeetingDay: true,
            selection: selectForBackfill({ ...version, meetingDay }, day),
          })
        }
      }
      const target = await ctx.db.get('pipelineTargets', job.targetId)
      if (target?.currentVersionId === reading.versionId)
        await ctx.db.patch('pipelineTargets', target._id, {
          currentReadingId: reading._id,
        })
      await ctx.db.patch('pipelineReadings', reading._id, { sealedAt: now })
      await bump(
        ctx,
        job.scanId,
        { items: reading.items, pages: reading.pages },
        now,
      )
    }
    if (
      reading.queuedThrough < reading.items &&
      (await fanOut(ctx, job, reading, now)) < reading.items
    )
      return false
    await settle(
      ctx,
      job,
      reading.complete ? 'done' : 'held',
      now,
      reading.issues.join(', ').slice(0, 200) || undefined,
    )
    return true
  },
})
