// The read-only CLI is separate from the offline comparison. Only the
// publication index authorizes a document metadata lookup. The arguments
// below come from that same pass, never from a supplied list of document IDs.
import { claims } from '../convex/pipeline/historyLegacy'
import { hash } from './v2-evidence'
import { ensure } from './v2-legacy-claims-files'

type FieldSet = Parameters<typeof claims>[0]
export type Citation = { url: string; pageOrSection: string; quote: string }
export type Published = FieldSet & {
  id: string
  slug: string
  sourceId: string
  documentId: string
  publishedAt: number
  jurisdictionSlug: string
  category: string
  citations: Citation[]
}
export type DocumentInfo = {
  url: string
  contentHash: string
  sourceMatches: boolean
  fetchedAt: number
  publishedDate: string | null
  stored: boolean
  truncated: boolean
  method: 'direct_pdf' | 'firecrawl' | null
}
type Address = Pick<Published, 'id' | 'sourceId' | 'documentId'>
type Info = {
  sourceId: string
  documentId: string
  sourceSlug: string | null
  document: DocumentInfo | null
}
type PublicationPage = {
  watermark: number
  checkedAt: number
  newer: number
  rows: Published[]
  isDone: boolean
  continueCursor: string
}
type MetadataPage = { checkedAt: number; rows: Info[] }
type Read = (query: string) => unknown
const perPage = 125
const documentsPerRead = 12
const index = 'by_reviewState_and_jurisdictionSlug_and_publishedAt'
const publicAt =
  '(r,at)=>r&&r.reviewState==="verified"&&Number.isFinite(r.publishedAt)&&r.publishedAt<=at&&r._creationTime<=at'
function publications(cursor: string | null, watermark?: number) {
  return [
    'const checkedAt=Date.now(),watermark=' + (watermark ?? 'checkedAt') + ';',
    'const published=' + publicAt + ';',
    'const page=await ctx.db.query("receipts").withIndex("' +
      index +
      '",q=>q.eq("reviewState","verified")).paginate({numItems:' +
      perPage +
      ',cursor:' +
      JSON.stringify(cursor) +
      '});',
    'const rows=page.page.filter(r=>published(r,watermark)).map(r=>({',
    'id:r._id,slug:r.slug,sourceId:r.sourceId,documentId:r.documentId,publishedAt:r.publishedAt,',
    'jurisdictionSlug:r.jurisdictionSlug,category:r.category,headline:r.headline,',
    'plainEnglishSummary:r.plainEnglishSummary,tldrBullets:r.tldrBullets,moneyImpact:r.moneyImpact,',
    'whoIsAffected:r.whoIsAffected,status:r.status,nextDeadline:r.nextDeadline,',
    'citations:r.citations.map(c=>({url:c.url,pageOrSection:c.pageOrSection,quote:c.quote}))}));',
    'const newer=page.page.filter(r=>published(r,checkedAt)&&!published(r,watermark)).length;',
    'return {checkedAt,watermark,newer,rows,isDone:page.isDone,continueCursor:page.continueCursor};',
  ].join('\n')
}
function metadata(addresses: Address[], watermark: number) {
  return [
    'const published=' + publicAt + ',rows=[];',
    'const slugs=new Map();',
    'for(const {id,documentId,sourceId} of ' + JSON.stringify(addresses) + '){',
    ' const r=await ctx.db.get("receipts",id);',
    ' if(!published(r,' +
      watermark +
      ')||r.sourceId!==sourceId||r.documentId!==documentId)throw new Error("Published reference changed.");',
    ' if(!slugs.has(sourceId))slugs.set(sourceId,(await ctx.db.get("sources",sourceId))?.slug??null);',
    ' const d=await ctx.db.get("sourceDocuments",documentId);',
    ' rows.push({sourceId,documentId,sourceSlug:slugs.get(sourceId),document:d?{',
    ' url:d.url,contentHash:d.contentHash,sourceMatches:d.sourceId===sourceId,fetchedAt:d.fetchedAt,',
    ' publishedDate:d.publishedDate??null,stored:!!d.storageId,truncated:d.extractedTextTruncated,method:d.fetchMethod??null}:null});',
    '}',
    'return {checkedAt:Date.now(),rows};',
  ].join('\n')
}

export function project(publication: Published, origin: Info) {
  const {
    id,
    slug,
    sourceId,
    documentId,
    jurisdictionSlug,
    category,
    publishedAt,
    citations,
  } = publication
  ensure(
    sourceId === origin.sourceId && documentId === origin.documentId,
    'metadata_mismatch',
  )
  const record = {
    id,
    slug,
    sourceId,
    documentId,
    jurisdictionSlug,
    category,
    publishedAt,
    citations,
    sourceSlug: origin.sourceSlug,
    document: origin.document,
  }
  const fields = claims(publication).map(({ key, text }) => {
    const item = /^money\.(\d+)$/.exec(key)
    const citationIndex = item
      ? publication.moneyImpact.items?.[Number(item[1])].citationIndex
      : undefined
    const digest = hash(
      JSON.stringify(['public-claim-1', record, key, text, citationIndex]),
    )
    return {
      key,
      text,
      digest,
      ...(citationIndex === undefined ? {} : { citationIndex }),
    }
  })
  ensure(
    fields.length > 0 &&
      new Set(fields.map((f) => f.key)).size === fields.length,
    'invalid_claim_set',
  )
  return { ...record, claims: fields }
}
export type OldReceipt = ReturnType<typeof project>
const address = (r: Pick<Address, 'sourceId' | 'documentId'>) =>
  JSON.stringify([r.sourceId, r.documentId])
export function scan(read: Read, asOf?: number) {
  ensure(
    asOf === undefined || (Number.isSafeInteger(asOf) && asOf > 0),
    'invalid_watermark',
  )
  const published: Published[] = []
  const ids = new Set<string>()
  const cursors = new Set<string>()
  const lookedUp: number[] = []
  let cursor: string | null = null
  let watermark = asOf
  let newer = 0
  for (let i = 0; i < 100; i++) {
    const page = read(publications(cursor, watermark)) as PublicationPage
    watermark ??= page.watermark
    ensure(
      Number.isSafeInteger(watermark) &&
        watermark > 0 &&
        page.watermark === watermark &&
        page.rows.length <= perPage &&
        Number.isSafeInteger(page.newer),
      'invalid_page',
    )
    lookedUp.push(page.checkedAt)
    newer += page.newer
    for (const row of page.rows) {
      ensure(
        Number.isFinite(row.publishedAt) &&
          row.publishedAt <= watermark &&
          !ids.has(row.id) &&
          row.id &&
          row.slug &&
          row.documentId &&
          row.sourceId,
        'invalid_publication',
      )
      ids.add(row.id)
      published.push(row)
    }
    if (page.isDone) break
    ensure(
      page.continueCursor && !cursors.has(page.continueCursor) && i < 99,
      'incomplete_pagination',
    )
    cursor = page.continueCursor
    cursors.add(cursor)
  }
  ensure(watermark && published.length, 'empty_index')
  const addresses = [
    ...new Map(
      published.map(({ id, sourceId, documentId }) => {
        const row = { id, sourceId, documentId }
        return [address(row), row] as const
      }),
    ).values(),
  ]
  const origins = new Map<string, Info>()
  for (let i = 0; i < addresses.length; i += documentsPerRead) {
    const batch = addresses.slice(i, i + documentsPerRead)
    const result = read(metadata(batch, watermark)) as MetadataPage
    lookedUp.push(result.checkedAt)
    ensure(result.rows.length === batch.length, 'missing_metadata')
    for (const [j, row] of result.rows.entries()) {
      ensure(address(row) === address(batch[j]), 'metadata_mismatch')
      origins.set(address(row), row)
    }
  }
  ensure(
    lookedUp.every((t) => Number.isSafeInteger(t) && t >= watermark),
    'invalid_time',
  )
  const rows = published
    .map((row) => project(row, origins.get(address(row))!))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return {
    format: 'legacy-claims-1',
    watermark,
    firstLookup: Math.min(...lookedUp),
    lastLookup: Math.max(...lookedUp),
    queries: lookedUp.length,
    afterWatermark: newer,
    documents: origins.size,
    earliestPublication: Math.min(...rows.map((r) => r.publishedAt)),
    latestPublication: Math.max(...rows.map((r) => r.publishedAt)),
    digest: hash(JSON.stringify(rows)),
    rows,
  }
}
export type Snapshot = ReturnType<typeof scan>
export function validateSnapshot(input: Snapshot) {
  ensure(
    input.format === 'legacy-claims-1' &&
      Number.isSafeInteger(input.watermark) &&
      input.watermark > 0 &&
      input.rows.length > 0 &&
      input.digest === hash(JSON.stringify(input.rows)),
    'snapshot_changed',
  )
  return input
}
export function comparePasses(first: Snapshot, repeat: Snapshot) {
  validateSnapshot(first)
  validateSnapshot(repeat)
  ensure(first.watermark === repeat.watermark, 'different_watermark')
  const prior = new Map(first.rows.map((r) => [r.id, hash(JSON.stringify(r))]))
  const current = new Map(
    repeat.rows.map((r) => [r.id, hash(JSON.stringify(r))]),
  )
  const removed = [...prior.keys()].filter((k) => !current.has(k))
  const added = [...current.keys()].filter((k) => !prior.has(k))
  const changed = [...prior.keys()].filter(
    (k) => current.has(k) && prior.get(k) !== current.get(k),
  )
  return {
    first: first.digest,
    repeat: repeat.digest,
    watermark: first.watermark,
    firstLookup: first.firstLookup,
    lastLookup: repeat.lastLookup,
    afterWatermark: repeat.afterWatermark,
    stable: first.digest === repeat.digest,
    added,
    removed,
    changed,
  }
}
