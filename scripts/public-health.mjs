// Weekly public health check. Reads the same public coverage query the
// Coverage page uses and fails when a body is worse off than the recorded
// baseline. It reads public data only and needs no secret.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const QUERY_URL = 'https://befitting-flamingo-587.convex.cloud/api/query'
const DAY_MS = 86_400_000
const RANK = { Supported: 0, 'Validating sources': 1, Degraded: 2, Paused: 3, 'Not supported': 4 }

/**
 * Compare the live coverage view with the baseline.
 * A problem is a change for the worse: a body that is missing, a state worse
 * than the baseline records, or a last successful check older than
 * `maxAgeDays` on a body the baseline does not already list as stale.
 * `improved` lists bodies now better than their entry. They never fail the
 * run. They are a prompt to tighten the baseline.
 */
export function assessPublicHealth(regions, baseline, now) {
  const live = new Map(regions.flatMap(region => region.bodies.map(body => [body.id, body])))
  const rows = []
  const problems = []
  const improved = []
  // Without a limit, `age > undefined` is always false and stopped checks would pass.
  if (!(Number.isFinite(baseline.maxAgeDays) && baseline.maxAgeDays > 0)) {
    problems.push('The baseline has no usable maxAgeDays. Fix the baseline.')
  }
  for (const [id, expected] of Object.entries(baseline.bodies)) {
    // A misspelled baseline state would rank below everything and silence the body.
    if (!(expected.state in RANK)) problems.push(`${id} has an unknown baseline state "${expected.state}". Fix the baseline.`)
    const body = live.get(id)
    if (!body) {
      problems.push(`${id} is missing from the public coverage query.`)
      rows.push({ id, state: 'missing', lastSuccessfulCheck: null, ageDays: null })
      continue
    }
    const checkedAt = body.lastSuccessfulCheck ? Date.parse(body.lastSuccessfulCheck) : NaN
    const ageDays = Number.isFinite(checkedAt) ? Math.floor((now - checkedAt) / DAY_MS) : null
    rows.push({ id, state: body.state, lastSuccessfulCheck: body.lastSuccessfulCheck ?? null, ageDays })
    if ((RANK[body.state] ?? 9) > (RANK[expected.state] ?? 9)) {
      problems.push(`${id} is ${body.state}. The baseline records ${expected.state}.`)
    } else if ((RANK[body.state] ?? 9) < (RANK[expected.state] ?? -1)) {
      improved.push(`${id} is ${body.state}. The baseline still records ${expected.state}.`)
    }
    if (expected.stale && ageDays !== null && ageDays <= baseline.maxAgeDays) {
      improved.push(`${id} was checked ${ageDays} days ago. The baseline still marks it stale.`)
    }
    if (!expected.stale && (ageDays === null || ageDays > baseline.maxAgeDays)) {
      problems.push(
        ageDays === null
          ? `${id} has no successful check.`
          : `${id} was last checked ${ageDays} days ago. The limit is ${baseline.maxAgeDays}.`,
      )
    }
  }
  for (const id of live.keys()) {
    if (!(id in baseline.bodies)) problems.push(`${id} is public but not in the baseline. Add it.`)
  }
  const entries = Object.values(baseline.bodies)
  return {
    rows,
    problems,
    improved,
    baseline: {
      recorded: baseline.recorded,
      maxAgeDays: baseline.maxAgeDays,
      notSupported: entries.filter(entry => entry.state !== 'Supported').length,
      stale: entries.filter(entry => entry.stale).length,
      total: entries.length,
    },
  }
}

export function healthSummary({ rows, problems, improved, baseline }) {
  const table = [
    '| Body | State | Last successful check | Age in days |',
    '| --- | --- | --- | --- |',
    ...rows.map(row => `| ${row.id} | ${row.state} | ${row.lastSuccessfulCheck?.slice(0, 10) ?? 'none'} | ${row.ageDays ?? 'n/a'} |`),
  ].join('\n')
  // The baseline's own numbers go in every summary, so a pass is not read as healthy.
  const recorded = `The baseline was recorded on ${baseline.recorded}. On that day ${baseline.notSupported} of ${baseline.total} bodies were not Supported and ${baseline.stale} were marked stale, so their check dates are not watched. A pass does not mean coverage is healthy.`
  const verdict = problems.length
    ? `Worse than the baseline:\n\n${problems.map(problem => `- ${problem}`).join('\n')}`
    : 'No body is worse than the baseline.'
  const better = improved.length
    ? `\n\nBetter than the baseline. Tighten these entries so a relapse fails:\n\n${improved.map(item => `- ${item}`).join('\n')}`
    : ''
  return `## Public Parish coverage health\n\n${verdict}\n\n${recorded}${better}\n\n${table}\n`
}

async function main() {
  const baseline = JSON.parse(readFileSync(new URL('./public-health-baseline.json', import.meta.url), 'utf8'))
  const response = await fetch(QUERY_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'coverage/publicHealth:regions', args: {}, format: 'json' }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`Coverage query returned HTTP ${response.status}`)
  const result = await response.json()
  if (result.status !== 'success') throw new Error(`Coverage query failed: ${result.errorMessage ?? result.status}`)
  const report = assessPublicHealth(result.value, baseline, Date.now())
  const summary = healthSummary(report)
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs')
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  }
  if (report.problems.length) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
