import { parishes, topics } from './v2-service-ledger'

const counts = [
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
const ratios = [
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
type Count = (typeof counts)[number]
type Ratio = (typeof ratios)[number]
type Fraction = { numerator: number; denominator: number }
export type Metrics = Record<Count, number> &
  Record<Ratio, Fraction> & { ownerHours: number }
function metrics(): Metrics {
  const row = {} as Metrics
  row.ownerHours = 0
  for (const k of counts) row[k] = 0
  for (const k of ratios) row[k] = { numerator: 0, denominator: 0 }
  return row
}

function parishMetrics() {
  return Object.fromEntries(parishes.map((p) => [p, metrics()]))
}
export function makeReport() {
  const blockers = new Set<string>()
  const totals = metrics()
  const byParish = parishMetrics()
  const byMonth: Record<
    string,
    { totals: Metrics; byParish: Record<string, Metrics> }
  > = {}
  function at(parish: string, month: string) {
    if (!parishes.includes(parish) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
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
    return {
      add(key: Count, amount = 1) {
        for (const row of rows) {
          row[key] += amount
          if (key === 'ownerMinutes') row.ownerHours = row.ownerMinutes / 60
          if (!Number.isSafeInteger(row[key]))
            throw new Error('Invalid count or cost.')
        }
      },
      measure(key: Ratio, success: boolean | number, denominator = 1) {
        for (const row of rows) {
          row[key].numerator += Number(success)
          row[key].denominator += denominator
        }
      },
    }
  }
  return {
    at,
    totals,
    byParish,
    byMonth,
    blockers,
    results: new Map<string, number>(),
  }
}
export type Report = ReturnType<typeof makeReport>
