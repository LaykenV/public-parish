import { foldForMatch } from '../receipts/quotes'
import type { VerifiedHistoryInput, CitedSpan } from './matterEvidence'

const ITEM_OUTCOME_RE =
  /\b(?:Items ([1-9]\d{0,2}) through ([1-9]\d{0,2}) were approved|Item ([1-9]\d{0,2}) was (approved|being withdrawn at the meeting|conditionally approved))\b/gi
const SENTENCE_END_RE = /(?:[.!?]|without objection,|advised)$/i
const PERIOD_ONLY_RE = /^\.(?!\d)/
const HYPOTHETICAL_RE =
  /\b(?:if|unless|would|whether|could|might|not|previously|prior|earlier|example|last year)\b[^.?!]{0,90}$/i
const QUALIFIER_RE =
  /^\.\s*(?:except|excluding|provided that|subject to|unless|however)\b/i
const DRAFT_TITLE_RE = /\b(?:draft|unapproved|proposed|unsigned)\b/i
const OVERCLAIM_DESC_RE =
  /\b(?:paid|enacted|passed at the polls|signed contract|election result|voters approved|unanimous(?:ly)?)\b/i
const DESC_ITEMS_RE =
  /\bitems?\s+(?:#\s*)?(\d+)(?:\s*(?:through|to|[-–])\s*(\d+))?/gi
const NEGATIVE_CITE_RE =
  /\b(?:denied|rejected|disapproved|deferred|postponed|not approved|except(?:ed)?|excluding|rescinded)\b/i
const WITHDRAWN_DESC_RE = /\b(?:withdrawn|withdrew)\b/i
const APPROVED_CONFLICT_RE = /\b(?:approved|denied|granted|rejected)\b/i
const DENIED_CONFLICT_RE =
  /\b(?:withdrawn|withdrew|withdrawing|denied|rejected|declined)\b/i
const CONDITIONAL_DESC_RE = /\bconditional(?:ly)?\b/i
const COMMITMENT_DESC_RE = /\bcommitment letter\b/i
const CONDITIONAL_CITE_RE =
  /\b(?:conditionally|partial approval|subject to|contingent upon|remaining)\b/i

// One authorization can cover a numbered group of ballot requests. It
// cannot prove a local ballot result, identify a member parish or prove
// the remaining requested credit was granted. A separate review connects
// the specific application to this passage.
export function commissionDecision(
  input: VerifiedHistoryInput,
  spans: CitedSpan[],
) {
  if (
    (input.sourceSlug !== 'state-bond-commission' &&
      input.sourceSlug !== 'state-bond-commission-outcomes') ||
    (input.bodyKey ?? input.sourceSlug) !== 'state-bond-commission' ||
    input.jurisdictionSlug !== 'louisiana' ||
    input.recordKind !== 'minutes'
  )
    return
  const { status, headline } = input.receipt
  const action = status === 'upcoming_vote' ? 'scheduled' : status
  const unsupported = { action, hold: 'result_needs_evidence' } as const
  const reviews = spans.filter((s) => s.inItem)
  const results = []
  for (const span of reviews) {
    const citation = span.folded ?? foldForMatch(span.citation.quote)
    for (const match of citation.matchAll(ITEM_OUTCOME_RE)) {
      const before = foldForMatch(
        span.prefix + ' ' + citation.slice(0, match.index),
      )
      const ending = (
        citation.slice(match.index + match[0].length) + span.suffix
      ).trim()
      const first = Number(match[1] || match[3])
      const last = Number(match[2] || match[3])
      if (
        (before && !SENTENCE_END_RE.test(before)) ||
        (ending && !PERIOD_ONLY_RE.test(ending)) ||
        HYPOTHETICAL_RE.test(before) ||
        QUALIFIER_RE.test(ending) ||
        (match[1] && first >= last)
      )
        return unsupported
      results.push({
        first,
        last,
        outcome: (match.at(4) ?? 'approved').toLowerCase(),
      })
    }
  }
  if (!results.length) return
  if (
    !input.meetingDate ||
    !input.itemText ||
    results.length !== 1 ||
    DRAFT_TITLE_RE.test(input.title)
  )
    return unsupported
  const { first, last, outcome } = results[0]
  const description = foldForMatch(headline)
  if (OVERCLAIM_DESC_RE.test(description)) return unsupported
  for (const m of description.matchAll(DESC_ITEMS_RE)) {
    const number = Number(m[1])
    if (
      number < first ||
      number > last ||
      (m[2] && (Number(m[2]) !== last || number !== first))
    )
      return unsupported
  }
  const cited = reviews.map((s) => s.citation.quote).join(' ')
  if (NEGATIVE_CITE_RE.test(cited)) return unsupported
  const combined = description + ' ' + cited
  if (outcome === 'being withdrawn at the meeting') {
    if (
      status !== 'ongoing' &&
      status !== 'proposed' &&
      status !== 'upcoming_vote'
    )
      return unsupported
    return WITHDRAWN_DESC_RE.test(description) &&
      !APPROVED_CONFLICT_RE.test(combined)
      ? { action: 'withdrawn' as const }
      : unsupported
  }
  if (status !== 'approved' || DENIED_CONFLICT_RE.test(combined))
    return unsupported
  if (outcome === 'conditionally approved') {
    if (
      !CONDITIONAL_DESC_RE.test(description) ||
      !COMMITMENT_DESC_RE.test(description) ||
      !new RegExp(
        'approval of Item ' +
          first +
          ' contingent upon receipt of a commitment letter for the financing\\b',
        'i',
      ).test(foldForMatch(cited))
    )
      return unsupported
  } else if (CONDITIONAL_CITE_RE.test(cited)) return unsupported
  return { action: 'approved' as const }
}
