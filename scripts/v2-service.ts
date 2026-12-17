// Offline only. No client, environment credentials, database or network.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { emptyLedger, instant, sampleDigest } from './v2-service-ledger'
import {
  artifactDigests,
  retrievalOnly,
  scoreService,
} from './v2-service-score'

const { values } = parseArgs({
  options: {
    ledger: { type: 'string' },
    artifacts: { type: 'string' },
    assessment: { type: 'string' },
    'as-of': { type: 'string' },
    out: { type: 'string' },
    'require-pass': { type: 'boolean' },
  },
})
const hash = createHash('sha256')
  .update(readFileSync('evals/parish-sample.json'))
  .digest('hex')
if (hash !== sampleDigest) throw new Error('Changed parish sample.')
const asOf = values['as-of'] ?? new Date().toISOString()
if (instant(asOf) > Date.now())
  throw new Error('An as-of time cannot be in the future.')
const ledger = values.ledger
  ? JSON.parse(readFileSync(values.ledger, 'utf8'))
  : emptyLedger()
function* evidence() {
  if (!values.ledger) return
  const dir = values.artifacts ?? join(dirname(values.ledger), 'artifacts')
  for (const id of artifactDigests(ledger)) {
    const file = join(dir, id)
    if (existsSync(file)) yield readFileSync(file)
  }
}
const report = scoreService(ledger, asOf, evidence())
const demo = join(homedir(), '.cache/public-parish-v2/run/assessment-03.json')
const assessment =
  values.assessment ?? (!values.ledger && existsSync(demo) ? demo : undefined)
const json =
  JSON.stringify(
    {
      ...report,
      retrievalOnly: assessment
        ? retrievalOnly(JSON.parse(readFileSync(assessment, 'utf8')))
        : undefined,
    },
    null,
    2,
  ) + '\n'
if (values.out) writeFileSync(values.out, json, { flag: 'wx', mode: 0o600 })
else process.stdout.write(json)
if (values['require-pass'] && !report.pass) process.exitCode = 2
