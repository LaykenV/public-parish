import { chicagoDay } from '../src/lib/chicago-day'
import {
  day,
  hour,
  instant,
  monthOf,
  monthStart,
  proved,
  scenarios,
  text,
} from './v2-service-ledger'
import type { Scored } from './v2-service-journeys'
import type { ServiceLedger } from './v2-service-ledger'
import type { Report } from './v2-service-metrics'

export function controls(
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
      proved(test.proof, true) &&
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

  // Only synthetic slots and material keys. Derive the expected decision from
  // the timeline and prior units, never a "passed" or "duplicate" field.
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
      proved(run.proof, true) &&
      !seen.has(proof) &&
      candidate.found &&
      proved(row.trial?.candidate?.proof, true) &&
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
      blockers.add(
        run.id + ' / ' + timing + ': failed ' + scenario + ' preview',
      )
    // A suppressed replay cannot prove which control stopped the unit.
    else if (
      [
        stale,
        run.origin === 'replay',
        run.consent === 'suppressed',
        !!t.corrects && run.consent === 'noCorrections',
        earlier,
      ].filter(Boolean).length <= 1
    )
      tested.add(timing + '/' + scenario)
  }
  for (const timing of ['instant', 'weekly'])
    for (const name of scenarios)
      if (!tested.has(timing + '/' + name))
        blockers.add(timing + ': missing ' + name + ' control')
}
