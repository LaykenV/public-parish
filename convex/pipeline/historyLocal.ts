import { convexToJson } from 'convex/values'
import type { Infer, Value } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { PARISH_SLUGS } from '../validators'
import { matchLocal } from './historyLocalMatch'
import { compact } from './historyLocalParish'
import type { Selection } from './historyLocalParish'
import { checkedRecord } from './historyLocalRecords'
import type { Citation, Passage } from './historyLocalRecords'
import type { localAnchor, localInspection } from './historySchema'
import { keyFor } from './matterEvidence'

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
  selection: Selection,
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
            q.startsWith(label) &&
            /^[LS]\d{2}-\d{3}[A-Z]? - /.test(q.slice(label.length)),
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
  const state = await checkedRecord(ctx, generation, decision.evidenceId)
  if (!state) return null
  const local =
    decision.evidenceId === effect.evidenceId
      ? state
      : await checkedRecord(ctx, generation, effect.evidenceId)
  if (
    !local ||
    (state !== local &&
      (state.sha256 === local.sha256 ||
        state.evidence.versionKey === local.evidence.versionKey))
  )
    return null
  const vote = state.record.passages[decision.citationIndex]
  const place = local.record.passages[effect.citationIndex]
  if (!vote || !place) return null
  const result = matchLocal(selection, state.record, vote, local.record, place)
  if (!result || !(await unambiguous(ctx, selection, state, local))) return null
  const bridge = result.bridge.map((p) =>
    anchor(state.record.passages.includes(p) ? state : local, p),
  )
  const proof = {
    match,
    decision: anchor(state, vote),
    effect: anchor(local, place),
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
      local.digest,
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
  const parish = PARISH_SLUGS.find((p) => p === link.value)
  if (
    !localReview ||
    link.state !== 'verified' ||
    link.relation !== 'place' ||
    link.scheme !== 'parish' ||
    !parish ||
    (role !== 'site' && role !== 'service_area')
  )
    return null
  const saved = await ctx.db.get('historyLinks', link._id)
  if (!saved || !same(saved, link)) return null
  const { reviewId, reviewDigest: stamp, ...proof } = localReview
  const review = await ctx.db.get('historyReviews', reviewId)
  if (
    !review ||
    review.action !== 'confirm' ||
    review.linkId !== link._id ||
    review.generation !== generation ||
    review.eventKey !== link.eventKey ||
    review.evidenceId !== link.evidenceId ||
    review.citationIndex !== link.citationIndex ||
    proof.decision.evidenceId !== link.evidenceId ||
    proof.decision.citationIndex !== link.citationIndex ||
    (await reviewDigest(proof.digest, review)) !== stamp
  )
    return null
  const evidence = await ctx.db.get('historyEvidence', link.evidenceId)
  if (evidence?.eventKey !== link.eventKey || evidence.bodyKey !== link.bodyKey)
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
