// @vitest-environment node
import { hash } from './v2-evidence'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  emptyLedger,
  frozenTargets,
  hour,
  instant,
  monthOf,
  monthStart,
  parishes,
  sampleDigest,
} from './v2-service-ledger'
import type {
  Account,
  Citation,
  Journey,
  Preview,
  Proof,
  ServiceLedger,
  Target,
  Trial,
} from './v2-service-ledger'
import { intervals, retrievalOnly, scoreService } from './v2-service'

const asOf = '2027-02-01T06:00:00Z'
const month = '2027-01'
const parish = parishes[0]
const files = (ledger: ServiceLedger) => [
  Buffer.from('test log'),
  ...ledger.extra.map((t) => Buffer.from(t.id)),
]
const score = (ledger: ServiceLedger) =>
  scoreService(ledger, asOf, files(ledger))
const sha = hash
const iso = (ms: number) => new Date(ms).toISOString()
const logDigest = sha('test log')
const proof = (locator: string, mode: Proof['mode'] = 'observed'): Proof => ({
  mode,
  artifact: logDigest,
  locator,
})

function citation(t: Target): Citation {
  return {
    parish: t.parish,
    matter: t.matter,
    stage: t.stage,
    sha256: t.sha256,
    locator: t.locator,
    effectLocator: t.stateEffect?.locator,
  }
}
function trace(
  t: Target,
  at: string,
  path: string,
  mode: Proof['mode'] = 'observed',
): Journey {
  const time = (minutes: number) => iso(Date.parse(at) + minutes * 60_000)
  return {
    proof: proof(t.id + path, mode),
    observedAt: time(1),
    confirmation: 'confirmed',
    confirmedAt: time(2),
    visibleAt: time(3),
    feed: citation(t),
    phone: {
      start: time(4),
      openedAt: time(4.5),
      source: citation(t),
      choseAt: time(5),
      action:
        t.stage === 'hearing' && t.date === '2027-01-11' ? 'open' : 'unknown',
    },
    ask: citation(t),
    follow: { matter: t.matter, confirmedAt: time(6) },
  }
}
function extra(p: string, stage: string, postedAt: string): Target {
  const id = p + '-' + stage
  return {
    id,
    parish: p,
    body: p + ' example school district',
    matter: p + '-plan',
    date: '2027-01-11',
    stage,
    kind: stage === 'hearing' ? 'notice' : 'result',
    topics: ['school'],
    url: 'https://example.invalid/' + id,
    sha256: sha(id),
    locator: 'page 2 / ' + stage,
    quote: 'Example school hearing',
    postedAt,
  }
}
const deadline = '2027-01-11T12:00:00-06:00'
const posted = '2027-01-08T12:00:00-06:00'
const accessible = '2027-01-11T12:20:00-06:00'
function addMonth(ledger: ServiceLedger, p: string) {
  const notice = extra(p, 'hearing', posted)
  const result = extra(p, 'withdrawn', accessible)
  const state: Target = {
    ...extra(p, 'order', accessible),
    body: 'Example state agency',
    matter: p + '-state',
    topics: ['stateEffect'],
    stateEffect: { parish: p, locator: 'p. 3', quote: 'Applies in ' + p },
  }
  const z = (t: Target): Trial => ({
    id: t.id,
    agency: { proof: proof(t.id + ' agency'), accessibleAt: t.postedAt },
    candidate: trace(t, t.postedAt!, 'candidate'),
  })
  ledger.extra.push(notice, result, state)
  ledger.trials.push(
    {
      ...z(notice),
      agency: { proof: proof(notice.id), deadlineAt: deadline },
      outcome: {
        proof: proof(result.id),
        checkedAt: '2027-01-11T12:21:00-06:00',
        status: 'available',
        accessibleAt: accessible,
        resultId: result.id,
      },
    },
    z(result),
    z(state),
  )
  const at = '2027-01-11T13:10:00-06:00'
  ledger.controls.push({
    id: result.id,
    proof: proof(p + ' unknown'),
    at,
    question: 'Was there a payment?',
    missingRecord: 'payment register',
    answer: 'unknown',
    otherId: state.id,
    displayedMatter: result.matter,
    otherDisplayedMatter: state.matter,
  })
  const correction = {
    ...extra(p, 'correction', '2027-01-11T12:50:00-06:00'),
    kind: 'other' as const,
    corrects: result.id,
  }
  if (p === parish) {
    const changed = z(correction)
    changed.candidate!.correction = {
      original: citation(result),
      onOriginalAt: at,
      before: 'first figure',
      after: 'corrected figure',
    }
    ledger.extra.push(correction)
    ledger.trials.push(changed)
  }
  for (const timing of ['instant', 'weekly'] as const) {
    const run = (opts: Partial<Preview>) =>
      ledger.previews.push({
        id: result.id,
        proof: proof('preview ' + ledger.previews.length),
        timing,
        at,
        reader: 1,
        consent: 'verified',
        origin: 'shadow',
        sends: [],
        ...opts,
      })
    run({ sends: [{ event: result.id, revision: result.id }] })
    if (p !== parish) continue
    run({ reader: 2, origin: 'replay' })
    run({ reader: 3, consent: 'suppressed' })
    run({})
    run({ reader: 4, at: '2027-01-25T13:10:00-06:00' })
    run({
      id: correction.id,
      sends: [{ event: result.id, revision: correction.id }],
    })
    run({ id: correction.id, reader: 5, consent: 'noCorrections' })
  }
}

// Synthetic unit-test inputs exercise the observed branch. They are never
// emitted by the CLI or used as a monitoring ledger.
let cachedComplete: ServiceLedger | undefined
function buildComplete() {
  const ledger = emptyLedger()
  ledger.startMonth = month
  const history = '2026-12-27T13:00:00Z'
  ledger.trials = frozenTargets.map((t, i) => ({
    id: t.id,
    agency: {
      proof: proof(t.id, 'historical'),
      unknownReason: 'Only a meeting day was printed.',
    },
    baseline: i
      ? {
          proof: proof(t.id + ' search', 'historical'),
          observedAt: history,
          confirmation: 'miss',
        }
      : trace(t, history, 'old', 'historical'),
    candidate: trace(t, history, 'new', 'historical'),
  }))
  for (const p of parishes) addMonth(ledger, p)
  const account: Account = {
    month,
    closedAt: asOf,
    proof: proof('monthly bills'),
    fundedMicros: 13_000_000,
    ownerMinutesLimit: 120,
    parishes: {},
  }
  ledger.accounts.push(account)
  const seenChannels = new Set<string>()
  const startMs = monthStart(month)
  const endMs = instant(asOf)
  for (const t of [...frozenTargets, ...ledger.extra]) {
    const kind = t.kind === 'notice' ? 'notice' : 'daily'
    const id = [t.parish, t.body, kind].join('/')
    if (seenChannels.has(id)) continue
    seenChannels.add(id)
    ledger.channels.push({ id, parish: t.parish, body: t.body, kind })
    const bill = (account.parishes[t.parish] ??= {
      limitMicros: 1_000_000,
      costMicros: 0,
      ownerMinutes: 0,
      attempts: 0,
    })
    const step = kind === 'notice' ? 6 * hour : 24 * hour
    for (let ms = startMs; ms < endMs; ms += step) {
      const index = 'check-' + ledger.attempts.length
      ledger.attempts.push({
        id: index,
        channel: id,
        at: iso(ms),
        proof: proof(index),
        operation: 'check',
        result: 'complete',
        costMicros: 10,
        ownerMinutes: 0,
      })
      bill.attempts++
      bill.costMicros += 10
    }
  }
  return ledger
}
function complete(): ServiceLedger {
  cachedComplete ??= buildComplete()
  return structuredClone(cachedComplete)
}

function trial(ledger: ServiceLedger, id: string) {
  return ledger.trials.find((r) => r.id === id)!
}

describe('offline inventory', () => {
  it('keeps all 69 across 13 parishes and never manufactures posting, baseline or service data', () => {
    const r = score(emptyLedger())
    expect(r.pass).toBe(false)
    expect(r.fullMonths).toEqual([])
    expect(Object.keys(r.byParish)).toHaveLength(13)
    expect(
      Object.values(r.byMonth)
        .map((m) => m.totals.sampleTargets)
        .sort((a, b) => a - b),
    ).toEqual([1, 31, 37])
    expect(new Set(frozenTargets.map((t) => t.body)).size).toBe(32)
    expect(new Set(frozenTargets.map((t) => t.matter)).size).toBe(55)
    expect(r.totals).toMatchObject({
      targets: 69,
      unknownPosting: 64,
      unknownObservation: 69,
      postingTimes: { numerator: 5, denominator: 69 },
      sampleEvidence: { numerator: 0, denominator: 69 },
      school: { denominator: 18 },
      money: { denominator: 39 },
      landUse: { denominator: 25 },
      stateEffect: { denominator: 0 },
      timely: { denominator: 0 },
      intervals: { denominator: 0 },
    })
    expect(r.byParish['rapides-parish'].school.denominator).toBe(0)
    expect(r.coverage.school).toEqual({
      sampled: 12,
      numerator: 0,
      denominator: 13,
    })
    expect(r.coverage.stateEffect).toEqual({
      sampled: 0,
      numerator: 0,
      denominator: 13,
    })
  })
  it('reads the assessment as separate retrieval diagnostics and rejects mismatched samples', () => {
    const rows = frozenTargets.map((t, i) => ({
      ...t,
      baseline: { preciseCitation: i === 1 },
      full: true,
      postingDay: t.date,
      scores: [
        {
          usable: true,
          pinned: true,
          version: i ? 'other' : t.sha256,
          evidence: { full: true, page: true },
        },
      ],
    }))
    const input = { sampleDigest, day: '2026-12-17', rows }
    expect(retrievalOnly(input)).toMatchObject({
      discovered: 69,
      quote: 1,
      full: 1,
      baselineCitation: 1,
    })
    expect(() => retrievalOnly({ ...input, rows: rows.slice(1) })).toThrow()
    expect(() => retrievalOnly({ ...input, sampleDigest: 'changed' })).toThrow()
    expect(() =>
      retrievalOnly({ ...input, rows: [rows[0], ...rows.slice(0, -1)] }),
    ).toThrow()
  })
  it('keeps the CLI offline, refuses overwrite and returns 2 for a blocked gate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'service-test-'))
    try {
      const out = join(dir, 'score.json')
      const run = () =>
        spawnSync(
          'node_modules/.bin/jiti',
          ['scripts/v2-service.ts', '--out', out, '--require-pass'],
          { env: { ...process.env, HOME: dir }, encoding: 'utf8' },
        )
      const first = run()
      expect(first.status, first.stderr).toBe(2)
      expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
        pass: false,
        sampleDigest,
      })
      expect(run().status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('observed cycles', () => {
  it('cannot grant a pass from a ledger alone, a boolean, or different evidence bytes', () => {
    const ledger = complete()
    const fake = { ...ledger, pass: true, fullMonths: [month], verified: true }
    expect(scoreService(fake, asOf)).toMatchObject({
      pass: false,
      fullMonths: [],
      artifacts: { numerator: 0 },
      totals: {
        journeys: { numerator: 0, denominator: 109 },
        intervals: { numerator: 0 },
      },
    })
    expect(score(ledger).pass).toBe(true)
    const wrong = [Buffer.from('different log'), ...files(ledger).slice(1)]
    expect(scoreService(fake, asOf, wrong).artifacts.missing).toEqual([
      sha('test log'),
    ])
  })
  it('requires a full month of records across the 13 and uses fresh examples without padding the baseline', () => {
    const ledger = complete()
    const r = score(ledger)
    expect(r.blockers).toEqual([])
    expect(r.fullMonths).toEqual([month])
    expect(r.pass).toBe(true)
    expect(r.totals).toMatchObject({
      candidateComplete: { numerator: 69, denominator: 69 },
      baselineComplete: { numerator: 1, denominator: 69 },
      stateEffect: { numerator: 13, denominator: 13 },
      extras: 40,
      postingToObservationMs: { numerator: 40 * 60_000, denominator: 40 },
      observationToConfirmationMs: { numerator: 40 * 60_000, denominator: 40 },
      confirmationToVisibilityMs: { numerator: 40 * 60_000, denominator: 40 },
      timely: { numerator: 13, denominator: 13 },
      verified24h: { numerator: 26, denominator: 26 },
      corrections: { numerator: 1, denominator: 1 },
    })
    expect(r.byMonth[month].totals.intervals.numerator).toBe(
      ledger.attempts.length,
    )
    expect(r.byMonth[month].byParish[parish].timely).toEqual({
      numerator: 1,
      denominator: 1,
    })
  })
})

describe('dates and attempts', () => {
  it('rejects calendar rollovers, zone-less or impossible agency clocks, and disambiguates the fall hour', () => {
    for (const value of [
      '2026-12-17',
      '2026-11-01T01:30',
      '2026-12-17T15:00:00-00:00',
      '2026-02-29T13:00:00Z',
      '2026-12-17T24:00Z',
      '2026-03-08T02:30:00-06:00',
      '2026-07-12T12:00:00-06:00',
      '2026-12-17T15:00:00+05:00',
    ])
      expect(instant(value, true), value).toBeNaN()
    expect(
      instant('2026-11-01T01:30-06:00', true) -
        instant('2026-11-01T01:30-05:00', true),
    ).toBe(hour)
    expect(monthOf(instant('2026-12-01T04:00Z'))).toBe('2026-11')
    expect(monthStart('2026-04') - monthStart('2026-03')).toBe(743 * hour)
    expect(monthStart('2026-12') - monthStart('2026-11')).toBe(721 * hour)
    expect(() => scoreService(emptyLedger(), '2026-12-17')).toThrow(/offset/)
  })
  it('checks rolling gaps including the edges, even with a success in each bucket', () => {
    const end = 12 * hour
    expect(intervals(0, end, [1, end - 1], 6)).toMatchObject({
      expected: 2,
      covered: 2,
      gaps: 1,
    })
    expect(intervals(0, end, [0, 6 * hour], 6)).toMatchObject({
      expected: 2,
      covered: 2,
      gaps: 0,
    })
    expect(intervals(0, end, [-hour, 6 * hour], 6).gaps).toBe(1)
    expect(intervals(0, 24 * hour + 1, [0], 24).gaps).toBe(1)
  })
  it('does not count partial months, stale tails, simulated confirmations or dropped channels', () => {
    const ledger = complete()
    ledger.accounts = []
    const partial = scoreService(
      ledger,
      '2027-01-31T23:59:59-06:00',
      files(ledger),
    )
    expect(partial.fullMonths).toEqual([])
    expect(partial.pass).toBe(false)
    const late = scoreService(
      complete(),
      '2027-02-01T12:01:00-06:00',
      files(ledger),
    )
    expect(late.pass).toBe(false)
    expect(late.byMonth['2027-02'].totals.staleGaps).toBeGreaterThan(0)
    const fake = complete()
    fake.attempts[3].proof!.mode = 'simulated'
    fake.attempts[6].result = 'failed'
    expect(score(fake)).toMatchObject({
      pass: false,
      fullMonths: [],
      totals: { simulated: 1, failedAttempts: 1 },
    })
    const absent = complete()
    absent.channels.shift()
    absent.attempts = absent.attempts.filter(
      (a) => a.channel !== ledger.channels[0].id,
    )
    expect(
      score(absent).blockers.some((s) => s.includes('missing channel')),
    ).toBe(true)
  })
  it('adds the failed OCR bill once in the right Chicago month and reconciles each cost and owner limit', () => {
    const ledger = complete()
    const attempt = {
      ...ledger.attempts[0],
      id: 'retry',
      at: '2027-02-01T05:59:00Z',
      proof: proof('retry'),
      operation: 'ocr' as const,
      result: 'failed' as const,
      costMicros: 200,
      ownerMinutes: 12,
    }
    ledger.attempts.push(attempt)
    const unbalanced = score(ledger)
    expect(unbalanced.pass).toBe(false)
    expect(unbalanced.byMonth[month].byParish[parish]).toMatchObject({
      failedAttempts: 1,
      ocrAttempts: 1,
      failedCostMicros: 200,
      ocrCostMicros: 200,
      ownerMinutes: 12,
      ownerHours: 0.2,
    })
    const account = ledger.accounts[0]
    const local = account.parishes[parish]!
    local.attempts++
    local.costMicros += 200
    local.ownerMinutes += 12
    expect(score(ledger).pass).toBe(true)
    local.limitMicros = 1
    expect(score(ledger).pass).toBe(false)
    local.limitMicros = 1_000_000
    account.fundedMicros--
    expect(score(ledger).pass).toBe(false)
    account.fundedMicros++
    account.ownerMinutesLimit = 11
    expect(score(ledger).pass).toBe(false)
    attempt.costMicros = -1
    expect(score(ledger).totals.unpricedAttempts).toBe(1)
    ledger.attempts.push(attempt)
    expect(() => score(ledger)).toThrow(/duplicate attempt/)
  })
})

describe('frozen journeys', () => {
  it('rejects selectively untested old paths and reused test evidence', () => {
    const ledger = complete()
    ledger.trials[0].baseline!.phone = undefined
    ledger.trials[2].candidate!.proof = ledger.trials[1].candidate!.proof
    const r = score(ledger)
    expect(r.pass).toBe(false)
    expect(r.totals.sampleEvidence).toEqual({ numerator: 68, denominator: 69 })
    expect(r.blockers).toContain(
      ledger.trials[2].id + ': reused journey evidence',
    )
  })
  it('catches a dropped target, unknown baseline, duplicate ID and a changed version of the sample', () => {
    const ledger = complete()
    const original = ledger.trials.shift()!
    const r = score(ledger)
    expect(r.pass).toBe(false)
    expect(r.totals.sampleEvidence).toEqual({ numerator: 68, denominator: 69 })
    ledger.trials.push({ ...original, baseline: undefined })
    expect(score(ledger).pass).toBe(false)
    ledger.trials.push(original)
    expect(() => score(ledger)).toThrow(/Duplicate trial/)
    ledger.trials.pop()
    ledger.extra.push(frozenTargets[0])
    expect(() => score(ledger)).toThrow(/duplicate target/)
    ledger.sampleDigest = 'substitute'
    expect(() => score(ledger)).toThrow(/Changed parish sample/)
  })
  it('detects lost correct journeys even when total successes increase and checks a one-minute phone path', () => {
    const ledger = complete()
    const c = ledger.trials[0].candidate!
    const phone = c.phone!
    phone.choseAt = iso(instant(phone.start) + 60_001)
    const r = score(ledger)
    expect(r.pass).toBe(false)
    expect(r.totals.lostBaseline).toBe(1)
    expect(r.totals.candidateComplete.numerator).toBe(68)
    expect(r.totals.baselineComplete.numerator).toBe(1)
    phone.choseAt = iso(instant(phone.start) + 60_000)
    expect(score(ledger).pass).toBe(true)
    c.follow!.matter = 'unrelated'
    expect(score(ledger).totals.falseJoins).toBe(1)
  })
  it('separates failed confirmation, falsely joined Ask, missing proof and unknown controls', () => {
    const ledger = complete()
    const c = ledger.trials[0].candidate!
    c.confirmation = 'failed'
    ledger.trials[1].candidate!.ask = citation(frozenTargets[0])
    ledger.trials[2].candidate!.proof = undefined
    ledger.trials[3].candidate!.proof!.mode = 'simulated'
    ledger.controls[0].answer = citation(frozenTargets[0])
    ledger.controls[1].otherDisplayedMatter = ledger.controls[1].displayedMatter
    const r = score(ledger)
    expect(r.pass).toBe(false)
    expect(r.totals).toMatchObject({
      simulated: 1,
      failedConfirmations: 1,
      falseJoins: 2,
      unknownControls: { numerator: 12, denominator: 13 },
    })
    expect(r.totals.unsupported).toBeGreaterThanOrEqual(2)
    expect(r.totals.sampleEvidence.numerator).toBeLessThan(69)
  })
  it('cannot replace historical stages with a state effect or pass a detached correction', () => {
    const ledger = complete()
    trial(ledger, parish + '-correction').candidate!.correction = undefined
    expect(score(ledger)).toMatchObject({
      pass: false,
      totals: { corrections: { numerator: 0, denominator: 1 } },
    })
    const effect = ledger.extra.find((t) => t.stateEffect)!
    trial(ledger, effect.id).candidate!.feed!.effectLocator = undefined
    expect(score(ledger).byParish[parish].stateEffect).toEqual({
      numerator: 0,
      denominator: 1,
    })
    effect.stateEffect!.parish = parishes[1]
    expect(() => score(ledger)).toThrow(/State effect/)
  })
})

describe('live service clocks', () => {
  it('uses the actual posting time at 12/24/36-hour boundaries and separates late and unknown agency posts', () => {
    const ledger = complete()
    const notice = ledger.extra[0]
    const row = trial(ledger, notice.id)
    const set = (hoursBefore: number, offset: number) => {
      notice.postedAt = iso(instant(deadline) - hoursBefore * hour)
      row.candidate = trace(
        notice,
        iso(instant(notice.postedAt) + offset - 180_000),
        'new',
      )
      return score(ledger).byParish[parish]
    }
    expect(set(36, 12 * hour)).toMatchObject({
      within12h: { numerator: 1, denominator: 1 },
      advance24h: { numerator: 1, denominator: 1 },
      lateAgency: 0,
    })
    expect(set(36, 12 * hour + 1)).toMatchObject({
      timely: { numerator: 0, denominator: 1 },
      advance24h: { numerator: 0 },
    })
    expect(set(35, 12 * hour)).toMatchObject({
      timely: { numerator: 1, denominator: 1 },
      advance24h: { denominator: 0 },
      lateAgency: 1,
    })
    notice.postedAt = undefined
    row.agency!.unknownReason = 'Only the date is available'
    expect(score(ledger).byParish[parish].timely.denominator).toBe(0)
    row.agency!.postedAt = '2027-01-08'
    expect(
      score(ledger).blockers.some((s) =>
        s.includes('invalid or conflicting agency'),
      ),
    ).toBe(true)
  })
  it('applies 95% in each parish without rounding or pooling, and requires investigation of a miss', () => {
    const ledger = complete()
    for (let i = 0; i < 19; i++) {
      const id = 'supplement-' + i
      const t = { ...ledger.extra[0], id, matter: id, sha256: sha(id) }
      ledger.extra.push(t)
      ledger.trials.push({
        id,
        agency: { proof: proof(id), deadlineAt: deadline },
        candidate: trace(
          t,
          iso(instant(posted) + (i ? 0 : 13 * hour)),
          'candidate',
        ),
        outcome: {
          proof: proof(id + ' outcome'),
          checkedAt: accessible,
          status: 'unavailable',
          nextCheckAt: '2027-02-02T14:00Z',
        },
      })
    }
    const first = score(ledger)
    expect(first.byMonth[month].byParish[parish].timely).toEqual({
      numerator: 19,
      denominator: 20,
    })
    expect(first.blockers).toEqual(['supplement-0: investigate missed notice'])
    trial(ledger, 'supplement-0').investigation = proof('incident review')
    expect(score(ledger).pass).toBe(true)
    ledger.trials.pop()
    ledger.extra.pop()
    expect(score(ledger).blockers).toContain(
      month + ' / ' + parish + ': below 95% timely',
    )
  })
  it('uses the next local calendar day, rejects failed checks and protects later results from false joins', () => {
    const ledger = complete()
    const check = trial(ledger, ledger.extra[0].id).outcome!
    check.checkedAt = '2027-01-12T23:59:59-06:00'
    expect(score(ledger).totals.nextDayChecks.numerator).toBe(13)
    check.checkedAt = '2027-01-13T00:00:00-06:00'
    expect(score(ledger).totals.nextDayChecks.numerator).toBe(12)
    check.checkedAt = accessible
    check.status = 'failed'
    expect(score(ledger)).toMatchObject({
      pass: false,
      totals: { failedOutcomeChecks: 1 },
    })
    check.status = 'available'
    check.resultId = ledger.extra[2].id
    expect(score(ledger)).toMatchObject({
      pass: false,
      totals: { falseJoins: 1 },
    })
  })
  it('distinguishes visible holds from verified updates and an unavailable record from a failed check', () => {
    const ledger = complete()
    const check = trial(ledger, ledger.extra[0].id).outcome!
    check.resultId = undefined
    check.hold = {
      reason: 'Awaiting a signed order',
      visibleAt: iso(instant(accessible) + 24 * hour),
    }
    expect(score(ledger).totals).toMatchObject({
      verified24h: { numerator: 26, denominator: 27 },
      response24h: { numerator: 27, denominator: 27 },
      reviewHolds: 1,
    })
    check.hold.visibleAt = iso(instant(check.hold.visibleAt) + 1)
    expect(score(ledger).totals.response24h.numerator).toBe(26)
    check.status = 'unavailable'
    check.accessibleAt = undefined
    check.hold = undefined
    expect(
      score(ledger).blockers.some((s) => s.includes('unresolved outcome')),
    ).toBe(true)
    check.nextCheckAt = '2027-02-03T11:00Z'
    expect(score(ledger).totals).toMatchObject({
      unavailable: 1,
      failedOutcomeChecks: 0,
      response24h: { denominator: 26 },
    })
  })
})

describe('delivery controls', () => {
  it('detects duplicate sends by slot, timing, event and revision, including suppressed, replay and stale cases', () => {
    const ledger = complete()
    for (const timing of ['instant', 'weekly']) {
      const runs = ledger.previews.filter((r) => r.timing === timing)
      for (const i of [1, 2, 3, 4]) runs[i].sends = runs[0].sends
    }
    const r = score(ledger)
    expect(r.pass).toBe(false)
    expect(r.totals).toMatchObject({
      duplicateSends: 2,
      forbiddenSends: 8,
      staleAlerts: 2,
    })
  })
  it('requires both replay probes inside the service windows and a Monday weekly slot', () => {
    const ledger = complete()
    for (const run of ledger.previews.filter((r) => r.origin === 'replay'))
      run.at = '2027-01-25T13:00:00-06:00'
    const r = score(ledger)
    expect(r.blockers).toContain('instant: missing replay control')
    expect(r.blockers).toContain('weekly: missing replay control')
    const run = ledger.previews.find((p) => p.timing === 'weekly')!
    run.at = '2027-01-12T13:00:00-06:00'
    expect(score(ledger).totals.weekly.numerator).toBeLessThan(
      r.totals.weekly.numerator,
    )
  })
  it('requires consent and the same original event for a revised delivery', () => {
    const ledger = complete()
    const changed = ledger.previews.find(
      (r) => r.id.endsWith('correction') && r.sends.length,
    )!
    const declined = ledger.previews.find((r) => r.consent === 'noCorrections')!
    declined.sends = changed.sends
    changed.sends[0].event = changed.id
    expect(score(ledger)).toMatchObject({
      pass: false,
      totals: { forbiddenSends: 1, missedAlerts: 1 },
    })
  })
})

describe('independent dates and evidence', () => {
  it('keeps an outcome due when its notice predates the run and checks the local deadline on the phone', () => {
    const ledger = complete()
    const t = ledger.extra[0]
    const n = trial(ledger, t.id)
    t.postedAt = '2026-12-31T22:00:00-06:00'
    n.candidate = trace(t, t.postedAt, 'early')
    n.candidate.phone!.action = 'closed'
    n.outcome!.status = 'failed'
    const r = score(ledger)
    const local = r.byMonth[month].byParish[parish]
    expect(local.timely.denominator).toBe(0)
    expect(local.nextDayChecks).toEqual({ numerator: 0, denominator: 1 })
    expect(local.failedOutcomeChecks).toBe(1)
    expect(local.phone.numerator).toBeLessThan(local.phone.denominator)
  })
  it('requires a dated plan before a future deadline and does not invent a successful check', () => {
    const ledger = complete()
    const t = ledger.extra[0]
    const n = trial(ledger, t.id)
    t.date = '2027-02-03'
    n.agency!.deadlineAt = '2027-02-03T11:00:00-06:00'
    n.outcome = {
      proof: proof('scheduled'),
      status: 'scheduled',
      nextCheckAt: '2027-02-05T00:00:00-06:00',
    }
    expect(score(ledger).blockers).toContain(
      t.id + ': no scheduled next-day outcome check',
    )
    n.outcome.nextCheckAt = '2027-02-04T12:00:00-06:00'
    const r = score(ledger)
    expect(r.blockers).not.toContain(
      t.id + ': no scheduled next-day outcome check',
    )
    expect(r.byMonth['2027-02'].totals.nextDayChecks.denominator).toBe(0)
  })
  it('counts one result for two notices and blocks a changed clock or an unmeasured standalone result', () => {
    const ledger = complete()
    const t = {
      ...ledger.extra[0],
      id: 'separate-notice',
      sha256: sha('separate-notice'),
    }
    ledger.extra.push(t)
    const n = structuredClone(trial(ledger, ledger.extra[0].id))
    n.id = t.id
    n.candidate = trace(t, posted, 'other notice')
    ledger.trials.push(n)
    expect(score(ledger).totals).toMatchObject({
      nextDayChecks: { numerator: 14, denominator: 14 },
      verified24h: { numerator: 26, denominator: 26 },
    })
    n.outcome!.accessibleAt = '2027-01-11T12:22:00-06:00'
    const state = ledger.extra[2]
    trial(ledger, state.id).agency!.accessibleAt = undefined
    const r = score(ledger)
    expect(r.blockers).toContain(t.id + ': conflicting result access times')
    expect(r.blockers).toContain(
      state.id + ': no verified update or visible hold within 24h',
    )
  })
  it('exercises each suppression reason independently and catches an expired notice in a fresh instant window', () => {
    const ledger = complete()
    const replay = ledger.previews.find((p) => p.origin === 'replay')!
    replay.consent = 'suppressed'
    const t = ledger.extra[0]
    t.postedAt = '2027-01-11T11:40:00-06:00'
    trial(ledger, t.id).candidate = trace(t, t.postedAt, 'last minute')
    ledger.previews.push({
      id: t.id,
      proof: proof('expired'),
      timing: 'instant',
      at: '2027-01-11T12:15:00-06:00',
      reader: 6,
      origin: 'shadow',
      consent: 'verified',
      sends: [{ event: t.id, revision: t.id }],
    })
    const r = score(ledger)
    expect(r.blockers).toContain('instant: missing replay control')
    expect(r.totals.staleAlerts).toBe(1)
  })
})
