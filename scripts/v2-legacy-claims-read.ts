// Explicit read-only opt-in. No function names, arbitrary queries,
// deployment URLs, source text or unverified publications as arguments.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  comparePasses,
  scan,
  validateSnapshot,
} from './v2-legacy-claims-archive'
import type { Snapshot } from './v2-legacy-claims-archive'
import { ensure, readLocal, runDirectory, save } from './v2-legacy-claims-files'

const { values } = parseArgs({
  options: {
    'read-public-archive': { type: 'boolean' },
    run: { type: 'string' },
    repeat: { type: 'boolean' },
  },
})
ensure(values['read-public-archive'], 'read_public_archive_opt_in_required')
const out = runDirectory(values.run, !values.repeat)
const prior = values.repeat
  ? validateSnapshot(
      JSON.parse(
        readLocal(join(out, 'snapshot.json'), 16 * 1024 * 1024, true).toString(
          'utf8',
        ),
      ) as Snapshot,
    )
  : undefined
const destination = join(out, prior ? 'repeat.json' : 'snapshot.json')
ensure(!existsSync(destination), 'choose_new_run')
const snapshot = scan((query) => {
  try {
    const data = execFileSync(
      resolve('node_modules/.bin/convex'),
      ['run', '--prod', '--inline-query', query],
      {
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 6 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' },
      },
    )
    return JSON.parse(data) as unknown
  } catch {
    throw new Error(
      'The read-only publication lookup failed. No snapshot was saved.',
    )
  }
}, prior?.watermark)
save(destination, snapshot)
const comparison = prior ? comparePasses(prior, snapshot) : undefined
if (comparison) save(join(out, 'stability.json'), comparison)
const { rows, ...summary } = snapshot
console.log(
  JSON.stringify({
    ...summary,
    receipts: rows.length,
    claims: rows.reduce((n, r) => n + r.claims.length, 0),
    unavailable: rows.filter((r) => !r.document).length,
    stable: comparison?.stable,
  }),
)
if (comparison && (!comparison.stable || comparison.afterWatermark))
  process.exitCode = 2
