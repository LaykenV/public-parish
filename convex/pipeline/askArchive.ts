// An archive disposition saves extraction cost. A search hit is only a
// candidate. Check it against the active sealed inventory and retained
// original on each read, then cite one exact passage of primary evidence.
import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { internalMutation } from '../_generated/server'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { questionWords } from '../askQuery'
import { caseNumbers } from '../askRelease'
import { sha256HexOfText } from '../lib/hashing'
import { parseRecord } from '../receipts/locators'
import type { JurisdictionSlug } from '../validators'
import { configuration } from './catalog'
import { keyFor } from './matterEvidence'
import { forceReview, toDiscovery } from './policy'
import { activeGeneration } from './released'
import { primaryEvidence } from './segments'
import { hasPaymentDetails } from './segmentsSensitive'
import {
  assertReviewer,
  findUnfinishedItemDisposition,
  getGeneration,
  matchesStorageSha256,
} from './work'

type Item = Doc<'pipelineItems'>

async function edition(ctx: QueryCtx, generation: string, item: Item) {
  if (
    item.generation !== generation ||
    item.disposition !== 'archived' ||
    item.status !== 'ready' ||
    item.kind === 'context' ||
    item.issues.length ||
    item.reason === 'superseded_input' ||
    hasPaymentDetails(item.evidence)
  )
    return null
  if (item.digest !== (await sha256HexOfText(item.evidence))) return null
  try {
    if (primaryEvidence(item) !== item.itemText) return null
  } catch {
    return null
  }
  const reading = await ctx.db.get('pipelineReadings', item.readingId)
  if (
    !reading?.sealedAt ||
    reading.generation !== generation ||
    !reading.complete ||
    reading.ocrStorageId ||
    reading.ocrDigest ||
    reading.issues.length ||
    reading.pages !== reading.totalPages ||
    reading.queuedThrough !== reading.totalItems ||
    reading.items !== reading.totalItems
  )
    return null
  const version = await ctx.db.get('pipelineVersions', reading.versionId)
  if (
    !version ||
    version.generation !== generation ||
    version.selection === 'outside'
  )
    return null
  const source = configuration(version.sourceSlug)
  const [target, file, draft, pending] = await Promise.all([
    ctx.db.get('pipelineTargets', version.targetId),
    ctx.db.system.get('_storage', version.storageId),
    ctx.db
      .query('pipelineDrafts')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .first(),
    findUnfinishedItemDisposition(ctx, reading._id),
  ])
  if (
    !target ||
    target.generation !== generation ||
    target.sourceSlug !== source.slug ||
    target.url !== version.url ||
    target.currentReadingId !== reading._id ||
    target.currentVersionId !== version._id ||
    draft ||
    pending ||
    !matchesStorageSha256(file, version.digest, version.bytes) ||
    !toDiscovery(source, version) ||
    !toDiscovery(source, { ...version, url: version.finalUrl }) ||
    hasPaymentDetails([version.title, version.url])
  )
    return null
  // A correction on a legacy receipt must never resurface through the
  // fallback. Only allow a matching legacy document if it had no receipts.
  const oldSource = await ctx.db
    .query('sources')
    .withIndex('by_slug', (q) => q.eq('slug', source.slug))
    .unique()
  if (oldSource) {
    const docs = await ctx.db
      .query('sourceDocuments')
      .withIndex('by_sourceId_and_url', (q) =>
        q.eq('sourceId', oldSource._id).eq('url', version.url),
      )
      .take(2)
    if (docs.length > 1 || docs.some((doc) => doc.status !== 'no_receipts'))
      return null
    if (
      docs.length &&
      (await ctx.db
        .query('receipts')
        .withIndex('by_documentId', (q) => q.eq('documentId', docs[0]._id))
        .first())
    )
      return null
  }
  return { version, target, source }
}

async function keys(url: string, recordKey: string) {
  return [await keyFor('url', url), await keyFor('record', recordKey)]
}
function replacement(ctx: QueryCtx, generation: string, key: string) {
  return ctx.db
    .query('pipelineAskReplacements')
    .withIndex('by_generation_and_key', (q) =>
      q.eq('generation', generation).eq('key', key),
    )
    .first()
}
export async function invalidateAskArchive(
  ctx: MutationCtx,
  generation: string,
  version: Doc<'pipelineVersions'>,
  withdrawal?: { reviewer: string; reason: string; at: number },
) {
  const target = await ctx.db.get('pipelineTargets', version.targetId)
  if (!target) throw new Error('Missing source for an updated record.')
  for (const key of await keys(version.url, target.recordKey)) {
    if (!(await replacement(ctx, generation, key)))
      await ctx.db.insert('pipelineAskReplacements', {
        generation,
        key,
        withdrawal,
      })
  }
}

// A correction can always remove an archive entry, including after release.
export const withdraw = internalMutation({
  args: {
    versionId: v.id('pipelineVersions'),
    reviewer: v.string(),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { versionId, ...reviewer }) => {
    assertReviewer(reviewer)
    const version = await ctx.db.get('pipelineVersions', versionId)
    if (!version) throw new Error('Missing source version.')
    await invalidateAskArchive(ctx, version.generation, version, {
      ...reviewer,
      at: Date.now(),
    })
    return null
  },
})

// These are source excerpts, not reviewed summaries. Do not echo contact
// details, private identifiers or links from the record.
const privateText =
  /@|(?:https?:\/\/|www\.)|\b(?:SSN|DOB|social security|date of birth|confidential|student ID|patient|medical record|driver.s license)\b|(?:\d[ .()-]*){9}/i
// PDF line wrapping may split a name. Keep the original newline and
// never cross an item or page marker, a blank line or a sentence ending.
function* excerpts(text: string) {
  const lines = text.split('\n')
  for (const [i, line] of lines.entries()) {
    yield line
    const next = lines.at(i + 1)
    if (
      next &&
      /[a-zA-Z,]\s*$/.test(line) &&
      /^\s*[a-zA-Z]/.test(next) &&
      line.length + next.length < 600
    )
      yield line + '\n' + next
  }
}
function matchingLine(item: Item, terms: string, numbers: string[]) {
  const words = terms.split(' ').filter((w) => w.length >= 3)
  let best: { quote: string; page: number; score: number } | undefined
  for (const { locator, text } of parseRecord(item.itemText).segments) {
    const page = Number(locator.split(' ')[1])
    if (!Number.isSafeInteger(page) || page < 1) continue
    for (const part of excerpts(text)) {
      const quote = part.trim()
      if (
        quote.length < 16 ||
        quote.length > 600 ||
        // An archived line cannot be the only evidence of a decision
        // or deadline that normally requires a verified receipt.
        forceReview(quote.replace(/\s+/g, ' ')) ||
        privateText.test(
          quote
            .normalize('NFKC')
            .replace(/[\u00ad\u200b-\u200d\ufeff]/g, '')
            .replace(/\s+/g, ' '),
        )
      )
        continue
      if (
        numbers.length &&
        !caseNumbers(quote).some((key) => numbers.includes(key))
      )
        continue
      // A wrapped excerpt must need both lines. Do not pad a short
      // match with unrelated text from its neighbor.
      if (
        quote.includes('\n') &&
        quote
          .split('\n')
          .some(
            (line) => !questionWords(line).some((word) => words.includes(word)),
          )
      )
        continue
      const tokens = new Set(questionWords(quote))
      const score = words.filter((w) => tokens.has(w)).length
      if (!numbers.length && (!score || (words.length > 1 && score < 2)))
        continue
      if (
        !best ||
        score > best.score ||
        (score === best.score && quote.length < best.quote.length)
      )
        best = { quote, page, score }
    }
  }
  return best
}

// Never bridge a heading, page break, omitted text or different motion.
async function confirmLine(
  ctx: QueryCtx,
  item: Item,
  { quote, page }: { quote: string; page: number },
) {
  const sheet = await ctx.db
    .query('pipelinePages')
    .withIndex('by_readingId_and_number', (q) =>
      q.eq('readingId', item.readingId).eq('number', page),
    )
    .unique()
  if (
    !sheet ||
    sheet.issues.length ||
    sheet.method === 'blocked' ||
    sheet.method === 'ocr' ||
    (sheet.locator !== 'Page ' + page && sheet.locator !== 'Section ' + page) ||
    hasPaymentDetails(sheet.text) ||
    sheet.digest !== (await sha256HexOfText(sheet.text))
  )
    return null
  const start = sheet.text.indexOf(quote)
  const end = start + quote.length
  if (
    start < 0 ||
    sheet.text.lastIndexOf(quote) !== start ||
    sheet.text
      .slice(sheet.text.lastIndexOf('\n', start - 1) + 1, start)
      .trim() ||
    sheet.text.slice(end).split('\n', 1)[0].trim() ||
    !item.spans.some(
      (s) =>
        s.role === 'item' &&
        s.page === page &&
        s.start <= start &&
        end <= s.end &&
        s.end <= sheet.text.length &&
        item.itemText.includes(
          '[[' + sheet.locator + ']]\n' + sheet.text.slice(s.start, s.end),
        ),
    )
  )
    return null
  return sheet.locator
}

export async function searchArchive(
  ctx: QueryCtx,
  generation: string,
  terms: string,
  place: JurisdictionSlug | undefined,
  numbers: string[],
) {
  const run = await getGeneration(ctx, generation)
  if (
    run?.state !== 'sealed' ||
    run.mode !== 'backfill' ||
    (await activeGeneration(ctx)) !== generation
  )
    return []
  const matches = await ctx.db
    .query('pipelineItems')
    .withSearchIndex('search_archive', (q) => {
      const hits = q
        .search('itemText', terms)
        .eq('generation', generation)
        .eq('disposition', 'archived')
        .eq('status', 'ready')
      return place ? hits.eq('jurisdictionSlug', place) : hits
    })
    .take(4)
  const candidates = matches
    .flatMap((hit) => {
      const line = matchingLine(hit, terms, numbers)
      return line ? [{ hit, line }] : []
    })
    .sort((a, b) => b.line.score - a.line.score)
  for (const { hit, line } of candidates) {
    const record = await edition(ctx, generation, hit)
    if (!record) continue
    const { version, target, source } = record
    if (
      !run.sourceSlugs.includes(source.slug) ||
      (place && source.jurisdictionSlug !== place)
    )
      continue
    const changed = await Promise.all(
      (await keys(version.url, target.recordKey)).map((key) =>
        replacement(ctx, generation, key),
      ),
    )
    if (changed.some(Boolean)) continue
    const locator = await confirmLine(ctx, hit, line)
    if (!locator) continue
    return [
      {
        key: 'archive:1',
        title: source.name + ' · ' + locator,
        sourceName: source.name,
        publishedDate: version.revisedDay ?? version.postedDay ?? null,
        url: version.url,
        excerpt: line.quote,
      },
    ]
  }
  return []
}
