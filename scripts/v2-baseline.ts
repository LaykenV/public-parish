// Compare the independently frozen records with the public archive. This
// operator-only command runs paginated, read-only Convex queries. It never
// downloads source text, private drafts, subscriber data or storage URLs.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import targets from '../evals/parish-sample.json'

const { values } = parseArgs({
  options: {
    'read-public-archive': { type: 'boolean' },
    out: { type: 'string' },
  },
})
if (!values['read-public-archive'] || !values.out)
  throw new Error(
    'Pass --read-public-archive --out <new file outside the repository>.',
  )
const out = resolve(values.out)
if (out.startsWith(process.cwd() + '/'))
  throw new Error('Keep the report outside this checkout.')
const sampleDigest = createHash('sha256')
  .update(readFileSync('evals/parish-sample.json'))
  .digest('hex')
if (
  sampleDigest !==
  'e88f30fda0bbf7d46e2774a9103efaf6510867bcf79312a3336be338fdf6a73d'
)
  throw new Error('The independent sample changed.')
const sample = targets.map(({ id, quote, url, locator }) => ({
  id,
  quote,
  url,
  page: /^Page (\d+)\b/.exec(locator)?.[0] ?? null,
}))
type PublicRecord = {
  url: string
  title: string
  slug: string
  place: string
  date: string | null
  fetchedAt: number
  stored: boolean
  cut: boolean
  matches: string[]
  receipts: Array<{
    slug: string
    status: string
    publishedAt: number | null
    headline: string
    matches: string[]
    precise: boolean
  }>
}
type Result = { page: PublicRecord[]; isDone: boolean; continueCursor: string }
const records: PublicRecord[] = []
const beganAt = Date.now()
let cursor: string | null = null
for (let i = 0; i < 500; i++) {
  // Use the fixed watermark for both the immutable archive and receipt
  // timestamps. Repeat the export before making any release decision.
  const query = `
    const {page,isDone,continueCursor}=await ctx.db.query("sourceDocuments").paginate({numItems:12,cursor:${JSON.stringify(cursor)}});
    const targets=${JSON.stringify(sample)};
    const clean=s=>s.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[‐‑‒–—―−]/g,"-").replace(/\\s+/g," ").trim();
    const count=(s)=>{const text=clean(s);return targets.filter(t=>text.includes(clean(t.quote))).map(t=>t.id)};
    const result=[];
    for(const d of page) {
      if(d._creationTime>${beganAt})continue;
      const source=await ctx.db.get("sources",d.sourceId);
      const drafts=await ctx.db.query("receipts").withIndex("by_documentId",q=>q.eq("documentId",d._id)).take(41);
      if(drafts.length>40)throw new Error("Review oversized receipt set");
      const receipts=drafts.filter(r=>r.reviewState==="verified" && (r.publishedAt??r._creationTime)<=${beganAt}).map(r=>({
        slug:r.slug,headline:r.headline,status:r.status,publishedAt:r.publishedAt??null,
        precise:r.citations.length>0 && r.citations.every(c=>c.pageOrSection && c.pageOrSection!=="Not stated"),
        matches:targets.filter(t=>r.citations.some(c=>c.url===t.url && (!t.page||t.page===c.pageOrSection) && clean(c.quote).includes(clean(t.quote)))).map(t=>t.id)
      }));
      result.push({url:d.url,title:d.title,slug:source?.slug??"",place:source?.jurisdictionSlug??"",date:d.publishedDate??null,fetchedAt:d.fetchedAt,stored:!!d.storageId,cut:d.extractedTextTruncated,
        matches:count(d.reparsedText??d.extractedText),receipts});
    }
    return {page:result,isDone,continueCursor};
  `
  const raw = execFileSync(
    resolve('node_modules/.bin/convex'),
    ['run', '--prod', '--inline-query', query],
    {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    },
  )
  const rows: Result = JSON.parse(raw)
  records.push(...rows.page)
  if (rows.isDone) break
  if (!rows.continueCursor || cursor === rows.continueCursor || i === 499)
    throw new Error('Incomplete archive pagination.')
  cursor = rows.continueCursor
}
const snapshot = {
  comparison: 'single-citation-v2',
  sampleDigest,
  beganAt,
  endedAt: Date.now(),
  records,
}
writeFileSync(out, JSON.stringify(snapshot) + '\n', { flag: 'wx', mode: 0o600 })
console.log(
  JSON.stringify({
    documents: records.length,
    undated: records.filter((r) => !r.date).length,
    stored: records.filter((r) => r.stored).length,
    truncated: records.filter((r) => r.cut).length,
    verified: records.reduce((n, r) => n + r.receipts.length, 0),
    urlMatches: sample.filter((t) => records.some((r) => t.url === r.url))
      .length,
    textMatches: new Set(records.flatMap((r) => r.matches)).size,
    citationMatches: new Set(
      records.flatMap((r) => r.receipts.flatMap((c) => c.matches)),
    ).size,
  }),
)
