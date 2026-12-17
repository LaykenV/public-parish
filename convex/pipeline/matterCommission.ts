import { foldForMatch } from '../receipts/quotes'
import type { VerifiedHistoryInput, CitedSpan } from './matterEvidence'

// One authorization can cover a numbered group of ballot requests. It
// cannot prove a local ballot result, identify a member parish or prove
// the remaining requested credit was granted. A separate review connects
// the specific application to this passage.
export function commissionDecision(
  input: VerifiedHistoryInput,
  spans: CitedSpan[],
) {
  if (
    !['state-bond-commission', 'state-bond-commission-outcomes'].includes(
      input.sourceSlug,
    ) ||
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
    const citation = foldForMatch(span.citation.quote)
    const matches = citation.matchAll(
      /\b(?:Items ([1-9]\d{0,2}) through ([1-9]\d{0,2}) were approved|Item ([1-9]\d{0,2}) was (approved|being withdrawn at the meeting|conditionally approved))\b/gi,
    )
    for (const match of matches) {
      const before = foldForMatch(
        span.prefix + ' ' + citation.slice(0, match.index),
      )
      const after = citation.slice(match.index + match[0].length) + span.suffix
      const ending = after.trim()
      const first = Number(match[1] || match[3])
      const last = Number(match[2] || match[3])
      if (
        (before && !/(?:[.!?]|without objection,|advised)$/i.test(before)) ||
        (ending && !/^\.(?!\d)/.test(ending)) ||
        /\b(?:if|unless|would|whether|could|might|not|previously|prior|earlier|example|last year)\b[^.?!]{0,90}$/i.test(
          before,
        ) ||
        /^\.\s*(?:except|excluding|provided that|subject to|unless|however)\b/i.test(
          ending,
        ) ||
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
    /\b(?:draft|unapproved|proposed|unsigned)\b/i.test(input.title)
  )
    return unsupported
  const { first, last, outcome } = results[0]
  const description = foldForMatch(headline)
  if (
    /\b(?:paid|enacted|passed at the polls|signed contract|election result|voters approved|unanimous(?:ly)?)\b/i.test(
      description,
    )
  )
    return unsupported
  for (const m of description.matchAll(
    /\bitems?\s+(?:#\s*)?(\d+)(?:\s*(?:through|to|[-–])\s*(\d+))?/gi,
  )) {
    const number = Number(m[1])
    if (
      number < first ||
      number > last ||
      (m[2] && (Number(m[2]) !== last || number !== first))
    )
      return unsupported
  }
  const cited = reviews.map((s) => s.citation.quote).join(' ')
  if (
    /\b(?:denied|rejected|disapproved|deferred|postponed|not approved|except(?:ed)?|excluding|rescinded)\b/i.test(
      cited,
    )
  )
    return unsupported
  if (outcome === 'being withdrawn at the meeting') {
    if (
      status !== 'ongoing' &&
      status !== 'proposed' &&
      status !== 'upcoming_vote'
    )
      return unsupported
    return /\b(?:withdrawn|withdrew)\b/i.test(description) &&
      !/\b(?:approved|denied|granted|rejected)\b/i.test(
        description + ' ' + cited,
      )
      ? { action: 'withdrawn' as const }
      : unsupported
  }
  if (
    status !== 'approved' ||
    /\b(?:withdrawn|withdrew|withdrawing|denied|rejected|declined)\b/i.test(
      description + ' ' + cited,
    )
  )
    return unsupported
  if (outcome === 'conditionally approved') {
    if (
      !/\bconditional(?:ly)?\b/i.test(description) ||
      !/\bcommitment letter\b/i.test(description) ||
      !new RegExp(
        'approval of Item ' +
          first +
          ' contingent upon receipt of a commitment letter for the financing\\b',
        'i',
      ).test(foldForMatch(cited))
    )
      return unsupported
  } else if (
    /\b(?:conditionally|partial approval|subject to|contingent upon|remaining)\b/i.test(
      cited,
    )
  )
    return unsupported
  return { action: 'approved' as const }
}
