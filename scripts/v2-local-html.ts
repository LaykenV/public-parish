// Optional operator command. Only the requested source's existing listing
// supplies document URLs. See docs/coverage/local-html.md.
import { parseArgs } from 'node:util'
import { recoverLocalHtml } from './v2-local-html-lib'

try {
  const { values, tokens } = parseArgs({
    options: {
      dir: { type: 'string' },
      source: { type: 'string' },
      out: { type: 'string' },
      limit: { type: 'string' },
    },
    tokens: true,
  })
  const { dir, source, out, limit } = values
  if (
    !dir ||
    !source ||
    !out ||
    tokens.length !== Object.keys(values).length ||
    (limit !== undefined && !/^(?:[1-9]|10)$/.test(limit))
  )
    throw new Error('Invalid options.')
  const result = await recoverLocalHtml({
    dir,
    source,
    out,
    limit: limit === undefined ? undefined : Number(limit),
  })
  console.log(JSON.stringify(result))
  if (result.failed || result.partial || result.rateLimited)
    process.exitCode = 2
} catch {
  // Do not expose arguments, paths, child output, URLs or JSON fragments.
  console.error(
    'Local HTML recovery failed. Use --dir <private manifest> --source <announcement slug> --out <new private directory> [--limit 1-10].',
  )
  process.exitCode = 1
}
