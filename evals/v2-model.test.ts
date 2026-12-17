// @vitest-environment node
// Default tests use fake providers and a fake dev ledger. The live test also
// requires a unique run name. See docs/v2-models.md for the operator steps.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../convex/ai/chatCompletions'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from '../convex/receipts/testDocument.fixture'
import { ComparisonMeter, LIMITS } from './v2-model-budget'
import type { Mirror } from './v2-model-budget'
import { compare, fixtures } from './v2-model-comparison'
import type { Packet } from './v2-model-comparison'
import { exclusive, preflight, readRuns, rollup } from './v2-model-journal'
import {
  capture,
  configure,
  live,
  loadRecording,
  rehearse,
  replay,
} from './v2-model-recordings'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const text = '[[Page 1]]\n' + TEST_DOCUMENT_TEXT
const example: Packet = {
  sourceSlug: 'orleans-parish',
  title: 'December council minutes',
  url: 'https://example.gov/minutes.pdf',
  packet: 'synthetic',
  sha: 'synthetic',
  pages: 1,
  readerVersion: 'test',
  baseline: { text, truncated: false, parsedPages: 1 },
  items: [
    {
      id: 'test',
      label: 'test',
      itemFingerprint: '1',
      text,
      itemText: text,
      page: 1,
      subject: /Main Street/,
      anchor: /Gulf Paving/,
      vote: /5-0/,
    },
  ],
}

function fakeProvider(url: Parameters<typeof fetch>[0], init?: RequestInit) {
  const { model } = JSON.parse(String(init?.body)) as { model: string }
  if (url === GEMINI_DECISIONS_URL)
    return Response.json({
      answers: {
        has_consequential_impact: { noul: 0.75 },
        is_routine_or_ceremonial_only: { noul: 0.1 },
        lane: { choice: 'standard' },
      },
      usage: { total_input_tokens: 1000 },
    })
  if (url !== GEMINI_CHAT_URL && url !== OPENROUTER_CHAT_URL)
    throw new Error('Unexpected provider')
  const reply =
    url === GEMINI_CHAT_URL
      ? { receipts: [cleanDraft()], emptyReason: null }
      : supportedReview()
  return Response.json({
    model,
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify(reply) } },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  })
}

function setup(
  override: Partial<Mirror> = {},
  network: typeof fetch = async (url, init) => fakeProvider(url, init),
) {
  configure()
  const events: Record<string, unknown>[] = []
  const reserve = vi.fn(override.reserve ?? (() => 'dev-log'))
  const settle = vi.fn(override.settle ?? (() => {}))
  const send = vi.fn(network)
  const meter = new ComparisonMeter(
    { reserve, settle },
    (e) => events.push(e),
    send,
  )
  vi.stubGlobal('fetch', meter.dispatch)
  return {
    events,
    reserve,
    settle,
    send,
    meter,
    run: (packet: Packet = example) =>
      compare([packet], meter, (e) => events.push(e)),
  }
}

test('both paths use the real provider interface, reserve first, settle once and reconcile their totals', async () => {
  const { run, events, reserve, settle, send } = setup()
  const report = await run()
  expect(report.observations[0].old).toMatchObject({
    status: 'extracted',
    receipts: [{ reviewState: 'verified' }],
  })
  expect(report.observations[0].candidate).toMatchObject([
    { disposition: 'verified', receipts: [{ reviewState: 'verified' }] },
  ])
  expect(report.totals.document).toEqual(report.totals.item)
  expect(report.totals.item).toMatchObject({
    calls: 3,
    reviews: 1,
    promptTokens: 3000,
    completionTokens: 2000,
  })
  expect(report.totals.item.billedMicros).toBeGreaterThan(0)
  expect(reserve).toHaveBeenCalledTimes(6)
  expect(settle).toHaveBeenCalledTimes(6)
  expect(send).toHaveBeenCalledTimes(6)
  const ledgerEvents = events
    .map((e) => e.event)
    .filter((e) =>
      ['intent', 'reserved', 'sent', 'settling', 'settled'].includes(String(e)),
    )
  expect(ledgerEvents).toEqual(
    Array(6).fill(['intent', 'reserved', 'sent', 'settling', 'settled']).flat(),
  )
  const emitted = JSON.stringify([
    reserve.mock.calls,
    settle.mock.calls,
    events,
  ])
  expect(emitted).not.toMatch(
    /fake-gemini|fake-openrouter|Main Street|documentId|claimToken|pipelineReply|Gulf Paving|reviewNotes/,
  )
  expect(reserve.mock.calls.map(([row]) => row.role)).toEqual(
    Array(2).fill(['MODEL_DECISION', 'MODEL_STANDARD', 'MODEL_REVIEW']).flat(),
  )
}, 20_000)

test('stops a refused dev reserve before dispatch, including the legacy fail-open lane', async () => {
  const { run, reserve, settle, send } = setup({ reserve: () => null })
  await expect(run()).rejects.toThrow(/Comparison stopped/)
  expect(reserve).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(settle).not.toHaveBeenCalled()
})

test('never retries when settlement acknowledgement is lost', async () => {
  const { run, reserve, settle, send } = setup({
    settle: () => {
      throw new Error('lost acknowledgement')
    },
  })
  await expect(run()).rejects.toThrow(/Comparison stopped/)
  expect(reserve).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
  expect(settle).toHaveBeenCalledOnce()
})

test('retains the full reservation when a provider times out and strips the error', async () => {
  const { run, settle, send, events } = setup({}, async () => {
    throw new Error('private-error')
  })
  await expect(run()).rejects.toThrow(/Comparison stopped/)
  expect(send).toHaveBeenCalledOnce()
  expect(settle).toHaveBeenCalledWith(
    expect.objectContaining({ chargedMicros: null }),
  )
  expect(JSON.stringify([settle.mock.calls, events])).not.toContain(
    'private-error',
  )
})

test('the packet cap blocks an oversized legacy request and records the unfinished comparison', async () => {
  const { run, reserve } = setup()
  const report = await run({
    ...example,
    baseline: { ...example.baseline, text: text + '長'.repeat(85_000) },
  })
  expect(report.totals.document.capStops).toBe(1)
  expect(report.observations[0].old.status).toBe('failed')
  expect(report.totals.item.calls).toBe(3)
  expect(reserve.mock.calls.every(([row]) => row.micros <= 500_000)).toBe(true)
})

const mode = process.env.RUN_V2_MODEL_COMPARISON

test.runIf(mode === 'fixtures')(
  'checks the pinned local PDFs and routes both arms through fake ledgers',
  async () => {
    const packets = await fixtures(process.env.V2_MODEL_BATCH)
    const items = packets.flatMap((p) => p.items)
    if (!process.env.V2_MODEL_BATCH) expect(items).toHaveLength(5)
    if (process.env.V2_MODEL_BATCH === 'extended') {
      expect(items).toHaveLength(10)
      expect(packets.map((p) => [p.pages, p.ocrPages])).toEqual([
        [5, 0],
        [30, 0],
        [2, 2],
        [498, 91],
      ])
    }
    const { meter } = setup({}, async (url, init) => {
      if (url === GEMINI_DECISIONS_URL) return fakeProvider(url, init)
      const { model } = JSON.parse(String(init?.body))
      return Response.json({
        model,
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                receipts: [],
                emptyReason: 'Offline fixture.',
              }),
            },
          },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 10 },
      })
    })
    const report = await compare(packets, meter, () => {})
    expect(report.observations.map((r) => r.candidate.length)).toEqual(
      packets.map((p) => p.items.length),
    )
    expect(report.totals.item.calls).toBe(2 * items.length)
    expect(report.totals.document.calls).toBe(
      2 * packets.filter((p) => !p.baseline.needsOcrFallback).length,
    )
    expect(
      report.observations
        .filter((r) => r.old.status === 'held_ocr_required')
        .map((r) => r.packet),
    ).toEqual(
      packets.filter((p) => p.baseline.needsOcrFallback).map((p) => p.packet),
    )
  },
  180_000,
)

test('a private recording replays both independent reviews without a provider and rejects changed evidence and repeat packets', async () => {
  configure()
  let count = 0
  const dir = mkdtempSync(join(tmpdir(), 'v2-recordings-'))
  const mirror: Mirror = { reserve: () => String(++count), settle: () => {} }
  try {
    await exclusive(
      'test-1',
      [example],
      undefined,
      (journal, prior) =>
        capture(
          [example],
          'synthetic',
          journal,
          prior,
          mirror,
          async (url, init) => fakeProvider(url, init),
        ),
      dir,
    )
    const saved = loadRecording('test-1', dir)
    expect(
      saved.recordings.filter((row) => row.url === OPENROUTER_CHAT_URL),
    ).toHaveLength(2)
    expect(JSON.stringify(saved)).not.toMatch(/fake-gemini|fake-openrouter/)
    expect(
      (await replay(saved, [example])).observations[0].candidate[0].disposition,
    ).toBe('verified')
    const revised = {
      ...example,
      items: [{ ...example.items[0], itemFingerprint: 'changed' }],
    }
    await expect(replay(saved, [revised])).rejects.toThrow()
    const prior = readRuns(dir)
    expect(rollup(prior)).toEqual({
      item: 9520,
      document: 9520,
      packets: { synthetic: 19040 },
    })
    await expect(preflight([example], prior)).rejects.toThrow(
      /already processed/,
    )
    expect(() =>
      rollup([{ ...prior[0], events: prior[0].events.slice(0, -1) }]),
    ).toThrow(/Unfinished/)
    expect(count).toBe(6)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

test('the cumulative packet and arm limits include charges from previous batches', async () => {
  configure()
  const reserve = vi.fn(() => 'never')
  const meter = new ComparisonMeter(
    { reserve, settle: () => {} },
    () => {},
    async () => {
      throw new Error('unexpected')
    },
    {
      document: LIMITS.armMicros,
      item: 0,
      packets: { synthetic: LIMITS.packetMicros },
    },
  )
  vi.stubGlobal('fetch', meter.dispatch)
  const report = await compare([example], meter, () => {})
  expect(report.blocked).toHaveLength(2)
  expect(reserve).not.toHaveBeenCalled()
})

test.runIf(mode === 'preflight')(
  'checks the next unprocessed comparison batch offline',
  async () => {
    const batch = process.env.V2_MODEL_BATCH ?? 'pilot'
    if (batch === 'psc-tail')
      throw new Error('Use the secondary experiment runner.')
    const packets = await fixtures(batch)
    const prior = await preflight(packets, readRuns())
    console.log(
      'Prior charges in micros and fresh PDFs',
      prior,
      packets.map((p) => p.packet),
    )
  },
  180_000,
)

test.runIf(
  mode === 'dev' &&
    !process.env.RUN_V2_MODEL_PSC &&
    !process.env.RUN_V2_MODEL_PLAQ,
)(
  'compares frozen public packets with the active dev source allowance',
  async () => {
    const batch = process.env.V2_MODEL_BATCH ?? 'pilot'
    if (batch === 'psc-tail')
      throw new Error('Use the secondary experiment runner.')
    await live(await fixtures(batch), batch)
  },
  3_600_000,
)

test.runIf(mode === 'replay')(
  'replays a prior complete report in memory',
  async () => {
    await rehearse()
  },
  300_000,
)
