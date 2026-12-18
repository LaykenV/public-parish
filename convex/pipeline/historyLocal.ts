import { convexToJson } from 'convex/values'
import type { Infer, Value } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { matchLocal } from './historyLocalMatch'
import { compact, endOf, parishList, words } from './historyLocalParish'
import type { Selection } from './historyLocalParish'
import { checkedRecord } from './historyLocalRecords'
import type { Citation, Passage } from './historyLocalRecords'
import type { localAnchor, localInspection } from './historySchema'
import { keyFor } from './matterEvidence'
import { PARISH_SET } from './work'
import type { ParishSlug } from './work'

const CASE_PREFIX_RE = /^[LS]\d{2}-\d{3}[A-Z]? - /

type Checked = NonNullable<Awaited<ReturnType<typeof checkedRecord>>>
type Inspection = Infer<typeof localInspection>
type Anchor = Infer<typeof localAnchor>
type Effect = { reason: string; citation: Citation; support: Citation[] }
const same = (a: Value, b: Value) =>
  JSON.stringify(convexToJson(a)) === JSON.stringify(convexToJson(b))

function anchor(row: Checked, p: Passage): Anchor {
  const { evidence, sha256 } = row
  return {
    evidenceId: evidence._id,
    citationIndex: row.record.passages.indexOf(p),
    versionKey: evidence.versionKey,
    itemKey: evidence.itemKey,
    sha256,
    pageDigest: p.pageDigest,
    start: p.start,
    end: p.end,
    citation: p.citation,
  }
}

// A different receipt can cite the same group vote or certificate.
// Never choose a winner by recency, headline similarity or model score.
async function unambiguous(
  ctx: QueryCtx,
  selection: Pick<Selection, 'generation' | 'decision' | 'match'>,
  decision: Checked,
  local: Checked,
) {
  const { generation, match } = selection
  const { day, bodyKey } = decision.record
  const peers = await ctx.db
    .query('historyEvidence')
    .withIndex('by_generation_and_bodyKey_and_meetingDate', (q) =>
      q
        .eq('generation', generation)
        .eq('bodyKey', bodyKey)
        .eq('meetingDate', day),
    )
    .take(129)
  if (peers.length > 128) return false
  const statement = compact(
    decision.evidence.citations[selection.decision.citationIndex].quote,
  )
  for (const other of peers) {
    if (other._id === decision.evidence._id || other._id === local.evidence._id)
      continue
    const quotes = other.citations.map((c) => compact(c.quote))
    if (match.kind === 'certificate') {
      if (quotes.some((q) => q.startsWith(match.caseId + ' '))) return false
    } else if (quotes.some((q) => q.includes(statement))) return false
    if (match.kind === 'agenda' || match.kind === 'case') {
      const label = local.record.label + '. '
      if (
        quotes.some(
          (q) =>
            q.startsWith(label) && CASE_PREFIX_RE.test(q.slice(label.length)),
        )
      )
        return false
    }
  }
  return true
}

export async function inspectLocalProof(
  ctx: QueryCtx,
  selection: Selection,
): Promise<Inspection | null> {
  const { generation, decision, effect, match } = selection
  if (
    ![decision, effect].every(
      (ref) =>
        Number.isSafeInteger(ref.citationIndex) && ref.citationIndex >= 0,
    )
  )
    return null
  const [state, local] =
    decision.evidenceId === effect.evidenceId
      ? [await checkedRecord(ctx, generation, decision.evidenceId), null]
      : await Promise.all([
          checkedRecord(ctx, generation, decision.evidenceId),
          checkedRecord(ctx, generation, effect.evidenceId),
        ])
  const resolvedLocal =
    decision.evidenceId === effect.evidenceId ? state : local
  if (
    !state ||
    !resolvedLocal ||
    (state !== resolvedLocal &&
      (state.sha256 === resolvedLocal.sha256 ||
        state.evidence.versionKey === resolvedLocal.evidence.versionKey))
  )
    return null
  const vote = state.record.passages[decision.citationIndex]
  const place = resolvedLocal.record.passages[effect.citationIndex]
  if (!vote || !place) return null
  const result = matchLocal(
    selection,
    state.record,
    vote,
    resolvedLocal.record,
    place,
  )
  if (!result || !(await unambiguous(ctx, selection, state, resolvedLocal)))
    return null
  const bridge = result.bridge.map((p) =>
    anchor(state.record.passages.includes(p) ? state : resolvedLocal, p),
  )
  const proof = {
    match,
    decision: anchor(state, vote),
    effect: anchor(resolvedLocal, place),
    bridge,
  }
  return {
    ...proof,
    digest: await keyFor(
      'local-effect-1',
      selection.parish,
      selection.role,
      convexToJson(proof),
      state.digest,
      resolvedLocal.digest,
      result.raw,
      result.reason,
    ),
    raw: result.raw,
    reason: result.reason,
    citation: place.citation,
    support: [
      ...(vote === place ? [] : [vote.citation]),
      ...bridge.map((p) => p.citation),
    ],
  }
}

export function reviewDigest(digest: string, review: Doc<'historyReviews'>) {
  return keyFor('local-review-1', digest, convexToJson(review))
}

// Used by both private preview and the release builder. Never fall back to
// a name-only link, even if a previous operator marked the name verified.
export async function localEffect(
  ctx: QueryCtx,
  link: Doc<'historyLinks'>,
): Promise<Effect | null> {
  const { localReview, generation, role } = link
  if (
    !localReview ||
    link.state !== 'verified' ||
    link.relation !== 'place' ||
    link.scheme !== 'parish' ||
    !PARISH_SET.has(link.value) ||
    (role !== 'site' && role !== 'service_area')
  )
    return null
  const parish = link.value as ParishSlug
  const { reviewId, reviewDigest: stamp, ...proof } = localReview
  const [saved, review, evidence] = await Promise.all([
    ctx.db.get('historyLinks', link._id),
    ctx.db.get('historyReviews', reviewId),
    ctx.db.get('historyEvidence', link.evidenceId),
  ])
  if (
    !saved ||
    !same(saved, link) ||
    !review ||
    review.action !== 'confirm' ||
    review.linkId !== link._id ||
    review.generation !== generation ||
    review.eventKey !== link.eventKey ||
    review.evidenceId !== link.evidenceId ||
    review.citationIndex !== link.citationIndex ||
    proof.decision.evidenceId !== link.evidenceId ||
    proof.decision.citationIndex !== link.citationIndex ||
    evidence?.eventKey !== link.eventKey ||
    evidence.bodyKey !== link.bodyKey ||
    (await reviewDigest(proof.digest, review)) !== stamp
  )
    return null
  const inspected = await inspectLocalProof(ctx, {
    generation,
    parish,
    role,
    match: proof.match,
    decision: {
      evidenceId: link.evidenceId,
      citationIndex: link.citationIndex,
    },
    effect: {
      evidenceId: proof.effect.evidenceId,
      citationIndex: proof.effect.citationIndex,
    },
  })
  if (!inspected) return null
  const { raw, reason, citation, support, ...checked } = inspected
  if (raw !== link.raw || !same(proof, checked)) return null
  return { reason, citation, support }
}

const speaker = new Map([
  ['lpsc', 'commission'],
  ['cpra', 'board'],
  ['led-bci', 'board'],
  ['jlcb', 'committee'],
])
const grant =
  /^The (?:commission|board|committee) (?:voted to approve|approved) (?:a |the )?(?:\$\d{1,3}(?:,\d{3})* )?grant to ([a-z. ]+) Parish\.$/i
const printedDay = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
})

// A name is only a lookup hint. Reopen the sealed record and require a
// self-contained affirmative vote with exactly one parish. A separate
// document, service list, condition or prior review needs its own proof.
export async function automaticLocalEffect(
  ctx: QueryCtx,
  draft: Doc<'pipelineDrafts'>,
  links: readonly Doc<'historyLinks'>[],
): Promise<{ parish: ParishSlug; proof: Effect } | null> {
  const { generation, eventKey, receipt } = draft
  if (
    draft.jurisdictionSlug !== 'louisiana' ||
    draft.status !== 'verified' ||
    !eventKey ||
    receipt.status !== 'approved' ||
    links.length > 100 ||
    links.some((l) => l.state === 'withdrawn' || l.localReview)
  )
    return null
  const places = links.filter((l) => l.relation === 'place')
  const name = places[0]
  if (
    places.length !== 1 ||
    name.state !== 'candidate' ||
    name.scheme !== 'parish' ||
    name.role !== 'mentioned' ||
    name.generation !== generation ||
    name.eventKey !== eventKey ||
    !PARISH_SET.has(name.value) ||
    !speaker.has(name.bodyKey)
  )
    return null
  const { evidenceId, citationIndex } = name
  const quote = receipt.citations[citationIndex]?.quote
  if (
    !quote ||
    !/^The (?:commission|board|committee) (?:voted to approve|approved) /i.test(
      compact(quote),
    )
  )
    return null

  const [state, item] = await Promise.all([
    checkedRecord(ctx, generation, evidenceId),
    ctx.db.get('pipelineItems', draft.itemId),
  ])
  if (
    !state ||
    !item ||
    item.itemKey !== state.evidence.itemKey ||
    item.spans.length !== 1 ||
    item.spans[0].role !== 'item' ||
    state.evidence.eventKey !== eventKey
  )
    return null
  const { record } = state
  const vote = record.passages[citationIndex]
  const day = printedDay.format(new Date(record.day))
  if (
    !vote ||
    vote.citation.quote !== quote ||
    record.sourceSlug !== name.bodyKey ||
    record.bodyKey !== name.bodyKey ||
    record.action !== 'approved' ||
    record.recordKind !== 'minutes' ||
    !compact(record.opening).includes(day) ||
    !words(vote)
      .toLowerCase()
      .startsWith('the ' + speaker.get(name.bodyKey) + ' ')
  )
    return null

  // A cut-down quote cannot hide a conditional approval, reversal or recap.
  const before = compact(vote.primary.slice(0, vote.offset))
  const after = compact(vote.primary.slice(endOf(vote)))
  if (
    (before &&
      !/^(?:Ex\. \d+|\d+\.)$/i.test(before) &&
      !['Minutes ' + day, 'Minutes of ' + day, day].some(
        (s) => s.toLowerCase() === before.toLowerCase(),
      )) ||
    (after && !/^The motion passed \d+[:-]\d+\.$/i.test(after))
  )
    return null

  const parish = name.value as ParishSlug
  const match = { kind: 'direct' } as const
  const decision = { evidenceId, citationIndex }
  const site = matchLocal(
    { parish, role: 'site', match },
    record,
    vote,
    record,
    vote,
  )
  const recipient = grant.exec(words(vote))
  const recipients = recipient && parishList(recipient[1])
  if (!site && !(recipients?.size === 1 && recipients.has(parish))) return null
  if (!(await unambiguous(ctx, { generation, decision, match }, state, state)))
    return null
  return {
    parish,
    proof: {
      reason:
        site?.reason ?? 'The vote names this parish as the grant recipient.',
      citation: vote.citation,
      support: [],
    },
  }
}
