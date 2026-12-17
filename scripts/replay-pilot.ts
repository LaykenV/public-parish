// Check the evidence available to extraction, without running a model or
// writing to Convex. Pass a local directory for an entirely offline replay.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseRecord } from '../convex/receipts/locators'
import {
  fetchAllowed,
  MAX_PDF_BYTES,
  readBoundedBytes,
  USER_AGENT,
} from '../convex/sources/http'
import { extractPdfText } from '../convex/sources/pdfText'

const directory = process.argv[2]
async function packet(url: string, digest: string, pages: number) {
  const { hostname, pathname } = new URL(url)
  const name = pathname.split('/').at(-1)!
  let bytes: Uint8Array
  if (directory) {
    bytes = new Uint8Array(await readFile(join(directory, name)))
  } else {
    const { response } = await fetchAllowed(
      url,
      { headers: { 'User-Agent': USER_AGENT } },
      [hostname],
      30_000,
    )
    assert(response.ok, `HTTP ${response.status} for ${url}`)
    bytes = await readBoundedBytes(response, url, MAX_PDF_BYTES)
  }
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    digest,
    `Changed input for ${name}. Inspect the revision before updating expectations.`,
  )
  // Pin the December page limit here even if the live reader changes.
  const baseline = await extractPdfText(bytes, 20)
  assert.equal(baseline.totalPages, pages)
  const expanded = baseline.truncated
    ? await extractPdfText(bytes, pages)
    : baseline
  assert.equal(expanded.truncated, false, name)
  assert.equal(expanded.emptyPages, 0, name)
  const segments = parseRecord(expanded.text).segments.filter((s) =>
    s.text.trim(),
  )
  assert.deepEqual(
    segments.map((s) => s.locator),
    Array.from({ length: pages }, (_, i) => `Page ${i + 1}`),
    name,
  )
  console.log(
    `${name} • ${baseline.parsedPages} pages in baseline, ${segments.length} in replay`,
  )
  return { baseline, page: (n: number) => segments[n - 1].text }
}

// Restrict each check to its own motion. A neighboring vote can also be 5–0.
function item(page: string, start: string, end: string) {
  const from = page.indexOf(start)
  const to = page.indexOf(end, from + start.length)
  assert(from >= 0 && to > from, `Missing boundaries for ${start}`)
  return page.slice(from, to).replace(/\s+/g, ' ')
}

const council = await packet(
  'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M_City_Council_26-12-01_MINUTES.pdf',
  '0fb703000d23089076cd55c31923f283873f8e9d4d512981dddb7ddc61ccb4e5',
  43,
)
assert.doesNotMatch(council.baseline.text, /35,665|M-26-500/)
const arts = item(council.page(32), '54. CAL. NO. 35,665', '55. CAL.')
const audit = item(council.page(34), '58. MOTION - NO. M-26-500', '59. MOTION')
assert.match(arts, /Arts Council of New Orleans/)
assert.match(audit, /auditing services for fiscal year 2026/)
for (const motion of [arts, audit]) {
  assert.match(motion, /ACTION: ADOPTED YEAS: [^:]+ - 5 NAYS: 0\b/)
}

const august = await packet(
  'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
  '88d2782697862022b5aff15d3cafac4c67c70e663c606ac0007cb0796186eb4c',
  9,
)
const december = await packet(
  'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf',
  'd1465fa04b0ef5d9558c6c6700921a7e46e38c9d3c49aa877ac7d7d9a683f35e',
  3,
)
const subpoena = item(august.page(6), 'Ex. 20', 'Present for Questions')
const intervention = item(december.page(2), 'Ex. 7 ', 'Ex. 8 ')
const settlement = item(december.page(2), 'Ex. 8 ', 'Ex. 9 ')
for (const action of [subpoena, intervention, settlement]) {
  assert.match(action, /^Ex\. \d+ U-37882\b/)
}
assert.match(subpoena, /Meta Platforms.*vacate the subpoena.*passed 3:1/)
assert.match(intervention, /possible vote on late intervention/)
assert.match(settlement, /possible vote on Motion for Approval of Settlement/)
assert.doesNotMatch(
  intervention + settlement,
  /Meta Platforms|motion passed|voted to/i,
)
console.log(
  'Evidence checks passed for two adoptions, a subpoena vote and two proposed actions.',
)
