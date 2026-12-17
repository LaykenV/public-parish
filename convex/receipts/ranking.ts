import { isCalendarDay } from '../../src/lib/chicago-day'
import type { JurisdictionSlug, ReceiptStatus } from '../validators'

export type RankableReceipt = {
  decision?: { matterKey: string }
  _id: string
  sourceId: string
  jurisdictionSlug: JurisdictionSlug
  headline: string
  status: ReceiptStatus
  nextDeadline: { date?: string }
  moneyImpact: {
    amountUsd?: number
    summary: string
    items?: Array<{ amount: string; label: string; citationIndex: number }>
  }
  citizenHeatScore: number
  citations: Array<unknown>
  publishedAt?: number
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'will',
  'could',
  'would',
  'can',
  'may',
  'might',
  'its',
  'into',
  'over',
  'under',
  'more',
  'than',
  'about',
  'after',
  'before',
  'between',
  'approximately',
  'estimated',
  'proposed',
  'approved',
  'approves',
  'approve',
  'adopts',
  'adopted',
  'adopt',
  'seeks',
  'seek',
  'plans',
  'plan',
  'sets',
  'set',
  'weighs',
  'weigh',
  'backs',
  'back',
  'reviews',
  'review',
  'hear',
  'hears',
  'hearing',
  'schedules',
  'schedule',
  'lists',
  'list',
  'starts',
  'start',
  'introduces',
  'introduce',
  'revises',
  'revise',
  'moves',
  'move',
  'adds',
  'add',
  'award',
  'awarded',
  'awards',
  'act',
  'action',
  'vote',
  'votes',
  'agenda',
  'meeting',
  'final',
  'public',
  'new',
  'first',
  'year',
  'parish',
  'city',
  'town',
  'council',
  'councils',
  'board',
  'police',
  'jury',
  'committee',
  'commission',
  'panel',
  'district',
  'louisiana',
  'state',
  'government',
  'consolidated',
  'school',
  'department',
  'office',
  'authority',
  'project',
  'projects',
  'contract',
  'contracts',
  'bid',
  'bids',
  'deal',
  'agreement',
  'item',
  'items',
  'proposal',
  'ordinance',
  'resolution',
  'million',
  'billion',
  'thousand',
  'hundred',
  'dollar',
  'dollars',
  'percent',
  'not',
  'exceed',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'january',
  'february',
  'march',
  'april',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'fy',
  'on',
  'in',
  'to',
  'of',
  'at',
  'by',
  'up',
  'as',
  'an',
  'be',
  'is',
  'it',
  'lafayette',
  'rapides',
  'bossier',
  'orleans',
  'calcasieu',
  'ascension',
  'ouachita',
  'livingston',
  'tangipahoa',
  'plaquemines',
  'bernard',
  'vermilion',
  'baton',
  'rouge',
  'east',
  'west',
  'monroe',
  'alexandria',
  'gonzales',
  'sulphur',
  'lake',
  'charles',
  'shreveport',
  'swbno',
  'lpsc',
  'lla',
  'inc',
  'llc',
  'corp',
  'company',
  'utility',
  'utilities',
  'regulator',
  'regulators',
  'hire',
  'hires',
  'case',
  'considers',
  'consider',
  'shows',
  'show',
  'projected',
  'forecast',
])

// Generic civic nouns that frequently recur across unrelated items within the
// same governing body. Keep entity, vendor, road, and project names out so
// distinct items (e.g. SWEPCO vs Utilities Inc., Loranger vs Ponchatoula) stay
// separate.
const GENERIC_WORDS = new Set([
  'tax',
  'taxes',
  'break',
  'breaks',
  'rate',
  'rates',
  'increase',
  'interim',
  'settlement',
  'short',
  'term',
  'rental',
  'property',
  'sale',
  'sales',
  'use',
  'sewer',
  'water',
  'drainage',
  'street',
  'road',
  'power',
  'budget',
  'fund',
  'funds',
  'fee',
  'fees',
  'bond',
  'bonds',
  'transfer',
  'application',
  'rule',
  'rules',
  'change',
  'order',
  'rezone',
  'rezoning',
  'zoning',
  'addition',
  'classroom',
  'repair',
  'renovation',
  'replacement',
  'purchase',
  'service',
  'center',
  'program',
  'system',
  'work',
  'local',
  'commercial',
  'business',
  'license',
  'permit',
  'operating',
  'capital',
  'annual',
  'industrial',
  'special',
  'election',
  'ballot',
  'amendment',
  'grant',
  'loan',
  'pay',
  'raise',
  'cost',
  'share',
  'high',
  'middle',
  'elementary',
  'bridge',
  'park',
  'parks',
  'lane',
  'drive',
  'avenue',
  'highway',
  'hwy',
  'north',
  'south',
  'central',
  'wide',
  'citywide',
])

// Matches currency values like "$730,225", "$17.97M", "$100 billion", or OCR
// typos like "$147, 200.00" while never merging "$5, 10 homes" into 510.
const DOLLAR_RE =
  /\$(\d+(?:,\s?\d{3})*(?:\.\d+)?)\s*(billion|million|thousand|b|m|k)?\b/gi
const DAY_MS = 86_400_000
const MEGAPROJECT_THRESHOLD_USD = 1_000_000_000
const MAX_SAME_STORY_GAP_DAYS = 120
const LARGE_AMOUNT_GAP_EXEMPTION_USD = 100_000
const UNSEEN_PARISH_SCORE_WINDOW = 25

// Parish / city names whose leading compass word is part of the place name
// rather than a directional street or quadrant qualifier.
const COMPASS_PLACE_RE =
  /\b(?:east\s+baton\s+rouge|west\s+baton\s+rouge|west\s+monroe|east\s+feliciana|west\s+feliciana|east\s+carroll|west\s+carroll)\b/gi

const AMENDMENT_RE = /\b(?:amend|amended|amends|amendments?|supplemental)\b/i

type IdentifierKind =
  | 'district'
  | 'ward'
  | 'route'
  | 'interstate'
  | 'address'
  | 'percent'
  | 'millage'
  | 'compass'
type IdentifierMap = Partial<Record<IdentifierKind, Set<string>>>
type BudgetKind = 'operating_only' | 'capital_only' | 'general'

type YearInfo = {
  ranges: Set<string>
  singles: Set<string>
}

type PreparedReceipt<T extends RankableReceipt> = {
  receipt: T
  amounts: Array<number>
  tokens: Set<string>
  specificTokens: Array<string>
  headlineYears: YearInfo
  allYears: YearInfo
  identifiers: IdentifierMap
  isAmendment: boolean
  adoptedBudget: boolean
  budgetKind: BudgetKind
  dateMs: number | null
}

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ings')) return word.slice(0, -4)
  if (word.length > 4 && word.endsWith('ing')) return word.slice(0, -3)
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && word.endsWith('es') && !word.endsWith('ses'))
    return word.slice(0, -2)
  if (
    word.length > 3 &&
    word.endsWith('s') &&
    !word.endsWith('ss') &&
    !word.endsWith('us')
  ) {
    return word.slice(0, -1)
  }
  return word
}

function extractAmounts(receipt: RankableReceipt): Array<number> {
  const amounts: Array<number> = []
  if (
    receipt.moneyImpact.amountUsd !== undefined &&
    receipt.moneyImpact.amountUsd > 0
  ) {
    amounts.push(receipt.moneyImpact.amountUsd)
  }
  for (const match of receipt.headline.matchAll(DOLLAR_RE)) {
    const base = Number.parseFloat(match[1].replace(/[,\s]/g, ''))
    if (!Number.isFinite(base) || base <= 0) continue
    const rawUnit = match[2] as string | undefined
    const unit = rawUnit ? rawUnit.toLowerCase() : ''
    const mult =
      unit === 'billion' || unit === 'b'
        ? 1e9
        : unit === 'million' || unit === 'm'
          ? 1e6
          : unit === 'thousand' || unit === 'k'
            ? 1e3
            : 1
    amounts.push(base * mult)
  }
  return amounts
}

function amountsClose(a: number, b: number): boolean {
  const high = Math.max(a, b)
  const low = Math.min(a, b)
  return high > 0 && (high - low) / high <= 0.002
}

function compareAmounts(
  aAmounts: ReadonlyArray<number>,
  bAmounts: ReadonlyArray<number>,
): { relation: 'match' | 'conflict' | 'unknown'; maxMatchedUsd: number } {
  if (!aAmounts.length || !bAmounts.length) {
    return { relation: 'unknown', maxMatchedUsd: 0 }
  }
  let maxMatchedUsd = 0
  for (const a of aAmounts) {
    for (const b of bAmounts) {
      if (amountsClose(a, b)) {
        maxMatchedUsd = Math.max(maxMatchedUsd, a, b)
      }
    }
  }
  return maxMatchedUsd > 0
    ? { relation: 'match', maxMatchedUsd }
    : { relation: 'conflict', maxMatchedUsd: 0 }
}

function headlineTokens(headline: string): Set<string> {
  const cleaned = headline
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(DOLLAR_RE, ' ')
    .replace(/\b20\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
  const tokens = new Set<string>()
  for (const raw of cleaned.split(/\s+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) continue
    const stemmed = stem(raw)
    if (stemmed.length < 3 || STOP_WORDS.has(stemmed)) continue
    tokens.add(stemmed)
  }
  return tokens
}

// Preserves fiscal year ranges ("2025-2026" vs "2026-2027") separately from
// standalone years so adjacent fiscal years never falsely overlap on "2026".
function extractYearInfo(text: string): YearInfo {
  const ranges = new Set<string>()
  const singles = new Set<string>()

  // Strip full ISO calendar dates ("2026-12-17") so they are never misread
  // as fiscal-year ranges ("2026-2012").
  const withoutIsoDates = text.replace(
    /\b(20\d{2})-\d{2}-\d{2}\b/g,
    (_match, year: string) => {
      singles.add(year)
      return ' '
    },
  )

  const strippedRanges = withoutIsoDates
    .replace(
      /\bfy\s*(\d{2,4})\s*[-–/]\s*(\d{2,4})\b/gi,
      (_match, startRaw: string, endRaw: string) => {
        const start = startRaw.length === 2 ? `20${startRaw}` : startRaw
        const end =
          endRaw.length === 2 ? `${start.slice(0, 2)}${endRaw}` : endRaw
        ranges.add(`${start}-${end}`)
        return ' '
      },
    )
    .replace(
      /\b(20\d{2})\s*[-–/]\s*(?:20)?(\d{2})\b/g,
      (_match, start: string, endTwo: string) => {
        ranges.add(`${start}-${start.slice(0, 2)}${endTwo}`)
        return ' '
      },
    )

  for (const match of strippedRanges.matchAll(/\bfy\s*(\d{2,4})\b/gi)) {
    const raw = match[1]
    singles.add(raw.length === 2 ? `20${raw}` : raw)
  }
  for (const match of strippedRanges.matchAll(/\b(20\d{2})\b/g)) {
    singles.add(match[1])
  }
  return { ranges, singles }
}

function hasAnyYear(info: YearInfo): boolean {
  return info.ranges.size > 0 || info.singles.size > 0
}

function rangeParts(range: string): [string, string] {
  const [start, end] = range.split('-')
  return [start, end]
}

function yearInfosOverlap(a: YearInfo, b: YearInfo): boolean {
  // If both specify explicit ranges (e.g. FY 2025-2026 vs FY 2026-2027), the
  // ranges themselves must match.
  if (a.ranges.size > 0 && b.ranges.size > 0) {
    if (setsOverlap(a.ranges, b.ranges)) return true
    // Still allow if they also share a standalone year not solely from adjacent ranges.
    return (
      a.singles.size > 0 &&
      b.singles.size > 0 &&
      setsOverlap(a.singles, b.singles)
    )
  }
  // One has a range and the other has a single year: overlap if the single
  // year is part of the range (e.g. "FY 2026-2027" and "2027").
  if (a.ranges.size > 0 && b.singles.size > 0) {
    for (const r of a.ranges) {
      const [start, end] = rangeParts(r)
      if (b.singles.has(start) || b.singles.has(end)) return true
    }
    return a.singles.size > 0 && setsOverlap(a.singles, b.singles)
  }
  if (b.ranges.size > 0 && a.singles.size > 0) {
    for (const r of b.ranges) {
      const [start, end] = rangeParts(r)
      if (a.singles.has(start) || a.singles.has(end)) return true
    }
    return b.singles.size > 0 && setsOverlap(a.singles, b.singles)
  }
  return setsOverlap(a.singles, b.singles)
}

function setsOverlap<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  for (const value of a) {
    if (b.has(value)) return true
  }
  return false
}

function addIdentifier(
  map: IdentifierMap,
  kind: IdentifierKind,
  value: string,
): void {
  const set = map[kind] ?? new Set<string>()
  set.add(value)
  map[kind] = set
}

// Preserves identifying numbers, percentages, and directional qualifiers
// stripped by general tokenization so distinct items ("District #1" vs
// "District #2", "LA-1 South" vs "LA-2 South", "5%" vs "8%", "East Main Street"
// vs "West Main Street") never collapse.
function extractIdentifiers(headline: string): IdentifierMap {
  const ids: IdentifierMap = {}
  const lower = headline.toLowerCase()

  const districtSkip = new Set([
    'of',
    'in',
    'to',
    'on',
    'is',
    'at',
    'by',
    'as',
    'an',
    'or',
    'be',
    'no',
  ])
  for (const m of lower.matchAll(
    /\bdistrict\s*(?:#\s*|no\.?\s*)?(\d+|[a-z]{1,2})\b/g,
  )) {
    const token = m[1]
    if (!districtSkip.has(token)) {
      addIdentifier(ids, 'district', token)
    }
  }
  for (const m of lower.matchAll(/\bward\s*(?:#\s*|no\.?\s*)?(\d+)\b/g)) {
    addIdentifier(ids, 'ward', m[1])
  }
  for (const m of lower.matchAll(
    /\b(?:highway|hwy\.?|la\.?|route|rte\.?|u\.?s\.?)[-\s]+(\d+)(?:\s+(north|south|east|west))?\b/g,
  )) {
    const dir = m[2] as string | undefined
    addIdentifier(ids, 'route', dir ? `${m[1]}-${dir}` : m[1])
  }
  for (const m of lower.matchAll(/\bi-(\d+)\b/g)) {
    addIdentifier(ids, 'interstate', m[1])
  }
  for (const m of lower.matchAll(
    /\b(\d{3,5})\s+[a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+){0,2}\s+(?:drive|dr\.?|road|rd\.?|street|st\.?|lane|ln\.?|avenue|ave\.?|blvd\.?|boulevard|parkway|pkwy\.?)\b/g,
  )) {
    if (!/^20\d{2}$/.test(m[1])) {
      addIdentifier(ids, 'address', m[1])
    }
  }
  for (const m of lower.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:%|percent\b)/g)) {
    addIdentifier(ids, 'percent', String(Number.parseFloat(m[1])))
  }
  for (const m of lower.matchAll(/\b(\d+(?:\.\d+)?)(?:-mill\b|\s+mills?\b)/g)) {
    addIdentifier(ids, 'millage', String(Number.parseFloat(m[1])))
  }

  const withoutPlaceCompass = lower.replace(COMPASS_PLACE_RE, ' ')
  for (const m of withoutPlaceCompass.matchAll(
    /\b(north|south|east|west)\s+[a-z]/g,
  )) {
    addIdentifier(ids, 'compass', m[1])
  }

  return ids
}

function identifiersConflict(a: IdentifierMap, b: IdentifierMap): boolean {
  const kinds: ReadonlyArray<IdentifierKind> = [
    'district',
    'ward',
    'route',
    'interstate',
    'address',
    'percent',
    'millage',
    'compass',
  ]
  for (const kind of kinds) {
    const setA = a[kind]
    const setB = b[kind]
    if (!setA?.size || !setB?.size) continue
    if (!setsOverlap(setA, setB)) {
      if (kind === 'route') {
        const compatible = [...setA].some((x) => {
          const [numX, dirX] = x.split('-')
          return [...setB].some((y) => {
            const [numY, dirY] = y.split('-')
            return numX === numY && (!dirX || !dirY || dirX === dirY)
          })
        })
        if (compatible) continue
      }
      return true
    }
  }
  return false
}

function isAdoptedAnnualBudget(receipt: RankableReceipt): boolean {
  return (
    receipt.status === 'approved' &&
    /\badopts?\b/i.test(receipt.headline) &&
    /\bbudget\b/i.test(receipt.headline) &&
    !AMENDMENT_RE.test(receipt.headline) &&
    !/\b(?:revised|revision|hearing|schedule)\b/i.test(receipt.headline)
  )
}

function classifyBudgetKind(headline: string): BudgetKind {
  const hasOperating = /\boperating\b/i.test(headline)
  const hasCapital = /\bcapital\b/i.test(headline)
  if (hasOperating && !hasCapital) return 'operating_only'
  if (hasCapital && !hasOperating) return 'capital_only'
  return 'general'
}

function parseIsoDay(iso: string | undefined): number | null {
  return isCalendarDay(iso) ? Date.parse(`${iso}T00:00:00Z`) : null
}

function prepareReceipt<T extends RankableReceipt>(
  receipt: T,
): PreparedReceipt<T> {
  const tokens = headlineTokens(receipt.headline)
  const specificTokens = [...tokens].filter((t) => !GENERIC_WORDS.has(t))
  const headlineYears = extractYearInfo(receipt.headline)
  const allYears = extractYearInfo(
    `${receipt.headline} ${receipt.moneyImpact.summary}`,
  )
  const deadlineMs = parseIsoDay(receipt.nextDeadline.date)
  const dateMs =
    deadlineMs ??
    (receipt.publishedAt !== undefined && receipt.publishedAt > 0
      ? receipt.publishedAt
      : null)

  return {
    receipt,
    amounts: extractAmounts(receipt),
    tokens,
    specificTokens,
    headlineYears,
    allYears,
    identifiers: extractIdentifiers(receipt.headline),
    isAmendment: AMENDMENT_RE.test(receipt.headline),
    adoptedBudget: isAdoptedAnnualBudget(receipt),
    budgetKind: classifyBudgetKind(receipt.headline),
    dateMs,
  }
}

function isSamePreparedStory<T extends RankableReceipt>(
  a: PreparedReceipt<T>,
  b: PreparedReceipt<T>,
): boolean {
  if (a.receipt.decision || b.receipt.decision)
    return a.receipt.decision?.matterKey === b.receipt.decision?.matterKey
  if (a.receipt.jurisdictionSlug !== b.receipt.jurisdictionSlug) return false
  if (a.receipt.sourceId !== b.receipt.sourceId) return false

  // Never hide a denial behind an approval or completion, or vice versa.
  const aDenied = a.receipt.status === 'denied'
  const bDenied = b.receipt.status === 'denied'
  const aPositiveFinal =
    a.receipt.status === 'approved' || a.receipt.status === 'completed'
  const bPositiveFinal =
    b.receipt.status === 'approved' || b.receipt.status === 'completed'
  if ((aDenied && bPositiveFinal) || (bDenied && aPositiveFinal)) {
    return false
  }

  // Keep amendments / supplemental actions separate from the base item.
  if (a.isAmendment !== b.isAmendment) {
    return false
  }

  // Reject conflicting explicit years or fiscal-year ranges ("FY 2025-2026" vs
  // "FY 2026-2027", "2026 millage" vs "2027 millage") before similarity matching.
  if (
    hasAnyYear(a.headlineYears) &&
    hasAnyYear(b.headlineYears) &&
    !yearInfosOverlap(a.headlineYears, b.headlineYears)
  ) {
    return false
  }

  // Reject conflicting districts, wards, routes, interstates, addresses,
  // percentages, millages, or directional qualifiers.
  if (identifiersConflict(a.identifiers, b.identifiers)) {
    return false
  }

  // Keep separate operating-only and capital-only budgets distinct.
  if (
    (a.budgetKind === 'operating_only' && b.budgetKind === 'capital_only') ||
    (a.budgetKind === 'capital_only' && b.budgetKind === 'operating_only')
  ) {
    return false
  }

  const { relation: amountRelation, maxMatchedUsd } = compareAmounts(
    a.amounts,
    b.amounts,
  )

  // Symmetric date-proximity guard: only exempt distant (>120d) records when
  // the matched dollar figure itself is at least $100,000.
  if (a.dateMs !== null && b.dateMs !== null) {
    const gapDays = Math.abs(a.dateMs - b.dateMs) / DAY_MS
    const hasSharedLargeAmount =
      amountRelation === 'match' &&
      maxMatchedUsd >= LARGE_AMOUNT_GAP_EXEMPTION_USD
    if (gapDays > MAX_SAME_STORY_GAP_DAYS && !hasSharedLargeAmount) {
      return false
    }
  }

  const shared: Array<string> = []
  for (const token of a.tokens) {
    if (b.tokens.has(token)) shared.push(token)
  }

  const specificShared = shared.filter((t) => !GENERIC_WORDS.has(t))

  // Never merge two receipts that name completely different specific entities,
  // companies, libraries/districts, roads, or projects.
  if (
    a.specificTokens.length > 0 &&
    b.specificTokens.length > 0 &&
    specificShared.length === 0
  ) {
    return false
  }

  // Multiple adopted annual budget PDFs from the same body for the same
  // explicit fiscal year (e.g. Lafayette's budget-by-fund, by-department, and
  // summary PDFs) represent one budget adoption, provided neither names a
  // separate sub-entity (like a library or fire district) and neither
  // conflicts on operating-only/capital-only amounts.
  if (
    a.adoptedBudget &&
    b.adoptedBudget &&
    hasAnyYear(a.allYears) &&
    hasAnyYear(b.allYears) &&
    yearInfosOverlap(a.allYears, b.allYears) &&
    !(a.specificTokens.length > 0 && specificShared.length === 0) &&
    !(b.specificTokens.length > 0 && specificShared.length === 0) &&
    !(
      (a.budgetKind !== 'general' || b.budgetKind !== 'general') &&
      amountRelation === 'conflict'
    )
  ) {
    return true
  }

  const specificUnion = new Set([...a.specificTokens, ...b.specificTokens]).size
  const specificJaccard = specificUnion
    ? specificShared.length / specificUnion
    : 0

  const inter = shared.length
  const minSize = Math.min(a.tokens.size, b.tokens.size)
  const union = a.tokens.size + b.tokens.size - inter
  const jaccard = union ? inter / union : 0
  const overlap = minSize ? inter / minSize : 0

  if (amountRelation === 'conflict') {
    const bothMegaproject =
      Math.max(...a.amounts) >= MEGAPROJECT_THRESHOLD_USD &&
      Math.max(...b.amounts) >= MEGAPROJECT_THRESHOLD_USD
    return (
      bothMegaproject &&
      specificShared.length >= 2 &&
      specificJaccard >= 0.4 &&
      inter >= 4 &&
      overlap >= 0.75
    )
  }

  if (amountRelation === 'match') {
    if (
      specificShared.length >= 1 &&
      specificJaccard >= 0.3 &&
      inter >= 2 &&
      (overlap >= 0.4 || jaccard >= 0.3)
    ) {
      return true
    }
    if (
      a.specificTokens.length === 0 &&
      b.specificTokens.length === 0 &&
      inter >= 2 &&
      overlap >= 0.65
    ) {
      return true
    }
    if (
      (a.specificTokens.length === 0 || b.specificTokens.length === 0) &&
      inter >= 2 &&
      overlap >= 0.75
    ) {
      return true
    }
    return false
  }

  if (a.specificTokens.length === 0 && b.specificTokens.length === 0) {
    return inter >= 2 && (jaccard >= 0.6 || (inter >= 3 && overlap >= 0.8))
  }

  if (specificShared.length >= 1 && specificJaccard >= 0.4) {
    if (inter >= 3 && (jaccard >= 0.5 || overlap >= 0.75)) return true
    if (inter >= 2 && jaccard >= 0.65) return true
  }

  return false
}

// High-precision duplicate detector for receipts covering the same government
// matter (agenda + vote minutes, repeated deferred agendas, duplicate budget
// PDFs or press releases from the same body).
export function isSameStory(a: RankableReceipt, b: RankableReceipt): boolean {
  return isSamePreparedStory(prepareReceipt(a), prepareReceipt(b))
}

// Pure per-item sort key guaranteeing a strict, transitive, order-independent
// total order for choosing the canonical representative of a story cluster.
function representativeTier(receipt: RankableReceipt, today: string): number {
  if (receipt.status === 'completed') return 4
  if (receipt.status === 'approved' || receipt.status === 'denied') return 3
  if (receipt.status === 'ongoing') return 2
  const date = receipt.nextDeadline.date
  if (isCalendarDay(date)) {
    return date >= today ? 2 : 0
  }
  return 1
}

export function compareRepresentative(
  a: RankableReceipt,
  b: RankableReceipt,
  today: string,
): number {
  const tierA = representativeTier(a, today)
  const tierB = representativeTier(b, today)
  if (tierA !== tierB) return tierB - tierA

  // Among non-final records (repeated agendas or updated forecasts), prefer
  // the latest scheduled/dated entry.
  const dateA =
    tierA < 3 && isCalendarDay(a.nextDeadline.date) ? a.nextDeadline.date : ''
  const dateB =
    tierB < 3 && isCalendarDay(b.nextDeadline.date) ? b.nextDeadline.date : ''
  if (dateA !== dateB) return dateB.localeCompare(dateA)

  // Prefer receipts with itemized spending-to-quote breakdowns.
  const itemsA = a.moneyImpact.items?.length ? 1 : 0
  const itemsB = b.moneyImpact.items?.length ? 1 : 0
  if (itemsA !== itemsB) return itemsB - itemsA

  if (a.citizenHeatScore !== b.citizenHeatScore) {
    return b.citizenHeatScore - a.citizenHeatScore
  }
  if (a.citations.length !== b.citations.length) {
    return b.citations.length - a.citations.length
  }
  if ((a.publishedAt ?? 0) !== (b.publishedAt ?? 0)) {
    return (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
  }
  return a._id.localeCompare(b._id)
}

// Effective feed score: rewards binding outcomes and truly upcoming votes, and
// gently decays past-date agenda items so stale notices do not outrank real
// decisions.
export function feedRankScore(receipt: RankableReceipt, today: string): number {
  let score = receipt.citizenHeatScore
  if (
    receipt.status === 'approved' ||
    receipt.status === 'denied' ||
    receipt.status === 'completed'
  ) {
    score += 4
  } else if (
    receipt.status === 'upcoming_vote' ||
    receipt.status === 'proposed'
  ) {
    const todayMs = parseIsoDay(today)
    const dateMs = parseIsoDay(receipt.nextDeadline.date)
    if (todayMs !== null && dateMs !== null) {
      const diffDays = Math.floor((dateMs - todayMs) / DAY_MS)
      if (diffDays >= 0) {
        score += diffDays <= 14 ? 7 : 4
      } else {
        score -= diffDays < -30 ? 12 : 7
      }
    }
  }
  return score
}

const DIVERSITY_PAGE_SIZE = 6
const MAX_STATEWIDE_PER_PAGE = 2

// Keeps the unfiltered "All receipts" homepage balanced across statewide and
// local parishes: at most 2 statewide items per 6-card page, at most 1 per
// parish per page, and never two from the same place back-to-back while other
// places remain available. Unseen parishes are preferred over repeat parishes
// only when their score is within UNSEEN_PARISH_SCORE_WINDOW of the top
// eligible candidate.
export function interleaveByPlace<
  T extends { jurisdictionSlug: JurisdictionSlug },
>(items: ReadonlyArray<T>, scoreOf?: (item: T) => number): Array<T> {
  const remaining = [...items]
  const ordered: Array<T> = []
  const seenParishes = new Set<JurisdictionSlug>()

  while (remaining.length > 0) {
    const pageStart =
      Math.floor(ordered.length / DIVERSITY_PAGE_SIZE) * DIVERSITY_PAGE_SIZE
    const pageSlice = ordered.slice(pageStart)
    const lastPlace = ordered[ordered.length - 1]?.jurisdictionSlug
    const statewideInPage = pageSlice.filter(
      (item) => item.jurisdictionSlug === 'louisiana',
    ).length
    const parishesInPage = new Set(
      pageSlice
        .filter((item) => item.jurisdictionSlug !== 'louisiana')
        .map((item) => item.jurisdictionSlug),
    )

    const passesPageCaps = (item: T) => {
      if (item.jurisdictionSlug === lastPlace) return false
      if (
        item.jurisdictionSlug === 'louisiana' &&
        statewideInPage >= MAX_STATEWIDE_PER_PAGE
      ) {
        return false
      }
      if (
        item.jurisdictionSlug !== 'louisiana' &&
        parishesInPage.has(item.jurisdictionSlug)
      ) {
        return false
      }
      return true
    }

    const bestEligible = remaining.findIndex(passesPageCaps)
    let pick = bestEligible
    if (bestEligible !== -1) {
      const topScore = scoreOf ? scoreOf(remaining[bestEligible]) : undefined
      const unseenPick = remaining.findIndex((item) => {
        if (!passesPageCaps(item)) return false
        if (
          item.jurisdictionSlug !== 'louisiana' &&
          seenParishes.has(item.jurisdictionSlug)
        ) {
          return false
        }
        if (topScore !== undefined && scoreOf) {
          return topScore - scoreOf(item) <= UNSEEN_PARISH_SCORE_WINDOW
        }
        return true
      })
      if (unseenPick !== -1) pick = unseenPick
    }

    if (pick === -1)
      pick = remaining.findIndex((item) => item.jurisdictionSlug !== lastPlace)
    if (pick === -1) pick = 0

    const [chosen] = remaining.splice(pick, 1)
    ordered.push(chosen)
    if (chosen.jurisdictionSlug !== 'louisiana') {
      seenParishes.add(chosen.jurisdictionSlug)
    }
  }

  return ordered
}

export function rankAndDedupeReceipts<T extends RankableReceipt>(
  receipts: ReadonlyArray<T>,
  options: { today: string; diversifyPlaces: boolean },
): Array<T> {
  // Precompute tokens, amounts, years, and identifiers once per receipt so
  // clustering stays fast even on large single-source parish windows.
  const prepared = receipts
    .slice()
    .sort((a, b) => compareRepresentative(a, b, options.today))
    .map(prepareReceipt)

  // Seed each cluster with its strongest canonical representative first so
  // clustering never chains unrelated items transitively.
  const representatives: Array<PreparedReceipt<T>> = []
  for (const candidate of prepared) {
    if (representatives.some((rep) => isSamePreparedStory(rep, candidate))) {
      continue
    }
    representatives.push(candidate)
  }

  const scoreMap = new Map<string, number>()
  const winners = representatives.map((rep) => {
    scoreMap.set(rep.receipt._id, feedRankScore(rep.receipt, options.today))
    return rep.receipt
  })

  winners.sort(
    (a, b) =>
      (scoreMap.get(b._id) ?? 0) - (scoreMap.get(a._id) ?? 0) ||
      b.citizenHeatScore - a.citizenHeatScore ||
      (b.publishedAt ?? 0) - (a.publishedAt ?? 0) ||
      a._id.localeCompare(b._id),
  )

  return options.diversifyPlaces
    ? interleaveByPlace(winners, (item) => scoreMap.get(item._id) ?? 0)
    : winners
}
