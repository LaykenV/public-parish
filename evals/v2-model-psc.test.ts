// @vitest-environment node
// A separate experiment for three unserved PSC items. Only this test file
// replaces routing and the output bound. The provider sees the lower limit
// used to calculate the new reservation.
import { afterEach, expect, test, vi } from 'vitest'
import { GEMINI_CHAT_URL } from '../convex/ai/chatCompletions'
import { reservationMicros } from '../convex/ai/spending'
import * as calls from '../convex/pipeline/modelCalls'
import type * as Pipeline from '../convex/receipts/pipeline'
import { fixtures } from './v2-model-fixtures'
import { preflight, readRuns } from './v2-model-journal'
import {
  capture,
  configure,
  live,
  rehearse,
  replay,
} from './v2-model-recordings'

const override = vi.hoisted(() => ({ enabled: false }))
vi.mock('../convex/receipts/pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof Pipeline>()
  return {
    ...actual,
    get EXTRACTION_MAX_COMPLETION_TOKENS() {
      return override.enabled ? 8_000 : actual.EXTRACTION_MAX_COMPLETION_TOKENS
    },
  }
})

function activate() {
  override.enabled = true
  vi.spyOn(calls, 'triageItem').mockImplementation(async ({ input }) => {
    if (
      ![
        'PSC-37882-subpoena',
        'PSC-37882-intervention',
        'PSC-37882-settlement',
      ].includes(input.itemKey)
    )
      throw new Error('Unexpected item in secondary experiment.')
    return {
      lane: 'high_heat',
      gated: false,
      reason: 'Forced route from the first blocked Neon reservation.',
    }
  })
}
afterEach(() => {
  override.enabled = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const mode = process.env.RUN_V2_MODEL_PSC
function firstId() {
  const id = process.env.V2_MODEL_FIRST_RUN
  if (!id)
    throw new Error(
      'Choose V2_MODEL_FIRST_RUN to verify prior spending and blocked first-pass identities.',
    )
  return id
}

test('secondary experiment changes the provider wire bound, not just the price, and never resends a decision', async () => {
  configure()
  const issued: number[] = []
  const billed: number[] = []
  const packet = {
    packet: 'lpsc-aug',
    sourceSlug: 'lpsc',
    title: 'Minutes',
    pages: 1,
    sha: 'synthetic',
    url: 'https://example.gov/meeting.pdf',
    items: [
      {
        id: 'PSC-37882-subpoena',
        label: 'Ex. 20',
        page: 1,
        subject: /Motion/,
        anchor: /Motion/,
        vote: /3:1/,
        text: '[[Page 1]]\nMotion passed 3:1.',
        itemText: '[[Page 1]]\nMotion passed 3:1.',
        itemFingerprint: 'item',
      },
    ],
    readerVersion: 'test',
    baseline: { text: '', truncated: false, parsedPages: 1 },
  }
  const prior = {
    document: 112_507,
    item: 130,
    packets: { 'lpsc-aug': 112_637 },
  }
  activate()
  const saved = await capture(
    [packet],
    'psc-tail',
    () => {},
    prior,
    {
      reserve: (args) => {
        billed.push(args.micros)
        return 'dev'
      },
      settle: () => {},
    },
    async (url, init) => {
      if (url !== GEMINI_CHAT_URL) throw new Error('Unexpected request')
      const body = JSON.parse(String(init?.body))
      issued.push(
        reservationMicros(
          'google/gemini-4-neon',
          JSON.stringify({
            messages: body.messages,
            schema: body.response_format.json_schema.schema,
          }),
          body.max_completion_tokens,
        ),
      )
      return Response.json({
        model: body.model,
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                receipts: [],
                emptyReason: 'Synthetic test.',
              }),
            },
          },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 10 },
      })
    },
    'initial',
  )
  expect(saved.settings.extraction.tokens).toBe(8000)
  expect(issued).toHaveLength(1)
  expect(billed).toEqual(issued)
  expect(issued[0]).toBeLessThan(387_363)
  expect(saved.calls.map((row) => row.role)).toEqual(['MODEL_PRIMARY'])
  expect((await replay(saved, [packet])).totals).toEqual(saved.totals)
}, 20_000)

test.runIf(mode === 'preflight')(
  'validates the original three blocked item reservations offline',
  async () => {
    configure()
    const packets = await fixtures('psc-tail')
    const prior = await preflight(packets, readRuns(), firstId())
    console.log(
      'Prior charges in micros and eligible targets',
      prior,
      packets.flatMap((p) => p.items.map((i) => i.id)),
    )
  },
  90_000,
)

test.runIf(mode === 'dev')(
  'runs only the three forced PSC extraction controls',
  async () => {
    if (process.env.RUN_V2_MODEL_COMPARISON !== 'dev')
      throw new Error('Both paid comparison switches are required.')
    await live(await fixtures('psc-tail'), 'psc-tail', firstId(), activate)
  },
  3_600_000,
)

test.runIf(mode === 'replay')(
  'reproduces a recorded PSC follow-up offline',
  async () => {
    await rehearse(true, activate)
  },
  180_000,
)
