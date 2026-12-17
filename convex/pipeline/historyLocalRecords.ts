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
  const number = /^(?:Page|Section) ([1-9]\d*)$/.exec(pageOrSection)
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
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+')
  const pattern = new RegExp(
    '(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])',
    'gu',
  )
  const hits = [...page.text.matchAll(pattern)]
  if (hits.length !== 1) return null
  const start = hits[0].index
  const end = start + hits[0][0].length
  if (
    (/^\d/.test(quote) && /\d[,.]$/.test(page.text.slice(0, start))) ||
    (/\d$/.test(quote) && /^[,.]\d/.test(page.text.slice(end)))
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
  const file = await ctx.db.system.get('_storage', id)
  if (
    !file?.size ||
    (size !== undefined && file.size !== size) ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    return false
  return (
    file.sha256 === digest ||
    file.sha256 ===
      btoa(
        digest.replace(/../g, (pair) =>
          String.fromCharCode(parseInt(pair, 16)),
        ),
      )
  )
}

type Checked = NonNullable<Awaited<ReturnType<typeof currentDraft>>>
async function checkedPages(ctx: QueryCtx, { reading, item }: Checked) {
  const numbers = new Set([1, ...item.spans.map((s) => s.page)])
  // Bound the recheck even for a very large budget. A wider citation chain
  // needs a separate review before it can be used for a parish placement.
  if (
    numbers.size > 12 ||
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
    (reading.ocrStorageId &&
      !(await original(ctx, reading.ocrStorageId, reading.ocrDigest!)))
  )
    return null
  for (const disposition of ['pending', 'blocked', 'held'] as const) {
    const unfinished = await ctx.db
      .query('pipelineItems')
      .withIndex('by_readingId_and_disposition', (q) =>
        q.eq('readingId', reading._id).eq('disposition', disposition),
      )
      .first()
    if (unfinished) return null
  }
  const pages: PacketPage[] = []
  for (const number of numbers) {
    if (!Number.isSafeInteger(number) || number < 1 || number > reading.pages)
      return null
    const rows = await ctx.db
      .query('pipelinePages')
      .withIndex('by_readingId_and_number', (q) =>
        q.eq('readingId', reading._id).eq('number', number),
      )
      .take(2)
    const page = rows[0]
    if (
      rows.length !== 1 ||
      page.issues.length ||
      page.method === 'blocked' ||
      (page.method === 'ocr' && !reading.ocrStorageId) ||
      page.digest !== (await sha256HexOfText(page.text))
    )
      return null
    pages[number - 1] = page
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
  if (
    (await sha256HexOfText(item.evidence)) !== item.digest ||
    (await keyFor(reading._id, item.ordinal, item.digest)) !== item.itemKey
  )
    return null
  return pages
}

async function currentFile(ctx: QueryCtx, current: Checked) {
  const { version, event, item } = current
  const { generation, sourceSlug, targetId } = version
  const source = candidateSources.find((s) => s.slug === sourceSlug)
  if (
    !source ||
    source.jurisdictionSlug !== 'louisiana' ||
    ![version.url, version.finalUrl].every(
      (url) =>
        url.startsWith('https://') && hostAllowed(url, source.allowedHosts),
    ) ||
    !(await original(ctx, version.storageId, version.digest, version.bytes))
  )
    return false
  const target = await ctx.db.get('pipelineTargets', targetId)
  const previous =
    version.previousVersionId &&
    (await ctx.db.get('pipelineVersions', version.previousVersionId))
  if (
    !target ||
    target.url !== version.url ||
    target.sourceSlug !== sourceSlug ||
    target.bodyKey !== event.bodyKey ||
    (version.previousVersionId && previous?.targetId !== targetId) ||
    (await keyFor(
      sourceSlug,
      target.recordKey,
      version.url,
      version.digest,
      previous?.versionKey,
    )) !== version.versionKey
  )
    return false
  const observed = await ctx.db
    .query('pipelineObservations')
    .withIndex('by_targetId_and_observedAt', (q) => q.eq('targetId', targetId))
    .order('desc')
    .first()
  if (
    !observed ||
    observed.sourceSlug !== sourceSlug ||
    observed.generation !== generation ||
    !['fetched', 'unchanged'].includes(observed.status) ||
    observed.versionId !== version._id ||
    observed.url !== version.url ||
    observed.meetingDay !== version.meetingDay ||
    observed.recordKind !== version.recordKind
  )
    return false
  const scan = await ctx.db.get('pipelineScans', observed.scanId)
  if (
    !scan ||
    scan.generation !== generation ||
    scan.sourceSlug !== sourceSlug ||
    !scan.finishedAt ||
    scan.problem ||
    scan.pending ||
    scan.failed ||
    scan.held ||
    authority(sourceSlug, scan.listingKey, observed) !== event.bodyKey
  )
    return false
  const jobs = await ctx.db
    .query('pipelineJobs')
    .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
    .take(2)
  const job = jobs[0]
  return (
    jobs.length === 1 &&
    job.state === 'done' &&
    job.stage === 'model' &&
    job.generation === generation &&
    job.sourceSlug === sourceSlug &&
    job.versionId === version._id &&
    job.targetId === targetId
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
  const proofs = await ctx.db
    .query('historyEvidence')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .take(2)
  const drafts = await ctx.db
    .query('pipelineDrafts')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .take(2)
  const events = await ctx.db
    .query('historyEvents')
    .withIndex('by_generation_and_eventKey', (q) =>
      q.eq('generation', generation).eq('eventKey', eventKey),
    )
    .take(2)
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
  const live = currentEvent(
    await orderedEvents(ctx, generation, matter.matterKey),
  )
  if (
    live.hold ||
    live.current?._id !== event._id ||
    !(await currentFile(ctx, current))
  )
    return null
  const pages = await checkedPages(ctx, current)
  if (!pages) return null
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
