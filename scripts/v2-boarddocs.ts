// Detached operator sample. See docs/coverage/school-gaps.md.
import { parseArgs } from 'node:util'
import {
  boardKey,
  requireBoardDocs as check,
} from '../convex/pipeline/coverage/boarddocs'
import { boardDocs } from './v2-boarddocs-lib'

try {
  const { values, tokens } = parseArgs({
    options: {
      board: { type: 'string' },
      run: { type: 'string' },
      meetings: { type: 'string' },
      items: { type: 'string' },
      from: { type: 'string' },
      replay: { type: 'string' },
    },
    tokens: true,
  })
  const { board, run, meetings = '2', items = '5', from, replay } = values
  check(tokens.length === Object.keys(values).length)
  let summary
  if (replay !== undefined) {
    check(tokens.length === 1)
    summary = await boardDocs(replay)
  } else {
    check(
      boardKey(board) &&
        run &&
        /^[1-4]$/.test(meetings) &&
        /^(?:0|[1-9]\d?)$/.test(items),
    )
    summary = await boardDocs(run, {
      board,
      meetings: Number(meetings),
      items: Number(items),
      ...(from !== undefined && { from }),
    })
  }
  console.log(JSON.stringify(summary))
  if (
    summary.missingAgendas ||
    summary.failures ||
    summary.completePackets !== summary.renderedItems ||
    summary.primaryVotes !== summary.motionBlocks
  )
    process.exitCode = 2
} catch {
  console.error(
    'BoardDocs check failed. Use --board rpsb|apsb|sbpsb --run <new name> [--from <offline captures>] [--meetings 1-4] [--items 0-50, up to 80 total] or --replay <name>.',
  )
  process.exitCode = 1
}
