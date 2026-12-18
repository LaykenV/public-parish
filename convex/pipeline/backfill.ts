import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { internalMutation, internalQuery } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import schema from '../schema'
import {
  lane,
  manualScan,
  metadata,
  observe,
  promoteUnresolvedTarget,
} from './archive'
import { candidateSources, listingInfo, MAX_LISTINGS } from './catalog'
import type { ExtraSource } from './coverage/types'
import { chicagoDay } from './followups'
import { selectForBackfill, toDiscovery, validDay } from './policy'
import type { Discovery } from './policy'
import { importDisposition } from './tables'
import { bump, getGeneration, insertJob } from './work'
import type { Generation } from './work'

type Entry = Omit<Doc<'pipelineArchiveImports'>, '_creationTime' | '_id'>
type Progress = Omit<Doc<'pipelineWatermarks'>, '_creationTime' | '_id'>
const generation = v.string()
const sourceBySlug = new Map(candidateSources.map((s) => [s.slug, s]))

// Only use these fallbacks when a legacy URL is missing from the official
// discovery response. Ambiguous agencies stay out of each other's histories.
export function legacyListing(source: ExtraSource, doc: Discovery) {
  const listings = listingInfo(source)
  if (listings.length === 1) return listings[0].listingKey
  const { hostname, pathname: path } = new URL(doc.url)
  const sourceText = doc.title + ' ' + path
  switch (source.slug) {
    case 'rapides-parish':
      if (/^(?:www\.)?rppj\.com$/.test(hostname)) return 'rapides-parish:1'
      if (/^(?:www\.)?cityofalexandriala\.com$/.test(hostname))
        return 'rapides-parish:0'
      break
    case 'lafayette-parish':
      if (/^\/obcouncil\//i.test(path)) return 'lafayette-parish:0'
      if (/budget|tax.collection/i.test(sourceText)) return 'lafayette-parish:1'
      break
    case 'east-baton-rouge-parish':
      if (/planning commission/i.test(doc.title))
        return 'east-baton-rouge-parish:1'
      if (/(?:metropolitan|metro) council/i.test(doc.title))
        return 'east-baton-rouge-parish:0'
      break
    case 'bossier-police-jury':
      if (doc.recordKind === 'minutes') return 'bossier-police-jury:1'
      if (doc.recordKind === 'agenda') return 'bossier-police-jury:0'
      break
  }
  return null
}

async function importRecord(
  ctx: MutationCtx,
  run: Generation,
  pass: number,
  document: Doc<'sourceDocuments'>,
  now: number,
): Promise<Entry> {
  const [sourceRow, storedFile] = await Promise.all([
    ctx.db.get('sources', document.sourceId),
    document.storageId
      ? ctx.db.system.get('_storage', document.storageId)
      : null,
  ])
  const common = {
    generation: run.generation,
    documentId: document._id,
    pass,
    checkedAt: now,
    sourceSlug: sourceRow?.slug,
    undated: !validDay(document.publishedDate),
    unresolved: false,
    missingOriginal: !storedFile,
  }
  const source = sourceRow ? sourceBySlug.get(sourceRow.slug) : undefined
  if (!source) return { ...common, status: 'held', reason: 'unmapped_source' }
  if (!run.sourceSlugs.includes(source.slug))
    return { ...common, status: 'other_source' }
  const doc = toDiscovery(source, {
    url: document.url,
    title: document.title,
    publishedDate: document.publishedDate,
  })
  if (!doc)
    return { ...common, status: 'held', reason: 'unsupported_legacy_url' }
  const receipts = await ctx.db
    .query('receipts')
    .withIndex('by_documentId', (q) => q.eq('documentId', document._id))
    .take(13)
  if (receipts.length === 13)
    return { ...common, status: 'held', reason: 'receipt_overflow' }
  const asOf = run.mode === 'shadow' ? chicagoDay(now) : run.asOfDay
  common.unresolved = receipts.some(
    (row) =>
      row.reviewState === 'verified' &&
      (['proposed', 'ongoing', 'upcoming_vote'].includes(row.status) ||
        (validDay(row.nextDeadline.date) && row.nextDeadline.date >= asOf)),
  )
  const urlHash = await sha256HexOfText(doc.url)
  const seen = await ctx.db
    .query('pipelineObservations')
    .withIndex('by_generation_and_sourceSlug_and_urlHash', (q) =>
      q
        .eq('generation', run.generation)
        .eq('sourceSlug', source.slug)
        .eq('urlHash', urlHash),
    )
    .order('desc')
    .first()
  // A prior failed request still has a durable job. Never duplicate one or
  // use a cached text hash as proof that a new download matches the old file.
  if (seen && seen.selection !== 'outside') {
    if (common.unresolved) {
      const target = await ctx.db.get('pipelineTargets', seen.targetId)
      if (target) {
        if (!target.unresolved) {
          await ctx.db.patch('pipelineTargets', target._id, {
            unresolved: true,
          })
        }
        await promoteUnresolvedTarget(
          ctx,
          run,
          { ...target, unresolved: true },
          seen.scanId,
          now,
        )
      }
    }
    return {
      ...common,
      status: 'rediscovered',
      selection: seen.selection,
      scanId: seen.scanId,
      observationId: seen._id,
    }
  }
  const original = seen ? metadata(seen) : doc
  const selection = selectForBackfill(original, asOf, common.unresolved, {
    windowDays: run.backfillWindowDays,
  })
  if (
    selection === 'outside' &&
    (!common.undated || !run.includeUndatedPaid)
  )
    return { ...common, status: 'outside', selection }
  const existingScan = seen
    ? await ctx.db.get('pipelineScans', seen.scanId)
    : null
  const listingKey = existingScan?.listingKey ?? legacyListing(source, doc)
  if (!listingKey)
    return {
      ...common,
      status: 'held',
      reason: 'ambiguous_legacy_body',
      selection,
    }
  // A missing date may hide old amendments. Force a new read even if an
  // old date can be inferred from the file name. Never invent a posting day.
  const scan = await manualScan(ctx, run, listingKey, now)
  const result = await observe(
    ctx,
    run,
    scan,
    original,
    now,
    common.unresolved ||
      (Boolean(run.includeUndatedPaid) &&
        common.undated &&
        selection === 'outside'),
  )
  if (!result || result.selection === 'outside')
    throw new Error('Archive selection changed inside a transaction.')
  await insertJob(
    ctx,
    {
      generation: run.generation,
      sourceSlug: source.slug,
      scanId: scan._id,
      stage: 'fetch',
      observationId: result.observationId,
      targetId: result.targetId,
      lane: lane(original, result.selection, common.unresolved),
    },
    now,
  )
  await bump(ctx, scan._id, { pending: 1 }, now)
  return {
    ...common,
    status: 'queued',
    selection: result.selection,
    scanId: scan._id,
    observationId: result.observationId,
  }
}

function watermark(ctx: MutationCtx, gen: string) {
  return ctx.db
    .query('pipelineWatermarks')
    .withIndex('by_generation', (q) => q.eq('generation', gen))
    .unique()
}
const passArgs = { generation }
export const begin = internalMutation({
  args: { ...passArgs, catchUp: v.optional(v.boolean()) },
  returns: schema.doc('pipelineWatermarks'),
  handler: async (ctx, args): Promise<Doc<'pipelineWatermarks'>> => {
    const run = await getGeneration(ctx, args.generation)
    if (!run || run.mode === 'replay' || run.state !== 'running')
      throw new Error('Choose a running backfill or shadow.')
    const previous = await watermark(ctx, args.generation)
    if (previous && (!previous.completedAt || !args.catchUp)) return previous
    return beginPass(ctx, run, previous, Date.now())
  },
})

async function beginPass(
  ctx: MutationCtx,
  run: Generation,
  previous: Doc<'pipelineWatermarks'> | null,
  now: number,
) {
  const start: Progress = {
    generation: run.generation,
    pass: (previous?.pass ?? 0) + 1,
    through: now,
    startedAt: now,
    cursor: null,
    scanned: 0,
    held: 0,
    queued: 0,
    matched: 0,
    outside: 0,
    otherSources: 0,
    undated: 0,
    missingOriginal: 0,
  }
  if (previous) await ctx.db.replace('pipelineWatermarks', previous._id, start)
  const id = previous
    ? previous._id
    : await ctx.db.insert('pipelineWatermarks', start)
  return (await ctx.db.get('pipelineWatermarks', id))!
}

// Refresh discovery and the import watermark together. The day on the
// original versions, evidence, and delivery history stays unchanged.
// A caller cannot replay a completed request against the next pass.
export const refreshWindow = internalMutation({
  args: { generation, expectedPass: v.number(), expectedDay: v.string() },
  returns: schema.doc('pipelineWatermarks'),
  handler: async (ctx, args): Promise<Doc<'pipelineWatermarks'>> => {
    const run = await getGeneration(ctx, args.generation)
    if (
      !run ||
      run.mode !== 'backfill' ||
      run.state !== 'running' ||
      run.allowPaid ||
      run.automatic
    )
      throw new Error(
        'Pause scheduled and paid work before refreshing a running backfill.',
      )
    const previous = await watermark(ctx, args.generation)
    const now = Date.now()
    const day = chicagoDay(now)
    if (
      !previous?.completedAt ||
      previous.pass !== args.expectedPass ||
      run.asOfDay !== args.expectedDay ||
      run.asOfDay > day
    )
      throw new Error('Check the latest completed archive pass and cutoff.')
    const pending = await Promise.all(
      (['queued', 'running'] as const).map((state) =>
        ctx.db
          .query('pipelineJobs')
          .withIndex('by_generation_and_state_and_expiresAt', (q) =>
            q.eq('generation', args.generation).eq('state', state),
          )
          .first(),
      ),
    )
    if (pending.some(Boolean))
      throw new Error('Drain outstanding jobs before moving the window.')
    const listings = await ctx.db
      .query('pipelineListings')
      .withIndex('by_generation_and_listingKey', (q) =>
        q.eq('generation', args.generation),
      )
      .take(MAX_LISTINGS + 1)
    if (
      !listings.length ||
      listings.length > MAX_LISTINGS ||
      listings.some((l) => l.refreshPending)
    )
      throw new Error('Finish the previous listing refresh first.')
    for (const listing of listings)
      await ctx.db.patch('pipelineListings', listing._id, {
        refreshPending: true,
        nextAt: now,
      })
    await ctx.db.patch('pipelineGenerations', run._id, {
      asOfDay: day,
      updatedAt: now,
    })
    return beginPass(ctx, run, previous, now)
  },
})

// Keep each transaction small even with large legacy text snapshots. Cursor
// advancement and queueing happen atomically. An interrupted pass is resumable.
export const advance = internalMutation({
  args: { ...passArgs, pass: v.number() },
  returns: schema.doc('pipelineWatermarks'),
  handler: async (ctx, args): Promise<Doc<'pipelineWatermarks'>> => {
    const run = await getGeneration(ctx, args.generation)
    const mark = await watermark(ctx, args.generation)
    if (
      !run ||
      run.state !== 'running' ||
      run.mode === 'replay' ||
      !mark ||
      mark.pass !== args.pass
    )
      throw new Error('No active inventory for this pass.')
    if (mark.completedAt) return mark
    const now = Date.now()
    const page = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_creation_time', (q) =>
        q.lte('_creationTime', mark.through),
      )
      .paginate({ cursor: mark.cursor, numItems: 5 })
    for (const document of page.page) {
      const entry = await importRecord(ctx, run, mark.pass, document, now)
      const previous = await ctx.db
        .query('pipelineArchiveImports')
        .withIndex('by_generation_and_documentId', (q) =>
          q.eq('generation', run.generation).eq('documentId', document._id),
        )
        .unique()
      if (previous)
        await ctx.db.replace('pipelineArchiveImports', previous._id, entry)
      else await ctx.db.insert('pipelineArchiveImports', entry)
      mark.scanned++
      if (entry.undated) mark.undated++
      if (entry.missingOriginal) mark.missingOriginal++
      if (entry.status === 'held') mark.held++
      if (entry.status === 'queued') mark.queued++
      if (entry.status === 'rediscovered') mark.matched++
      if (entry.status === 'outside') mark.outside++
      if (entry.status === 'other_source') mark.otherSources++
    }
    const { _id, _creationTime, ...next } = mark
    next.cursor = page.isDone ? null : page.continueCursor
    if (page.isDone) next.completedAt = now
    await ctx.db.replace('pipelineWatermarks', _id, next)
    return { ...next, _id, _creationTime }
  },
})

export const inventory = internalQuery({
  args: {
    generation,
    status: v.optional(importDisposition),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(schema.doc('pipelineArchiveImports')),
  handler: (ctx, args) =>
    ctx.db
      .query('pipelineArchiveImports')
      .withIndex('by_generation_and_status', (q) => {
        const gen = q.eq('generation', args.generation)
        return args.status ? gen.eq('status', args.status) : gen
      })
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(100, args.paginationOpts.numItems),
      }),
})
