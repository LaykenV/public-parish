// Read the exact editions the owner compared. A later extraction, even
// from the same URL, cannot inherit the earlier claim decisions.
import type { Infer } from 'convex/values'
import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { hasIndependentReview } from '../ai/models'
import { sha256HexOfText } from '../lib/hashing'
import { parseRecord } from '../receipts/locators'
import { readMoney } from '../receipts/money'
import {
  appearsVerbatim,
  boundaryMatches,
  foldForMatch,
} from '../receipts/quotes'
import { LIMITS } from '../receipts/validation'
import { extractPublishedDate } from '../sources/adapters'
import { getEvent, getMatter, matchesReceiptEvidence } from './history'
import { assessLegacy, claims, digest } from './historyLegacy'
import type { legacyPassage, legacyTargetClaim } from './historySchema'
import { keyFor } from './matterEvidence'
import { present } from './presentation'
import { HTTP_URL, matchesStorageSha256, sameCitation } from './work'

type Receipt = Doc<'receipts'>
export type Passage = Infer<typeof legacyPassage>
export type Target = Infer<typeof legacyTargetClaim>
type ParsedSegments = ReturnType<typeof parseRecord>['segments']

const LOCATOR_RE = /^(?:Page|Section) .+$/
const STATUS_CHECK_RE = /^(?:approved|denied|upcoming_vote)$/
const APPROVED_SUPPORT_RE =
  /\b(?:adopted|approved|carried|passed|granted|awarded|voted to|ordered|authorized)\b/i
const APPROVED_NEGATED_RE =
  /\b(?:(?:if|not|previously) (?:approved|adopted)|(?:vote[ds]?|motion) to (?:deny|defer|reject|table)|was denied)\b/i
const DENIED_SUPPORT_RE =
  /\b(?:denied|failed|rejected|defeated|against|not approved|voted to deny)\b/i
const UPCOMING_SUPPORT_RE =
  /\b(?:vote|voting|hearing|discussion|consider|consideration|agenda|scheduled|adoption|adopt|meeting|introduction|motion)\b/i

const parsedCache = new WeakMap<
  Doc<'sourceDocuments'>,
  { extracted?: ParsedSegments; reparsed?: ParsedSegments }
>()

export const selection = v.object({
  linkId: v.id('historyLegacy'),
  evidenceId: v.id('historyEvidence'),
  draftId: v.id('pipelineDrafts'),
})
type Selection = Infer<typeof selection>

export async function inspectedArchive(ctx: QueryCtx, row: Receipt) {
  const [document, source] = await Promise.all([
    ctx.db.get('sourceDocuments', row.documentId),
    ctx.db.get('sources', row.sourceId),
  ])
  if (
    !document ||
    !source ||
    source._id !== document.sourceId ||
    !document.contentHash ||
    !HTTP_URL.test(document.url)
  )
    return null
  const [original, rowDigest, extractedHash, reparsedHash] = await Promise.all([
    document.storageId
      ? ctx.db.system.get('_storage', document.storageId)
      : null,
    digest(row),
    sha256HexOfText(document.extractedText),
    document.reparsedText === undefined
      ? null
      : sha256HexOfText(document.reparsedText),
  ])
  const fingerprint = await keyFor(
    'legacy-claim-review-1',
    row._id,
    rowDigest,
    row.citizenHeatScore,
    row.heatSignals,
    row.trackerIds,
    source.slug,
    source.name,
    source.jurisdictionSlug,
    document.url,
    document.title,
    document.contentHash,
    document.storageId,
    original?.sha256,
    document.publishedDate,
    document.fetchedAt,
    document.extractedTextTruncated,
    extractedHash,
    reparsedHash,
  )
  return {
    document,
    sourceSlug: source.slug,
    digest: fingerprint,
    missingOriginal: !original,
  }
}
export type Archive = NonNullable<Awaited<ReturnType<typeof inspectedArchive>>>

export function exactPassage(archive: Archive, source: Passage) {
  const { citation, reading } = source
  const text =
    reading === 'reparsed'
      ? archive.document.reparsedText
      : archive.document.extractedText
  const needle = foldForMatch(citation.quote)
  if (
    !text ||
    citation.url !== archive.document.url ||
    !LOCATOR_RE.test(citation.pageOrSection) ||
    citation.quote.length > LIMITS.maxQuote ||
    needle.length < LIMITS.minQuote
  )
    return false
  let cached = parsedCache.get(archive.document)
  if (!cached) {
    cached = {}
    parsedCache.set(archive.document, cached)
  }
  const segments = (cached[reading] ??= parseRecord(text).segments)
  let count = 0
  for (const s of segments) {
    if (s.locator !== citation.pageOrSection) continue
    count += boundaryMatches(s.folded, needle).length
    if (count > 1) return false
  }
  return count === 1
}

// A reviewer decides meaning. Reject a currency value mechanically if
// the selected quotation does not contain it or the sign is ambiguous.
export function supportsClaim(key: string, text: string, quote: string) {
  if (key === 'date') return extractPublishedDate('', quote) === text
  if (key === 'status' && STATUS_CHECK_RE.test(text)) {
    const words = foldForMatch(quote)
    if (
      text === 'approved' &&
      (!APPROVED_SUPPORT_RE.test(words) || APPROVED_NEGATED_RE.test(words))
    )
      return false
    if (text === 'denied' && !DENIED_SUPPORT_RE.test(words)) return false
    if (text === 'upcoming_vote' && !UPCOMING_SUPPORT_RE.test(words))
      return false
  }
  const cited = readMoney(quote).figures.filter(
    (f) =>
      !f.pair && f.qualifier !== 'unknown' && Number.isSafeInteger(f.cents),
  )
  if (key === 'amount')
    return (
      text.trim() !== '' &&
      Number.isFinite(Number(text)) &&
      cited.some((f) => f.cents / 100 === Number(text))
    )
  const stated = readMoney(text)
  return (
    !stated.unreadable.length &&
    stated.figures.every(
      (f) =>
        !f.pair &&
        f.qualifier !== 'unknown' &&
        cited.some((other) => other.cents === f.cents),
    )
  )
}

export async function inspectSelection(
  ctx: QueryCtx,
  row: Receipt,
  archive: Archive,
  ids: Selection,
  keepHistorical = false,
) {
  const [link, evidence, draft, rowDigest] = await Promise.all([
    ctx.db.get('historyLegacy', ids.linkId),
    ctx.db.get('historyEvidence', ids.evidenceId),
    ctx.db.get('pipelineDrafts', ids.draftId),
    digest(row),
  ])
  if (
    !link ||
    link.state !== 'linked' ||
    link.receiptId !== row._id ||
    link.receiptDigest !== rowDigest ||
    !evidence ||
    !draft ||
    link.generation !== evidence.generation ||
    draft.generation !== evidence.generation ||
    draft.eventKey !== evidence.eventKey ||
    draft.status !== 'verified' ||
    draft.displayHold ||
    draft.verifiedAt === undefined ||
    draft.receipt.reviewState !== 'verified' ||
    !hasIndependentReview(
      draft.receipt.extractionModel,
      draft.receipt.reviewModel,
    ) ||
    row.jurisdictionSlug !== draft.jurisdictionSlug ||
    row.jurisdictionSlug !== draft.receipt.jurisdictionSlug ||
    !HTTP_URL.test(evidence.url)
  )
    return null

  const { generation, eventKey } = evidence
  const [prior, original, event] = await Promise.all([
    ctx.db.get('historyEvidence', link.evidenceId),
    getEvent(ctx, generation, link.eventKey),
    getEvent(ctx, generation, eventKey),
  ])
  const matter = event && (await getMatter(ctx, generation, event.matterKey))
  if (
    !prior ||
    prior.generation !== generation ||
    prior.eventKey !== link.eventKey ||
    prior.sourceSlug !== archive.sourceSlug ||
    prior.url !== archive.document.url ||
    !appearsVerbatim(
      link.passage,
      prior.citations.at(link.citationIndex)?.quote ?? '',
    ) ||
    !original ||
    original.hold ||
    !event ||
    event.hold ||
    event.sourceSlug !== evidence.sourceSlug ||
    original.matterKey !== event.matterKey ||
    !matter ||
    matter.hold ||
    matter.redirectTo
  )
    return null
  if (event.supersededBy || matter.currentEventKey !== eventKey) {
    // A correction remains true after an explicitly reviewed later
    // development. Never approve a redirect to an outdated decision.
    if (
      link.eventKey === eventKey ||
      !keepHistorical ||
      !event.supersededBy ||
      !event.change
    )
      return null
    const update = await getEvent(ctx, generation, event.supersededBy)
    if (
      !update ||
      update.hold ||
      update.change !== 'update' ||
      update.supersedes !== eventKey ||
      update.matterKey !== event.matterKey
    )
      return null
  }

  const previous = await assessLegacy(ctx, generation, row)
  const mapped = previous.matches.some((m) => m.linkId === link._id)
  let kind: 'replacement' | 'correction' | 'superseded'
  let approval: Doc<'historyReviews'> | undefined
  if (link.eventKey === eventKey) {
    if (!mapped || prior._id !== evidence._id) return null
    kind = 'replacement'
  } else {
    if (
      original.supersededBy !== eventKey ||
      event.supersedes !== link.eventKey ||
      !event.change
    )
      return null
    kind = event.change === 'correction' ? 'correction' : 'superseded'
    if (
      kind === 'correction' ? !previous.conflicts.includes(link._id) : !mapped
    )
      return null
    const reviews = await ctx.db
      .query('historyReviews')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .order('desc')
      .take(64)
    approval = reviews.find(
      (r) =>
        r.action === event.change &&
        r.targetEventKey === link.eventKey &&
        r.evidenceId === ids.evidenceId,
    )
    if (!approval) return null
  }

  const [item, version] = await Promise.all([
    ctx.db.get('pipelineItems', draft.itemId),
    ctx.db.get('pipelineVersions', draft.versionId),
  ])
  if (
    !item ||
    !version ||
    item.generation !== generation ||
    version.generation !== generation ||
    item.status !== 'ready' ||
    item.disposition !== 'verified' ||
    item.itemKey !== evidence.itemKey ||
    version.versionKey !== evidence.versionKey ||
    version.url !== evidence.url ||
    !version.digest ||
    version.sourceSlug !== evidence.sourceSlug ||
    !matchesReceiptEvidence(evidence, draft.receipt, item.itemText)
  )
    return null
  const [reading, target, file] = await Promise.all([
    ctx.db.get('pipelineReadings', item.readingId),
    ctx.db.get('pipelineTargets', version.targetId),
    ctx.db.system.get('_storage', version.storageId),
  ])
  if (
    !reading ||
    !reading.complete ||
    reading.sealedAt === undefined ||
    reading.generation !== generation ||
    reading.versionId !== version._id ||
    target?.generation !== generation ||
    target.currentVersionId !== version._id ||
    target.currentReadingId !== reading._id ||
    !matchesStorageSha256(file, version.digest, version.bytes)
  )
    return null
  const view = present(
    draft.receipt,
    evidence.citations,
    version.sourceSlug,
    item,
    version.url,
  )
  if (
    view.hold ||
    (draft.contextCitation &&
      !sameCitation(draft.contextCitation, view.contextCitation))
  )
    return null
  const replacement = claims(view.receipt)
  const exact =
    kind === 'replacement' &&
    row.category === draft.receipt.category &&
    JSON.stringify(claims(row)) === JSON.stringify(replacement)
  const fingerprint = await keyFor(
    'legacy-target-1',
    link,
    prior,
    evidence,
    approval,
    event.eventKey,
    event.matterKey,
    event.action,
    event.occurredDate,
    event.scheduledDate,
    event.effectiveDate,
    event.rollCallDigest,
    event.tally,
    event.amountUsd,
    event.supersedes,
    version.versionKey,
    version.digest,
    version.storageId,
    file.sha256,
    item._id,
    item.itemText,
    item.evidence,
    reading.readerVersion,
    reading.ocrDigest,
    draft._id,
    draft.receipt,
    view.omittedBullets,
    view.citations,
  )
  return {
    linkId: ids.linkId,
    evidenceId: ids.evidenceId,
    draftId: ids.draftId,
    generation,
    originalEventKey: link.eventKey,
    eventKey,
    matterKey: event.matterKey,
    versionKey: version.versionKey,
    contentHash: version.digest,
    digest: fingerprint,
    kind,
    claimKeys: link.claimKeys,
    claims: replacement,
    citations: view.citations,
    headingCitationIndex: evidence.headingCitationIndex,
    exact,
  }
}

export type Inspected = NonNullable<
  Awaited<ReturnType<typeof inspectSelection>>
>
export type Chosen = Selection &
  Pick<Target, 'digest' | 'text' | 'claimKey' | 'citationIndex'>

export function selectedClaim(
  verified: Inspected,
  chosen: Chosen,
  claim: { key: string; text: string },
): Target | null {
  const { claimKey, text, citationIndex } = chosen
  const citation = verified.citations.at(citationIndex)
  if (
    verified.digest !== chosen.digest ||
    !verified.claimKeys.includes(claim.key) ||
    !verified.claims.some((c) => c.key === claimKey && c.text === text) ||
    !Number.isSafeInteger(citationIndex) ||
    citationIndex < 0 ||
    !citation ||
    citationIndex === verified.headingCitationIndex ||
    !supportsClaim(claimKey, text, citation.quote) ||
    claimKey !== claim.key ||
    (verified.kind === 'replacement'
      ? text !== claim.text
      : text === claim.text)
  )
    return null
  const {
    linkId,
    evidenceId,
    draftId,
    generation,
    originalEventKey,
    eventKey,
    matterKey,
    versionKey,
    contentHash,
    digest: stamp,
    exact,
  } = verified
  return {
    linkId,
    evidenceId,
    draftId,
    generation,
    originalEventKey,
    eventKey,
    matterKey,
    versionKey,
    contentHash,
    digest: stamp,
    claimKey,
    text,
    citationIndex,
    citation,
    exact,
  }
}
