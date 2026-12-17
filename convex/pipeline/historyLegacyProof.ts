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

type Receipt = Doc<'receipts'>
export type Passage = Infer<typeof legacyPassage>
export type Target = Infer<typeof legacyTargetClaim>

export const selection = v.object({
  linkId: v.id('historyLegacy'),
  evidenceId: v.id('historyEvidence'),
  draftId: v.id('pipelineDrafts'),
})
type Selection = Infer<typeof selection>

export async function inspectedArchive(ctx: QueryCtx, row: Receipt) {
  const document = await ctx.db.get('sourceDocuments', row.documentId)
  const source = await ctx.db.get('sources', row.sourceId)
  if (
    !document ||
    !source ||
    source._id !== document.sourceId ||
    !document.contentHash ||
    !/^https?:\/\//i.test(document.url)
  )
    return null
  const original = document.storageId
    ? await ctx.db.system.get('_storage', document.storageId)
    : null
  const fingerprint = await keyFor(
    'legacy-claim-review-1',
    row._id,
    await digest(row),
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
    await sha256HexOfText(document.extractedText),
    document.reparsedText === undefined
      ? null
      : await sha256HexOfText(document.reparsedText),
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
    !/^((Page|Section) .+)$/.test(citation.pageOrSection) ||
    citation.quote.length > LIMITS.maxQuote ||
    needle.length < LIMITS.minQuote
  )
    return false
  const segments = parseRecord(text).segments
  const found = segments
    .filter((s) => s.locator === citation.pageOrSection)
    .flatMap((s) => boundaryMatches(s.folded, needle))
  return found.length === 1
}

// A reviewer decides meaning. Reject a currency value mechanically if
// the selected quotation does not contain it or the sign is ambiguous.
export function supportsClaim(key: string, text: string, quote: string) {
  if (key === 'date') return extractPublishedDate('', quote) === text
  if (key === 'status' && /^(?:approved|denied|upcoming_vote)$/.test(text)) {
    const words = foldForMatch(quote)
    if (
      text === 'approved' &&
      (!/\b(?:adopted|approved|carried|passed|granted|awarded|voted to|ordered|authorized)\b/i.test(
        words,
      ) ||
        /\b(?:(?:if|not|previously) (?:approved|adopted)|(?:vote[ds]?|motion) to (?:deny|defer|reject|table)|was denied)\b/i.test(
          words,
        ))
    )
      return false
    if (
      text === 'denied' &&
      !/\b(?:denied|failed|rejected|defeated|against|not approved|voted to deny)\b/i.test(
        words,
      )
    )
      return false
    if (
      text === 'upcoming_vote' &&
      !/\b(?:vote|voting|hearing|discussion|consider|consideration|agenda|scheduled|adoption|adopt|meeting|introduction|motion)\b/i.test(
        words,
      )
    )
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
  const link = await ctx.db.get('historyLegacy', ids.linkId)
  const evidence = await ctx.db.get('historyEvidence', ids.evidenceId)
  const draft = await ctx.db.get('pipelineDrafts', ids.draftId)
  if (
    !link ||
    link.state !== 'linked' ||
    link.receiptId !== row._id ||
    link.receiptDigest !== (await digest(row)) ||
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
    !/^https?:\/\//i.test(evidence.url)
  )
    return null

  const { generation, eventKey } = evidence
  const prior = await ctx.db.get('historyEvidence', link.evidenceId)
  const original = await getEvent(ctx, generation, link.eventKey)
  const event = await getEvent(ctx, generation, eventKey)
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

  const item = await ctx.db.get('pipelineItems', draft.itemId)
  const version = await ctx.db.get('pipelineVersions', draft.versionId)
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
  const reading = await ctx.db.get('pipelineReadings', item.readingId)
  const target = await ctx.db.get('pipelineTargets', version.targetId)
  if (
    !reading ||
    !reading.complete ||
    reading.sealedAt === undefined ||
    reading.generation !== generation ||
    reading.versionId !== version._id ||
    target?.generation !== generation ||
    target.currentVersionId !== version._id ||
    target.currentReadingId !== reading._id
  )
    return null

  const file = await ctx.db.system.get('_storage', version.storageId)
  if (
    !file ||
    file.size !== version.bytes ||
    !/^[a-f0-9]{64}$/.test(version.digest) ||
    (file.sha256 !== version.digest &&
      file.sha256 !==
        btoa(
          version.digest.replace(/../g, (pair) =>
            String.fromCharCode(parseInt(pair, 16)),
          ),
        ))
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
      (draft.contextCitation.url !== view.contextCitation?.url ||
        draft.contextCitation.pageOrSection !==
          view.contextCitation.pageOrSection ||
        draft.contextCitation.quote !== view.contextCitation.quote))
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
