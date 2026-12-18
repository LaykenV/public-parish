import { chicagoDay } from '../src/lib/chicago-day'
import { day, hour, instant, monthOf, proved, text } from './v2-service-ledger'
import type { Citation, Journey, Target, Trial } from './v2-service-ledger'
import type { Report } from './v2-service'

function matches(t: Target, c?: Citation) {
  return (
    !!c &&
    c.parish === t.parish &&
    c.matter === t.matter &&
    c.stage === t.stage &&
    c.sha256 === t.sha256 &&
    c.locator === t.locator &&
    (!t.stateEffect || c.effectLocator === t.stateEffect.locator)
  )
}

export function journey(
  t: Target,
  trace: Journey | undefined,
  posted: number,
  now: number,
  deadline = NaN,
  isProved = proved,
) {
  const observed = instant(trace?.observedAt)
  const confirmedAt = instant(trace?.confirmedAt)
  const visible = instant(trace?.visibleAt)
  const recorded =
    !!trace &&
    isProved(trace.proof) &&
    observed <= now &&
    (!Number.isFinite(posted) || observed >= posted)
  const confirmed =
    recorded &&
    trace.confirmation === 'confirmed' &&
    observed <= confirmedAt &&
    confirmedAt <= now
  const found =
    confirmed &&
    confirmedAt <= visible &&
    visible <= now &&
    matches(t, trace.feed)
  const start = instant(trace?.phone?.start)
  const opened = instant(trace?.phone?.openedAt)
  const chose = instant(trace?.phone?.choseAt)
  const findable =
    found &&
    start >= visible &&
    opened >= start &&
    opened <= now &&
    matches(t, trace.phone?.source)
  const action = !Number.isFinite(deadline)
    ? 'unknown'
    : chose < deadline
      ? 'open'
      : 'closed'
  const phone =
    findable &&
    chose >= opened &&
    chose <= now &&
    chose - start <= 60_000 &&
    trace.phone?.action === action
  const followAt = instant(trace?.follow?.confirmedAt)
  const follow =
    found &&
    trace.follow?.matter === t.matter &&
    followAt >= chose &&
    followAt <= now
  const ask = found && trace.ask !== 'unknown' && matches(t, trace.ask)
  const citations = [
    trace?.feed,
    trace?.phone?.source,
    trace?.ask === 'unknown' ? undefined : trace?.ask,
  ]
  const falseJoin =
    citations.some(
      (c) => !!c && (c.matter !== t.matter || c.parish !== t.parish),
    ) ||
    (!!trace?.follow && trace.follow.matter !== t.matter)
  const unsupported =
    citations.some((c) => !!c && !matches(t, c)) ||
    (!!trace?.visibleAt && !found)
  // An inspected miss needs its own dated artifact. Empty baseline rows
  // cannot enlarge the measured improvement.
  const inspected =
    found &&
    start >= visible &&
    opened >= start &&
    chose >= opened &&
    chose <= now &&
    !!trace.ask &&
    !!trace.follow &&
    followAt >= chose &&
    followAt <= now
  const assessed =
    recorded &&
    (inspected ||
      (trace.confirmation === 'miss' &&
        !trace.visibleAt &&
        !trace.feed &&
        !trace.ask &&
        !trace.phone &&
        !trace.follow &&
        !trace.confirmedAt))
  return {
    recorded,
    assessed,
    observed,
    confirmed,
    confirmedAt,
    visible,
    found,
    phone,
    findable,
    ask,
    follow,
    falseJoin,
    unsupported,
    complete: phone && ask && follow,
  }
}
type Result = ReturnType<typeof journey>
export type Scored = {
  target: Target
  trial?: Trial
  posted: number
  deadline: number
  baseline: Result
  candidate: Result
}

export function scoreTrial(
  t: Target,
  trial: Trial | undefined,
  now: number,
  report: Report,
): Scored {
  const agency = trial?.agency
  const post = instant(agency?.postedAt, true)
  const posted = t.postedAt
    ? instant(t.postedAt, true)
    : report.isProved(agency?.proof)
      ? post
      : NaN
  const deadline = report.isProved(agency?.proof)
    ? instant(agency?.deadlineAt, true)
    : NaN
  const baseline = journey(
    t,
    trial?.baseline,
    posted,
    now,
    deadline,
    report.isProved,
  )
  const candidate = journey(
    t,
    trial?.candidate,
    posted,
    now,
    deadline,
    report.isProved,
  )
  const { blockers } = report
  if (
    agency &&
    (!report.isProved(agency.proof) ||
      (agency.postedAt !== undefined &&
        (!Number.isFinite(post) || post !== posted)) ||
      (agency.accessibleAt !== undefined &&
        !(instant(agency.accessibleAt, true) <= now)) ||
      (agency.deadlineAt !== undefined &&
        (!Number.isFinite(deadline) || chicagoDay(deadline) !== t.date)))
  )
    blockers.add(t.id + ': invalid or conflicting agency evidence')
  if (posted > now) blockers.add(t.id + ': future posting')
  return { target: t, trial, posted, deadline, baseline, candidate }
}

function timely(trace: Result, post: number, deadline: number) {
  return (
    trace.found &&
    trace.visible - post <= 12 * hour &&
    trace.visible < deadline &&
    (deadline - post < 36 * hour || deadline - trace.visible >= day)
  )
}

export function countTrial(
  row: Scored,
  pinned: boolean,
  all: Map<string, Scored>,
  start: number,
  now: number,
  report: Report,
) {
  const { target: t, trial, candidate: c, baseline: b, posted, deadline } = row
  const { at, blockers } = report
  const r = at(t.parish, t.date.slice(0, 7))
  const known = Number.isFinite(posted)
  const trace = trial?.candidate
  const measured = report.isProved(trace?.proof, true)
  r.add('targets')
  r.add(pinned ? 'sampleTargets' : 'extras')
  r.measure('postingTimes', known)
  if (!known) r.add('unknownPosting')
  if (measured && c.recorded && known && posted >= start) {
    const clock = at(t.parish, monthOf(posted))
    clock.measure('postingToObservationMs', c.observed - posted)
    if (c.confirmed)
      clock.measure('observationToConfirmationMs', c.confirmedAt - c.observed)
    if (c.found)
      clock.measure('confirmationToVisibilityMs', c.visible - c.confirmedAt)
  }
  if (!c.recorded) r.add('unknownObservation')
  if (trace?.proof?.mode === 'simulated') r.add('simulated')
  if (trace?.proof?.mode === 'historical') r.add('historical')
  if (trace?.confirmation === 'failed') r.add('failedConfirmations')
  else if (trace?.confirmation === 'held') r.add('reviewHolds')
  else if (!c.confirmed) r.add('unknownConfirmation')
  if (c.falseJoin) r.add('falseJoins')
  if (c.unsupported) r.add('unsupported')
  if (!c.complete || c.falseJoin || c.unsupported)
    blockers.add(t.id + ': incomplete or incorrect candidate journey')
  if (
    !known &&
    !(report.isProved(trial?.agency?.proof) && text(trial?.agency?.unknownReason))
  )
    blockers.add(t.id + ': posting time not accounted for')
  r.measure('confirmed', c.confirmed)
  r.measure('phone', c.phone)
  r.measure('ask', c.ask)
  r.measure('follow', c.follow)
  r.measure('journeys', c.complete)
  for (const topic of t.topics) r.measure(topic, c.complete)
  if (
    [
      'removed',
      'amended',
      'withdrawn',
      'canceled',
      'addendum',
      'correction',
    ].includes(t.stage)
  )
    r.measure('changes', c.complete)

  if (pinned) {
    const independent =
      b.assessed &&
      c.assessed &&
      (trial?.baseline?.proof?.artifact !== trace?.proof?.artifact ||
        trial?.baseline?.proof?.locator !== trace?.proof?.locator)
    r.measure('sampleEvidence', independent)
    if (!independent) blockers.add(t.id + ': missing independent comparison')
    for (const [key, result] of [
      ['baseline', b],
      ['candidate', c],
    ] as const) {
      r.measure(`${key}Complete`, result.complete)
      r.measure(`${key}Findable`, result.findable)
      r.measure(`${key}Follow`, result.follow)
      if (t.kind === 'result') r.measure(`${key}Outcomes`, result.found)
      if (t.kind === 'notice' && known)
        r.measure(`${key}Timely`, timely(result, posted, deadline))
    }
    if (b.complete && !c.complete) {
      r.add('lostBaseline')
      blockers.add(t.id + ': lost correct baseline journey')
    }
  }
  if (t.corrects) {
    const original = all.get(t.corrects)
    const changed = trace?.correction
    const shown = instant(changed?.onOriginalAt)
    const correct =
      !!original &&
      !original.target.corrects &&
      original.candidate.found &&
      c.complete &&
      t.matter === original.target.matter &&
      t.parish === original.target.parish &&
      t.body === original.target.body &&
      c.visible > original.candidate.visible &&
      text(changed?.before) &&
      text(changed.after) &&
      changed.before.trim() !== changed.after.trim() &&
      matches(original.target, changed.original) &&
      shown >= c.visible &&
      shown <= now
    r.measure('corrections', correct)
    if (!correct) blockers.add(t.id + ': correction missing from original link')
  }
  if (t.kind !== 'notice') return
  r.add('notices')
  if (!Number.isFinite(deadline)) {
    r.add('unknownDeadline')
    if (known && !text(trial?.agency?.unknownReason))
      blockers.add(t.id + ': deadline not accounted for')
  }
  if (deadline - posted < 36 * hour) r.add('lateAgency')
  const inRun =
    Number.isFinite(start) &&
    (known ? posted >= start : t.date >= chicagoDay(start))
  if (!inRun) {
    // A December post can still need a January outcome check.
    if (deadline >= start) countOutcome(row, all, now, report)
    else if (
      !Number.isFinite(deadline) &&
      Number.isFinite(start) &&
      t.date >= chicagoDay(start)
    )
      blockers.add(t.id + ': missing live deadline')
    return
  }
  const meter = at(t.parish, known ? monthOf(posted) : t.date.slice(0, 7))
  if (
    !measured ||
    !report.isProved(trial?.agency?.proof, true) ||
    !Number.isFinite(deadline)
  )
    blockers.add(t.id + ': missing live notice clock')
  if (known) {
    const onTime = measured && timely(c, posted, deadline)
    meter.measure(
      'within12h',
      measured && c.found && c.visible - posted <= 12 * hour,
    )
    meter.measure('timely', onTime)
    if (deadline - posted >= 36 * hour)
      meter.measure(
        'advance24h',
        measured && c.found && deadline - c.visible >= day,
      )
    if (!onTime && !report.isProved(trial?.investigation, true))
      blockers.add(t.id + ': investigate missed notice')
  }
  meter.measure('beforeDeadline', measured && c.found && c.visible < deadline)
  countOutcome(row, all, now, report)
}

function countOutcome(
  row: Scored,
  all: Map<string, Scored>,
  now: number,
  report: Report,
) {
  const { target: t, deadline, trial } = row
  const check = trial?.outcome
  const at = instant(check?.checkedAt)
  const meter = report.at(t.parish, t.date.slice(0, 7))
  // The next *local day* can have 23 or 25 hours. The meeting day is
  // eligible only after the action time.
  const tomorrow = new Date(Date.parse(t.date + 'T00:00:00Z') + day)
    .toISOString()
    .slice(0, 10)
  if (deadline > now) {
    const due = instant(check?.nextCheckAt)
    if (
      !report.isProved(check?.proof, true) ||
      check?.status !== 'scheduled' ||
      !(due >= deadline) ||
      chicagoDay(due) > tomorrow
    )
      report.blockers.add(t.id + ': no scheduled next-day outcome check')
    return
  }
  const valid =
    !!check &&
    report.isProved(check.proof, true) &&
    at >= deadline &&
    at <= now &&
    chicagoDay(at) <= tomorrow &&
    ['available', 'unavailable'].includes(check.status)
  meter.measure('nextDayChecks', valid)
  if (!valid) {
    if (check?.status === 'failed') meter.add('failedOutcomeChecks')
    report.blockers.add(t.id + ': missing, failed or late outcome check')
  }
  const hold = instant(check?.hold?.visibleAt)
  const explained =
    valid && text(check.hold?.reason) && hold >= at && hold <= now
  if (check?.status === 'unavailable') {
    meter.add('unavailable')
    if (
      !(explained || instant(check.nextCheckAt) > now) ||
      check.accessibleAt ||
      check.resultId
    )
      report.blockers.add(t.id + ': unresolved outcome without follow-up')
    return
  }
  if (check?.status !== 'available') return
  const result = all.get(check.resultId ?? '')
  const accessible = instant(check.accessibleAt, true)
  const linked =
    !!result &&
    result.target.kind === 'result' &&
    result.target.parish === t.parish &&
    result.target.matter === t.matter &&
    result.target.body === t.body &&
    result.target.date >= t.date
  const clock =
    report.isProved(check.proof, true) &&
    accessible >= deadline &&
    accessible <= now
  const held =
    clock && explained && hold >= accessible && hold - accessible <= day
  if (check.resultId && !linked) {
    meter.add('falseJoins')
    report.blockers.add(t.id + ': unrelated result')
  }
  if (linked) {
    const previous = report.results.get(result.target.id)
    const independent = result.trial?.agency?.accessibleAt
    if (
      (previous !== undefined && previous !== accessible) ||
      (independent !== undefined && instant(independent, true) !== accessible)
    )
      report.blockers.add(t.id + ': conflicting result access times')
    if (previous !== undefined) return
    report.results.set(result.target.id, accessible)
  }
  update(t, linked ? result : undefined, accessible, clock, held, report)
}

// Independently sampled results include decisions whose notices were outside
// the run. They still have an update clock, even without a linked hearing.
export function standaloneResults(
  rows: Scored[],
  start: number,
  report: Report,
) {
  for (const row of rows) {
    const { target: t, trial, posted } = row
    if (t.kind !== 'result' || report.results.has(t.id)) continue
    const accessible = instant(trial?.agency?.accessibleAt, true)
    const ms = Number.isFinite(accessible) ? accessible : posted
    if (
      Number.isFinite(ms)
        ? ms < start
        : !Number.isFinite(start) || t.date < chicagoDay(start)
    )
      continue
    update(
      t,
      row,
      accessible,
      report.isProved(trial?.agency?.proof, true),
      false,
      report,
    )
  }
}

function update(
  t: Target,
  result: Scored | undefined,
  accessible: number,
  clock: boolean,
  held: boolean,
  report: Report,
) {
  const verified =
    clock &&
    !!result &&
    result.candidate.found &&
    report.isProved(result.trial?.candidate?.proof, true) &&
    result.candidate.observed >= accessible &&
    result.candidate.visible - accessible <= day
  const updates = report.at(
    t.parish,
    Number.isFinite(accessible) ? monthOf(accessible) : t.date.slice(0, 7),
  )
  if (held) updates.add('reviewHolds')
  updates.measure('verified24h', verified)
  updates.measure('response24h', verified || held)
  if (!verified && !held)
    report.blockers.add(
      t.id + ': no verified update or visible hold within 24h',
    )
}
