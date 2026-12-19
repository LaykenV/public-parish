// Public Parish V3 — Executable Proof Scorecard Runner
// Runs the 4 zero-cost local convex-test proof drills and prints a structured
// human scorecard table + JSON report. Zero paid API calls by default.
//
// Usage:
//   npx jiti scripts/v3-proof-runner.ts [--proof all|1|2|3|4] [--json] [--out <file>]

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

type ProofId = '1' | '2' | '3' | '4'

type ProofSpec = {
  id: ProofId
  name: string
  file: string
  testNamePattern?: string
  passBar: string
}

type VitestJsonAssertion = {
  fullName: string
  status: 'passed' | 'failed' | 'pending' | 'skipped' | 'todo'
  duration?: number
  failureMessages?: Array<string>
}

type VitestJsonSuite = {
  name: string
  status: string
  assertionResults?: Array<VitestJsonAssertion>
}

type VitestJsonReport = {
  success: boolean
  numTotalTests: number
  numPassedTests: number
  numFailedTests: number
  numPendingTests: number
  testResults?: Array<VitestJsonSuite>
}

type ProofResult = {
  id: ProofId
  name: string
  file: string
  passBar: string
  passed: boolean
  testsPassed: number
  testsFailed: number
  testsTotal: number
  durationMs: number
  failures: Array<string>
}

type ProofScorecard = {
  schemaVersion: 'v3-proof-scorecard-1'
  runAt: string
  requestedProof: string
  paidApiCalls: 0
  overallPassed: boolean
  summary: {
    proofsPassed: number
    proofsTotal: number
    testsPassed: number
    testsFailed: number
    testsTotal: number
    totalDurationMs: number
  }
  proofs: Array<ProofResult>
}

const PROOF_SPECS: ReadonlyArray<ProofSpec> = [
  {
    id: '1',
    name: 'Proof 1: State Machine & "Recover the 117"',
    file: 'evals/v3/stateMachineAndHunter.test.ts',
    testNamePattern: 'Proof 1:',
    passBar: '23 undated in_committee, >90% recovery, 4 PRR drafts, 0 invented outcomes',
  },
  {
    id: '2',
    name: 'Proof 2: Rapides Rescue & Video Reconciliation',
    file: 'evals/v3/stateMachineAndHunter.test.ts',
    testNamePattern: 'Proof 2:',
    passBar: 'Rapides live with all 7 visual blocks + automatic video_to_minutes correction',
  },
  {
    id: '3',
    name: 'Proof 3: Adversarial Truth Gate & Token Isolation',
    file: 'evals/v3/adversarialGate.test.ts',
    passBar: '100% rejection across 60 poisoned payloads + clean baseline + HTTP 401 isolation',
  },
  {
    id: '4',
    name: 'Proof 4: 64-Parish Fault, Lease Recovery & Cutover',
    file: 'evals/v3/faultAndCutoverDrill.test.ts',
    passBar: '64 parishes deduped, amended PDFs enqueued, 0 lost work on crash, clean rollback',
  },
]

function parseVitestJson(rawStdout: string): VitestJsonReport | null {
  const trimmed = rawStdout.trim()
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
    return null
  }
  try {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as VitestJsonReport
  } catch {
    return null
  }
}

function runProof(spec: ProofSpec, repoRoot: string): ProofResult {
  const vitestArgs = ['vitest', 'run', spec.file, '--reporter=json']
  if (spec.testNamePattern !== undefined) {
    vitestArgs.push('-t', spec.testNamePattern)
  }

  const startedAt = Date.now()
  const child = spawnSync('npx', vitestArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: false,
    env: {
      ...process.env,
      CI: '1',
    },
  })
  const durationMs = Date.now() - startedAt
  const parsed = parseVitestJson(child.stdout)

  if (parsed === null) {
    const errText =
      child.stderr.trim() ||
      child.stdout.trim() ||
      `Vitest exited with code ${String(child.status)}`
    return {
      id: spec.id,
      name: spec.name,
      file: spec.file,
      passBar: spec.passBar,
      passed: false,
      testsPassed: 0,
      testsFailed: 1,
      testsTotal: 1,
      durationMs,
      failures: [errText.slice(0, 500)],
    }
  }

  const assertions = (parsed.testResults ?? []).flatMap(
    (suite) => suite.assertionResults ?? [],
  )
  const executed = assertions.filter(
    (a) => a.status === 'passed' || a.status === 'failed',
  )
  const testsPassed = executed.filter((a) => a.status === 'passed').length
  const testsFailed = executed.filter((a) => a.status === 'failed').length
  const testsTotal = executed.length
  const failures = executed
    .filter((a) => a.status === 'failed')
    .map(
      (a) =>
        `${a.fullName}: ${(a.failureMessages ?? ['Failed']).join(' ').slice(0, 300)}`,
    )

  const passed =
    child.status === 0 && parsed.success && testsTotal > 0 && testsFailed === 0

  return {
    id: spec.id,
    name: spec.name,
    file: spec.file,
    passBar: spec.passBar,
    passed,
    testsPassed,
    testsFailed,
    testsTotal,
    durationMs,
    failures,
  }
}

function padRight(value: string, width: number): string {
  return value.length >= width
    ? value.slice(0, width)
    : value + ' '.repeat(width - value.length)
}

function formatTable(scorecard: ProofScorecard): string {
  const lines: Array<string> = []
  const divider = '+--------+------------------------------------------------------+--------+----------+----------+'
  lines.push('')
  lines.push('Public Parish V3 — Executable Proof Scorecard (0 paid API calls)')
  lines.push(divider)
  lines.push(
    `| ${padRight('Proof', 6)} | ${padRight('Suite', 52)} | ${padRight('Status', 6)} | ${padRight('Tests', 8)} | ${padRight('Duration', 8)} |`,
  )
  lines.push(divider)
  for (const p of scorecard.proofs) {
    const status = p.passed ? 'PASS' : 'FAIL'
    const counts = `${p.testsPassed}/${p.testsTotal}`
    const dur = `${(p.durationMs / 1000).toFixed(2)}s`
    lines.push(
      `| ${padRight(`#${p.id}`, 6)} | ${padRight(p.name, 52)} | ${padRight(status, 6)} | ${padRight(counts, 8)} | ${padRight(dur, 8)} |`,
    )
  }
  lines.push(divider)
  lines.push(
    `Overall: ${scorecard.overallPassed ? 'PASS' : 'FAIL'} | Proofs: ${scorecard.summary.proofsPassed}/${scorecard.summary.proofsTotal} | Tests: ${scorecard.summary.testsPassed}/${scorecard.summary.testsTotal} | Elapsed: ${(scorecard.summary.totalDurationMs / 1000).toFixed(2)}s`,
  )
  for (const p of scorecard.proofs) {
    if (p.failures.length > 0) {
      lines.push(`\nFailures in Proof #${p.id}:`)
      for (const failure of p.failures) {
        lines.push(`  - ${failure}`)
      }
    }
  }
  return lines.join('\n')
}

function main(): void {
  const { values } = parseArgs({
    options: {
      proof: { type: 'string', default: 'all' },
      json: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
    strict: true,
  })

  const requested = values.proof.trim().toLowerCase()
  const validSelections = new Set(['all', '1', '2', '3', '4'])
  if (!validSelections.has(requested)) {
    console.error(
      `Invalid --proof "${requested}". Expected one of: all, 1, 2, 3, 4.`,
    )
    process.exit(1)
  }

  const selectedSpecs =
    requested === 'all'
      ? PROOF_SPECS
      : PROOF_SPECS.filter((spec) => spec.id === requested)

  const repoRoot = process.cwd()
  const results = selectedSpecs.map((spec) => runProof(spec, repoRoot))

  const proofsPassed = results.filter((r) => r.passed).length
  const testsPassed = results.reduce((sum, r) => sum + r.testsPassed, 0)
  const testsFailed = results.reduce((sum, r) => sum + r.testsFailed, 0)
  const testsTotal = results.reduce((sum, r) => sum + r.testsTotal, 0)
  const totalDurationMs = results.reduce((sum, r) => sum + r.durationMs, 0)

  const scorecard: ProofScorecard = {
    schemaVersion: 'v3-proof-scorecard-1',
    runAt: new Date().toISOString(),
    requestedProof: requested,
    paidApiCalls: 0,
    overallPassed: proofsPassed === results.length && testsFailed === 0,
    summary: {
      proofsPassed,
      proofsTotal: results.length,
      testsPassed,
      testsFailed,
      testsTotal,
      totalDurationMs,
    },
    proofs: results,
  }

  if (values.out !== undefined && values.out.trim().length > 0) {
    const outPath = resolve(values.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(scorecard, null, 2) + '\n', 'utf8')
  }

  if (values.json) {
    console.log(JSON.stringify(scorecard, null, 2))
  } else {
    console.log(formatTable(scorecard))
    console.log('\nStructured JSON Scorecard:')
    console.log(JSON.stringify(scorecard, null, 2))
  }

  process.exit(scorecard.overallPassed ? 0 : 1)
}

main()
