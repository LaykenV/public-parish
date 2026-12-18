// No network, database or provider access. Pass a baseline snapshot,
// the daily v2-manifest directory and, optionally, a focused reread.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import targets from '../evals/parish-sample.json'
import {
  evaluate,
  hash,
  isInsideDir,
  PRIVATE_FILE,
  sampleDigest,
} from './v2-evidence'

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    baseline: { type: 'string' },
    reread: { type: 'string', multiple: true },
    out: { type: 'string' },
  },
})
if (!values.dir || !values.baseline || !values.out)
  throw new Error('Pass --dir --baseline and --out.')
if (hash(readFileSync('evals/parish-sample.json')) !== sampleDigest)
  throw new Error('Sample changed.')
const out = resolve(values.out)
if (isInsideDir(out, process.cwd()))
  throw new Error('Keep the per-record assessment outside the checkout.')
const report = evaluate(
  targets,
  values.dir,
  JSON.parse(readFileSync(values.baseline, 'utf8')),
  values.reread,
  new Map(
    candidateSources.flatMap((s) =>
      listingInfo(s).map(
        (l) => [l.listingKey, { ...l, parish: s.jurisdictionSlug }] as const,
      ),
    ),
  ),
)
writeFileSync(out, JSON.stringify(report, null, 2) + '\n', PRIVATE_FILE)
console.log(
  JSON.stringify({
    day: report.day,
    listings: report.listings,
    totals: report.totals,
  }),
)
