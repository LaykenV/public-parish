// Read-only backfill worksheet. No Convex client, provider keys or network.
// A previous manifest is an inventory comparison, never proof of cache reuse.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { combinedMeetingDay } from '../convex/pipeline/coverage/councilAgenda'
import {
  daysFrom,
  isPaidExtractionSelection,
  selectForBackfill,
  validDay,
} from '../convex/pipeline/policy'
import type { BackfillPolicy } from '../convex/pipeline/policy'
import {
  completeForReview,
  primaryEvidence,
  READER_VERSION,
} from '../convex/pipeline/segments'
import type { PacketReading } from '../convex/pipeline/segments'
import {
  EXTRACTION_MAX_COMPLETION_TOKENS,
  EXTRACTION_REASONING_EFFORT,
  REVIEW_MAX_COMPLETION_TOKENS,
  REVIEW_REASONING_EFFORT,
} from '../convex/receipts/pipeline'
import { EXTRACTION_PROMPT_VERSION } from '../convex/receipts/extractionPrompt'
import { REVIEW_PROMPT_VERSION } from '../convex/receipts/reviewPrompt'
import { digest, ROLES } from './v2-model-budget'
import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import {
  createReadCache,
  isHexSha256,
  readEntry,
  snapshotName,
} from '../scripts/v2-evidence'
import type { Listing } from '../scripts/v2-manifest'
import { readRuns, rollup } from './v2-model-journal'
import type { PriorRun } from './v2-model-journal'

function invalid(): never {
  throw new Error(
    'Inconsistent manifest or reader snapshot. Refresh the manifest before budgeting.',
  )
}

export function observedPrices(runs: PriorRun[]) {
  const { item, document } = rollup(runs)
  const samples = {
    triage: [] as number[],
    standard: [] as number[],
    primary: [] as number[],
    review: [] as number[],
    primary8000: [] as number[],
    repair8000: [] as number[],
  }
  for (const { events } of runs) {
    const start = events[0]
    const repairOnly = start.experiment === 'plaq-repair-primary-8000'
    const secondary =
      repairOnly ||
      start.experiment === 'psc-forced-primary-8000' ||
      start.experiment === 'plaq-cached-primary-8000'
    if (
      !isDeepStrictEqual(start.roles, ROLES) ||
      !isDeepStrictEqual(start.extraction, {
        version: EXTRACTION_PROMPT_VERSION,
        effort: EXTRACTION_REASONING_EFFORT,
        tokens: secondary ? 8000 : EXTRACTION_MAX_COMPLETION_TOKENS,
      }) ||
      !isDeepStrictEqual(start.review, {
        version: REVIEW_PROMPT_VERSION,
        effort: REVIEW_REASONING_EFFORT,
        tokens: REVIEW_MAX_COMPLETION_TOKENS,
      })
    )
      throw new Error('Comparison used different providers, prompts or limits.')
    for (const event of events) {
      if (event.event !== 'settling' || event.arm !== 'item') continue
      const stage =
        event.role === 'MODEL_PRIMARY'
          ? secondary
            ? repairOnly
              ? 'repair8000'
              : 'primary8000'
            : 'primary'
          : event.role === 'MODEL_STANDARD'
            ? 'standard'
            : event.role === 'MODEL_REVIEW'
              ? 'review'
              : event.role === 'MODEL_DECISION'
                ? 'triage'
                : null
      const model = ROLES[(String(event.role) + '_ID') as keyof typeof ROLES]
      if (
        !stage ||
        !model ||
        event.pricedModel !== model ||
        event.requestedModel !== model ||
        event.scope !== 'sources' ||
        (secondary &&
          stage !== 'review' &&
          stage !== 'primary8000' &&
          stage !== 'repair8000')
      )
        throw new Error('Unrecognized comparison charge.')
      samples[stage].push(Number(event.chargedMicros))
    }
  }
  function measured(values: number[]) {
    const count = values.length
    const chargedMicros = values.reduce((n, x) => n + x, 0)
    return {
      count,
      chargedMicros,
      meanMicros: count ? chargedMicros / count : null,
      minimumMicros: count ? Math.min(...values) : null,
      maximumMicros: count ? Math.max(...values) : null,
    }
  }
  return {
    runs: runs.map((r) => r.name),
    itemMicros: item,
    wholeDocumentMicros: document,
    units: {
      triage: measured(samples.triage),
      standard: measured(samples.standard),
      primary: measured(samples.primary),
      review: measured(samples.review),
      primary8000: measured(samples.primary8000),
      repair8000: measured(samples.repair8000),
    },
  }
}

type Prices = ReturnType<typeof observedPrices>['units']
function scenarios(items: number, units: Prices) {
  const total = (...roles: Array<keyof Prices>) =>
    roles.some((role) => units[role].meanMicros === null)
      ? null
      : Math.ceil(
          items * roles.reduce((n, role) => n + units[role].meanMicros!, 0),
        )
  return items === 0
    ? null
    : {
        items,
        triageOnlyMicros: total('triage'),
        standardPlusReviewMicros: total('triage', 'standard', 'review'),
        primaryPlusReviewMicros: total('triage', 'primary', 'review'),
        experiment8000PlusReviewMicros: total(
          'triage',
          'primary8000',
          'review',
        ),
      }
}

function initialCounts() {
  return {
    listings: 0,
    incompleteListings: 0,
    entries: 0,
    selected: 0,
    undated: 0,
    pages: 0,
    pending: 0,
    blocked: 0,
    partial: 0,
    legacySnapshots: 0,
    staleSnapshots: 0,
    read: 0,
    heldItems: 0,
    readyItems: 0,
    archiveOnlyItems: 0,
    waitingForCompleteRead: 0,
    unreadablePages: 0,
    ocrPages: 0,
    uniqueReadyItems: 0,
    changedItems: 0,
    explicitlyDatedItems: 0,
    sevenDays: 0,
    thirtyDays: 0,
  }
}

type Counts = ReturnType<typeof initialCounts>
export function launchListings() {
  return new Map(
    candidateSources.flatMap((source) =>
      listingInfo(source).map(
        (info) =>
          [
            info.listingKey,
            { ...info, parish: source.jurisdictionSlug },
          ] as const,
      ),
    ),
  )
}
// Print the selected endpoints and schedule before an operator creates any jobs.
export function launchPlan() {
  const byParish = new Map<
    string,
    {
      parish: string
      sources: number
      listings: number
      sixHourly: number
      daily: number
    }
  >()
  let listingCount = 0
  const sources = candidateSources.map((source) => {
    const checks = listingInfo(source).map(
      ({ listingKey, label, intervalMs }) => ({
        listingKey,
        label,
        hours: intervalMs / 3_600_000,
      }),
    )
    listingCount += checks.length
    let row = byParish.get(source.jurisdictionSlug)
    if (!row) {
      row = {
        parish: source.jurisdictionSlug,
        sources: 0,
        listings: 0,
        sixHourly: 0,
        daily: 0,
      }
      byParish.set(source.jurisdictionSlug, row)
    }
    row.sources++
    row.listings += checks.length
    for (const c of checks) {
      if (c.hours === 6) row.sixHourly++
      else if (c.hours === 24) row.daily++
    }
    return {
      parish: source.jurisdictionSlug,
      slug: source.slug,
      name: source.name,
      publicPage: source.rootUrl,
      category: source.category,
      checks,
    }
  })
  return {
    readerVersion: READER_VERSION,
    scopeHash: digest(JSON.stringify(sources)),
    sourceCount: sources.length,
    listingCount,
    jurisdictions: [...byParish.values()],
    sources,
  }
}
type Scope = ReturnType<typeof launchListings>
function inventory(
  dir: string,
  previous?: Set<string>,
  excludeStale = false,
  scope?: Scope,
  policy?: Pick<BackfillPolicy, 'includeUndated' | 'includeContext' | 'windowDays'>,
) {
  const files = readdirSync(join(dir, 'listings'))
    .filter((f) => f.endsWith('.json'))
    .sort()
  const missing = new Set(scope?.keys())
  const seen = new Set<string>()
  const listings = new Set<string>()
  const sources = new Map<string, { parish: string; counts: Counts }>()
  const evidenceDates = new Map<string, { counts: Counts; date?: string }>()
  const readCache = createReadCache()
  let day = ''
  for (const file of files) {
    const expected = scope?.get(file.slice(0, -5))
    if (scope && !expected) continue
    const listing = JSON.parse(
      readFileSync(join(dir, 'listings', file), 'utf8'),
    ) as Listing
    if (
      expected &&
      (expected.listingKey !== listing.listingKey ||
        expected.sourceSlug !== listing.sourceSlug ||
        expected.label !== listing.label ||
        expected.parish !== listing.parish)
    )
      continue
    missing.delete(listing.listingKey)
    const { sourceSlug, parish, listingKey, asOfDay, readerVersion } = listing
    if (!day) day = asOfDay
    if (
      !validDay(day) ||
      day !== asOfDay ||
      readerVersion !== READER_VERSION ||
      !sourceSlug ||
      !parish ||
      !listingKey ||
      listings.has(listingKey) ||
      !/^[a-z0-9-]+$/.test(sourceSlug)
    )
      invalid()
    listings.add(listingKey)
    const source = sources.get(sourceSlug) ?? {
      parish,
      counts: initialCounts(),
    }
    if (source.parish !== parish) invalid()
    sources.set(sourceSlug, source)
    const { counts } = source
    counts.listings++
    if (listing.incomplete) counts.incompleteListings++
    counts.entries += listing.entries.length
    for (const entry of listing.entries) {
      if (entry.selection === 'undated') counts.undated++
      if (entry.status === 'excluded') continue
      counts.selected++
      if (entry.status === 'pending' || entry.status === 'blocked') {
        counts[entry.status]++
        continue
      }
      const sha = entry.file?.digest
      const legacy =
        entry.reading === sha + '-' + sourceSlug + '-' + readerVersion + '.json'
      if (legacy) counts.legacySnapshots++
      if (
        !isHexSha256(sha) ||
        !entry.reading ||
        (!legacy &&
          entry.reading !==
            snapshotName(
              sha,
              sourceSlug,
              entry.title,
              entry.file?.contentType ?? '',
            )) ||
        !['partial', 'read'].includes(entry.status)
      )
        invalid()
      let snapshot: PacketReading
      try {
        const packet = readEntry({ entry, listing, dir }, readCache)
        if (!packet) invalid()
        snapshot = packet
      } catch {
        if (!excludeStale) invalid()
        counts.staleSnapshots++
        continue
      }
      const ready = snapshot.items.filter((item) => item.status === 'ready')
      counts.pages += snapshot.pages.length
      const complete = completeForReview(snapshot, sourceSlug, entry.recordKind)
      counts[complete ? 'read' : 'partial']++
      counts.unreadablePages += entry.blockedPages ?? 0
      counts.ocrPages += entry.ocr ?? 0
      if (complete) counts.archiveOnlyItems += snapshot.items.length - ready.length
      else counts.heldItems += snapshot.items.length - ready.length
      counts.readyItems += ready.length
      if (!complete) {
        counts.waitingForCompleteRead += ready.length
        continue
      }
      let effectiveSelection = entry.selection
      if (
        sourceSlug === 'lafayette-upcoming' &&
        !entry.meetingDay &&
        snapshot.pages.length <= 24
      ) {
        const meetingDay = combinedMeetingDay(snapshot.pages)
        if (meetingDay) {
          effectiveSelection = selectForBackfill(
            { ...entry, meetingDay },
            asOfDay,
            entry.selection === 'unresolved',
            { windowDays: policy?.windowDays ?? listing.backfillWindowDays },
          )
        }
      }
      if (!isPaidExtractionSelection(effectiveSelection, policy)) {
        counts.archiveOnlyItems += ready.length
        continue
      }
      // A publishedDate can be an inferred meeting date. Only explicit
      // posting and revision fields count as observed incoming documents.
      const date = [entry.postedDay, entry.revisedDay]
        .filter(validDay)
        .filter((d) => d <= day)
        .sort()
        .at(-1)
      for (const item of ready) {
        if (!item.fingerprint) invalid()
        // Same evidence dependencies as a model request. No document hash,
        // version key or item number that would charge for a PDF re-export.
        const key = digest(
          JSON.stringify([
            sourceSlug,
            parish,
            entry.url,
            entry.title,
            entry.postedDay ?? entry.publishedDate ?? null,
            entry.recordKind ?? null,
            readerVersion,
            effectiveSelection === 'unresolved',
            item.fingerprint,
            item.digest,
            primaryEvidence(item),
          ]),
        )
        const prior = evidenceDates.get(key)
        if (!prior || (date && (!prior.date || date > prior.date)))
          evidenceDates.set(key, { counts, date })
        seen.add(key)
      }
    }
  }
  if (!day) invalid()
  const week = daysFrom(day, -6),
    month = daysFrom(day, -29)
  for (const [id, { counts, date }] of evidenceDates) {
    counts.uniqueReadyItems++
    if (!previous?.has(id)) counts.changedItems++
    if (!date) continue
    counts.explicitlyDatedItems++
    if (date >= week) counts.sevenDays++
    if (date >= month) counts.thirtyDays++
  }
  return { day, seen, sources, missing: [...missing].sort() }
}

export function forecast(
  dir: string,
  runs: PriorRun[],
  previousDir?: string,
  excludeStale = false,
  scope?: Scope,
  policy?: Pick<BackfillPolicy, 'includeUndated' | 'includeContext'>,
) {
  const prices = observedPrices(runs)
  const previous = previousDir
    ? inventory(previousDir, undefined, excludeStale, scope, policy)
    : undefined
  const { day, sources, missing } = inventory(
    dir,
    previous?.seen,
    excludeStale,
    scope,
    policy,
  )
  if (previous && previous.day >= day)
    throw new Error('The previous inventory must be from an earlier day.')
  const total = initialCounts()
  const parishes = new Map<string, Counts>()
  const bySource = []
  const report = (counts: Counts) => ({
    ...counts,
    changedItems: previous ? counts.changedItems : null,
    allReady: scenarios(counts.uniqueReadyItems, prices.units),
    changedSincePrior: previous
      ? scenarios(counts.changedItems, prices.units)
      : null,
    postedOrRevisedLast7: scenarios(counts.sevenDays, prices.units),
    postedOrRevisedLast30: scenarios(counts.thirtyDays, prices.units),
  })
  for (const [sourceSlug, { parish, counts }] of sources) {
    const group = parishes.get(parish) ?? initialCounts()
    for (const key of Object.keys(total) as Array<keyof Counts>) {
      group[key] += counts[key]
      total[key] += counts[key]
    }
    parishes.set(parish, group)
    bySource.push({ sourceSlug, parish, ...report(counts) })
  }
  return {
    asOfDay: day,
    previousDay: previous?.day ?? null,
    missingListings: missing,
    scopedToLaunch: !!scope,
    readerVersion: READER_VERSION,
    prices,
    notes: [
      ...(scope
        ? [
            'Only the named launch listings count. Partial reads remain visible and have no model charge in the forecast. Missing or renamed listings have no price.',
          ]
        : []),
      'Undated and older context archive records are kept inspect-only (archive_only) and excluded from paid extraction scenarios unless explicitly opted in.',
      'Amounts are in millionths of a US dollar. The scenarios apply mean observed per-call charges to unique ready items. They are neither hard limits nor a funded allowance.',
      'Each extraction scenario includes one triage, one extraction and one independent review. The 8,000-token experiment is separate from the normal primary route. A missing measurement is null.',
      'Counts cover only saved listings. Stale snapshots, unread files, held items, OCR, provider failures, repairs and additional reviews are unpriced. No discount assumes a cached reply.',
      'Legacy snapshot names omit the title and content type. Refresh those listings before using the totals for a funding decision.',
      'Date windows use explicit posting or revision dates only. They describe the observed files and cannot establish future volume. A previous snapshot tests inventory change only.',
    ],
    total: report(total),
    parishes: Array.from(parishes, ([parish, counts]) => ({
      parish,
      ...report(counts),
    })),
    sources: bySource,
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      plan: { type: 'boolean' },
      dir: { type: 'string' },
      previous: { type: 'string' },
      models: { type: 'string' },
      'exclude-stale': { type: 'boolean' },
      'include-undated': { type: 'boolean' },
      'include-context': { type: 'boolean' },
      sources: { type: 'boolean' },
    },
  })
  if (values.plan) {
    if (
      values.dir ||
      values.previous ||
      values.models ||
      values['exclude-stale'] ||
      values['include-undated'] ||
      values['include-context']
    )
      throw new Error('Run the separate forecast command for saved records.')
    const { sources, ...summary } = launchPlan()
    console.log(
      JSON.stringify(
        { ...summary, ...(values.sources && { sources }) },
        null,
        2,
      ),
    )
  } else {
    if (!values.dir)
      throw new Error('Pass --dir for a local v2 manifest directory.')
    const result = forecast(
      values.dir,
      readRuns(values.models),
      values.previous,
      values['exclude-stale'],
      launchListings(),
      {
        includeUndated: Boolean(values['include-undated']),
        includeContext: Boolean(values['include-context']),
      },
    )
    console.log(
      JSON.stringify(
        { ...result, sources: values.sources ? result.sources : undefined },
        null,
        2,
      ),
    )
  }
}
