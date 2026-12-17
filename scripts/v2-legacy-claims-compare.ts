// One old receipt may summarize several motions. Keep the evidence for
// every claim separate, even when a heading or vote is repeated.
import { paymentDetailPages } from '../convex/pipeline/segmentsSensitive'
import type { PacketReading } from '../convex/pipeline/segments'
import { supportsClaim } from '../convex/pipeline/historyLegacyProof'
import { readMoney } from '../convex/receipts/money'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
} from '../convex/receipts/quotes'
import { extractPublishedDate } from '../convex/sources/adapters'
import { chicagoDay, isCalendarDay } from '../src/lib/chicago-day'
import { primaryMatch } from './v2-evidence'
import type { Target } from './v2-evidence'
import type { Citation, OldReceipt } from './v2-legacy-claims-archive'
import type { openDocument } from './v2-legacy-claims-cache'
import { commonPassages } from './v2-legacy-claims-drafts'
import type { Draft } from './v2-legacy-claims-drafts'

type Claim = OldReceipt['claims'][number]
type Reading = Awaited<ReturnType<typeof openDocument>>
export const states = [
  'missing',
  'superseded',
  'mismatch',
  'changed',
  'needs_review',
  'unknown',
] as const
type State = (typeof states)[number]
const precise = (s: string) => /^(?:Page|Section) \S/.test(s)

export function scope(packet: PacketReading) {
  const redacted = paymentDetailPages(packet.pages)
  const pages = packet.pages
    .filter(
      (p) =>
        p.method !== 'blocked' && !p.issues.length && !redacted.has(p.number),
    )
    .map((p) => ({
      number: p.number,
      locator: p.locator,
      digest: p.digest,
      folded: foldForMatch(p.text),
    }))
  const byPage = new Map<number, Array<{ ordinal: number; folded: string }>>()
  for (const item of packet.items) {
    if (item.status !== 'ready') continue
    for (const span of item.spans) {
      if (span.role !== 'item' || redacted.has(span.page)) continue
      const rows = byPage.get(span.page) ?? []
      rows.push({
        ordinal: item.ordinal,
        folded: foldForMatch(
          packet.pages[span.page - 1].text.slice(span.start, span.end),
        ),
      })
      byPage.set(span.page, rows)
    }
  }
  return {
    pages,
    byPage,
    complete: packet.complete && pages.length === packet.totalPages,
  }
}
type Scope = ReturnType<typeof scope>

function lookup(text: string, s: Scope, preferred?: string) {
  const needle = foldForMatch(text)
  const matches = []
  let occurrences = 0
  for (const page of s.pages) {
    const positions = boundaryMatches(page.folded, needle)
    if (!positions.length) continue
    occurrences += positions.length
    if (matches.length >= 8) {
      if (page.locator !== preferred) continue
      matches.pop()
    }
    const ordinals = (s.byPage.get(page.number) ?? [])
      .filter((i) => boundaryMatches(i.folded, needle).length)
      .map((i) => i.ordinal)
    matches.push({
      locator: page.locator,
      page: page.number,
      pageSha256: page.digest,
      occurrences: positions.length,
      foldedStart: positions[0],
      foldedEnd: positions[0] + needle.length,
      primaryItems: [...new Set(ordinals)].slice(0, 8),
    })
  }
  return { matches, occurrences }
}
export function locate(
  c: Citation,
  index: number,
  url: string | undefined,
  s?: Scope,
) {
  const declared = precise(c.pageOrSection)
  const origin = { index, declared, cells: undefined }
  if (!url || !s) return { ...origin, state: 'unknown' as const }
  if (c.url !== url) return { ...origin, state: 'foreign_url' as const }
  if (foldForMatch(c.quote).length < 8)
    return { ...origin, state: 'insufficient' as const }
  const { matches, occurrences } = lookup(c.quote, s, c.pageOrSection)
  const position = matches.find((p) => p.locator === c.pageOrSection)
  const inspected = s.pages.some((p) => p.locator === c.pageOrSection)
  const state = position
    ? position.occurrences === 1
      ? 'exact'
      : 'ambiguous'
    : declared && !inspected
      ? s.complete
        ? 'locator_absent'
        : 'unknown'
      : occurrences
        ? declared
          ? 'other_page'
          : occurrences === 1
            ? 'page_lead'
            : 'ambiguous'
        : s.complete || inspected
          ? 'not_found'
          : 'unknown'
  // A markdown table can lose its pipes in the new PDF text. Preserve a
  // uniquely located cell as a search lead only. The full quote still failed.
  const cells =
    !occurrences && /^\s*\|.+\|\s*$/.test(c.quote)
      ? c.quote
          .split('|')
          .map((v) => v.trim())
          .filter((v) => v.length >= 24 && v.split(/\s+/).length >= 4)
          .flatMap((cell) => {
            const result = lookup(cell, s)
            return result.occurrences === 1
              ? [{ cell, ...result.matches[0] }]
              : []
          })
      : []
  return {
    ...origin,
    state,
    matches,
    occurrences,
    ...(cells.length ? { cells } : {}),
  }
}
type Located = ReturnType<typeof locate>

function links(field: Claim, row: OldReceipt) {
  if (field.citationIndex !== undefined) {
    const i = field.citationIndex
    return Number.isSafeInteger(i) && i >= 0 && i < row.citations.length
      ? [{ index: i, reason: 'item_pointer' }]
      : []
  }
  return row.citations.flatMap(({ quote }, index) => {
    const { key, text } = field
    if (key === 'amount' || key === 'date')
      return supportsClaim(key, text, quote)
        ? [{ index, reason: key === 'date' ? 'printed_day' : 'currency_value' }]
        : []
    if (key === 'status')
      return ['approved', 'denied', 'upcoming_vote'].includes(text) &&
        supportsClaim(key, text, quote)
        ? [{ index, reason: 'action_wording' }]
        : []
    if (foldForMatch(text).length >= 12 && appearsVerbatim(text, quote))
      return [{ index, reason: 'verbatim' }]
    return readMoney(text).figures.length && supportsClaim(key, text, quote)
      ? [{ index, reason: 'currency_in_prose' }]
      : []
  })
}

// A date passing proves nothing. Flag only an express change to the same
// printed day in one anchored item of a later revision. Still owner review.
export function laterSchedule(
  row: OldReceipt,
  field: Claim,
  citations: Located[],
  s: Scope,
  revisedDay?: string,
) {
  if (
    field.key !== 'date' ||
    !isCalendarDay(field.text) ||
    !s.complete ||
    !isCalendarDay(revisedDay) ||
    revisedDay <= chicagoDay(row.publishedAt)
  )
    return
  const leads = []
  for (const q of citations) {
    if (q.state !== 'exact' || q.occurrences !== 1) continue
    const old = foldForMatch(row.citations[q.index].quote)
    if (old.length < 48 || old.split(' ').length < 8) continue
    const at = q.matches[0]
    if (at.primaryItems.length !== 1) continue
    const same = (s.byPage.get(at.page) ?? []).filter(
      (i) => i.ordinal === at.primaryItems[0] && appearsVerbatim(old, i.folded),
    )
    if (same.length !== 1) continue
    const found = [
      ...same[0].folded.matchAll(
        /\b(?:public )?(?:hearing|meeting|vote) (?:originally|previously) scheduled for [a-z]{3,9} \d{1,2},? \d{4} (?:has been|is) (?:cancelled|canceled|rescheduled|postponed)\b/gi,
      ),
    ]
    if (
      found.length !== 1 ||
      extractPublishedDate('', found[0][0]) !== field.text
    )
      continue
    leads.push({
      revisedDay,
      locator: at.locator,
      pageSha256: at.pageSha256,
      ordinal: at.primaryItems[0],
      quote: found[0][0],
    })
  }
  return leads.length === 1 ? leads[0] : undefined
}

function assessment(
  row: OldReceipt,
  field: Claim,
  source: Reading,
  citations: Located[],
  drafts: Draft[],
  s?: Scope,
) {
  const anchors = links(field, row)
  const related = anchors.length
    ? anchors.map((a) => citations[a.index])
    : citations
  // Two motions on a shared old link are separate review leads. Do not
  // duplicate its claims or guess which motion owns a particular field.
  const comparisons = (drafts.length === 1 ? drafts : []).map((d) => {
    const next = d.fields.find((c) => c.key === field.key)
    return {
      id: d.id,
      comparison: !next
        ? 'field_missing'
        : next.text === field.text
          ? 'same_text'
          : 'different_text',
    }
  })
  const result = (
    state: State,
    reason: string,
    schedule?: ReturnType<typeof laterSchedule>,
  ) => ({
    key: field.key,
    digest: field.digest,
    state,
    reason,
    anchors,
    comparisons,
    scope: anchors.length ? 'claim_lead' : 'receipt_only',
    ...(schedule ? { schedule } : {}),
  })
  const condition = source.condition
  if (condition === 'not_listed')
    return result('missing', 'no_exact_url_in_completed_listings')
  if (condition === 'other_source' || condition === 'source_conflict')
    return result('mismatch', 'source_identity')
  if (condition !== 'same_source') return result('unknown', condition)
  if (!source.packet || !s) {
    const status = source.observations[0].status
    return status === 'excluded'
      ? result('missing', 'outside_window_no_reread')
      : result('unknown', 'file_' + status)
  }
  if (field.citationIndex !== undefined && !anchors.length)
    return result('mismatch', 'invalid_citation_pointer')
  if (related.some((c) => c.state === 'foreign_url'))
    return result('mismatch', 'citation_url')
  const schedule = laterSchedule(
    row,
    field,
    citations,
    s,
    source.hit.entry.revisedDay,
  )
  if (schedule) return result('superseded', 'express_schedule_change', schedule)
  if (
    related.some(
      (c) =>
        c.state === 'other_page' ||
        c.state === 'locator_absent' ||
        (c.state === 'not_found' && c.declared),
    )
  )
    return result('mismatch', 'declared_passage_not_reproduced')
  if (!s.complete) return result('unknown', 'incomplete_reading')
  if (drafts.length > 1) return result('needs_review', 'multiple_motions')
  if (comparisons[0]?.comparison === 'field_missing')
    return result('missing', 'field_absent_from_candidate')
  if (comparisons[0]?.comparison === 'different_text')
    return result('changed', 'candidate_wording_differs')
  if (source.textComparison === 'changed_text')
    return result('changed', 'legacy_extraction_differs')
  if (related.some((c) => c.state === 'exact'))
    return result(
      'needs_review',
      anchors.length ? 'claim_lead' : 'receipt_citation_only',
    )
  if (related.some((c) => c.state === 'page_lead' || c.cells?.length))
    return result('needs_review', 'new_locator_lead')
  return result('unknown', 'no_unique_evidence')
}

export function sampleFor(
  row: OldReceipt,
  sample: Target[],
  packet?: PacketReading,
) {
  return sample
    .filter(
      (t) => t.url === row.document?.url && t.parish === row.jurisdictionSlug,
    )
    .map((t) => {
      const locator = /^(?:Page|Section) \d+\b/i.exec(t.locator)?.[0]
      const cited = row.citations.flatMap((c, i) =>
        c.url === t.url && appearsVerbatim(t.quote, c.quote) ? [i] : [],
      )
      const exact = cited.filter((i) => {
        const where = row.citations[i].pageOrSection
        return locator ? where === locator : precise(where)
      })
      return {
        id: t.id,
        locator: t.locator,
        cited,
        exact,
        byteMatch: packet?.digest === t.sha256,
        current: packet ? primaryMatch(t, packet) : null,
      }
    })
}

export function compareReceipt(
  row: OldReceipt,
  source: Reading,
  drafts: Draft[],
  sample: Target[],
  day: string,
  s?: Scope,
) {
  const citations = row.citations.map((c, i) =>
    locate(c, i, row.document?.url, s),
  )
  const { packet } = source
  const options =
    source.condition === 'same_source' && packet
      ? drafts.flatMap((d) => {
          const shared = commonPassages(row, packet, d)
          return shared.length ? [{ ...d, shared }] : []
        })
      : []
  const claims = row.claims.map((c) =>
    assessment(row, c, source, citations, options, s),
  )
  const due = row.claims.find((c) => c.key === 'date')?.text
  const upcoming = row.claims.some(
    (c) => c.key === 'status' && c.text === 'upcoming_vote',
  )
  return {
    id: row.id,
    slug: row.slug,
    documentId: row.documentId,
    sourceId: row.sourceId,
    parish: row.jurisdictionSlug,
    publishedAt: row.publishedAt,
    citations,
    claims,
    candidates: options,
    samples: sampleFor(
      row,
      sample,
      source.kind === 'active' && source.condition === 'same_source'
        ? packet
        : undefined,
    ),
    upcoming,
    checkOutcome: upcoming && isCalendarDay(due) && due < day,
    deadlineBeforePublication:
      upcoming && isCalendarDay(due) && due < chicagoDay(row.publishedAt),
    reviewRequired: true,
    approved: false,
  }
}
