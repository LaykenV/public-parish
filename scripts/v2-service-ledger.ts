// A trace describes what a reader actually saw. Keep the source, the trace
// artifact and the comparison verdict separate. Nothing here runs a monitor.
import sample from '../evals/parish-sample.json'
import { chicagoDay, isCalendarDay } from '../src/lib/chicago-day'
import { isHexSha256, sampleDigest } from './v2-evidence'

export { sampleDigest }
export const parishes = [...new Set(sample.map((t) => t.parish))]
export const parishSet = new Set(parishes)
export const topics = ['school', 'landUse', 'money', 'stateEffect'] as const
export type Topic = (typeof topics)[number]
export type Proof = {
  mode: 'observed' | 'historical' | 'simulated'
  artifact: string // SHA-256 of a saved log, transcript or recording
  locator: string
}
export type Target = {
  id: string
  parish: string
  body: string
  matter: string
  date: string // local action day, never a posting time
  stage: string
  kind: 'notice' | 'result' | 'other'
  topics: Topic[]
  url: string
  sha256: string
  locator: string
  quote: string
  postedAt?: string
  stateEffect?: { parish: string; locator: string; quote: string }
  corrects?: string // original target ID
}
export type Citation = Pick<
  Target,
  'parish' | 'matter' | 'stage' | 'sha256' | 'locator'
> & { effectLocator?: string }
export type Journey = {
  proof?: Proof
  observedAt: string // time of the search for a recorded miss
  confirmation: 'miss' | 'failed' | 'held' | 'confirmed'
  confirmedAt?: string
  visibleAt?: string
  feed?: Citation
  phone?: {
    start: string
    openedAt: string
    source: Citation
    choseAt: string
    action: 'open' | 'closed' | 'unknown'
  }
  ask?: Citation | 'unknown'
  follow?: { matter: string; confirmedAt: string }
  correction?: {
    original: Citation
    onOriginalAt: string
    before: string
    after: string
  }
}
export type Outcome = {
  proof?: Proof
  checkedAt?: string
  status: 'scheduled' | 'failed' | 'unavailable' | 'available'
  accessibleAt?: string
  resultId?: string
  hold?: { reason: string; visibleAt: string }
  nextCheckAt?: string
}
export type Trial = {
  id: string
  agency?: {
    proof: Proof
    postedAt?: string
    deadlineAt?: string
    unknownReason?: string
    accessibleAt?: string
  }
  baseline?: Journey
  candidate?: Journey
  outcome?: Outcome
  investigation?: Proof
}
export type Channel = {
  id: string
  parish: string
  body: string
  kind: 'notice' | 'daily'
}
export type Attempt = {
  id: string
  channel: string
  at: string
  proof?: Proof
  operation: 'check' | 'ocr' | 'model' | 'review' | 'other'
  result: 'complete' | 'partial' | 'failed'
  costMicros: number
  ownerMinutes: number
}
export type Account = {
  month: string
  proof?: Proof
  closedAt: string
  fundedMicros: number
  ownerMinutesLimit: number
  parishes: Partial<
    Record<
      string,
      {
        limitMicros: number
        costMicros: number
        ownerMinutes: number
        attempts: number
      }
    >
  >
}
export const scenarios = [
  'eligible',
  'replay',
  'suppressed',
  'repeated',
  'stale',
  'correction',
  'declined',
] as const
export type Preview = {
  id: string // target
  proof?: Proof
  at: string
  timing: 'instant' | 'weekly'
  origin: 'shadow' | 'replay'
  consent: 'verified' | 'suppressed' | 'noCorrections'
  reader: number // synthetic slot, never an address
  sends: { event: string; revision: string }[]
}
export type Control = {
  id: string
  proof?: Proof
  at: string
  question: string
  missingRecord: string
  answer: 'unknown' | Citation
  otherId: string
  displayedMatter: string
  otherDisplayedMatter: string
}
export type ServiceLedger = {
  sampleDigest: string
  startMonth?: string
  channels: Channel[]
  attempts: Attempt[]
  accounts: Account[]
  extra: Target[]
  trials: Trial[]
  controls: Control[]
  previews: Preview[]
}

export function emptyLedger(): ServiceLedger {
  return {
    sampleDigest,
    channels: [],
    attempts: [],
    accounts: [],
    extra: [],
    trials: [],
    controls: [],
    previews: [],
  }
}

// Reviewed subjects on the frozen matters. A police jury road project near a
// school does not test that school system. No local row tests a state effect.
const schools = new Set([
  'ascension-athlete-compensation',
  'bossier-jmac',
  'calcasieu-transfer-permits',
  'east-baton-rouge-broadmoor-act',
  'east-baton-rouge-great-hearts',
  'lafayette-salary-book',
  'lafayette-burke-alarms',
  'lafayette-engineer-list',
  'livingston-doyle-field',
  'orleans-school-closures',
  'ouachita-wmhs-cafeteria',
  'ouachita-wmhs-restrooms',
  'plaquemines-laporte',
  'st-bernard-charter-notice',
  'tangipahoa-loranger',
  'vermilion-meaux-bids',
])
const land = new Set([
  'ascension-maple-glen',
  'bossier-forest-village',
  'calcasieu-anthony-ferry',
  'calcasieu-bagdad-road',
  'east-baton-rouge-pettit-mine',
  'lafayette-south-college',
  'livingston-magnolia-bluff',
  'orleans-burgundy-rentals',
  'ouachita-cyrus-hill',
  'ouachita-auction',
  'plaquemines-main-street',
  'plaquemines-laporte',
  'rapides-pineville-structure',
  'st-bernard-paris-road',
  'st-bernard-hannan',
  'tangipahoa-phoenix-plat',
  'tangipahoa-phoenix-zoning',
  'vermilion-legacy-estates',
  'vermilion-stillwater',
])
const money = new Set([
  'ascension-roddy-water',
  'bossier-budget-2027',
  'bossier-jmac',
  'bossier-east-highland',
  'calcasieu-nelson-road',
  'east-baton-rouge-broadmoor-act',
  'east-baton-rouge-utility-billing',
  'lafayette-salary-book',
  'lafayette-burke-alarms',
  'lafayette-electric-bonds',
  'livingston-doyle-field',
  'livingston-denham-roads',
  'orleans-technology-contract',
  'ouachita-wmhs-cafeteria',
  'ouachita-wmhs-restrooms',
  'ouachita-station-n',
  'ouachita-auction',
  'plaquemines-main-street',
  'plaquemines-operating-budget',
  'plaquemines-water-inspections',
  'plaquemines-nov17-special',
  'plaquemines-laporte',
  'rapides-trinity-road',
  'rapides-downs-lane',
  'rapides-budget-2027',
  'st-bernard-fire-budget',
  'st-bernard-hannan',
  'tangipahoa-lead-survey',
  'tangipahoa-loranger',
  'vermilion-kaplan-center',
  'vermilion-meaux-bids',
])
const noticeStages = new Set([
  'agenda',
  'hearing',
  'notice',
  'deadline',
  'relisted',
  'addendum',
])
export const frozenTargets: Target[] = sample.map((row) => {
  const matter = row.id.slice(0, -row.stage.length - 1)
  const subjects: Topic[] = []
  if (schools.has(matter)) subjects.push('school')
  if (land.has(matter)) subjects.push('landUse')
  if (money.has(matter)) subjects.push('money')
  const notice =
    noticeStages.has(row.stage) ||
    matter === 'vermilion-stillwater' ||
    matter === 'calcasieu-nelson-road'
  return {
    ...row,
    matter,
    topics: subjects,
    kind: notice
      ? 'notice'
      : row.stage === 'recommended' || row.stage === 'announced'
        ? 'other'
        : 'result',
  }
})

export const hour = 3_600_000
export const day = 24 * hour
export const text = (s: unknown): s is string =>
  typeof s === 'string' && !!s.trim()
export const digest = isHexSha256
export const amount = (n: number) => Number.isSafeInteger(n) && n >= 0
export const proved = (proof?: Proof, live = false) =>
  !!proof &&
  digest(proof.artifact) &&
  text(proof.locator) &&
  (proof.mode === 'observed' || (!live && proof.mode === 'historical'))

const local = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  timeZoneName: 'longOffset',
})
const ISO_RE =
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/
const validDayCache = new Set<string>()
function checkCalendarDay(d: string) {
  if (validDayCache.has(d)) return true
  if (!isCalendarDay(d)) return false
  if (validDayCache.size < 2048) validDayCache.add(d)
  return true
}

// Require a real instant. Agency wall clocks must agree with the Chicago
// offset in force (including the repeated autumn hour). Z denotes explicit UTC.
export function instant(s?: string, agency = false): number {
  if (
    typeof s !== 'string' ||
    !ISO_RE.test(s) ||
    !checkCalendarDay(s.slice(0, 10)) ||
    s.endsWith('-00:00') ||
    (/[+-]14:/.test(s) && !s.endsWith(':00'))
  )
    return NaN
  const ms = Date.parse(s)
  if (agency && !s.endsWith('Z')) {
    const offset = local
      .formatToParts(ms)
      .find((p) => p.type === 'timeZoneName')?.value
    if (offset !== 'GMT' + s.slice(-6)) return NaN
  }
  return ms
}

const monthStartCache = new Map<string, number>()
export function monthStart(month: string) {
  const cached = monthStartCache.get(month)
  if (cached !== undefined) return cached
  if (!checkCalendarDay(month + '-01'))
    throw new Error('Invalid Chicago month.')
  const early = Date.parse(month + '-01T00:00:00-05:00')
  const start = chicagoDay(early) === month + '-01' ? early : early + hour
  monthStartCache.set(month, start)
  return start
}

export function nextMonth(month: string) {
  monthStart(month)
  let y = Number(month.slice(0, 4))
  let m = Number(month.slice(5, 7)) + 1
  if (m === 13) {
    y++
    m = 1
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`
}

type MonthRange = { start: number; end: number; month: string }
const monthRanges: MonthRange[] = []
let lastRange: MonthRange | undefined

export function monthOf(ms: number) {
  if (lastRange && ms >= lastRange.start && ms < lastRange.end)
    return lastRange.month
  for (const r of monthRanges) {
    if (ms >= r.start && ms < r.end) {
      lastRange = r
      return r.month
    }
  }
  const month = chicagoDay(ms).slice(0, 7)
  const range: MonthRange = {
    start: monthStart(month),
    end: monthStart(nextMonth(month)),
    month,
  }
  if (monthRanges.length < 128) monthRanges.push(range)
  lastRange = range
  return month
}
