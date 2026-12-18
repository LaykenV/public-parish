// Private rehearsal only. The caller supplies current facts for one synthetic
// reader. No addresses, account IDs, database writes or outbound jobs.
import { chicagoDay, isCalendarDay } from '../../src/lib/chicago-day'
import { receiptDisplay } from '../../src/lib/receipt-display'
import type { Doc } from '../_generated/dataModel'
import { weekKeyFor } from '../email/alertRuns'
import {
  INSTANT_MIN_HEAT,
  INSTANT_WINDOW_MS,
  STALE_INSTANT_DAYS,
} from '../email/alerts'
import { ALL_JURISDICTIONS_KEY } from '../validators'
import type { FollowCadence } from '../validators'
import type { ModelReceipt } from './modelSchema'

const DAY = 86_400_000
const MAX_ITEMS = 10
const LAST_CALENDAR_MS = Date.parse('9999-12-31T23:59:59.999Z')

export type DeliveryTiming = Exclude<FollowCadence, 'both'>
export type MatterChange = 'date' | 'outcome' | 'correction'

export type DeliveryFollow = {
  targetKey: string
  cadence: FollowCadence
  since: number
} & (
  | { targetType: 'matter'; changes: readonly MatterChange[] }
  | { targetType: 'jurisdiction' | 'tracker' }
)

// A correction shares the original event key. Its own reviewed history event
// identifies the revision. A later action (update) has a new event key.
export type DeliveryUnit = { eventKey: string; revision: string }

export type DeliveryEvent = DeliveryUnit & {
  generation: string
  mode: Doc<'pipelineDrafts'>['mode'] | 'historical' | 'catchup'
  matterKey: string
  // Used to compare reviewed facts, never as a delivery key.
  materialDigest?: string
  change: MatterChange | 'other'
  current: boolean
  firstSeenAt: number
  verifiedAt: number
  // Only an approved, ongoing public update has a separate acceptance time.
  acceptedAt?: number
  publishedDate?: string
  postedDay?: string
  trackerSlugs: readonly string[]
  receipt: Pick<
    ModelReceipt,
    | 'jurisdictionSlug'
    | 'status'
    | 'reviewState'
    | 'nextDeadline'
    | 'citizenHeatScore'
  >
}

// Only a complete, reviewed mapping can replace a receipt key. A single
// receipt may cover several motions. Never pick the first one.
export type ReceiptMapping = {
  receiptId: string
  state: 'linked' | 'partial' | 'unlinked' | 'missing' | 'unknown' | 'conflict'
  units: readonly DeliveryUnit[]
}

type Edition = { timing: 'instant' } | { timing: 'weekly'; weekKey: string }
export type DeliveryRecord = Edition &
  ({ units: readonly DeliveryUnit[] } | { receiptIds: readonly string[] })

export type SyntheticReader = {
  slot: number
  state: 'verified' | 'pending' | 'unsubscribed' | 'suppressed'
  follows: readonly DeliveryFollow[]
  // Include all prior intents, even queued or uncertain ones.
  delivered: readonly DeliveryRecord[]
}

export type DeliveryContext = {
  timing: DeliveryTiming
  asOf: number
  liveFrom: number
  sender: string | null
  reader: SyntheticReader
  mappings: readonly ReceiptMapping[]
}

function key(unit: DeliveryUnit) {
  return JSON.stringify([unit.eventKey, unit.revision])
}

function valid(unit: Partial<DeliveryUnit> | null) {
  return !!unit?.eventKey?.trim() && !!unit.revision?.trim()
}

// Resolve the entire legacy batch before switching. No partial conversion.
// Preserve the old edition even when several old IDs cover the same unit.
export function mapReceiptDeliveries(
  reader: SyntheticReader,
  mappings: readonly ReceiptMapping[],
): SyntheticReader | null {
  const byReceipt = new Map<string, ReceiptMapping | null>()
  for (const mapping of mappings) {
    const id = mapping.receiptId
    byReceipt.set(id, byReceipt.has(id) ? null : mapping)
  }
  const delivered: DeliveryRecord[] = []
  for (const row of reader.delivered) {
    if (
      row.timing === 'weekly' &&
      (!isCalendarDay(row.weekKey) || new Date(row.weekKey).getUTCDay() !== 1)
    )
      return null
    if ('units' in row) {
      if (!row.units.length || !row.units.every(valid)) return null
      delivered.push(row)
      continue
    }
    if (!row.receiptIds.length) return null
    const units = new Map<string, DeliveryUnit>()
    for (const id of row.receiptIds) {
      const mapping = byReceipt.get(id)
      if (
        !id.trim() ||
        !mapping ||
        mapping.state !== 'linked' ||
        !mapping.units.length ||
        !mapping.units.every(valid) ||
        new Set(mapping.units.map((u) => u.eventKey)).size !==
          mapping.units.length
      )
        return null
      for (const unit of mapping.units) {
        const prior = units.get(unit.eventKey)
        if (prior && prior.revision !== unit.revision) return null
        units.set(unit.eventKey, unit)
      }
    }
    const prior: Edition =
      row.timing === 'weekly'
        ? { timing: 'weekly', weekKey: row.weekKey }
        : { timing: 'instant' }
    delivered.push({ ...prior, units: [...units.values()] })
  }
  return { ...reader, delivered }
}

function validTime(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= LAST_CALENDAR_MS
}

type Clock = {
  today: string
  liveFromDay: string
  staleBeforeMs: number
} | null

// The instant clock for an ongoing update starts when it is first public.
// Limit delayed updates to one day from first observation, even at handoff.
// Neither a new release nor a weekly edition can restart verification time.
export function withinDeliveryWindow(
  event: Pick<DeliveryEvent, 'firstSeenAt' | 'verifiedAt' | 'acceptedAt'>,
  timing: DeliveryTiming,
  asOf: number,
) {
  const { firstSeenAt, verifiedAt, acceptedAt } = event
  if (
    !validTime(firstSeenAt) ||
    !validTime(verifiedAt) ||
    firstSeenAt > verifiedAt ||
    verifiedAt > asOf ||
    (acceptedAt !== undefined &&
      (!validTime(acceptedAt) || acceptedAt < verifiedAt || acceptedAt > asOf))
  )
    return false
  if (timing === 'weekly') return verifiedAt >= asOf - 7 * DAY
  if (acceptedAt !== undefined && asOf - firstSeenAt >= DAY) return false
  return (acceptedAt ?? verifiedAt) >= asOf - INSTANT_WINDOW_MS
}

function clockFor({ asOf, liveFrom }: DeliveryContext): Clock {
  if (!validTime(asOf) || !validTime(liveFrom)) return null
  const today = chicagoDay(asOf)
  return {
    today,
    liveFromDay: chicagoDay(liveFrom),
    staleBeforeMs: Date.parse(today) - STALE_INSTANT_DAYS * DAY,
  }
}

// A 'both' follow keeps its instant and weekly choices. Two follows cannot
// produce two copies in one channel, even across different Monday editions.
function priorDeliveries(context: DeliveryContext) {
  const { mappings, timing, asOf } = context
  const reader = mapReceiptDeliveries(context.reader, mappings)
  if (!reader || !validTime(asOf)) return null
  const weekKey = timing === 'weekly' ? weekKeyFor(asOf) : null
  const delivered = new Set<string>()
  let editionUsed = false
  for (const row of reader.delivered) {
    if (row.timing !== timing) continue
    if (row.timing === 'weekly' && row.weekKey === weekKey) editionUsed = true
    if ('units' in row) for (const unit of row.units) delivered.add(key(unit))
  }
  return { delivered, editionUsed }
}

function follows(
  event: DeliveryEvent,
  follow: DeliveryFollow,
  timing: DeliveryTiming,
) {
  if (
    (follow.cadence !== timing && follow.cadence !== 'both') ||
    !validTime(follow.since) ||
    // Review can finish after someone follows. Only later observations count.
    follow.since > event.firstSeenAt
  )
    return false

  if (follow.targetType === 'matter') {
    return (
      follow.targetKey === event.matterKey &&
      event.change !== 'other' &&
      follow.changes.includes(event.change)
    )
  }
  // A parish or tracker subscription cannot grant a correction preference.
  if (event.change === 'correction') return false
  if (timing === 'instant' && event.receipt.citizenHeatScore < INSTANT_MIN_HEAT)
    return false
  return follow.targetType === 'tracker'
    ? event.trackerSlugs.includes(follow.targetKey)
    : follow.targetKey === ALL_JURISDICTIONS_KEY ||
        follow.targetKey === event.receipt.jurisdictionSlug
}

function decision(
  event: DeliveryEvent | null,
  context: DeliveryContext,
  prior: ReturnType<typeof priorDeliveries>,
  clock: Clock,
) {
  const { sender, reader, asOf, liveFrom, timing } = context
  if (
    reader.state !== 'verified' ||
    !Number.isSafeInteger(reader.slot) ||
    reader.slot < 1
  )
    return 'suppressed'
  if (
    !event ||
    !valid(event) ||
    !event.matterKey.trim() ||
    !Number.isFinite(event.receipt.citizenHeatScore) ||
    !event.current ||
    event.receipt.reviewState !== 'verified' ||
    (event.change === 'correction' && event.revision === event.eventKey)
  )
    return 'unverified_or_superseded'
  if (event.mode !== 'shadow') return 'not_live'
  if (!sender || sender !== event.generation) return 'not_sender'
  if (
    !clock ||
    event.firstSeenAt <= liveFrom ||
    !withinDeliveryWindow(event, timing, asOf)
  )
    return 'outside_window'
  if (
    event.postedDay !== undefined &&
    (!isCalendarDay(event.postedDay) ||
      event.postedDay < clock.liveFromDay ||
      event.postedDay > clock.today)
  )
    return 'not_live'
  const display = receiptDisplay(event.receipt, clock.today)
  // Deferrals can be recorded as ongoing even though a replacement date
  // has expired. Keep an actual vote when only its next step expired.
  if (
    (display.notice && display.inactive) ||
    (event.change === 'date' && display.deadline?.kind !== 'upcoming')
  )
    return 'stale_notice'
  if (
    timing === 'instant' &&
    isCalendarDay(event.publishedDate) &&
    Date.parse(event.publishedDate) < clock.staleBeforeMs
  )
    return 'stale_document'
  if (!reader.follows.some((f) => follows(event, f, timing)))
    return 'not_followed'
  if (!prior) return 'unresolved_delivery'
  if (prior.delivered.has(key(event))) return 'duplicate'
  if (prior.editionUsed) return 'edition_used'
  return 'eligible'
}

export function deliveryEligibility(
  event: DeliveryEvent | null,
  context: DeliveryContext,
) {
  const reason = decision(
    event,
    context,
    priorDeliveries(context),
    clockFor(context),
  )
  return { eligible: reason === 'eligible', reason }
}

function edition({ timing, asOf }: DeliveryContext): Edition {
  return timing === 'weekly'
    ? { timing, weekKey: validTime(asOf) ? weekKeyFor(asOf) : '' }
    : { timing }
}

type PlannedUnit = Pick<
  DeliveryEvent,
  'eventKey' | 'revision' | 'matterKey' | 'change' | 'materialDigest'
>

function sameMaterial(a: PlannedUnit, b: PlannedUnit) {
  return (
    a.eventKey === b.eventKey &&
    a.revision === b.revision &&
    a.matterKey === b.matterKey &&
    a.change === b.change &&
    a.materialDigest === b.materialDigest
  )
}

function earliest(a?: string, b?: string) {
  return a === undefined ? b : b === undefined || a < b ? a : b
}

export function planDelivery(
  events: readonly DeliveryEvent[],
  context: DeliveryContext,
) {
  const prior = priorDeliveries(context)
  const clock = clockFor(context)
  const selected = new Map<string, DeliveryEvent>()
  const conflicts = new Set<string>()
  const current = new Map<string, DeliveryEvent>()
  const ordered = [...events].sort(
    (a, b) =>
      b.receipt.citizenHeatScore - a.receipt.citizenHeatScore ||
      b.verifiedAt - a.verifiedAt ||
      a.eventKey.localeCompare(b.eventKey),
  )
  for (const event of events) {
    if (!event.current || event.mode !== 'shadow') continue
    // Compare overlapping histories before selecting the sender. Two
    // readings of the same vote can disagree even with a stable event key.
    const earlier = current.get(event.eventKey)
    if (!earlier) current.set(event.eventKey, { ...event })
    else if (!sameMaterial(earlier, event)) conflicts.add(event.eventKey)
    else {
      // A faster review in the previous generation starts the window.
      // Rediscovery after a switch or a new follow cannot reset it.
      if (earlier.acceptedAt !== undefined || event.acceptedAt !== undefined)
        earlier.acceptedAt = Math.min(
          earlier.acceptedAt ?? earlier.verifiedAt,
          event.acceptedAt ?? event.verifiedAt,
        )
      earlier.firstSeenAt = Math.min(earlier.firstSeenAt, event.firstSeenAt)
      earlier.verifiedAt = Math.min(earlier.verifiedAt, event.verifiedAt)
      earlier.postedDay = earliest(earlier.postedDay, event.postedDay)
      earlier.publishedDate = earliest(
        earlier.publishedDate,
        event.publishedDate,
      )
    }
  }
  for (const event of ordered) {
    const first = current.get(event.eventKey)
    if (
      !first ||
      conflicts.has(event.eventKey) ||
      selected.has(event.eventKey) ||
      decision(event, context, prior, clock) !== 'eligible'
    )
      continue
    if (
      first.firstSeenAt === event.firstSeenAt &&
      first.verifiedAt === event.verifiedAt &&
      first.acceptedAt === event.acceptedAt &&
      first.postedDay === event.postedDay &&
      first.publishedDate === event.publishedDate
    ) {
      selected.set(event.eventKey, event)
      continue
    }
    const candidate = {
      ...event,
      firstSeenAt: first.firstSeenAt,
      verifiedAt: first.verifiedAt,
      acceptedAt: first.acceptedAt,
      postedDay: first.postedDay,
      publishedDate: first.publishedDate,
    }
    if (decision(candidate, context, prior, clock) === 'eligible')
      selected.set(event.eventKey, candidate)
  }
  // Keep a followed result or correction ahead of the general heat cutoff.
  // Each group retains the existing hottest-first order.
  const explicit: DeliveryEvent[] = []
  const general: DeliveryEvent[] = []
  for (const event of selected.values()) {
    const direct = context.reader.follows.some(
      (f) => f.targetType === 'matter' && follows(event, f, context.timing),
    )
    ;(direct ? explicit : general).push(event)
  }
  return {
    slot: context.reader.slot,
    sender: context.sender,
    ...edition(context),
    conflicts: conflicts.size,
    units: [...explicit, ...general]
      .slice(0, MAX_ITEMS)
      .map(({ eventKey, revision, matterKey, change, materialDigest }) => ({
        eventKey,
        revision,
        matterKey,
        change,
        ...(materialDigest && { materialDigest }),
      })),
  }
}

// Recompute from current consent, evidence and history. A held plan can lose
// items, never acquire a new one. Call serially with the returned reader.
export function rehearseDelivery(
  plan: ReturnType<typeof planDelivery>,
  events: readonly DeliveryEvent[],
  context: DeliveryContext,
) {
  const { reader } = context
  const heldByKey = new Map(plan.units.map((u) => [u.eventKey, u]))
  const current = planDelivery(
    events.filter((e) => heldByKey.has(e.eventKey)),
    context,
  )
  const units: DeliveryUnit[] = []
  if (
    plan.slot === current.slot &&
    plan.sender === current.sender &&
    plan.timing === current.timing &&
    (plan.timing !== 'weekly' ||
      (current.timing === 'weekly' && plan.weekKey === current.weekKey))
  ) {
    for (const item of current.units) {
      const held = heldByKey.get(item.eventKey)
      if (held && sameMaterial(held, item))
        units.push({ eventKey: item.eventKey, revision: item.revision })
    }
  }
  const record = { ...edition(context), units }
  return {
    units,
    reader: units.length
      ? { ...reader, delivered: [...reader.delivered, record] }
      : reader,
  }
}
