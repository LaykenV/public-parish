// Offline only. No client, environment credentials, database or network.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import sample from '../evals/parish-sample.json'
import { chicagoDay, isCalendarDay } from '../src/lib/chicago-day'
import { hash, PRIVATE_FILE } from './v2-evidence'
import {
  countTrial,
  scoreTrial,
  standaloneResults,
} from './v2-service-journeys'
import type { Scored } from './v2-service-journeys'
import {
  amount,
  day,
  digest,
  emptyLedger,
  frozenTargets,
  hour,
  instant,
  monthOf,
  monthStart,
  nextMonth,
  parishes,
  parishSet,
  proved,
  sampleDigest,
  scenarios,
  text,
  topics,
} from './v2-service-ledger'
import type { Channel, Proof, ServiceLedger, Target } from './v2-service-ledger'

// --- Metrics accumulator ---

const countKeys = [
  'targets',
  'sampleTargets',
  'extras',
  'notices',
  'unknownPosting',
  'unknownDeadline',
  'lateAgency',
  'unknownObservation',
  'unknownConfirmation',
  'failedConfirmations',
  'simulated',
  'historical',
  'lostBaseline',
  'falseJoins',
  'unsupported',
  'reviewHolds',
  'unavailable',
  'failedOutcomeChecks',
  'duplicateSends',
  'staleAlerts',
  'forbiddenSends',
  'missedAlerts',
  'staleGaps',
  'attempts',
  'failedAttempts',
  'ocrAttempts',
  'costMicros',
  'failedCostMicros',
  'ocrCostMicros',
  'ownerMinutes',
  'unpricedAttempts',
] as const
const ratioKeys = [
  'postingTimes',
  'postingToObservationMs',
  'observationToConfirmationMs',
  'confirmationToVisibilityMs',
  'sampleEvidence',
  'baselineComplete',
  'candidateComplete',
  'baselineTimely',
  'candidateTimely',
  'baselineOutcomes',
  'candidateOutcomes',
  'baselineFindable',
  'candidateFindable',
  'baselineFollow',
  'candidateFollow',
  'confirmed',
  'phone',
  'ask',
  'follow',
  'journeys',
  ...topics,
  'changes',
  'within12h',
  'advance24h',
  'timely',
  'beforeDeadline',
  'nextDayChecks',
  'verified24h',
  'response24h',
  'unknownControls',
  'distinctControls',
  'instant',
  'weekly',
  'blockedInstant',
  'blockedWeekly',
  'corrections',
  'intervals',
  'channels',
  'accounts',
] as const
type Count = (typeof countKeys)[number]
type Ratio = (typeof ratioKeys)[number]
type Fraction = { numerator: number; denominator: number }
export type Metrics = Record<Count, number> &
  Record<Ratio, Fraction> & { ownerHours: number }

function metrics(): Metrics {
  const row = { ownerHours: 0 } as Metrics
  for (const k of countKeys) row[k] = 0
  for (const k of ratioKeys) row[k] = { numerator: 0, denominator: 0 }
  return row
}
const parishMetrics = () =>
  Object.fromEntries(parishes.map((p) => [p, metrics()]))

type Meter = {
  add: (key: Count, delta?: number) => void
  measure: (key: Ratio, success: boolean | number, denominator?: number) => void
}

function makeReport(savedArtifacts?: ReadonlySet<string>) {
  const blockers = new Set<string>()
  const totals = metrics()
  const byParish = parishMetrics()
  const byMonth: Record<
    string,
    { totals: Metrics; byParish: Record<string, Metrics> }
  > = {}
  const meters = new Map<string, Meter>()
  const isProved = (proof?: Proof, live = false) =>
    proved(proof, live) &&
    (!savedArtifacts || savedArtifacts.has(proof!.artifact))

  function at(parish: string, month: string): Meter {
    const cacheKey = parish + '\0' + month
    let meter = meters.get(cacheKey)
    if (meter) return meter
    if (!parishSet.has(parish) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new Error('Unknown parish or month.')
    const group = (byMonth[month] ??= {
      totals: metrics(),
      byParish: parishMetrics(),
    })
    const rows = [
      totals,
      byParish[parish],
      group.totals,
      group.byParish[parish],
    ]
    meter = {
      add(key: Count, delta = 1) {
        for (const row of rows) {
          row[key] += delta
          if (key === 'ownerMinutes') row.ownerHours = row.ownerMinutes / 60
          if (!Number.isSafeInteger(row[key]))
            throw new Error('Invalid count or cost.')
        }
      },
      measure(key: Ratio, success: boolean | number, denominator = 1) {
        const inc = Number(success)
        for (const row of rows) {
          row[key].numerator += inc
          row[key].denominator += denominator
        }
      },
    }
    meters.set(cacheKey, meter)
    return meter
  }
  return {
    at,
    isProved,
    totals,
    byParish,
    byMonth,
    blockers,
    results: new Map<string, number>(),
  }
}
export type Report = ReturnType<typeof makeReport>

// --- Controls & synthetic previews ---

function scoreControls(
  ledger: ServiceLedger,
  all: Map<string, Scored>,
  now: number,
  report: Report,
) {
  const { blockers, at } = report
  const start = ledger.startMonth ? monthStart(ledger.startMonth) : Infinity
  for (const test of ledger.controls) {
    const row = all.get(test.id)
    const other = all.get(test.otherId)
    const ms = instant(test.at)
    if (
      !row ||
      !other ||
      !(ms <= now) ||
      row.target.matter === other.target.matter
    )
      throw new Error('Invalid control pair or date.')
    const meter = at(row.target.parish, monthOf(ms))
    const trace =
      report.isProved(test.proof, true) &&
      ms >= start &&
      ms >= row.candidate.visible &&
      ms >= other.candidate.visible
    const unknown =
      trace &&
      text(test.question) &&
      text(test.missingRecord) &&
      test.answer === 'unknown'
    const distinct =
      trace &&
      test.displayedMatter === row.target.matter &&
      test.otherDisplayedMatter === other.target.matter
    meter.measure('unknownControls', unknown)
    meter.measure('distinctControls', distinct)
    if (!unknown) {
      if (test.answer !== 'unknown') meter.add('unsupported')
      blockers.add(test.id + ': unsupported or missing Ask control')
    }
    if (!distinct) {
      if (trace) meter.add('falseJoins')
      blockers.add(test.id + ': failed separate-matter control')
    }
  }

  const sent = new Set<string>()
  const tested = new Set<string>()
  const seen = new Set<string>()
  const runs = [...ledger.previews].sort(
    (a, b) => instant(a.at) - instant(b.at),
  )
  for (const run of runs) {
    const row = all.get(run.id)
    const ms = instant(run.at)
    const { timing, reader, sends } = run
    if (
      !row ||
      !(ms <= now) ||
      !Number.isSafeInteger(reader) ||
      reader < 1 ||
      !['instant', 'weekly'].includes(timing) ||
      !Array.isArray(sends) ||
      !['verified', 'suppressed', 'noCorrections'].includes(run.consent) ||
      !['shadow', 'replay'].includes(run.origin)
    )
      throw new Error('Invalid synthetic preview.')
    const { candidate, target: t, deadline } = row
    const instantRun = timing === 'instant'
    const meter = at(t.parish, monthOf(ms))
    const event = t.corrects ?? t.id
    const key = (e: string, revision: string) =>
      JSON.stringify([reader, timing, e, revision])
    const earlier = sent.has(key(event, t.id))
    const today = chicagoDay(ms)
    const expired = t.kind === 'notice' && !(ms < deadline)
    const stale =
      expired ||
      ms - candidate.confirmedAt > (instantRun ? 2 * hour : 7 * day) ||
      (instantRun &&
        Number.isFinite(row.posted) &&
        Date.parse(today) - Date.parse(chicagoDay(row.posted)) > 14 * day)
    const proof = JSON.stringify([run.proof?.artifact, run.proof?.locator])
    const valid =
      report.isProved(run.proof, true) &&
      !seen.has(proof) &&
      candidate.found &&
      report.isProved(row.trial?.candidate?.proof, true) &&
      candidate.observed >= start &&
      ms >= candidate.visible &&
      (instantRun || new Date(today + 'T00:00:00Z').getUTCDay() === 1)
    seen.add(proof)
    let scenario: (typeof scenarios)[number] = t.corrects
      ? 'correction'
      : 'eligible'
    if (stale) scenario = 'stale'
    else if (run.origin === 'replay') scenario = 'replay'
    else if (run.consent === 'suppressed') scenario = 'suppressed'
    else if (t.corrects && run.consent === 'noCorrections')
      scenario = 'declined'
    else if (earlier) scenario = 'repeated'
    const shouldSend = scenario === 'eligible' || scenario === 'correction'
    const delivered =
      sends.length === 1 &&
      sends[0].event === event &&
      sends[0].revision === t.id
    const ok = valid && (shouldSend ? delivered : sends.length === 0)
    meter.measure(
      shouldSend ? timing : instantRun ? 'blockedInstant' : 'blockedWeekly',
      ok,
    )
    if (shouldSend && !delivered) meter.add('missedAlerts')
    if (!shouldSend) meter.add('forbiddenSends', sends.length)
    if (stale) meter.add('staleAlerts', sends.length)
    for (const unit of sends) {
      const k = key(unit.event, unit.revision)
      if (sent.has(k)) meter.add('duplicateSends')
      sent.add(k)
    }
    if (!ok)
      blockers.add(`${run.id} / ${timing}: failed ${scenario} preview`)
    else if (
      [
        stale,
        run.origin === 'replay',
        run.consent === 'suppressed',
        !!t.corrects && run.consent === 'noCorrections',
        earlier,
      ].filter(Boolean).length <= 1
    )
      tested.add(`${timing}/${scenario}`)
  }
  for (const timing of ['instant', 'weekly'])
    for (const name of scenarios)
      if (!tested.has(`${timing}/${name}`))
        blockers.add(`${timing}: missing ${name} control`)
}

// --- Channel monitoring & monthly cost reconciliation ---

export function intervals(
  start: number,
  end: number,
  times: number[],
  hours: number,
) {
  const width = hours * hour
  const expected = Math.floor((end - start) / width)
  const slots = new Set<number>()
  let previous = start
  let gaps = 0
  let longest = 0
  function visit(at: number) {
    const gap = at - previous
    if (gap > width) gaps++
    if (gap > longest) longest = gap
    previous = at
  }
  for (const at of times) {
    if (at >= end) break
    if (at < start) {
      previous = at
      continue
    }
    visit(at)
    const slot = Math.floor((at - start) / width)
    if (slot < expected) slots.add(slot)
  }
  visit(end)
  return { expected, covered: slots.size, gaps, longestHours: longest / hour }
}

const channelKey = (c: Omit<Channel, 'id'>) => `${c.parish}\0${c.body}\0${c.kind}`
const VALID_OPS = new Set(['check', 'ocr', 'model', 'review', 'other'])
const VALID_RESULTS = new Set(['complete', 'partial', 'failed'])

function scoreMonitor(
  ledger: ServiceLedger,
  targets: Target[],
  now: number,
  report: Report,
) {
  const { blockers, at } = report
  const channels = new Map<string, Channel>()
  const checks = new Map<string, number[]>()
  for (const c of ledger.channels) {
    if (
      !text(c.id) ||
      channels.has(c.id) ||
      !parishSet.has(c.parish) ||
      !text(c.body) ||
      !['notice', 'daily'].includes(c.kind)
    )
      throw new Error('Invalid or duplicate channel.')
    channels.set(c.id, c)
    checks.set(c.id, [])
  }
  const planned = new Set(ledger.channels.map(channelKey))
  let covered = true
  for (const t of targets) {
    const kind = t.kind === 'notice' ? 'notice' : 'daily'
    if (!planned.has(channelKey({ ...t, kind }))) {
      blockers.add(`${t.parish} / ${t.body} / ${kind}: missing channel`)
      covered = false
    }
  }

  const attempts = new Set<string>()
  const sources = new Set<string>()
  for (const a of ledger.attempts) {
    const channel = channels.get(a.channel)
    const ms = instant(a.at)
    if (
      !channel ||
      !text(a.id) ||
      attempts.has(a.id) ||
      !Number.isFinite(ms) ||
      ms > now ||
      !VALID_OPS.has(a.operation) ||
      !VALID_RESULTS.has(a.result)
    )
      throw new Error('Invalid, future or duplicate attempt.')
    attempts.add(a.id)
    const month = monthOf(ms)
    const meter = at(channel.parish, month)
    const key = `${a.proof?.artifact ?? ''}\0${a.proof?.locator ?? ''}`
    const recorded = report.isProved(a.proof, true) && !sources.has(key)
    sources.add(key)
    if (!recorded || !ledger.startMonth || month < ledger.startMonth) {
      if (a.proof?.mode === 'simulated') meter.add('simulated')
      blockers.add(
        channel.id + ': missing, reused or out-of-run attempt evidence',
      )
    }
    meter.add('attempts')
    if (a.result !== 'complete') meter.add('failedAttempts')
    if (a.operation === 'ocr') meter.add('ocrAttempts')
    if (amount(a.costMicros)) {
      meter.add('costMicros', a.costMicros)
      if (a.result !== 'complete') meter.add('failedCostMicros', a.costMicros)
      if (a.operation === 'ocr') meter.add('ocrCostMicros', a.costMicros)
    } else {
      meter.add('unpricedAttempts')
      blockers.add(channel.id + ': missing attempt cost')
    }
    if (amount(a.ownerMinutes)) meter.add('ownerMinutes', a.ownerMinutes)
    else blockers.add(channel.id + ': missing owner minutes')
    if (recorded && a.operation === 'check' && a.result === 'complete')
      checks.get(channel.id)!.push(ms)
  }
  for (const times of checks.values()) times.sort((a, b) => a - b)

  const audits: Array<
    Channel & ReturnType<typeof intervals> & { month: string }
  > = []
  const fullMonths: string[] = []
  const accounts = new Map(ledger.accounts.map((a) => [a.month, a]))
  const first = ledger.startMonth
  if (
    accounts.size !== ledger.accounts.length ||
    [...accounts.keys()].some(
      (m) => !first || m < first || monthStart(nextMonth(m)) > now,
    )
  )
    throw new Error('Duplicate account or invalid closing month.')
  if (!first) return { fullMonths, audits }
  if (monthStart(first) > now)
    throw new Error('Monitoring starts in the future.')
  for (let month = first; monthStart(month) < now; month = nextMonth(month)) {
    const start = monthStart(month)
    const stop = monthStart(nextMonth(month))
    const end = Math.min(stop, now)
    let complete = covered
    for (const c of channels.values()) {
      const result = intervals(
        start,
        end,
        checks.get(c.id)!,
        c.kind === 'notice' ? 6 : 24,
      )
      const meter = at(c.parish, month)
      const fresh = !result.gaps && result.covered === result.expected
      meter.measure('intervals', result.covered, result.expected)
      meter.add('staleGaps', result.gaps)
      meter.measure('channels', fresh)
      audits.push({ ...c, month, ...result })
      if (!fresh) {
        complete = false
        blockers.add(`${month} / ${c.id}: stale interval`)
      }
    }
    if (stop > now) continue
    const account = accounts.get(month)
    const closed = instant(account?.closedAt)
    let authorized = 0
    for (const p of parishes) {
      const meter = at(p, month)
      const row = report.byMonth[month].byParish[p]
      const actual = account?.parishes[p]
      const reconciled =
        !!actual &&
        report.isProved(account.proof, true) &&
        closed >= stop &&
        closed <= now &&
        amount(actual.limitMicros) &&
        row.costMicros <= actual.limitMicros &&
        row.attempts > 0 &&
        !row.unpricedAttempts &&
        actual.attempts === row.attempts &&
        actual.costMicros === row.costMicros &&
        actual.ownerMinutes === row.ownerMinutes
      meter.measure('accounts', reconciled)
      if (reconciled) authorized += actual.limitMicros
      else {
        complete = false
        blockers.add(`${month} / ${p}: unreconciled workload or parish limit`)
      }
    }
    if (
      !account ||
      !amount(account.fundedMicros) ||
      authorized > account.fundedMicros ||
      !amount(account.ownerMinutesLimit) ||
      report.byMonth[month].totals.ownerMinutes > account.ownerMinutesLimit
    ) {
      complete = false
      blockers.add(month + ': missing or exceeded funding or owner limit')
    }
    if (complete) fullMonths.push(month)
  }
  return { fullMonths, audits }
}

// --- Service scorecard & retrieval diagnostic ---

const pinnedSampleDigest = hash(JSON.stringify(sample, null, 2) + '\n')

function validateTargets(ledger: ServiceLedger) {
  if (ledger.sampleDigest !== sampleDigest || pinnedSampleDigest !== sampleDigest)
    throw new Error('Changed parish sample.')
  const targets = [...frozenTargets, ...ledger.extra]
  const ids = new Set<string>()
  const citations = new Set<string>()
  for (const t of targets) {
    const key = `${t.parish}\0${t.sha256}\0${t.locator}\0${t.stage}`
    if (
      !text(t.id) ||
      ids.has(t.id) ||
      citations.has(key) ||
      !parishSet.has(t.parish) ||
      !isCalendarDay(t.date) ||
      !digest(t.sha256) ||
      ![t.body, t.stage, t.matter, t.locator, t.quote].every(text) ||
      !/^https?:\/\//.test(t.url) ||
      !['notice', 'result', 'other'].includes(t.kind) ||
      !Array.isArray(t.topics) ||
      new Set(t.topics).size !== t.topics.length ||
      t.topics.some((topic) => !topics.includes(topic)) ||
      (t.postedAt !== undefined &&
        !Number.isFinite(instant(t.postedAt, true))) ||
      (t.stage === 'correction') !== text(t.corrects)
    )
      throw new Error('Invalid or duplicate target.')
    if (
      t.topics.includes('stateEffect') &&
      (t.topics.length !== 1 ||
        t.stateEffect?.parish !== t.parish ||
        !text(t.stateEffect.locator) ||
        !text(t.stateEffect.quote))
    )
      throw new Error('State effect needs a separate, cited parish match.')
    ids.add(t.id)
    citations.add(key)
  }
  const trials = new Map(ledger.trials.map((r) => [r.id, r]))
  if (
    trials.size !== ledger.trials.length ||
    ledger.trials.some((r) => !ids.has(r.id))
  )
    throw new Error('Duplicate trial or unknown target.')
  return targets.map((t) => ({ t, trial: trials.get(t.id) }))
}

function* references(ledger: ServiceLedger) {
  for (const group of [
    ledger.attempts,
    ledger.accounts,
    ledger.previews,
    ledger.controls,
  ])
    for (const row of group) if (row.proof) yield row.proof
  for (const t of ledger.trials)
    for (const p of [
      t.baseline?.proof,
      t.candidate?.proof,
      t.agency?.proof,
      t.outcome?.proof,
      t.investigation,
    ])
      if (p) yield p
}

export function artifactDigests(ledger: ServiceLedger) {
  const refs = new Set(ledger.extra.map((t) => t.sha256))
  for (const p of references(ledger)) refs.add(p.artifact)
  return [...refs].filter(digest)
}

export function scoreService(
  ledger: ServiceLedger,
  asOf: string,
  artifacts: Iterable<Uint8Array> = [],
) {
  const now = instant(asOf)
  if (!Number.isFinite(now))
    throw new Error('Pass an as-of instant with an explicit offset.')
  const start = ledger.startMonth ? monthStart(ledger.startMonth) : Infinity
  const wanted = artifactDigests(ledger)
  const saved = new Set<string>()
  for (const bytes of artifacts) if (bytes.length) saved.add(hash(bytes))
  const missingArtifacts = wanted.filter((id) => !saved.has(id))
  const report = makeReport(missingArtifacts.length ? saved : undefined)
  const { totals, byParish, byMonth, blockers } = report
  if (missingArtifacts.length)
    blockers.add('Missing or changed evidence files.')
  const targets = validateTargets(ledger)
  const traces = new Set<string>()
  const rows = targets.map(({ t, trial }, i) => {
    if (i >= frozenTargets.length && !saved.has(t.sha256))
      return scoreTrial({ ...t, postedAt: undefined }, undefined, now, report)
    for (const ref of [trial?.baseline?.proof, trial?.candidate?.proof]) {
      if (!ref) continue
      const key = `${ref.artifact}\0${ref.locator}`
      if (traces.has(key)) blockers.add(t.id + ': reused journey evidence')
      traces.add(key)
    }
    return scoreTrial(t, trial, now, report)
  })
  const all = new Map(rows.map((r) => [r.target.id, r]))
  rows.forEach((row, i) =>
    countTrial(row, i < frozenTargets.length, all, start, now, report),
  )
  standaloneResults(rows, start, report)
  scoreControls(ledger, all, now, report)
  const { fullMonths, audits } = scoreMonitor(
    ledger,
    rows.map((r) => r.target),
    now,
    report,
  )
  if (!fullMonths.length)
    blockers.add('No full observed Chicago month with reconciled costs.')
  if (totals.candidateComplete.numerator <= totals.baselineComplete.numerator)
    blockers.add('No increase in complete journeys on the frozen sample.')
  for (const p of parishes) {
    const m = byParish[p]
    for (const k of [
      ...topics,
      'changes',
      'unknownControls',
      'distinctControls',
      'instant',
      'weekly',
    ] as const)
      if (!m[k].numerator) blockers.add(`${p}: missing ${k} evidence`)
    for (const month of fullMonths) {
      const live = byMonth[month].byParish[p]
      if (
        !live.timely.denominator ||
        !live.advance24h.denominator ||
        !live.beforeDeadline.numerator ||
        !live.nextDayChecks.numerator ||
        !live.verified24h.numerator
      )
        blockers.add(
          `${month} / ${p}: missing live notice or verified result`,
        )
      for (const key of ['timely', 'advance24h'] as const) {
        const { numerator, denominator } = live[key]
        if (numerator * 100 < denominator * 95)
          blockers.add(`${month} / ${p}: below 95% ${key}`)
      }
    }
  }
  const coverage = Object.fromEntries(
    topics.map((topic) => [
      topic,
      {
        sampled: parishes.filter((p) =>
          frozenTargets.some((t) => t.parish === p && t.topics.includes(topic)),
        ).length,
        numerator: parishes.filter((p) => byParish[p][topic].numerator > 0)
          .length,
        denominator: parishes.length,
      },
    ]),
  )
  return {
    schemaVersion: 1 as const,
    sampleDigest,
    asOf,
    pass: blockers.size === 0,
    blockers: [...blockers],
    fullMonths: missingArtifacts.length ? [] : fullMonths,
    artifacts: {
      numerator: wanted.length - missingArtifacts.length,
      denominator: wanted.length,
      missing: missingArtifacts,
    },
    coverage,
    totals,
    byParish,
    byMonth,
    channels: audits,
  }
}

type Assessment = {
  sampleDigest: string
  day: string
  rows: Array<
    Pick<Target, 'parish' | 'date' | 'id' | 'stage'> & {
      baseline: { preciseCitation: boolean }
      scores: {
        version?: string
        usable: boolean
        pinned: boolean
        evidence?: { page: boolean; full: boolean }
      }[]
    }
  >
}
export function retrievalOnly(input: Assessment) {
  const rows = new Map(input.rows.map((r) => [r.id, r]))
  if (
    input.sampleDigest !== sampleDigest ||
    !isCalendarDay(input.day) ||
    input.rows.length !== frozenTargets.length ||
    rows.size !== input.rows.length
  )
    throw new Error('Incompatible assessment.')
  let discovered = 0
  let quote = 0
  let full = 0
  let baselineCitation = 0
  for (const t of frozenTargets) {
    const r = rows.get(t.id)
    if (!r || r.parish !== t.parish || r.date !== t.date || r.stage !== t.stage)
      throw new Error('Assessment row does not match the frozen target.')
    const pinned = r.scores.filter(
      (s) => s.pinned === true && s.version === t.sha256,
    )
    if (r.scores.some((s) => s.usable === true)) discovered++
    if (pinned.some((s) => s.evidence?.page === true)) quote++
    if (pinned.some((s) => s.evidence?.full === true)) full++
    if (r.baseline.preciseCitation === true) baselineCitation++
  }
  return {
    day: input.day,
    targets: rows.size,
    discovered,
    quote,
    full,
    baselineCitation,
  }
}

// --- CLI ---

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      ledger: { type: 'string' },
      artifacts: { type: 'string' },
      assessment: { type: 'string' },
      'as-of': { type: 'string' },
      out: { type: 'string' },
      'require-pass': { type: 'boolean' },
    },
  })
  if (hash(readFileSync('evals/parish-sample.json')) !== sampleDigest)
    throw new Error('Changed parish sample.')
  const asOf = values['as-of'] ?? new Date().toISOString()
  if (instant(asOf) > Date.now())
    throw new Error('An as-of time cannot be in the future.')
  const ledger = values.ledger
    ? JSON.parse(readFileSync(values.ledger, 'utf8'))
    : emptyLedger()
  function* evidence() {
    if (!values.ledger) return
    const dir = values.artifacts ?? join(dirname(values.ledger), 'artifacts')
    for (const id of artifactDigests(ledger)) {
      const file = join(dir, id)
      if (existsSync(file)) yield readFileSync(file)
    }
  }
  const report = scoreService(ledger, asOf, evidence())
  const demo = join(
    homedir(),
    '.cache/public-parish-v2/run/assessment-03.json',
  )
  const assessment =
    values.assessment ?? (!values.ledger && existsSync(demo) ? demo : undefined)
  const json =
    JSON.stringify(
      {
        ...report,
        retrievalOnly: assessment
          ? retrievalOnly(JSON.parse(readFileSync(assessment, 'utf8')))
          : undefined,
      },
      null,
      2,
    ) + '\n'
  if (values.out) writeFileSync(values.out, json, PRIVATE_FILE)
  else process.stdout.write(json)
  if (values['require-pass'] && !report.pass) process.exitCode = 2
}
