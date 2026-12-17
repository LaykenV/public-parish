import {
  amount,
  hour,
  instant,
  monthOf,
  monthStart,
  nextMonth,
  parishes,
  proved,
  text,
} from './v2-service-ledger'
import type { Channel, ServiceLedger, Target } from './v2-service-ledger'
import type { Report } from './v2-service-metrics'

// Fixed buckets give a reproducible denominator. Also check rolling gaps:
// 00:01 and 11:59 fill two six-hour buckets but miss a check between them.
export function intervals(
  start: number,
  end: number,
  times: number[],
  hours: number,
) {
  const width = hours * hour
  const expected = Math.floor((end - start) / width)
  const slots = new Set<number>()
  let previous = start,
    gaps = 0,
    longest = 0
  function visit(at: number) {
    const gap = at - previous
    if (gap > width) gaps++
    longest = Math.max(longest, gap)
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

function channelKey(c: Omit<Channel, 'id'>) {
  return JSON.stringify([c.parish, c.body, c.kind])
}

export function monitor(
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
      !parishes.includes(c.parish) ||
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

  const months = new Map<number, string>()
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
      !['check', 'ocr', 'model', 'review', 'other'].includes(a.operation) ||
      !['complete', 'partial', 'failed'].includes(a.result)
    )
      throw new Error('Invalid, future or duplicate attempt.')
    attempts.add(a.id)
    const month = months.get(ms) ?? monthOf(ms)
    months.set(ms, month)
    const meter = at(channel.parish, month)
    const key = JSON.stringify([a.proof?.artifact, a.proof?.locator])
    const recorded = proved(a.proof, true) && !sources.has(key)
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
        blockers.add(month + ' / ' + c.id + ': stale interval')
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
        proved(account.proof, true) &&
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
        blockers.add(
          month + ' / ' + p + ': unreconciled workload or parish limit',
        )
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
