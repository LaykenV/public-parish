// Local placement is a second review of a specific, already verified
// decision. Never accept a free-form quote, a URL, or a model score here.
import type { Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { sha256HexOfText } from '../lib/hashing'
import { LIMITS } from '../receipts/validation'
import { hostAllowed } from '../sources/http'
import type { storedCitation } from '../validators'
import { candidateSources } from './catalog'
import { currentDraft } from './deliveryHistory'
import { currentEvent, matchesReceiptEvidence, orderedEvents } from './history'
import { deriveEvent, keyFor } from './matterEvidence'
import { authority, validDay } from './policy'
import { assembleEvidence, primaryEvidence, READER_VERSION } from './segments'
import type { PacketItem, PacketPage } from './segments'
import { containsPaymentDetails } from './segmentsSensitive'
import { findUnfinishedItemDisposition, matchesStorageSha256 } from './work'

const sourceBySlug = new Map(candidateSources.map((s) => [s.slug, s]))
const PAGE_LOCATOR_RE = /^(?:Page|Section) ([1-9]\d*)$/
const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g
const MULTI_WS_RE = /\s+/g
const LEADING_DIGIT_RE = /^\d/
const TRAILING_NUM_PUNCT_RE = /\d[,.]$/
const TRAILING_DIGIT_RE = /\d$/
const LEADING_PUNCT_NUM_RE = /^[,.]\d/

export type Citation = Infer<typeof storedCitation>
export type Passage = {
  citation: Citation
  pageDigest: string
  start: number
  end: number
  // Offsets above refer to the full page. Only the primary span below
  // may supply a proposal, disposition, parish field or project row.
  primary: string
  offset: number
}
export type LocalRecord = {
  bodyKey: string
  sourceSlug: string
  day: string
  headline: string
  recordKind: Doc<'historyEvents'>['recordKind']
  action: Doc<'historyEvents'>['action']
  url: string
  label: string
  opening: string
  passages: Array<Passage | null>
}

// Whitespace may change across a line break. Keep punctuation and case,
// and reject a second occurrence, even in a neighboring item on that page.
export function primaryPassage(
  item: PacketItem,
  pages: PacketPage[],
  citation: Citation,
): Passage | null {
  const { quote, pageOrSection } = citation
  const number = PAGE_LOCATOR_RE.exec(pageOrSection)
  const page = number && pages[Number(number[1]) - 1]
  if (
    !page ||
    page.locator !== pageOrSection ||
    page.method === 'blocked' ||
    page.issues.length ||
    item.kind === 'context' ||
    item.status !== 'ready' ||
    item.issues.length ||
    quote.trim().length < LIMITS.minQuote ||
    quote.length > LIMITS.maxQuote
  )
    return null
  const escaped = quote
    .trim()
    .replace(REGEX_ESCAPE_RE, '\\$&')
    .replace(MULTI_WS_RE, '\\s+')
  const pattern = new RegExp(
    '(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])',
    'gu',
  )
  const first = pattern.exec(page.text)
  if (!first || pattern.exec(page.text)) return null
  const start = first.index
  const end = start + first[0].length
  if (
    (LEADING_DIGIT_RE.test(quote) &&
      TRAILING_NUM_PUNCT_RE.test(page.text.slice(0, start))) ||
    (TRAILING_DIGIT_RE.test(quote) &&
      LEADING_PUNCT_NUM_RE.test(page.text.slice(end)))
  )
    return null
  const spans = item.spans.filter(
    (s) => s.page === page.number && s.start <= start && s.end >= end,
  )
  if (spans.length !== 1 || spans[0].role !== 'item') return null
  const span = spans[0]
  return {
    citation,
    pageDigest: page.digest,
    start,
    end,
    primary: page.text.slice(span.start, span.end),
    offset: start - span.start,
  }
}

async function original(
  ctx: QueryCtx,
  id: Id<'_storage'>,
  digest: string,
  size?: number,
) {
  return matchesStorageSha256(
    await ctx.db.system.get('_storage', id),
    digest,
    size,
  )
}

type Checked = NonNullable<Awaited<ReturnType<typeof currentDraft>>>
async function checkedPages(ctx: QueryCtx, { reading, item }: Checked) {
  const numbers = [...new Set([1, ...item.spans.map((s) => s.page)])]
  // Bound the recheck even for a very large budget. A wider citation chain
  // needs a separate review before it can be used for a parish placement.
  if (
    numbers.length > 12 ||
    !item.spans.length ||
    reading.readerVersion !== READER_VERSION ||
    reading.issues.length ||
    reading.totalPages !== reading.pages ||
    reading.totalItems !== reading.items ||
    reading.queuedThrough !== reading.items ||
    item.ordinal < 1 ||
    item.ordinal > reading.items ||
    item.status !== 'ready' ||
    item.issues.length ||
    !item.modelFingerprint ||
    containsPaymentDetails(item.evidence) ||
    Boolean(reading.ocrStorageId) !== Boolean(reading.ocrDigest) ||
    numbers.some((n) => !Number.isSafeInteger(n) || n < 1 || n > reading.pages)
  )
    return null
  const [ocrOk, unfinished, pageRows] = await Promise.all([
    reading.ocrStorageId
      ? original(ctx, reading.ocrStorageId, reading.ocrDigest!)
      : true,
    findUnfinishedItemDisposition(ctx, reading._id),
    Promise.all(
      numbers.map((number) =>
        ctx.db
          .query('pipelinePages')
          .withIndex('by_readingId_and_number', (q) =>
            q.eq('readingId', reading._id).eq('number', number),
          )
          .take(2),
      ),
    ),
  ])
  if (!ocrOk || unfinished) return null
  const pages: PacketPage[] = []
  const digests = await Promise.all(
    pageRows.map((rows) =>
      rows.length === 1 ? sha256HexOfText(rows[0].text) : null,
    ),
  )
  for (let i = 0; i < numbers.length; i++) {
    const rows = pageRows[i]
    const page = rows[0]
    if (
      rows.length !== 1 ||
      page.issues.length ||
      page.method === 'blocked' ||
      (page.method === 'ocr' && !reading.ocrStorageId) ||
      page.digest !== digests[i]
    )
      return null
    pages[numbers[i] - 1] = page
  }
  try {
    if (
      assembleEvidence(pages, item.spans) !== item.evidence ||
      primaryEvidence(item) !== item.itemText
    )
      return null
  } catch {
    return null
  }
  const [evidenceDigest, expectedItemKey] = await Promise.all([
    sha256HexOfText(item.evidence),
    keyFor(reading._id, item.ordinal, item.digest),
  ])
  if (evidenceDigest !== item.digest || expectedItemKey !== item.itemKey)
    return null
  return pages
}

async function currentFile(ctx: QueryCtx, current: Checked) {
  const { version, event, item } = current
  const { generation, sourceSlug, targetId } = version
  const source = sourceBySlug.get(sourceSlug)
  if (
    !source ||
    source.jurisdictionSlug !== 'louisiana' ||
    ![version.url, version.finalUrl].every(
      (url) =>
        url.startsWith('https://') && hostAllowed(url, source.allowedHosts),
    )
  )
    return false
  const [origOk, target, previous, observed, jobs] = await Promise.all([
    original(ctx, version.storageId, version.digest, version.bytes),
    ctx.db.get('pipelineTargets', targetId),
    version.previousVersionId
      ? ctx.db.get('pipelineVersions', version.previousVersionId)
      : null,
    ctx.db
      .query('pipelineObservations')
      .withIndex('by_targetId_and_observedAt', (q) =>
        q.eq('targetId', targetId),
      )
      .order('desc')
      .first(),
    ctx.db
      .query('pipelineJobs')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .take(2),
  ])
  if (
    !origOk ||
    !target ||
    target.url !== version.url ||
    target.sourceSlug !== sourceSlug ||
    target.bodyKey !== event.bodyKey ||
    (version.previousVersionId && previous?.targetId !== targetId) ||
    !observed ||
    observed.sourceSlug !== sourceSlug ||
    observed.generation !== generation ||
    !['fetched', 'unchanged'].includes(observed.status) ||
    observed.versionId !== version._id ||
    observed.url !== version.url ||
    observed.meetingDay !== version.meetingDay ||
    observed.recordKind !== version.recordKind ||
    jobs.length !== 1
  )
    return false
  const job = jobs[0]
  if (
    job.state !== 'done' ||
    job.stage !== 'model' ||
    job.generation !== generation ||
    job.sourceSlug !== sourceSlug ||
    job.versionId !== version._id ||
    job.targetId !== targetId
  )
    return false
  const [expectedVersionKey, scan] = await Promise.all([
    keyFor(
      sourceSlug,
      target.recordKey,
      version.url,
      version.digest,
      previous?.versionKey,
    ),
    ctx.db.get('pipelineScans', observed.scanId),
  ])
  return (
    expectedVersionKey === version.versionKey &&
    !!scan &&
    scan.generation === generation &&
    scan.sourceSlug === sourceSlug &&
    !!scan.finishedAt &&
    !scan.problem &&
    !scan.pending &&
    !scan.failed &&
    !scan.held &&
    authority(sourceSlug, scan.listingKey, observed) === event.bodyKey
  )
}

export async function checkedRecord(
  ctx: QueryCtx,
  generation: string,
  evidenceId: Id<'historyEvidence'>,
) {
  const evidence = await ctx.db.get('historyEvidence', evidenceId)
  if (
    !evidence ||
    evidence.generation !== generation ||
    !validDay(evidence.meetingDate)
  )
    return null
  const { eventKey, sourceSlug, bodyKey, meetingDate: day } = evidence
  // A release can choose among drafts of the same action. A local review
  // cannot silently migrate to a different file or one of two answers.
  const [proofs, drafts, events] = await Promise.all([
    ctx.db
      .query('historyEvidence')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .take(2),
    ctx.db
      .query('pipelineDrafts')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .take(2),
    ctx.db
      .query('historyEvents')
      .withIndex('by_generation_and_eventKey', (q) =>
        q.eq('generation', generation).eq('eventKey', eventKey),
      )
      .take(2),
  ])
  if (
    proofs.length !== 1 ||
    drafts.length !== 1 ||
    events.length !== 1 ||
    drafts[0].jurisdictionSlug !== 'louisiana'
  )
    return null
  const current = await currentDraft(
    ctx,
    drafts[0]._id,
    Number.MAX_SAFE_INTEGER,
  )
  if (!current) return null
  const { event, matter, version, item, draft, reading } = current
  if (
    event.bodyKey !== bodyKey ||
    matter.bodyKey !== bodyKey ||
    matter.jurisdictionSlug !== 'louisiana' ||
    matter.state !== event.action ||
    event.sourceSlug !== sourceSlug ||
    version.sourceSlug !== sourceSlug ||
    version.url !== evidence.url ||
    version.title !== evidence.title ||
    version.versionKey !== evidence.versionKey ||
    version.meetingDay !== day ||
    item.itemKey !== evidence.itemKey ||
    evidence.verifiedAt !== draft.verifiedAt ||
    !matchesReceiptEvidence(evidence, draft.receipt, item.itemText)
  )
    return null
  const [matterEvents, fileOk, pages] = await Promise.all([
    orderedEvents(ctx, generation, matter.matterKey),
    currentFile(ctx, current),
    checkedPages(ctx, current),
  ])
  const live = currentEvent(matterEvents)
  if (live.hold || live.current?._id !== event._id || !fileOk || !pages)
    return null
  const facts = await deriveEvent({
    generation,
    sourceSlug,
    bodyKey,
    meetingDate: day,
    jurisdictionSlug: draft.jurisdictionSlug,
    verifiedAt: evidence.verifiedAt,
    title: version.title,
    url: version.url,
    recordKind: version.recordKind,
    itemKey: item.itemKey,
    versionKey: version.versionKey,
    receipt: draft.receipt,
    itemText: item.itemText,
    evidenceText: item.evidence,
  })
  if (
    facts.hold ||
    facts.evidenceKey !== evidence.evidenceKey ||
    facts.eventKey !== eventKey ||
    facts.action !== event.action ||
    facts.recordKind !== event.recordKind ||
    facts.occurredDate !== event.occurredDate ||
    facts.scheduledDate !== event.scheduledDate ||
    facts.amountUsd !== event.amountUsd ||
    draft.receipt.headline !== event.headline
  )
    return null
  const record: LocalRecord = {
    sourceSlug,
    bodyKey,
    day,
    headline: event.headline,
    recordKind: event.recordKind,
    action: event.action,
    url: version.url,
    label: item.label,
    opening: pages[0].text,
    passages: draft.receipt.citations.map((c) =>
      primaryPassage(item, pages, c),
    ),
  }
  const digest = await keyFor(
    'local-record-1',
    event,
    matter,
    evidence,
    draft,
    item,
    version,
    reading,
    pages.filter(Boolean).map((p) => [p.number, p.digest, p.method]),
  )
  return { record, evidence, sha256: version.digest, digest }
}
