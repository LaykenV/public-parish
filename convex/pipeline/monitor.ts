import { v } from 'convex/values'
import { literals } from 'convex-helpers/validators'
import type { Doc } from '../_generated/dataModel'
import { internalQuery, query } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import { requireOwner } from '../auth/authorization'
import schema from '../schema'
import { jurisdictionSlug } from '../validators'
import { candidateSources, MAX_LISTINGS } from './catalog'
import { followupExpected } from './historySchema'
import { deploymentState, jobStage, runMode } from './tables'
import { getGeneration } from './work'

const runHeader = v.object({
  generation: v.string(),
  mode: runMode,
  state: deploymentState,
  asOfDay: v.string(),
  startedAt: v.number(),
  allowPaid: v.boolean(),
  automatic: v.boolean(),
})
const listingStatus = literals(
  'waiting',
  'working',
  'replay',
  'complete',
  'partial',
  'failed',
  'stale',
)
const listingHealth = v.object({
  listingKey: v.string(),
  sourceSlug: v.string(),
  name: v.string(),
  jurisdictionSlug: v.optional(jurisdictionSlug),
  officialUrl: v.optional(v.string()),
  intervalMs: v.number(),
  lastAttemptAt: v.optional(v.number()),
  lastSuccessAt: v.optional(v.number()),
  lastCompleteAt: v.optional(v.number()),
  status: listingStatus,
  problem: v.optional(v.string()),
  scan: v.union(schema.doc('pipelineScans'), v.null()),
})
const dueWatch = v.object({
  question: v.string(),
  sourceSlug: v.string(),
  expected: followupExpected,
  dueAt: v.number(),
  failures: v.number(),
  escalated: v.boolean(),
})
const summary = v.object({
  listings: v.array(listingHealth),
  due: v.array(dueWatch),
  moreDue: v.boolean(),
  budget: v.union(schema.doc('pipelineModelBudgets'), v.null()),
  spend: v.array(schema.doc('pipelineModelSpend')),
  inventory: v.union(schema.doc('pipelineWatermarks'), v.null()),
  oldestQueuedAt: v.optional(v.number()),
  oldestOverdueLease: v.optional(v.number()),
  earliestUncertainCall: v.optional(v.number()),
  heldJobs: v.number(),
  failedJobs: v.number(),
})
const healthArgs = { generation: v.string(), now: v.number() }
const LIMIT = 100
function header(row: Doc<'pipelineGenerations'>) {
  const { generation, mode, state, asOfDay, startedAt, allowPaid, automatic } =
    row
  return { generation, mode, state, asOfDay, startedAt, allowPaid, automatic }
}
export const runs = query({
  args: {},
  returns: v.array(runHeader),
  handler: async (ctx) => {
    await requireOwner(ctx)
    return (
      await ctx.db.query('pipelineGenerations').order('desc').take(30)
    ).map(header)
  },
})
export function listingState(
  listing: Doc<'pipelineListings'>,
  scan: Doc<'pipelineScans'> | null,
  run: Doc<'pipelineGenerations'>,
  now: number,
) {
  if (!scan) return 'waiting' as const
  if (run.mode === 'replay') {
    if (scan.failed) return 'failed' as const
    if (scan.held || scan.problem) return 'partial' as const
    return scan.pending || !scan.finishedAt
      ? ('working' as const)
      : ('replay' as const)
  }
  if (scan.failed || (scan.finishedAt && !scan.checkedAt))
    return 'failed' as const
  if (
    run.mode === 'shadow' &&
    run.state !== 'sealed' &&
    now >= (listing.lastCompleteAt ?? run.startedAt) + listing.intervalMs
  )
    return 'stale' as const
  if (scan.held || scan.problem || listing.lastProblem)
    return 'partial' as const
  if (scan.pending || !scan.finishedAt) return 'working' as const
  if (!listing.lastCompleteAt || listing.lastCompleteAt < scan.startedAt)
    return 'partial' as const
  return 'complete' as const
}

async function overview(
  ctx: QueryCtx,
  { generation, now }: { generation: string; now: number },
) {
  if (!Number.isSafeInteger(now)) throw new Error('Invalid check time.')
  const run = await getGeneration(ctx, generation)
  if (!run) throw new Error('Unknown generation.')
  const records = await ctx.db
    .query('pipelineListings')
    .withIndex('by_generation_and_listingKey', (q) =>
      q.eq('generation', generation),
    )
    .take(MAX_LISTINGS + 1)
  if (records.length > MAX_LISTINGS)
    throw new Error('Source inventory exceeds the supported limit.')
  const listings = await Promise.all(
    records.map(async (row) => {
      const source = candidateSources.find((s) => s.slug === row.sourceSlug)
      const scan = row.latestScanId
        ? await ctx.db.get('pipelineScans', row.latestScanId)
        : null
      const {
        listingKey,
        sourceSlug,
        intervalMs,
        lastAttemptAt,
        lastSuccessAt,
        lastCompleteAt,
      } = row
      const label =
        source?.name && source.name !== row.label
          ? source.name + ' · ' + row.label
          : row.label
      return {
        listingKey,
        sourceSlug,
        name: label,
        jurisdictionSlug: source?.jurisdictionSlug,
        officialUrl: source?.rootUrl,
        intervalMs,
        lastAttemptAt,
        lastSuccessAt,
        lastCompleteAt,
        status: listingState(row, scan, run, now),
        problem: scan?.problem ?? row.lastProblem,
        scan,
      }
    }),
  )
  const watches = await ctx.db
    .query('historyFollowups')
    .withIndex('by_generation_and_state_and_dueAt', (q) =>
      q.eq('generation', generation).eq('state', 'open').lte('dueAt', now),
    )
    .take(11)
  const due = await Promise.all(
    watches.slice(0, 10).map(async (w) => {
      const matter = await ctx.db
        .query('historyMatters')
        .withIndex('by_generation_and_matterKey', (q) =>
          q.eq('generation', generation).eq('matterKey', w.matterKey),
        )
        .unique()
      return {
        question: matter?.question ?? 'Check the original question',
        sourceSlug: w.sourceSlug,
        expected: w.expected,
        dueAt: w.dueAt,
        failures: w.failures,
        escalated: Boolean(w.escalatedAt),
      }
    }),
  )
  const budget = await ctx.db
    .query('pipelineModelBudgets')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
  const spend = await ctx.db
    .query('pipelineModelSpend')
    .withIndex('by_generation_and_kind_and_key', (q) =>
      q.eq('generation', generation).eq('kind', 'stage'),
    )
    .take(8)
  const inventory = await ctx.db
    .query('pipelineWatermarks')
    .withIndex('by_generation', (q) => q.eq('generation', generation))
    .unique()
  const jobs = (state: 'held' | 'dead' | 'running' | 'queued') =>
    ctx.db
      .query('pipelineJobs')
      .withIndex('by_generation_and_state_and_expiresAt', (q) =>
        q.eq('generation', generation).eq('state', state),
      )
  const oldestQueuedAt = (await jobs('queued').first())?.createdAt
  const firstExpiry = (await jobs('running').first())?.expiresAt
  const earliestUncertainCall = (
    await ctx.db
      .query('pipelineModelAttempts')
      .withIndex('by_generation_and_state', (q) =>
        q.eq('generation', generation).eq('state', 'uncertain'),
      )
      .first()
  )?.startedAt
  return {
    listings,
    due,
    moreDue: watches.length > 10,
    budget,
    spend,
    inventory,
    oldestQueuedAt,
    oldestOverdueLease:
      firstExpiry !== undefined && firstExpiry <= now ? firstExpiry : undefined,
    earliestUncertainCall,
    heldJobs: (await jobs('held').take(LIMIT + 1)).length,
    failedJobs: (await jobs('dead').take(LIMIT + 1)).length,
  }
}
export const health = query({
  args: healthArgs,
  returns: summary,
  handler: async (ctx, args) => {
    await requireOwner(ctx)
    return overview(ctx, args)
  },
})
export const report = internalQuery({
  args: healthArgs,
  returns: summary,
  handler: overview,
})

const blocker = v.object({
  jobId: v.id('pipelineJobs'),
  stage: jobStage,
  reason: v.string(),
  attempts: v.number(),
  updatedAt: v.number(),
  file: v.optional(v.string()),
  item: v.optional(v.string()),
  url: v.optional(v.string()),
  locator: v.optional(v.string()),
})
export const holds = query({
  args: { generation: v.string(), scanId: v.id('pipelineScans') },
  returns: v.object({ rows: v.array(blocker), more: v.boolean() }),
  handler: async (ctx, { generation, scanId }) => {
    await requireOwner(ctx)
    const scan = await ctx.db.get('pipelineScans', scanId)
    if (!scan || scan.generation !== generation)
      throw new Error('Unknown check.')
    const jobs = (
      await Promise.all(
        (['dead', 'held'] as const).map((state) =>
          ctx.db
            .query('pipelineJobs')
            .withIndex('by_scanId_and_state', (q) =>
              q.eq('scanId', scanId).eq('state', state),
            )
            .take(11),
        ),
      )
    ).flat()
    const rows = await Promise.all(
      jobs.slice(0, 10).map(async (job) => {
        const file = job.versionId
          ? await ctx.db.get('pipelineVersions', job.versionId)
          : job.observationId
            ? await ctx.db.get('pipelineObservations', job.observationId)
            : null
        const item = job.itemId
          ? await ctx.db.get('pipelineItems', job.itemId)
          : null
        const primary = item?.spans.find((s) => s.role === 'item')
        const page =
          primary && item
            ? await ctx.db
                .query('pipelinePages')
                .withIndex('by_readingId_and_number', (q) =>
                  q.eq('readingId', item.readingId).eq('number', primary.page),
                )
                .unique()
            : null
        return {
          jobId: job._id,
          stage: job.stage,
          reason: job.reason ?? 'unresolved',
          attempts: job.attempts,
          updatedAt: job.updatedAt,
          file: file?.title,
          url: file?.url,
          item: item?.label,
          locator: page?.locator,
        }
      }),
    )
    return { rows, more: jobs.length > 10 }
  },
})
