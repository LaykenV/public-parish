// Offline only. No Convex CLI, provider, credential, HTTP or delivery path.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { daysFrom } from '../convex/pipeline/policy'
import { chicagoDay, isCalendarDay } from '../src/lib/chicago-day'
import { hash, sampleDigest } from './v2-evidence'
import type { Target } from './v2-evidence'
import type { OldReceipt, Snapshot } from './v2-legacy-claims-archive'
import { validateSnapshot } from './v2-legacy-claims-archive'
import {
  activeIndex,
  openDocument,
  comparedListings,
  sameReading,
} from './v2-legacy-claims-cache'
import { compareReceipt, scope, states } from './v2-legacy-claims-compare'
import { captures, checkedDrafts } from './v2-legacy-claims-drafts'
import {
  cache,
  ensure,
  readLocal,
  runDirectory,
  save,
} from './v2-legacy-claims-files'

type Row = ReturnType<typeof compareReceipt>
const address = (row: { sourceId: string; documentId: string }) =>
  JSON.stringify([row.sourceId, row.documentId])
const unique = <T>(values: T[]) => new Set(values).size
function counts(labels: string[]) {
  const totals = new Map<string, number>()
  for (const value of labels) totals.set(value, (totals.get(value) ?? 0) + 1)
  return Object.fromEntries(
    [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)),
  )
}
async function build(snapshot: Snapshot, day: string) {
  const root = join(cache, 'manifest', day)
  const raw = readLocal('evals/parish-sample.json', 1024 * 1024)
  ensure(hash(raw) === sampleDigest, 'sample_changed')
  const sample = JSON.parse(raw.toString('utf8')) as Target[]
  const model = captures()
  const index = activeIndex(root, day)
  const compared = comparedListings(index, snapshot.rows)
  const checks: Array<() => boolean> = []
  const groups = new Map<string, OldReceipt[]>()
  for (const row of snapshot.rows) {
    const key = address(row)
    const rows = groups.get(key) ?? []
    rows.push(row)
    groups.set(key, rows)
  }
  const records: Row[] = []
  const documents = []
  for (const rows of groups.values()) {
    const first = rows[0]
    const source = await openDocument(first, index, root)
    const { packet, hit, ...facts } = source
    const expected = source.readingSha256
    if (hit && expected) checks.push(() => sameReading(hit, root, expected))
    const evidence = packet ? scope(packet) : undefined
    const { drafts, excluded } =
      packet && source.condition === 'same_source'
        ? await checkedDrafts(packet, hit, model.loaded)
        : { drafts: [], excluded: [] }
    documents.push({
      documentId: first.documentId,
      sourceId: first.sourceId,
      sourceSlug: first.sourceSlug,
      ...facts,
      sha256: packet?.digest,
      ready: evidence?.complete ?? false,
      pages: packet?.totalPages,
      usablePages: evidence?.pages.length,
      candidates: drafts.map((d) => d.id),
      excluded,
    })
    for (const row of rows) {
      ensure(
        row.jurisdictionSlug === first.jurisdictionSlug,
        'mixed_jurisdiction',
      )
      records.push(compareReceipt(row, source, drafts, sample, day, evidence))
    }
  }
  records.sort(
    (a, b) => a.publishedAt - b.publishedAt || a.id.localeCompare(b.id),
  )
  const claims = records.flatMap((r) => r.claims)
  const citations = records.flatMap((r) => r.citations)
  const overlaps = records.flatMap((r) => r.samples)
  const reviewedDocuments = documents.filter((d) => d.sha256)
  ensure(
    records.length === snapshot.rows.length &&
      unique(records.map((r) => r.id)) === records.length &&
      claims.length ===
        snapshot.rows.reduce((n, r) => n + r.claims.length, 0) &&
      unique(claims.map((c) => c.digest)) === claims.length &&
      claims.every((c) => states.includes(c.state)),
    'incomplete_review_inventory',
  )
  const readingsStable = checks.every((check) => check())
  const end = activeIndex(root, day)
  const comparedAgain = comparedListings(end, snapshot.rows)
  const stable = compared === comparedAgain && readingsStable
  const completeSources = new Set(
    documents
      .filter(
        (d) => d.ready && d.condition === 'same_source' && d.kind === 'active',
      )
      .map(address),
  )
  const firstDay = daysFrom(day, -29)
  const summary = {
    receipts: records.length,
    claims: claims.length,
    citations: citations.length,
    documents: documents.length,
    oldWithoutFileReference: unique(
      snapshot.rows.filter((r) => !r.document?.stored).map(address),
    ),
    olderThan30Days: records.filter((r) => chicagoDay(r.publishedAt) < firstDay)
      .length,
    olderSourceDate: snapshot.rows.filter(
      (r) =>
        isCalendarDay(r.document?.publishedDate ?? undefined) &&
        r.document!.publishedDate! < firstDay,
    ).length,
    noSourceDate: snapshot.rows.filter(
      (r) => !isCalendarDay(r.document?.publishedDate ?? undefined),
    ).length,
    documentsCompared: reviewedDocuments.length,
    activeCompleteListed: documents.filter(
      (d) =>
        completeSources.has(address(d)) && !d.observations[0].listingIncomplete,
    ).length,
    activeCompleteSameSource: completeSources.size,
    completeReadings: reviewedDocuments.filter((d) => d.ready).length,
    textComparison: counts(documents.map((d) => d.textComparison)),
    currentSource: counts(documents.map((d) => d.condition)),
    conditions: Object.fromEntries(
      states.map((state) => [
        state,
        claims.filter((c) => c.state === state).length,
      ]),
    ),
    reasons: counts(claims.map((c) => c.reason)),
    claimLeads: counts(claims.map((c) => c.scope)),
    publishedLocations: counts(
      citations.map((c) => (c.declared ? 'precise' : 'unstated')),
    ),
    passages: counts(citations.map((c) => c.state)),
    cellLeads: citations.filter((c) => c.cells?.length).length,
    allExact: records.filter(
      (r) =>
        r.citations.length && r.citations.every((c) => c.state === 'exact'),
    ).length,
    activeCompleteAllExact: records.filter(
      (r) =>
        completeSources.has(address(r)) &&
        r.citations.length &&
        r.citations.every((c) => c.state === 'exact'),
    ).length,
    upcoming: records.filter((r) => r.upcoming).length,
    deadlineBeforePublication: records.filter(
      (r) => r.deadlineBeforePublication,
    ).length,
    needsOutcomeCheck: records.filter((r) => r.checkOutcome).length,
    receiptsWithDrafts: records.filter((r) => r.candidates.length).length,
    splitMotions: records.filter((r) => r.candidates.length > 1).length,
    draftLeads: unique(records.flatMap((r) => r.candidates.map((c) => c.id))),
    draftComparisons: counts(
      claims.flatMap((c) => c.comparisons.map((d) => d.comparison)),
    ),
    sourceCases: {
      independentSample: sample.length,
      exactUrl: unique(overlaps.map((t) => t.id)),
      publishedQuote: unique(
        overlaps.filter((t) => t.cited.length).map((t) => t.id),
      ),
      preciseCitation: unique(
        overlaps.filter((t) => t.exact.length).map((t) => t.id),
      ),
      currentCompletePacket: unique(
        overlaps
          .filter(
            (t) =>
              t.exact.length &&
              t.byteMatch &&
              t.current?.full &&
              !t.current.multiple,
          )
          .map((t) => t.id),
      ),
      confirmedInCurrentItem: unique(
        overlaps
          .filter(
            (t) =>
              t.exact.length &&
              t.byteMatch &&
              t.current?.ready &&
              !t.current.multiple,
          )
          .map((t) => t.id),
      ),
    },
    byPlace: counts(records.map((r) => r.parish)),
    reviewRequired: claims.length,
    approved: 0,
    redirects: 0,
    stableCatalog: index.digest === end.digest,
    stableInputs: stable,
  }
  return {
    format: 'legacy-claim-comparison-1',
    watermark: snapshot.watermark,
    firstLookup: snapshot.firstLookup,
    lastLookup: snapshot.lastLookup,
    publicationDigest: snapshot.digest,
    sampleDigest,
    fixtures: model.pins,
    missingFixtures: model.unavailable,
    asOfDay: day,
    catalog: {
      first: index.digest,
      compared,
      comparedAgain,
      readingsStable,
      last: end.digest,
      active: index.files,
      ignored: index.ignored,
    },
    summary,
    documents,
    records,
  }
}
type Report = Awaited<ReturnType<typeof build>>

function inspect(
  snapshot: Snapshot,
  report: Report,
  selector: string,
  dir: string,
) {
  ensure(
    report.publicationDigest === snapshot.digest &&
      report.watermark === snapshot.watermark,
    'different_snapshot',
  )
  const candidates =
    selector === 'earliest'
      ? [report.records[0]]
      : selector === 'latest'
        ? report.records.slice(-1)
        : report.records.filter((r) => r.slug === selector || r.id === selector)
  ensure(candidates.length === 1, 'ambiguous_or_missing_receipt')
  const selected = candidates[0]
  const row = snapshot.rows.find((r) => r.id === selected.id)
  const document = report.documents.find(
    (d) => address(d) === address(selected),
  )
  ensure(row && document, 'incomplete_lookup')
  const output = {
    watermark: report.watermark,
    asOfDay: report.asOfDay,
    receipt: row,
    document,
    review: selected,
  }
  const file = 'lookup-' + hash(JSON.stringify(output)).slice(0, 20) + '.json'
  const path = join(dir, file)
  if (existsSync(path))
    ensure(
      readLocal(path, 2 * 1024 * 1024, true).toString('utf8') ===
        JSON.stringify(output) + '\n',
      'lookup_changed',
    )
  else save(path, output)
  console.log(
    JSON.stringify({
      file,
      claims: selected.claims.length,
      publishedAt: selected.publishedAt,
      reviewRequired: true,
    }),
  )
}

const { values } = parseArgs({
  options: {
    run: { type: 'string' },
    report: { type: 'string' },
    day: { type: 'string' },
    lookup: { type: 'string' },
    sha256: { type: 'string' },
  },
})
const dir = runDirectory(values.run, false)
ensure(
  values.report && /^[a-z0-9][a-z0-9-]{0,63}$/.test(values.report),
  'invalid_report_name',
)
const path = join(dir, 'comparison-' + values.report + '.json')
const snapshot = validateSnapshot(
  JSON.parse(
    readLocal(join(dir, 'snapshot.json'), 16 * 1024 * 1024, true).toString(
      'utf8',
    ),
  ) as Snapshot,
)
if (values.lookup !== undefined) {
  const data = readLocal(path, 64 * 1024 * 1024, true)
  ensure(!values.day && values.sha256 === hash(data), 'invalid_report_digest')
  inspect(snapshot, JSON.parse(data.toString()) as Report, values.lookup, dir)
} else {
  ensure(
    isCalendarDay(values.day) && !values.sha256 && !existsSync(path),
    'choose_day_and_new_report_name',
  )
  const report = await build(snapshot, values.day)
  save(path, report)
  console.log(
    JSON.stringify({
      sha256: hash(readLocal(path, 64 * 1024 * 1024, true)),
      ...report.summary,
    }),
  )
  if (!report.summary.stableInputs) process.exitCode = 2
}
