export const COVERAGE_SCENARIOS = ['preview', 'degraded'] as const
export const COVERAGE_REQUEST_SCENARIOS = [
  'new',
  'duplicate',
  'notice-failure',
  'rate-limited',
] as const

export type CoverageScenario = (typeof COVERAGE_SCENARIOS)[number]
export type CoverageRequestScenario =
  (typeof COVERAGE_REQUEST_SCENARIOS)[number]

export type CoverageState =
  'Supported' | 'Degraded' | 'Validating sources' | 'Paused' | 'Not supported'

export type CoverageBody = {
  id: string
  name: string
  state: CoverageState
  sourceKinds: string[]
  lastSuccessfulCheck?: string
  nextExpectedArtifact?: string
  /** The estimate behind `nextExpectedArtifact`; `by` is a calendar day. */
  nextExpected?: { sourceKind: string; by: string }
  limitation: string
  followAvailable: boolean
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * The "Next expected artifact" line. An estimated date stays an estimate of
 * the future only until it passes. After that the line says what Public
 * Parish knows: the estimate has passed and no newer artifact is recorded.
 * It does not say the body is late. The estimate only moves when a newer
 * document is processed, so a past date can also mean our checks are behind.
 * `today` is a calendar day, `YYYY-MM-DD`.
 */
export function expectedArtifactNote(
  body: Pick<CoverageBody, 'nextExpectedArtifact' | 'nextExpected'>,
  today: string,
): string {
  const expected = body.nextExpected
  if (
    expected &&
    ISO_DAY.test(expected.by) &&
    ISO_DAY.test(today) &&
    expected.by < today
  ) {
    return `${expected.sourceKind} was estimated by ${expected.by}, based on observed cadence. Public Parish has not recorded a newer ${expected.sourceKind} since.`
  }
  return body.nextExpectedArtifact ?? 'Not known'
}

export type CoverageRegion = {
  name: string
  bodies: CoverageBody[]
}

function pick<T extends string>(
  value: unknown,
  options: readonly T[],
): T | undefined {
  return typeof value === 'string' &&
    (options as readonly string[]).includes(value)
    ? (value as T)
    : undefined
}

export function parseCoverageSearch(search: Record<string, unknown>): {
  fixture?: CoverageScenario
} {
  return { fixture: pick(search.fixture, COVERAGE_SCENARIOS) }
}

export function parseCoverageRequestSearch(search: Record<string, unknown>): {
  fixture?: CoverageRequestScenario
} {
  return {
    fixture: pick(search.fixture, COVERAGE_REQUEST_SCENARIOS),
  }
}

export function getActiveCoverageFixture<T extends string>(
  scenario: T | undefined,
): T | undefined {
  return import.meta.env.DEV && scenario ? scenario : undefined
}

export function coverageStateDescription(state: CoverageState): string {
  switch (state) {
    case 'Supported':
      return 'The body passed the common source and evidence checks.'
    case 'Degraded':
      return 'Dated accepted records remain visible, but current decisions may be missing.'
    case 'Validating sources':
      return 'Public Parish is checking the body against the same coverage gate.'
    case 'Paused':
      return 'Monitoring stopped until a known source problem is resolved.'
    case 'Not supported':
      return 'This body has not passed the coverage gate.'
  }
}
