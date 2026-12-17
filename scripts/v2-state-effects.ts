// Offline only. Print the checked data to stdout. No writes or network.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { emptyLedger } from './v2-service-ledger'
import { asOfDay, verifyStateEffects } from './v2-state-effects-lib'

const { values } = parseArgs({
  options: {
    objects: { type: 'string', multiple: true },
    json: { type: 'boolean' },
    ledger: { type: 'boolean' },
  },
})
if (values.json && values.ledger)
  throw new Error(
    'Choose --json for the evidence or --ledger for a fresh scorecard.',
  )
const root = join(homedir(), '.cache', 'public-parish-v2')
const dirs = values.objects ?? [
  join(root, 'state-effects', 'objects'),
  join(root, 'manifest', asOfDay, 'objects'),
]
const report = await verifyStateEffects(dirs)
const output = values.ledger
  ? { ...emptyLedger(), extra: report.extra }
  : values.json
    ? report
    : report.summary
console.log(JSON.stringify(output, null, 2))
