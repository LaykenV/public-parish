import { chicagoDay } from '../../src/lib/chicago-day'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { weekKeyFor } from '../email/alertRuns'
import { INSTANT_WINDOW_MS } from '../email/alerts'
import {
  deliveryEligibility,
  planDelivery,
  withinDeliveryWindow,
} from './delivery'
import type { DeliveryTiming, SyntheticReader } from './delivery'
import type { Permit } from './liveDelivery'
import { consent } from './liveDeliveryConsent'
import { asEvent, prove } from './liveDeliveryProof'
import type { Candidate } from './liveDeliveryProof'

type Sweep = Doc<'pipelineDeliverySweeps'>
type Selected = Sweep['selected']
type SubscriberId = Id<'emailSubscribers'>
export type Box = Doc<'pipelineDeliveryOutbox'>
const WEEK = 7 * 86_400_000
export const PLAN_TTL = 5 * 60_000

export function editionFor(timing: DeliveryTiming, now: number) {
  if (timing === 'instant') return 'instant'
  const day = chicagoDay(now)
  if (day !== weekKeyFor(now) || now < Date.parse(day + 'T14:00:00Z'))
    return null
  return day
}

export function claimKey(row: Pick<Candidate, 'eventKey' | 'revision'>) {
  return JSON.stringify([row.eventKey, row.revision])
}

function claimed(
  ctx: QueryCtx,
  subscriberId: SubscriberId,
  timing: DeliveryTiming,
  key: string,
) {
  return ctx.db
    .query('pipelineDeliveryClaims')
    .withIndex('by_subscriberId_and_timing_and_key', (q) =>
      q.eq('subscriberId', subscriberId).eq('timing', timing).eq('key', key),
    )
    .first()
}

export async function select(
  ctx: QueryCtx,
  permit: Permit,
  sweep: Sweep,
  subscriberId: SubscriberId,
  reader: SyntheticReader,
  candidates: Candidate[],
  now: number,
) {
  const { timing, edition } = sweep
  if (timing === 'weekly') {
    const [legacy, hasClaim] = await Promise.all([
      ctx.db
        .query('emailDeliveries')
        .withIndex('by_idempotencyKey', (q) =>
          q.eq('idempotencyKey', 'weekly:' + subscriberId + ':' + edition),
        )
        .first(),
      claimed(ctx, subscriberId, timing, edition),
    ])
    if (legacy || hasClaim) return []
  }
  const context = {
    timing,
    asOf: now,
    liveFrom: permit.liveFrom,
    sender: permit.shadow,
    reader,
    mappings: [],
  }
  const eligible = []
  const byKey = new Map<string, Candidate>()
  for (const candidate of candidates) {
    // A follow added while a document waited for review gets the next
    // action. It does not subscribe the reader to an earlier observation.
    const follows = reader.follows.filter(
      (f) => f.since <= candidate.firstSeenAt,
    )
    if (!follows.length) continue
    const event = asEvent(candidate, permit)
    if (
      !deliveryEligibility(event, {
        ...context,
        reader: { ...reader, follows },
      }).eligible ||
      (await claimed(ctx, subscriberId, timing, claimKey(candidate)))
    )
      continue
    eligible.push(event)
    byKey.set(
      `${candidate.eventKey}\0${candidate.revision}\0${candidate.materialDigest}`,
      candidate,
    )
  }
  const planned = planDelivery(eligible, context)
  if (planned.conflicts) return []
  return planned.units.map(
    (unit) =>
      byKey.get(`${unit.eventKey}\0${unit.revision}\0${unit.materialDigest}`)!
        ._id,
  )
}

export async function loadSelected(
  ctx: QueryCtx,
  sweep: Sweep,
  selected: Selected,
) {
  if (selected.length > 10 || new Set(selected).size !== selected.length)
    return null
  const rows = await Promise.all(
    selected.map((id) => ctx.db.get('pipelineDeliveryCandidates', id)),
  )
  const candidates: Candidate[] = []
  for (const c of rows) {
    if (!c || c.sweepId !== sweep._id) return null
    candidates.push(c)
  }
  return candidates
}

// Read each edition once. Only compact eligibility data is copied to the
// ledger. The enqueue mutation fetches fresh proofs and the actual copy.
async function catalog(ctx: MutationCtx, permit: Permit, sweep: Sweep) {
  const earliest = Math.max(
    permit.liveFrom + 1,
    sweep.asOf - (sweep.timing === 'instant' ? INSTANT_WINDOW_MS : WEEK),
  )
  if (earliest > sweep.asOf) {
    await ctx.db.patch('pipelineDeliverySweeps', sweep._id, { phase: 'done' })
    return
  }
  const page = await ctx.db
    .query('pipelinePlacements')
    .withIndex('by_generation_and_channel_and_catalogAt', (q) =>
      q
        .eq('generation', permit.generation)
        .eq('channel', 'all')
        .gte('catalogAt', earliest)
        .lte('catalogAt', sweep.asOf),
    )
    .order('desc')
    .paginate({ numItems: 3, cursor: sweep.cursor })
  let { loaded, excluded } = sweep
  for (const row of page.page) {
    const proof = await prove(ctx, permit, row.publicationId, sweep.asOf)
    if (
      !proof ||
      proof.pub.publishedAt !== row.publishedAt ||
      row.catalogAt !==
        (proof.pub.update?.acceptedAt ?? proof.pub.publishedAt) ||
      !withinDeliveryWindow(proof.candidate, sweep.timing, sweep.asOf)
    ) {
      excluded++
      continue
    }
    await ctx.db.insert('pipelineDeliveryCandidates', {
      ...proof.candidate,
      sweepId: sweep._id,
      ordinal: ++loaded,
    })
  }
  await ctx.db.patch('pipelineDeliverySweeps', sweep._id, {
    loaded,
    excluded,
    cursor: page.isDone ? null : page.continueCursor,
    phase: page.isDone ? (loaded ? 'readers' : 'done') : 'records',
  })
}

async function readerPage(
  ctx: MutationCtx,
  permit: Permit,
  sweep: Sweep,
  now: number,
) {
  const { timing, edition, epoch } = sweep
  const pageSize = timing === 'weekly' ? 40 : 10
  let { subscriberId, cursor } = sweep
  if (!subscriberId) {
    const page = await ctx.db
      .query('emailSubscribers')
      .withIndex('by_state_and_createdAt', (q) =>
        q.eq('state', 'verified').lte('createdAt', sweep.asOf),
      )
      .paginate({ numItems: 1, cursor })
    subscriberId = page.page.at(0)?._id
    cursor = page.isDone ? null : page.continueCursor
  }
  const finish = async (held: boolean) => {
    await ctx.db.patch('pipelineDeliverySweeps', sweep._id, {
      phase: cursor === null ? 'done' : 'readers',
      cursor,
      readers: sweep.readers + Number(!!subscriberId),
      held: sweep.held + Number(held),
      subscriberId: undefined,
      consentHash: undefined,
      lastOrdinal: 0,
      selected: [],
    })
  }
  if (!subscriberId) return finish(false)
  const access = await consent(ctx, permit, subscriberId, now)
  if (
    !access ||
    (sweep.consentHash && access.consentHash !== sweep.consentHash)
  )
    return finish(true)
  const [prior, candidates] = await Promise.all([
    loadSelected(ctx, sweep, sweep.selected),
    ctx.db
      .query('pipelineDeliveryCandidates')
      .withIndex('by_sweepId_and_ordinal', (q) =>
        q.eq('sweepId', sweep._id).gt('ordinal', sweep.lastOrdinal),
      )
      .take(pageSize),
  ])
  if (
    !prior ||
    !candidates.length ||
    candidates.some((c, i) => c.ordinal !== sweep.lastOrdinal + i + 1)
  )
    return finish(true)
  const selected = await select(
    ctx,
    permit,
    sweep,
    subscriberId,
    access.reader,
    [...prior, ...candidates],
    now,
  )
  const lastOrdinal = candidates[candidates.length - 1].ordinal
  const last = lastOrdinal === sweep.loaded
  if ((timing === 'instant' || last) && selected.length) {
    await ctx.db.insert('pipelineDeliveryOutbox', {
      epoch,
      timing,
      edition,
      sweepId: sweep._id,
      subscriberId,
      consentHash: access.consentHash,
      createdAt: now,
      updatedAt: now,
      selected,
      state: 'planned',
    })
  }
  if (last) return finish(false)
  await ctx.db.patch('pipelineDeliverySweeps', sweep._id, {
    cursor,
    lastOrdinal,
    subscriberId,
    consentHash: access.consentHash,
    selected: timing === 'weekly' ? selected : [],
  })
}

export type Progress = {
  state: 'off' | 'next' | 'ready' | 'done'
  epoch?: number
  outboxId?: Id<'pipelineDeliveryOutbox'>
}

export async function nextPage(
  ctx: MutationCtx,
  permit: Permit,
  timing: DeliveryTiming,
): Promise<Progress> {
  const now = Date.now()
  const epoch = permit.epoch
  const edition = editionFor(timing, now)
  if (!edition) return { state: 'off' }
  let sweep = await ctx.db
    .query('pipelineDeliverySweeps')
    .withIndex('by_epoch_and_timing_and_edition', (q) =>
      q.eq('epoch', epoch).eq('timing', timing).eq('edition', edition),
    )
    .order('desc')
    .first()
  // Each instant sweep has its own frozen horizon. Keep the same event
  // claim keys across sweeps, and resume any interrupted page first.
  if (
    sweep?.phase === 'done' &&
    timing === 'instant' &&
    now - sweep.asOf >= 15 * 60_000
  ) {
    const pending = await ctx.db
      .query('pipelineDeliveryOutbox')
      .withIndex('by_sweepId_and_state', (q) =>
        q.eq('sweepId', sweep!._id).eq('state', 'planned'),
      )
      .first()
    if (!pending) sweep = null
  }
  if (!sweep) {
    const id = await ctx.db.insert('pipelineDeliverySweeps', {
      epoch,
      timing,
      edition,
      asOf: now,
      phase: 'records',
      cursor: null,
      loaded: 0,
      excluded: 0,
      held: 0,
      readers: 0,
      selected: [],
      lastOrdinal: 0,
    })
    sweep = await ctx.db.get('pipelineDeliverySweeps', id)
  }
  if (!sweep) return { state: 'off' }
  // Recover an action that died after planning, including a last-page send.
  const pending = await ctx.db
    .query('pipelineDeliveryOutbox')
    .withIndex('by_sweepId_and_state', (q) =>
      q.eq('sweepId', sweep._id).eq('state', 'planned'),
    )
    .first()
  if (pending) return { state: 'ready', epoch, outboxId: pending._id }
  if (sweep.phase === 'done') return { state: 'done', epoch }
  if (sweep.phase === 'records') await catalog(ctx, permit, sweep)
  else await readerPage(ctx, permit, sweep, now)
  return { state: 'next', epoch }
}
