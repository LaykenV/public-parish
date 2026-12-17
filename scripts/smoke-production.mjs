import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'

// A minimal post-deploy check for the v2 app. Wave 5 extends it to the new
// pages once they exist.
const DIRECT_ORIGIN = 'https://befitting-flamingo-587.convex.site'
const CANONICAL_ORIGIN = 'https://www.publicparish.com'
const APEX_ORIGIN = 'https://publicparish.com'

async function get(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`)
  return response
}

async function getApp(origin, path = '/') {
  const html = await (await get(`${origin}${path}`)).text()
  if (!html.includes('<title>Public Parish')) {
    throw new Error(`${origin}${path} did not serve the Public Parish document`)
  }
  const assetPath = html.match(/(?:src|href)="(\/assets\/[^"?]+\.js)"/)?.[1]
  if (!assetPath) throw new Error(`${origin}${path} did not reference a script`)
  await get(new URL(assetPath, origin).toString())
}

await getApp(DIRECT_ORIGIN)
await getApp(CANONICAL_ORIGIN)
await getApp(DIRECT_ORIGIN, '/privacy')
console.log('passed: app shell on the direct and canonical origins')

const apex = await get(`${APEX_ORIGIN}/smoke?source=github`)
const apexUrl = new URL(apex.url)
if (
  apexUrl.origin !== CANONICAL_ORIGIN ||
  apexUrl.pathname !== '/smoke' ||
  apexUrl.searchParams.get('source') !== 'github'
) {
  throw new Error(`Apex redirect ended at ${apex.url}`)
}
console.log(`passed: ${APEX_ORIGIN} redirects to ${CANONICAL_ORIGIN}`)

const client = new ConvexHttpClient(
  'https://befitting-flamingo-587.convex.cloud',
)
const feed = await client.query(makeFunctionReference('receipts/public:feed'), {
  minHeat: 1,
  paginationOpts: { numItems: 5, cursor: null },
})
if (!Array.isArray(feed.page))
  throw new Error('The receipt feed did not return a page')
for (const receipt of feed.page) {
  if (
    receipt.citations.length === 0 ||
    receipt.citations.some(
      (citation) => !citation.quote.trim() || !/^https:\/\//.test(citation.url),
    )
  ) {
    throw new Error(`Receipt ${receipt.slug} is missing a usable citation`)
  }
}
console.log(
  `passed: receipt feed (${feed.page.length} verified receipts checked)`,
)

const today = new Date().toISOString().slice(0, 10)
const ranked = await client.query(
  makeFunctionReference('receipts/public:rankedFeed'),
  { today, offset: 0, limit: 6 },
)
if (!Array.isArray(ranked.items) || ranked.items.length === 0) {
  throw new Error('The ranked receipt feed returned no items')
}
for (const receipt of ranked.items) {
  if (
    receipt.citations.length === 0 ||
    receipt.citations.some(
      (citation) => !citation.quote.trim() || !/^https:\/\//.test(citation.url),
    )
  ) {
    throw new Error(
      `Ranked receipt ${receipt.slug} is missing a usable citation`,
    )
  }
}
console.log(
  `passed: ranked feed (${ranked.items.length} verified receipts checked)`,
)
