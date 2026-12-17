// Local-only audit of held official files. See docs/coverage/oversize.md.
import { parseArgs } from 'node:util'
import { check } from './v2-oversize-source'
import { capture, loadSource, verify } from './v2-oversize-store'

async function main() {
  const { values: opts } = parseArgs({
    options: {
      record: { type: 'string' },
      sha256: { type: 'string' },
      entry: { type: 'string' },
      ref: { type: 'string' },
      original: { type: 'string' },
      download: { type: 'string' },
      verify: { type: 'string' },
      report: { type: 'string' },
    },
  })
  check(
    !(opts.download !== undefined && opts.verify !== undefined) &&
      (opts.verify === undefined) === (opts.report === undefined),
    'conflicting_modes',
  )
  const source = await loadSource(opts)
  if (opts.download !== undefined) return capture(source, opts.download)
  if (opts.verify !== undefined && opts.report !== undefined)
    return verify(source, opts.verify, opts.report)
  return {
    dryRun: true,
    source: source.sourceSlug,
    recordSha256: source.recordSha256,
    declared: source.declared,
    proof: source.proof.kind,
  }
}
try {
  console.log(JSON.stringify(await main()))
} catch (error) {
  const message =
    error instanceof Error && /^[a-z_]{3,64}$/.test(error.message)
      ? error.message
      : 'audit_failed'
  console.error(JSON.stringify({ held: true, issue: message }))
  process.exitCode = 1
}
