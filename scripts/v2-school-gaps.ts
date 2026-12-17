// Offline candidate review. This script neither discovers new records on the
// network nor adds these examples to the independent parish benchmark.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { candidateSources } from '../convex/pipeline/catalog'
import { bodies } from '../convex/pipeline/coverage/schoolGaps'
import { daysFrom, validDay } from '../convex/pipeline/policy'
import { readPacket } from '../convex/pipeline/reading'
import { primaryEvidence } from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import { parseRecord } from '../convex/receipts/locators'
import records from '../evals/school-gaps.json'
import { hash, readEntry } from './v2-evidence'
import type { Listing } from './v2-manifest'
import {
  checkBoardDocs,
  checkSimbli,
  clean,
  passage,
} from './v2-school-gaps-portals'
import type { Example } from './v2-school-gaps-portals'

const day = '2026-12-17'
const start = daysFrom(day, -29)
const channels = new Map([
  ['agenda', 'agenda'],
  ['revised_agenda', 'agenda'],
  ['notice', 'notice'],
  ['schedule', 'notice'],
  ['calendar', 'attachment'],
  ['roll_call', 'result'],
  ['district_report', 'result'],
  ['draft_minutes', 'minutes'],
  ['marked_minutes', 'minutes'],
  ['unsigned_minutes', 'minutes'],
  ['published_minutes', 'minutes'],
])

function packetPassage(r: Example, packet: PacketReading) {
  const locator = r.locator.split(',')[0]
  const page = packet.pages.find((p) => p.locator === locator)
  assert(page && page.method !== 'blocked', 'Unreadable locator for ' + r.id)
  const text = clean(page.text)
  passage(r, text)
  const date = new Date(r.date + 'T12:00:00Z')
  const label = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    timeZone: 'UTC',
  }).format(date)
  const dateLabel = new RegExp(
    label + ' 0?' + date.getUTCDate() + ', ' + date.getUTCFullYear(),
    'i',
  )
  if (r.stage === 'calendar') {
    assert(
      text.includes('2027-2028 CALENDAR') &&
        text.includes('13 First Day of School'),
    )
  } else if (r.stage === 'district_report') {
    assert(dateLabel.test(text))
  } else {
    // Zachary embeds the November minutes inside the December packet.
    const datePage = r.containerDate ? 4 : 1
    assert(
      dateLabel.test(clean(packet.pages[datePage - 1].text)),
      'No matching date for ' + r.id,
    )
  }
  if (r.channel === 'minutes') {
    assert.equal(
      /\bDraft\b|NOTICE OF UNAPPROVED MINUTES/i.test(text),
      r.stage === 'draft_minutes',
    )
  }
  // A page-level match may be split across items or appear only as context.
  // Report that separately from the manual citation and full packet status.
  const primary = packet.items.filter((item) =>
    parseRecord(primaryEvidence(item)).segments.some((part) => {
      if (part.locator !== locator) return false
      const segment = clean(part.text)
      const at = segment.indexOf(r.quote)
      return (
        at >= 0 &&
        (!r.result || segment.slice(at + r.quote.length).includes(r.result))
      )
    }),
  )
  return {
    packetComplete: packet.complete,
    method: page.method,
    primaryItems: primary.length,
    readyItems: primary.filter((i) => i.status === 'ready').length,
  }
}

async function replay(r: Example, root: string) {
  const dir = join(root, 'manifest', day)
  function listed(digest: string) {
    const key = r.sourceSlug + ':0'
    const listing: Listing = JSON.parse(
      readFileSync(join(dir, 'listings', key + '.json'), 'utf8'),
    )
    assert(
      listing.parish === r.parish &&
        listing.sourceSlug === r.sourceSlug &&
        listing.listingKey === key &&
        listing.asOfDay === day,
    )
    const entries = listing.entries.filter(
      (e) =>
        e.file?.digest === digest && (r.format === 'simbli' || e.url === r.url),
    )
    assert.equal(
      entries.length,
      1,
      'Missing or ambiguous manifest object for ' + r.id,
    )
    return { entry: entries[0], listing, dir }
  }
  if (r.format === 'manifest') {
    const location = listed(r.sha256)
    if (location.entry.meetingDay)
      assert.equal(location.entry.meetingDay, r.containerDate ?? r.date)
    const packet = readEntry(location)
    assert(packet)
    return packetPassage(r, packet)
  }
  const data = readFileSync(join(root, 'school-gaps', 'objects', r.sha256))
  assert.equal(hash(data), r.sha256, 'Changed source for ' + r.id)
  if (r.format === 'pdf') {
    assert(
      r.sourceSlug &&
        bodies.some(
          (b) =>
            b.parish === r.parish &&
            b.body === r.body &&
            b.sourceSlugs.includes(r.sourceSlug) &&
            b.sampleUrls?.includes(r.url),
        ),
    )
    const packet = await readPacket(new Uint8Array(data), {
      contentType: 'application/pdf',
      sourceSlug: r.sourceSlug,
      title: r.id,
    })
    return packetPassage(r, packet)
  }
  if (r.format === 'boarddocs') checkBoardDocs(r, data.toString('utf8'))
  else {
    assert(
      r.format === 'simbli' &&
        r.gridSha256 &&
        /^[a-f0-9]{64}$/.test(r.gridSha256),
    )
    const { entry } = listed(r.gridSha256)
    const grid = readFileSync(join(dir, 'objects', r.gridSha256))
    assert.equal(hash(grid), r.gridSha256)
    checkSimbli(
      r,
      entry.url,
      grid.toString('utf8'),
      JSON.parse(data.toString('utf8')),
    )
  }
  return { method: r.format, packetComplete: null }
}

async function main() {
  const { values } = parseArgs({
    options: {
      cache: { type: 'string' },
      'metadata-only': { type: 'boolean' },
    },
  })
  const root = values.cache ?? join(homedir(), '.cache', 'public-parish-v2')
  const roster: {
    kind: string
    schoolSystem?: string
    body: string
    parish: string
  }[] = JSON.parse(readFileSync('evals/school-systems.json', 'utf8'))
  const schools = roster.filter((b) => b.kind === 'school')
  assert.equal(schools.length, 17)
  const reviewed = []
  const ids = new Set<string>()
  for (const r of records) {
    assert(!ids.has(r.id) && /^[a-z0-9-]+$/.test(r.id))
    ids.add(r.id)
    assert(
      schools.some(
        (b) =>
          b.schoolSystem === r.schoolSystem &&
          b.body === r.body &&
          b.parish === r.parish,
      ),
    )
    assert(validDay(r.date) && r.date <= day && r.date >= daysFrom(start, -35))
    assert.equal(channels.get(r.stage), r.channel)
    assert(r.quote.length && r.action.length && /^[a-f0-9]{64}$/.test(r.sha256))
    assert.equal(new URL(r.url).protocol, 'https:')
    if (r.format === 'boarddocs') assert.equal(r.sourceSlug, null)
    else
      assert(
        candidateSources.some(
          (s) =>
            s.slug === r.sourceSlug &&
            s.jurisdictionSlug === r.parish &&
            s.category === 'school_board',
        ),
        'Check school source ' + r.sourceSlug,
      )
    if (r.postedAt !== null) {
      assert(r.format === 'boarddocs' && r.stage === 'agenda')
      assert(
        Number.isFinite(Date.parse(r.postedAt)) &&
          r.postedAt.slice(0, 10) <= r.date,
      )
    }
    const result = values['metadata-only'] ? null : await replay(r, root)
    reviewed.push({
      id: r.id,
      schoolSystem: r.schoolSystem,
      channel: r.channel,
      stage: r.stage,
      date: r.date,
      inWindow: r.date >= start,
      result,
    })
  }
  for (const s of schools)
    assert(
      reviewed.some(
        (r) =>
          r.schoolSystem === s.schoolSystem &&
          r.inWindow &&
          r.channel !== 'attachment',
      ),
      'No recent channel for ' + s.body,
    )
  console.log(
    JSON.stringify(
      {
        mode: values['metadata-only'] ? 'metadata' : 'offline',
        status: 'candidate_for_owner_review',
        asOfDay: day,
        start,
        systems: schools.length,
        examples: records.length,
        inWindow: reviewed.filter((r) => r.inWindow).length,
        uniqueRecords: new Set(records.map((r) => r.sha256)).size,
        knownPostingTimes: records.filter((r) => r.postedAt !== null).length,
        sampleSha256: hash(JSON.stringify(records)),
        reviewed,
      },
      null,
      2,
    ),
  )
}
void main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
