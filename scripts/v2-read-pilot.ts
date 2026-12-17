// Pinned public records for offline behavior checks. See docs/v2-reader.md.
// Only --download can fetch an original. No Convex, credentials or models.
import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import {
  createOcrArchive,
  MAX_OCR_ARCHIVE_BYTES,
  ocrFromArchive,
  readPacket,
} from '../convex/pipeline/reading'
import { sha256 } from '../convex/pipeline/readingOcr'
import {
  assembleEvidence,
  MAX_EVIDENCE_CHARS,
  primaryEvidence,
} from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import { locateQuote } from '../convex/receipts/locators'
import {
  fetchAllowed,
  MAX_PDF_BYTES,
  readBoundedBytes,
  USER_AGENT,
} from '../convex/sources/http'
import { sourceConfig } from '../convex/sources/registry'
import { sources as docketSources } from '../convex/pipeline/coverage/state'
import type { OcrResult } from '../convex/pipeline/readingOcr'
import { docketFixtures, fixtures } from './v2-read-fixtures'
import type { Fixture } from './v2-read-fixtures'
import { localOcr, localOcrEngine } from './v2-read-ocr'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    download: { type: 'boolean' },
    ocr: { type: 'boolean' },
    archives: { type: 'boolean' },
    dockets: { type: 'boolean' },
  },
})
if (
  positionals.length !== 1 ||
  (values.ocr && values.archives) ||
  (values.dockets && !values.ocr && !values.archives)
) {
  throw new Error(
    'Usage: npx jiti scripts/v2-read-pilot.ts <directory> [--download] [--ocr | --archives] [--dockets]',
  )
}
const directory = positionals[0]
if (values.download) await mkdir(directory, { mode: 0o700, recursive: true })
const privateFile = { flag: 'wx', mode: 0o600 }

async function original(f: Fixture) {
  const path = join(directory, f.name)
  if (existsSync(path)) {
    assert((await stat(path)).size <= MAX_PDF_BYTES)
    const bytes = await readFile(path)
    assert.equal(sha256(bytes), f.digest, f.name + ' was revised')
    return bytes
  }
  assert(values.download, 'Missing ' + f.name + ' from the offline directory')
  const config =
    sourceConfig(f.sourceSlug) ??
    docketSources.find((source) => source.slug === f.sourceSlug)
  assert(config, 'No host allowlist for ' + f.sourceSlug)
  const { response, finalUrl } = await fetchAllowed(
    f.url,
    { headers: { 'User-Agent': USER_AGENT } },
    config.allowedHosts,
    45_000,
  )
  assert.equal(response.status, 200, f.name)
  const bytes = await readBoundedBytes(response, finalUrl)
  assert.equal(sha256(bytes), f.digest, f.name + ' was revised')
  await writeFile(path, bytes, privateFile)
  return bytes
}

async function replay(f: Fixture) {
  const bytes = await original(f)
  let ocr: ((page: number) => Promise<OcrResult>) | undefined
  const archivePath = join(directory, f.name + '.ocr.json')
  const transcripts: Array<{ number: number; text: OcrResult }> = []
  if (f.scans) {
    if (values.archives || existsSync(archivePath)) {
      assert((await stat(archivePath)).size <= MAX_OCR_ARCHIVE_BYTES)
      ocr = ocrFromArchive(
        bytes,
        JSON.parse(await readFile(archivePath, 'utf8')),
      )
    } else {
      assert(values.ocr)
      ocr = async (number) => {
        const text = await localOcr(bytes, number)
        transcripts.push({ number, text })
        return text
      }
    }
  }
  const r = await readPacket(bytes, {
    contentType: 'application/pdf',
    sourceSlug: f.sourceSlug,
    title: f.name,
    ocr,
    maxOcrPages: f.scans,
  })
  assert.equal(r.digest, f.digest)
  assert.equal(r.totalPages, f.count)
  assert.equal(r.pages.length, f.count)
  assert.equal(
    r.complete,
    !f.held,
    JSON.stringify({ name: f.name, issues: r.issues }),
  )
  assert.equal(r.pages.filter((p) => p.method === 'ocr').length, f.scans ?? 0)
  const offsets = r.pages.map(() => 0)
  for (const i of r.items) {
    assert.equal(assembleEvidence(r.pages, i.spans), i.evidence)
    assert.equal(sha256(i.evidence), i.digest)
    assert(i.evidence.length <= MAX_EVIDENCE_CHARS)
    assert.equal(
      assembleEvidence(
        r.pages,
        i.spans.filter((s) => s.role === 'item'),
      ),
      primaryEvidence(i),
    )
    for (const span of i.spans) {
      if (span.role !== 'item') continue
      assert.equal(offsets[span.page - 1], span.start)
      offsets[span.page - 1] = span.end
    }
  }
  for (const [index, p] of r.pages.entries()) {
    assert.equal(p.number, index + 1)
    assert.equal(p.locator, 'Page ' + p.number)
    assert.equal(offsets[index], p.text.length)
    assert.equal(sha256(p.text), p.digest)
    assert.equal(p.method === 'blocked', f.blocked?.includes(p.number) ?? false)
  }
  if (transcripts.length) {
    const archive = createOcrArchive(bytes, localOcrEngine(), transcripts)
    await writeFile(archivePath, JSON.stringify(archive), privateFile)
  }
  console.log(
    JSON.stringify({
      file: f.name,
      pages: f.count,
      ocr: f.scans ?? 0,
      items: r.items.length,
      held: r.items.filter((i) => i.status === 'held').length,
    }),
  )
  return r
}

function action(r: PacketReading, label: string, quote: string, page: number) {
  const items = r.items.filter((i) => i.label === label)
  assert.equal(items.length, 1, 'Missing or duplicate item ' + label)
  const text = primaryEvidence(items[0])
  assert.equal(
    locateQuote(quote, text),
    'Page ' + page,
    label + ' evidence moved',
  )
  return text.replace(/\s+/g, ' ')
}

const council = await replay(fixtures.council)
const arts = action(council, '54', '35,665', 32)
const audit = action(council, '58', 'M-26-500', 34)
assert.match(arts, /Arts Council of New Orleans/)
assert.match(audit, /auditing services for fiscal year 2026/)
for (const motion of [arts, audit])
  assert.match(motion, /ACTION: ADOPTED YEAS: [^:]+ - 5 NAYS: 0\b/)
assert.doesNotMatch(arts, /M-26-500|55\. CAL/)
assert.doesNotMatch(audit, /35,665|59\. MOTION/)

const august = await replay(fixtures.august)
const december = await replay(fixtures.december)
assert.match(
  action(august, 'Ex. 20', 'U-37882', 6),
  /Meta Platforms.*vacate the subpoena.*passed 3:1/,
)
const intervention = action(december, 'Ex. 7', 'U-37882', 2)
const settlement = action(december, 'Ex. 8', 'U-37882', 2)
assert.match(intervention, /possible vote on late intervention/)
assert.doesNotMatch(intervention, /Settlement/)
assert.match(settlement, /possible vote on Motion for Approval of Settlement/)
assert.doesNotMatch(settlement, /intervention/)
assert.doesNotMatch(
  intervention + settlement,
  /Meta Platforms|motion passed|voted to/i,
)

const bossier = await replay(fixtures.bossier)
const cameras = action(bossier, 'ORDINANCE NO. 158 OF 2026', 'NAYS: None', 3)
const zoning = action(
  bossier,
  'ORDINANCE NO. 160 OF 2026',
  'NAYS: Mr. Cochran',
  4,
)
assert.match(cameras, /CAMERA ACCESS/)
assert.doesNotMatch(cameras, /NAYS: Mr. Cochran/)
assert.match(zoning, /ZONING CLASSIFICATION/)
assert.doesNotMatch(zoning, /NAYS: None/)

const agenda = await replay(fixtures.agenda)
const minutes = await replay(fixtures.minutes)
assert.match(
  action(agenda, '9a1', 'Emergency Medical Services', 2),
  /fee schedule/,
)
assert.match(
  action(minutes, '9a1', 'Emergency Medical Services', 1),
  /fee schedule/,
)
assert.match(
  minutes.items.find((i) => i.label === '9a1')!.evidence,
  /items were withdrawn/,
)
assert(
  minutes.pages.slice(0, 27).reduce((n, p) => n + p.text.length, 0) > 80_000,
)
assert.match(
  action(minutes, 'ORDINANCE NO. 26-193', 'Ordinance was adopted', 26),
  /one percent/,
)
assert.match(
  action(minutes, 'R E S O L U T I O N NO. 26-353', '26-353', 28),
  /roll call/i,
)
const port = await replay(fixtures.port)
assert.match(
  action(port, 'ORDINANCE NO. 26-194', 'Ordinance was adopted', 7),
  /Port, Harbor & Terminal District/,
)

if (values.archives || values.ocr) {
  const gonzales = await replay(fixtures.gonzales)
  assert.match(action(gonzales, '17', 'Purpera', 2), /2026-375/)
  assert.doesNotMatch(action(gonzales, '18', '2026-378', 2), /2026-375/)
  const school = await replay(fixtures.school)
  assert.match(action(school, '7a', 'Loranger High', 2), /15,397,000/)
  const bid = action(school, '7b', 'Ponchatoula High', 2)
  assert.match(bid, /Base Bid.*11,773,000.*Alternates.*15,026,000/)
  assert.doesNotMatch(bid, /15,397,000/)
  assert.match(
    action(
      school,
      'Attachment on Page 52',
      'Recommendation for the apparent responsive',
      59,
    ),
    /BID TABULATION SHEET/,
  )
  const stBernard = await replay(fixtures.stBernard)
  assert(
    stBernard.items.some(
      (i) =>
        i.label === '#17' &&
        i.status === 'held' &&
        i.issues.includes('unfilled_vote_template'),
    ),
  )
  const budget = await replay(fixtures.budget)
  assert(budget.pages.reduce((n, p) => n + p.text.length, 0) > 1_000_000)
  assert.equal(
    budget.items.filter(
      (i) => i.kind === 'item' && i.spans.some((s) => s.page >= 493),
    ).length,
    54,
  )
  const radio = action(budget, '1 GA', 'Radio Communications Fund', 493)
  const camp = action(budget, 'SA 1', 'summer camps', 493)
  assert.doesNotMatch(radio, /FAILED|90,000/)
  assert.match(camp, /90,000.*FAILED/)
  assert.doesNotMatch(camp, /Radio Communications Fund/)
  assert.match(action(budget, '52 GA 52', 'Traffic Calming', 497), /100,000/)
}
if (values.dockets) {
  const report = await replay(docketFixtures.report)
  const subject = action(
    report,
    'Report of Proceedings',
    'DOCKET NUMBER U-37882',
    1,
  )
  assert.match(subject, /Evest, LLC.*subsidiary of Meta Platforms/)
  assert.match(
    subject,
    /four of which.*Richland Parish.*three of which.*Pointe Coupee Parish/,
  )
  assert.match(
    subject,
    /Order No\. U-37425, Entergy.*August 25, 2025.*to serve Laidley/,
  )
  const motion = await replay(docketFixtures.motion)
  const request = action(
    motion,
    'MOTION FOR APPROVAL OF SETTLEMENT PURSUANT TO ORDER NO. U-37882',
    'DOCKET NO. U-37882',
    2,
  )
  assert.match(
    request,
    /respectfully requests.*Commission consider and approve.*December 16, 2026/,
  )
  assert.match(request, /Project Evest.*4,500 MW.*Meta Platforms/)
  assert.match(request, /Project Laidley.*Docket No\. U-37425/)
  assert.doesNotMatch(
    request,
    /motion passed|Commission voted|INTENTIONALLY OMITTED/i,
  )
  assert(
    motion.items.some(
      (i) =>
        i.status === 'held' &&
        i.issues.includes('sealed_attachment') &&
        i.spans.some((s) => s.page === 40),
    ),
  )
  const notice = await replay(docketFixtures.notice)
  const agreement = action(
    notice,
    'NOTICE OF SETTLEMENT',
    'Southern Renewable Energy Association',
    2,
  )
  assert.match(agreement, /October 6, 2026.*executed a letter agreement/)
  assert.doesNotMatch(agreement, /Commission voted|motion passed/i)
  const petition = await replay(docketFixtures.petition)
  assert(
    petition.items.some(
      (i) =>
        locateQuote(
          'Petitioners respectfully ask leave to intervene out of time',
          primaryEvidence(i),
        ) === 'Page 2',
    ),
  )
  const earlier = await replay(docketFixtures.laidley)
  const order = action(
    earlier,
    'ORDER NUMBER U-37425',
    'This Order is effective immediately',
    8,
  )
  assert.match(
    order,
    /Decided at the August 20, 2025.*Commission voted to accept.*motion passed 4:1.*August 29, 2025/i,
  )
  assert.doesNotMatch(order, /U-37882/)
  assert.deepEqual(earlier.pages[27].issues, ['annotation_review'])
}
console.log(
  JSON.stringify({
    verified: values.dockets ? 16 : values.archives || values.ocr ? 11 : 7,
    models: 0,
  }),
)
