import type { Doc } from '../_generated/dataModel'
import { NOT_STATED, parseRecord } from '../receipts/locators'
import { LIMITS } from '../receipts/validation'
import type { ModelReceipt } from './modelSchema'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { reconcileFollowup } from './followups'
import { getGeneration, sameCitation } from './work'
import { suggestedLinks } from './matterLinks'
import { deriveEvent, keyFor } from './matterEvidence'
import { checkedVotes, matchesBallot } from './matterVotes'
import type { VerifiedHistoryInput } from './matterEvidence'

export type { VerifiedHistoryInput } from './matterEvidence'
type Event = Doc<'historyEvents'>

const DOCKET_HEADING_RE = /^(?:DOCKET (?:NO\.?|NUMBER)|ORDER NUMBER)\s+[A-Z]-\d{5}$/i
const ORDER_PAGE_RE = /^Order No\.?\s+[A-Z]-\d{5}\s+Page \d{1,4}$/i
const IMPLEMENTATION_ACTIONS = new Set([
  'award',
  'contract',
  'payment',
  'completed',
])

// Model citations stay in their original positions. The optional printed
// heading and one full roll call must follow the last reviewed quotation.
// Neither can stand in for a missing or changed model citation.
export function matchesReceiptEvidence(
  proof: Doc<'historyEvidence'>,
  receipt: Pick<
    ModelReceipt,
    'status' | 'moneyImpact' | 'nextDeadline' | 'citations'
  > &
    Partial<ModelReceipt>,
  itemText?: string,
) {
  const count = receipt.citations.length
  const extra = proof.headingCitationIndex
  if (
    !count ||
    count > LIMITS.maxCitations ||
    proof.status !== receipt.status ||
    proof.amountUsd !== receipt.moneyImpact.amountUsd ||
    proof.deadlineDate !== receipt.nextDeadline.date ||
    proof.citations.length !==
      count +
        Number(extra !== undefined) +
        Number(proof.rollCall !== undefined) ||
    !matchesBallot(proof, count, itemText)
  )
    return false
  if (extra !== undefined) {
    const heading = proof.citations.at(extra)
    if (
      extra !== count ||
      !heading ||
      heading.url !== proof.url ||
      !heading.quote.trim() ||
      !heading.pageOrSection.trim() ||
      heading.pageOrSection === NOT_STATED ||
      heading.quote.length > LIMITS.maxQuote
    )
      return false
    if (itemText !== undefined) {
      const first = parseRecord(itemText).segments.find((s) => s.folded)
      if (!first || first.locator !== heading.pageOrSection) return false
      const text = first.text.trimStart()
      const numbered =
        text.startsWith('The following ordinance offered and adopted:\n') &&
        proof.sourceSlug === 'bossier-city'
      const line = text
        .split('\n', 2)
        .at(numbered ? 1 : 0)
        ?.trim()
      const docket =
        proof.bodyKey === 'lpsc' &&
        (DOCKET_HEADING_RE.test(heading.quote) ||
          ORDER_PAGE_RE.test(heading.quote)) &&
        text.slice(0, 400).includes(heading.quote)
      if (!docket && line !== heading.quote) return false
    }
  }
  if (
    (receipt.status === 'approved' || receipt.status === 'denied') &&
    checkedVotes(receipt, receipt.citations, proof.rollCall, itemText).hold
  )
    return false
  return receipt.citations.every(
    (citation, index) =>
      citation.url === proof.url &&
      sameCitation(proof.citations[index], citation),
  )
}

export async function ensureReviewable(ctx: QueryCtx, generation: string) {
  const run = await getGeneration(ctx, generation)
  if (!run || run.state === 'sealed')
    throw new Error('Generation is missing or sealed.')
}

export async function getEvent(
  ctx: QueryCtx,
  generation: string,
  eventKey: string,
) {
  return ctx.db
    .query('historyEvents')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .unique()
}

export async function getMatter(
  ctx: QueryCtx,
  generation: string,
  matterKey: string,
) {
  return ctx.db
    .query('historyMatters')
    .withIndex('by_generation_and_matterKey', (q) =>
      q.eq('generation', generation).eq('matterKey', matterKey),
    )
    .unique()
}

export const HISTORY_WINDOW = 100
export function orderedEvents(
  ctx: QueryCtx,
  generation: string,
  matterKey: string,
) {
  return ctx.db
    .query('historyEvents')
    .withIndex('by_generation_and_matterKey_and_occurredDate', (q) =>
      q.eq('generation', generation).eq('matterKey', matterKey),
    )
    .order('desc')
    .take(HISTORY_WINDOW + 1)
}

const notices = new Set(['scheduled', 'proposed', 'deferred'])
const finalActions = new Set(['approved', 'denied', 'cancelled', 'withdrawn'])
function precedence(e: Event) {
  if (e.action === 'completed') return 6
  if (e.action === 'payment') return 5
  if (e.action === 'contract') return 4
  if (e.action === 'award') return 3
  if (e.action === 'order') return 2
  return 1
}

function latestOf(rows: Event[]): Event | undefined {
  let best: Event | undefined
  for (const row of rows) {
    if (
      !best ||
      ((row.occurredDate ?? '').localeCompare(best.occurredDate ?? '') ||
        precedence(row) - precedence(best) ||
        best.eventKey.localeCompare(row.eventKey)) > 0
    )
      best = row
  }
  return best
}

// Only occurrence and explicit supersession can advance a question. A
// newly downloaded agenda cannot move a verified vote back to "scheduled".
export function currentEvent(events: Event[]): {
  current: Event | null
  hold?: string
} {
  if (events.length > HISTORY_WINDOW)
    return { current: null, hold: 'history_needs_paged_review' }
  const active = events.filter((e) => !e.hold && !e.supersededBy)
  const onHold = events.find((e) => e.hold && !e.supersededBy)?.hold
  // A filing can explain an upcoming vote. Joining it to that vote
  // cannot clear the meeting day or undo a formal decision.
  const hasSpecific = active.some((e) => e.action !== 'ongoing')
  const outcomes = active.filter(
    (e) => !notices.has(e.action) && (e.action !== 'ongoing' || !hasSpecific),
  )
  const terminals = outcomes.filter((e) => finalActions.has(e.action))
  const open = active.filter((e) => notices.has(e.action))
  const deferral = latestOf(open.filter((e) => e.action === 'deferred'))
  const pending = open.filter(
    (e) => e.action === 'scheduled' || e.scheduledDate,
  )
  const dates = new Set(pending.map((e) => e.scheduledDate).filter(Boolean))
  const notice =
    deferral ??
    (dates.size <= 1 ? (latestOf(pending) ?? latestOf(open)) : undefined)
  const orders = outcomes.filter((e) => e.action === 'order')
  const hasImplementation = outcomes.some((e) =>
    IMPLEMENTATION_ACTIONS.has(e.action),
  )
  const incompatible =
    hasImplementation &&
    (terminals.some((e) => e.action !== 'approved') ||
      orders.some((e) => e.orderDecision === 'denied'))
  let conflicts = false
  for (let i = 0; i < outcomes.length && !conflicts; i++) {
    const e = outcomes[i]
    for (let j = i + 1; j < outcomes.length; j++) {
      const o = outcomes[j]
      if (
        o.action === e.action &&
        o.occurredDate === e.occurredDate &&
        ((o.tally && e.tally && o.tally !== e.tally) ||
          (o.rollCallDigest &&
            e.rollCallDigest &&
            o.rollCallDigest !== e.rollCallDigest) ||
          (o.amountUsd !== undefined &&
            e.amountUsd !== undefined &&
            o.amountUsd !== e.amountUsd) ||
          (o.effectiveDate &&
            e.effectiveDate &&
            o.effectiveDate !== e.effectiveDate))
      ) {
        conflicts = true
        break
      }
    }
  }
  if (terminals.length > 1 || orders.length > 1 || incompatible || conflicts) {
    // Do not choose between conflicting votes or amended amounts by ingest
    // time. Keep the original notice as the last uncontested information.
    return { current: notice ?? null, hold: 'conflicting_records' }
  }
  if (outcomes.length) {
    const current = latestOf(outcomes)!
    if (outcomes.length > 1 && outcomes.some((e) => !e.occurredDate)) {
      return { current: null, hold: 'unknown_event_order' }
    }
    return { current, hold: onHold }
  }
  return {
    current: notice ?? null,
    hold: !deferral && dates.size > 1 ? 'conflicting_dates' : onHold,
  }
}

export async function rebuildMatter(
  ctx: MutationCtx,
  generation: string,
  matterKey: string,
  now: number,
  redirectTo?: string,
) {
  const matter = await getMatter(ctx, generation, matterKey)
  if (!matter) throw new Error('Missing question in this generation.')
  const events = await orderedEvents(ctx, generation, matterKey)
  const { current, hold } = currentEvent(events)
  await ctx.db.patch('historyMatters', matter._id, {
    state: current?.action,
    currentEventKey: current?.eventKey,
    question: current?.headline ?? matter.question,
    scheduledDate: current?.scheduledDate,
    hold,
    redirectTo: events.length === 0 ? redirectTo : undefined,
  })
  await reconcileFollowup(ctx, generation, matterKey, current, now)
  return { current, hold }
}

export type HistoryResult = {
  matterKey: string
  eventKey: string
  held: boolean
}

// Call inside the transaction that accepts an independently verified worker
// result. There is intentionally no standalone mutation accepting model text.
export async function recordVerifiedHistory(
  ctx: MutationCtx,
  input: VerifiedHistoryInput,
  prepared?: Awaited<ReturnType<typeof deriveEvent>>,
): Promise<HistoryResult> {
  const {
    generation,
    sourceSlug,
    verifiedAt,
    itemKey,
    versionKey,
    listingKey,
  } = input
  const observedAt = input.observedAt ?? verifiedAt
  const facts = prepared ?? (await deriveEvent(input))
  // Reordering a list is harmless. Moving a member from absent to nay
  // changes the public record even if the total is unchanged.
  const call = facts.rollCall
  const rollCallDigest = call
    ? await keyFor(
        'roll-call',
        ...[call.yeas, call.nays, call.absent].map((names) =>
          [...names].sort(),
        ),
      )
    : undefined
  const links = suggestedLinks(facts)
  if (links.length > 64) facts.hold ??= 'too_many_links'
  let { eventKey, matterKey, evidenceKey } = facts
  let event = await getEvent(ctx, generation, eventKey)
  if (
    event &&
    ((event.tally && facts.tally && event.tally !== facts.tally) ||
      (event.rollCallDigest &&
        rollCallDigest &&
        event.rollCallDigest !== rollCallDigest) ||
      (event.effectiveDate &&
        facts.effectiveDate &&
        event.effectiveDate !== facts.effectiveDate) ||
      (event.amountUsd !== undefined &&
        facts.amountUsd !== undefined &&
        event.amountUsd !== facts.amountUsd))
  ) {
    // Same motion and day, different figures. Keep both until a reviewer
    // records whether the later document corrects or replaces the first.
    eventKey = await keyFor(
      eventKey,
      facts.tally,
      facts.amountUsd,
      facts.effectiveDate,
      ...(rollCallDigest ? [rollCallDigest] : []),
    )
    evidenceKey = await keyFor(evidenceKey, eventKey)
    event = await getEvent(ctx, generation, eventKey)
  }
  if (event) {
    // An owner-reviewed join or split takes precedence on every replay.
    matterKey = event.matterKey
    const earlier = Math.min(event.firstSeenAt, observedAt)
    if (
      earlier !== event.firstSeenAt ||
      (!event.tally && facts.tally) ||
      (!event.rollCallDigest && rollCallDigest) ||
      (!event.effectiveDate && facts.effectiveDate) ||
      (event.amountUsd === undefined && facts.amountUsd !== undefined)
    ) {
      await ctx.db.patch('historyEvents', event._id, {
        firstSeenAt: earlier,
        tally: event.tally ?? facts.tally,
        rollCallDigest: event.rollCallDigest ?? rollCallDigest,
        effectiveDate: event.effectiveDate ?? facts.effectiveDate,
        amountUsd: event.amountUsd ?? facts.amountUsd,
      })
    }
  } else {
    if (!(await getMatter(ctx, generation, matterKey))) {
      await ctx.db.insert('historyMatters', {
        generation,
        matterKey,
        bodyKey: facts.bodyKey,
        jurisdictionSlug: input.jurisdictionSlug,
        question: input.receipt.headline,
      })
    }
    await ctx.db.insert('historyEvents', {
      generation,
      matterKey,
      originalMatterKey: matterKey,
      eventKey,
      sourceSlug,
      listingKey,
      bodyKey: facts.bodyKey,
      headline: input.receipt.headline,
      action: facts.action,
      occurredDate: facts.occurredDate,
      effectiveDate: facts.effectiveDate,
      orderDecision: facts.orderDecision,
      scheduledDate: facts.scheduledDate,
      tally: facts.tally,
      rollCallDigest,
      amountUsd: facts.amountUsd,
      recordKind: facts.recordKind,
      firstSeenAt: observedAt,
      verifiedAt,
      hold: facts.hold,
      needsOrder: facts.needsOrder,
    })
  }
  const existing = await ctx.db
    .query('historyEvidence')
    .withIndex('by_generation_and_evidenceKey', (q) =>
      q.eq('generation', generation).eq('evidenceKey', evidenceKey),
    )
    .unique()
  if (!existing) {
    const evidenceId = await ctx.db.insert('historyEvidence', {
      generation,
      eventKey,
      evidenceKey,
      sourceSlug,
      bodyKey: facts.bodyKey,
      meetingDate: facts.meetingDate,
      itemKey,
      versionKey,
      observedAt,
      verifiedAt,
      status: input.receipt.status,
      deadlineDate: input.receipt.nextDeadline.date ?? undefined,
      amountUsd: facts.amountUsd,
      amountCitationIndex: facts.amountCitationIndex,
      headingCitationIndex: facts.headingCitationIndex,
      rollCall: facts.rollCall,
      effectiveCitationIndex: facts.effectiveCitationIndex,
      issuedCitationIndex: facts.issuedCitationIndex,
      url: input.url,
      title: input.title,
      publishedDate: input.publishedDate,
      citations: facts.citations,
    })
    if (links.length <= 64) {
      await Promise.all(
        links.map((link) =>
          ctx.db.insert('historyLinks', {
            generation,
            eventKey,
            evidenceId,
            bodyKey: facts.bodyKey,
            ...link,
          }),
        ),
      )
    }
  }
  const { hold } = await rebuildMatter(ctx, generation, matterKey, verifiedAt)
  return { matterKey, eventKey, held: !!hold || !!event?.hold }
}
