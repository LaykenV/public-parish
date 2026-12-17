import { createHash } from 'node:crypto'
import sample from '../evals/parish-sample.json'
import { isCalendarDay } from '../src/lib/chicago-day'
import { controls } from './v2-service-controls'
import {
  countTrial,
  scoreTrial,
  standaloneResults,
} from './v2-service-journeys'
import {
  digest,
  frozenTargets,
  instant,
  monthStart,
  parishes,
  sampleDigest,
  text,
  topics,
} from './v2-service-ledger'
import { makeReport } from './v2-service-metrics'
import { monitor } from './v2-service-monitor'
import type { ServiceLedger, Target } from './v2-service-ledger'

function validateTargets(ledger: ServiceLedger) {
  const pinned = createHash('sha256')
    .update(JSON.stringify(sample, null, 2) + '\n')
    .digest('hex')
  if (ledger.sampleDigest !== sampleDigest || pinned !== sampleDigest)
    throw new Error('Changed parish sample.')
  const targets = [...frozenTargets, ...ledger.extra]
  const ids = new Set<string>()
  const citations = new Set<string>()
  for (const t of targets) {
    const key = JSON.stringify([t.parish, t.sha256, t.locator, t.stage])
    if (
      !text(t.id) ||
      ids.has(t.id) ||
      citations.has(key) ||
      !parishes.includes(t.parish) ||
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

// The CLI reads these files one at a time. A filename alone earns no credit.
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
  const report = makeReport()
  const { totals, byParish, byMonth, blockers } = report
  const wanted = artifactDigests(ledger)
  const saved = new Set<string>()
  for (const bytes of artifacts)
    if (bytes.length)
      saved.add(createHash('sha256').update(bytes).digest('hex'))
  const missingArtifacts = wanted.filter((id) => !saved.has(id))
  if (missingArtifacts.length) {
    blockers.add('Missing or changed evidence files.')
    // Leave the caller's ledger intact and retain every denominator and bill.
    ledger = structuredClone(ledger)
    for (const ref of references(ledger))
      if (digest(ref.artifact) && !saved.has(ref.artifact)) ref.artifact = ''
  }
  const targets = validateTargets(ledger)
  const traces = new Set<string>()
  const rows = targets.map(({ t, trial }, i) => {
    if (i >= frozenTargets.length && !saved.has(t.sha256))
      return scoreTrial({ ...t, postedAt: undefined }, undefined, now, report)
    for (const ref of [trial?.baseline?.proof, trial?.candidate?.proof]) {
      if (!ref) continue
      const key = JSON.stringify([ref.artifact, ref.locator])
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
  controls(ledger, all, now, report)
  const { fullMonths, audits } = monitor(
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
      if (!m[k].numerator) blockers.add(p + ': missing ' + k + ' evidence')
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
          month + ' / ' + p + ': missing live notice or verified result',
        )
      for (const key of ['timely', 'advance24h'] as const) {
        const { numerator, denominator } = live[key]
        if (numerator * 100 < denominator * 95)
          blockers.add(month + ' / ' + p + ': below 95% ' + key)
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

// Diagnostic only. A pinned packet, a retrieval check, or a prior citation
// cannot supply a posting clock, a verified decision or a resident journey.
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
  let discovered = 0,
    quote = 0,
    full = 0,
    baselineCitation = 0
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
