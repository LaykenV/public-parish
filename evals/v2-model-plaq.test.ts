// @vitest-environment node
// Only the previously blocked Plaquemines resolution may use this trial.
// Prove the original decision from the report and the accounting journal.
// Keep the old document path, every other item and the decision off the wire.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse } from 'convex-helpers/validators'
import { afterEach, expect, test, vi } from 'vitest'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../convex/ai/chatCompletions'
import { reservationMicros } from '../convex/ai/spending'
import * as calls from '../convex/pipeline/modelCalls'
import {
  buildExtractionMessages,
  buildRepairMessage,
  extractionResult,
  EXTRACTION_JSON_SCHEMA,
} from '../convex/receipts/extractionPrompt'
import type * as Pipeline from '../convex/receipts/pipeline'
import {
  cleanDraft,
  supportedReview,
  TEST_DOCUMENT_TEXT,
} from '../convex/receipts/testDocument.fixture'
import { TRIAGE_QUESTIONS } from '../convex/receipts/triageGate'
import {
  checkDraft,
  LIMITS as draftLimits,
  normalizeDraft,
} from '../convex/receipts/validation'
import { sourceConfig } from '../convex/sources/registry'
import { digest, LIMITS, ROLES } from './v2-model-budget'
import { fixtures } from './v2-model-fixtures'
import type { Packet } from './v2-model-fixtures'
import { exclusive, preflight, readRuns } from './v2-model-journal'
import type { PriorRun } from './v2-model-journal'
import {
  capture,
  configure,
  live,
  loadRecording,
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
afterEach(() => {
  override.enabled = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const target = 'PLAQ-26-353'
const batch = 'plaq-tail'
const mode = process.env.RUN_V2_MODEL_PLAQ
const unsafe = (): never => {
  throw new Error(
    'The original Plaquemines decision, evidence, charge or blocked request cannot be verified.',
  )
}
async function targetOnly() {
  const [packet] = await fixtures('plaquemines')
  const items = packet.items.filter((i) => i.id === target)
  if (items.length !== 1) unsafe()
  return { ...packet, items }
}
async function proofOfTriage(
  packet: Packet,
  first: string,
  previous: PriorRun[],
  saved: ReturnType<typeof loadRecording>,
) {
  const prior = await preflight([packet], previous, first)
  const events = previous.find((r) => r.name === first)?.events ?? []
  const charges = events.filter((e) => e.event === 'settling')
  const item = packet.items[0]
  const source = sourceConfig(packet.sourceSlug)
  const report = saved.observations.find((o) => o.packet === packet.packet)
  const row = report?.candidate.find((c) => c.id === target)
  const index = saved.calls.findIndex(
    (c) =>
      c.target === target && c.arm === 'item' && c.packet === packet.packet,
  )
  if (index < 0) return unsafe()
  const call = saved.calls.at(index)
  const tape = saved.recordings.at(index)
  const blocked = saved.blocked.find(
    (c) => c.target === target && c.packet === packet.packet,
  )
  if (
    !source ||
    packet.packet !== 'plaquemines' ||
    packet.sourceSlug !== 'plaquemines-parish' ||
    item.id !== target ||
    packet.items.length !== 1 ||
    saved.first ||
    saved.settings.experiment !== 'comparison' ||
    saved.settings.extraction.tokens !== 24_000 ||
    !isDeepStrictEqual(saved.settings.roles, ROLES) ||
    !report ||
    report.sha !== packet.sha ||
    report.url !== packet.url ||
    report.title !== packet.title ||
    report.readerVersion !== packet.readerVersion ||
    report.recordKind !== packet.recordKind ||
    row?.disposition !== 'blocked' ||
    row.itemFingerprint !== item.itemFingerprint ||
    row.receipts.length ||
    !blocked ||
    blocked.reason !== 'pilot_cap' ||
    blocked.arm !== 'item' ||
    !call ||
    call.role !== 'MODEL_DECISION' ||
    call.outcome !== 'success' ||
    call.route !== 'direct_gemini' ||
    call.requestedModel !== ROLES.MODEL_DECISION_ID ||
    call.pricedModel !== ROLES.MODEL_DECISION_ID ||
    !tape ||
    tape.url !== GEMINI_DECISIONS_URL ||
    tape.answerDigest !== digest(JSON.stringify(tape.answer)) ||
    charges.length !== saved.calls.length ||
    !isDeepStrictEqual(events.at(-1)?.totals, saved.totals)
  )
    return unsafe()
  // Reconcile every recorded debit on both paths, including other items.
  for (const [i, c] of saved.calls.entries()) {
    const paid = charges[i]
    for (const key of [
      'packet',
      'arm',
      'target',
      'role',
      'micros',
      'chargedMicros',
      'wireDigest',
      'requestedModel',
      'pricedModel',
      'servedModel',
    ] as const)
      if (paid[key] !== c[key]) unsafe()
  }
  const input = {
    title: packet.title,
    url: packet.url,
    sourceSlug: packet.sourceSlug,
    sourceName: source.name,
    sourceCategory: source.category,
    jurisdictionSlug: source.jurisdictionSlug,
    readerVersion: packet.readerVersion,
    recordKind: packet.recordKind,
    text: item.text,
    itemText: item.itemText,
    itemFingerprint: item.itemFingerprint,
  }
  const original = await calls.modelIdentityAtLimit(input, 24_000)
  const bounded = await calls.modelIdentityAtLimit(input, 8_000)
  const wire = digest(
    JSON.stringify({
      model: original.roles.MODEL_DECISION.wireModel,
      input:
        'Source: ' +
        source.name +
        '\nTitle: ' +
        packet.title +
        '\n\n' +
        item.text,
      questions: TRIAGE_QUESTIONS,
    }),
  )
  const route = calls.checkedItemRoute(tape.answer)
  const body = JSON.stringify({
    messages: buildExtractionMessages(
      { ...input, publishedDate: null, textTruncated: false },
      '0000000000000000',
    ),
    schema: EXTRACTION_JSON_SCHEMA,
  })
  const reserve = (limit: number) =>
    reservationMicros(
      ROLES.MODEL_PRIMARY_ID as 'google/gemini-4-neon',
      body,
      limit,
    )
  const required = reserve(8_000)
  const packetSpend = prior.packets[packet.packet]
  if (
    !isDeepStrictEqual(original, row.identity) ||
    wire !== call.wireDigest ||
    wire !== tape.wireDigest ||
    wire !== tape.canonical ||
    call.servedModel !== original.roles.MODEL_DECISION.wireModel ||
    route.lane !== 'high_heat' ||
    !route.gated ||
    reserve(24_000) !== blocked.micros ||
    events.find((e) => e.event === 'blocked' && e.target === target)?.micros !==
      blocked.micros ||
    !Number.isSafeInteger(packetSpend) ||
    required + packetSpend > LIMITS.packetMicros ||
    required + prior.item > LIMITS.armMicros ||
    required + prior.item + prior.document > LIMITS.totalMicros
  )
    return unsafe()
  return {
    route,
    prior,
    bounded,
    required,
    packetSpend,
    reportDigest: events.at(-1)?.reportDigest,
    input,
  }
}

function activate(proof: Awaited<ReturnType<typeof proofOfTriage>>) {
  override.enabled = true
  vi.spyOn(calls, 'triageItem').mockImplementation(
    async ({ input, identity }) => {
      if (
        input.itemKey !== target ||
        !isDeepStrictEqual(proof.bounded, identity)
      )
        return unsafe()
      return proof.route
    },
  )
}

test.each([false, true])(
  'the Plaquemines journal allows only missing calls, including a separate repair when required (%s)',
  async (needsRepair) => {
    configure()
    const directory = mkdtempSync(join(tmpdir(), 'plaq-journal-'))
    const oversized = 'Road project details. '.repeat(34).slice(0, 735)
    const text =
      '[[Page 1]]\n' +
      TEST_DOCUMENT_TEXT +
      (needsRepair ? '\n' + oversized : '')
    const bad = cleanDraft()
    bad.citations[2] = { quote: oversized }
    bad.videoBrief.beats[2].citationIndex = 2
    let repairing = false
    const packet: Packet = {
      sourceSlug: 'plaquemines-parish',
      packet: 'plaquemines',
      title: 'Council minutes',
      url: 'https://example.gov/minutes.pdf',
      recordKind: 'minutes',
      readerVersion: 'fixture',
      pages: 1,
      sha: 'synthetic',
      baseline: { text, parsedPages: 1, truncated: false },
      items: [
        {
          id: target,
          label: 'Resolution',
          itemFingerprint: digest(text),
          text,
          itemText: text,
          subject: /Main Street/,
          anchor: /Paving/,
          page: 1,
          vote: /5-0/,
        },
      ],
    }
    let n = 0
    const mirror = { reserve: () => String(++n), settle: () => {} }
    const dispatch: string[] = []
    const send: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body))
      dispatch.push(String(url))
      if (url === GEMINI_DECISIONS_URL)
        return Response.json({
          answers: {
            lane: { choice: 'high_heat' },
            has_consequential_impact: { noul: 0.9 },
            is_routine_or_ceremonial_only: { noul: 0.01 },
          },
          usage: { total_input_tokens: 1000 },
        })
      if (url !== GEMINI_CHAT_URL && url !== OPENROUTER_CHAT_URL)
        return unsafe()
      const secondary = override.enabled
      const content =
        url === OPENROUTER_CHAT_URL
          ? supportedReview()
          : secondary
            ? {
                receipts: [needsRepair && !repairing ? bad : cleanDraft()],
                emptyReason: null,
              }
            : { receipts: [], emptyReason: 'Synthetic control.' }
      return Response.json({
        model: body.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(content) },
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: secondary ? 1000 : 8600,
        },
      })
    }
    try {
      await exclusive(
        'first',
        [packet],
        undefined,
        (journal, prior) =>
          capture([packet], 'extended', journal, prior, mirror, send),
        directory,
      )
      const runs = readRuns(directory)
      const load = () => loadRecording('first', directory)
      const validate = (saved = load()) =>
        proofOfTriage(packet, 'first', runs, saved)
      const checked = await validate()
      expect(checked.required + checked.packetSpend).toBeLessThan(
        LIMITS.packetMicros,
      )
      const changed = load()
      changed.recordings.at(-1)!.answer = { lane: { choice: 'high_heat' } }
      await expect(validate(changed)).rejects.toThrow()
      const altered = load()
      altered.calls[0].chargedMicros = 0
      await expect(validate(altered)).rejects.toThrow()
      await expect(
        proofOfTriage({ ...packet, title: 'Different' }, 'first', runs, load()),
      ).rejects.toThrow()
      await expect(
        proofOfTriage(
          { ...packet, items: [packet.items[0], packet.items[0]] },
          'first',
          runs,
          load(),
        ),
      ).rejects.toThrow()
      dispatch.length = 0
      const follow = await exclusive(
        'second',
        [packet],
        'first',
        (journal, prior) => {
          activate(checked)
          return capture([packet], batch, journal, prior, mirror, send, 'first')
        },
        directory,
      )
      expect(dispatch).toEqual(
        needsRepair
          ? [GEMINI_CHAT_URL]
          : [GEMINI_CHAT_URL, OPENROUTER_CHAT_URL],
      )
      expect(follow.calls[0].micros).toBe(checked.required)
      expect(follow.settings.extraction.tokens).toBe(8000)
      expect(follow.settings.review.tokens).toBe(16000)
      expect(follow.observations[0].candidate[0].disposition).toBe(
        needsRepair ? 'blocked' : 'verified',
      )
      expect(
        (await replay(loadRecording('second', directory), [packet])).totals,
      ).toEqual(follow.totals)
      await expect(
        preflight([packet], readRuns(directory), 'first'),
      ).rejects.toThrow()
      deactivate()
      if (!needsRepair) {
        await expect(
          proofOfRepair(packet, 'second', readRuns(directory), directory),
        ).rejects.toThrow()
        return
      }
      const proof = await proofOfRepair(
        packet,
        'second',
        readRuns(directory),
        directory,
      )
      expect(proof.packetSpend).toBe(
        follow.prior.packets.plaquemines + follow.totals.item.billedMicros,
      )
      const overBudget = readRuns(directory)
      const refused = overBudget
        .find((r) => r.name === 'second')!
        .events.find((e) => e.event === 'blocked')!
      refused.micros = 500_000
      await expect(
        proofOfRepair(packet, 'second', overBudget, directory),
      ).rejects.toThrow()
      dispatch.length = 0
      repairing = true
      const repaired = await exclusive(
        'third',
        [packet],
        'second',
        (journal, prior) => {
          activateRepair(proof)
          return capture(
            [packet],
            repairBatch,
            journal,
            prior,
            mirror,
            send,
            'second',
          )
        },
        directory,
      )
      expect(dispatch).toEqual([GEMINI_CHAT_URL, OPENROUTER_CHAT_URL])
      expect(repaired.calls[0].micros).toBe(proof.required)
      expect(repaired.observations[0].candidate[0].disposition).toBe('verified')
      const stages = readRuns(directory)
        .find((r) => r.name === 'third')!
        .events.filter((e) => e.event === 'intent')
        .map((e) => e.stage)
      expect(stages).toEqual(['repair', 'review'])
      deactivate()
      activateRepair(proof)
      expect(
        (await replay(loadRecording('third', directory), [packet])).totals,
      ).toEqual(repaired.totals)
      deactivate()
      await expect(
        preflight([packet], readRuns(directory), 'second'),
      ).rejects.toThrow()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
  20_000,
)

async function prepare() {
  configure()
  const first = process.env.V2_MODEL_FIRST_RUN
  if (!first) return unsafe()
  const packet = await targetOnly()
  const proof = await proofOfTriage(
    packet,
    first,
    readRuns(),
    loadRecording(first),
  )
  return { packet, first, proof }
}

test.runIf(mode === 'preflight')(
  'validates the single Plaquemines cap stop offline',
  async () => {
    const { proof } = await prepare()
    console.log(
      'Confirmed one recorded decision and one unserved extraction in micros',
      {
        packetSpent: proof.packetSpend,
        required: proof.required,
        remainingAfterReservation:
          LIMITS.packetMicros - proof.packetSpend - proof.required,
        prior: proof.prior,
      },
    )
  },
  120_000,
)

test.runIf(mode === 'dev')(
  'runs only the approved Plaquemines follow-up',
  async () => {
    if (
      process.env.RUN_V2_MODEL_COMPARISON !== 'dev' ||
      process.env.RUN_V2_MODEL_PSC
    )
      throw new Error('Select the Plaquemines comparison only.')
    const { packet, first, proof } = await prepare()
    await live([packet], batch, first, (prior) => {
      if (
        !isDeepStrictEqual(prior, proof.prior) ||
        readRuns()
          .find((r) => r.name === first)
          ?.events.at(-1)?.reportDigest !== proof.reportDigest
      )
        unsafe()
      activate(proof)
    })
  },
  3_600_000,
)

test.runIf(mode === 'replay')(
  'replays the recorded Plaquemines follow-up without a network',
  async () => {
    configure()
    const name = process.env.V2_MODEL_COMPARISON_ID
    const saved = loadRecording(name)
    if (saved.batch !== batch || !saved.first) return unsafe()
    const all = readRuns()
    const start = all.find((r) => r.name === name)?.events[0].at
    if (typeof start !== 'number') return unsafe()
    const packet = await targetOnly()
    const proof = await proofOfTriage(
      packet,
      saved.first,
      all.filter(
        (r) => r.name !== name && Number(r.events.at(-1)?.at) <= start,
      ),
      loadRecording(saved.first),
    )
    if (!isDeepStrictEqual(saved.prior, proof.prior)) unsafe()
    activate(proof)
    const result = await replay(saved, [packet])
    console.log(
      'Replayed Plaquemines with zero network calls',
      result.observations[0].candidate[0].disposition,
      result.totals,
    )
  },
  120_000,
)

// The first shortened extraction produced one draft with one oversized
// quote. Re-run the old, blocked path in memory before enabling a repair.
// Nothing in this test changes the draft, reviewer or production limits.
const repairBatch = 'plaq-repair'
function deactivate() {
  override.enabled = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}
function beforeRun(runs: PriorRun[], name: string) {
  const started = runs.find((r) => r.name === name)?.events[0].at
  if (typeof started !== 'number') return unsafe()
  return runs.filter(
    (r) => r.name !== name && Number(r.events.at(-1)?.at) <= started,
  )
}
async function proofOfRepair(
  packet: Packet,
  source: string,
  runs: PriorRun[],
  dir?: string,
) {
  const prior = await preflight([packet], runs, source)
  const saved = loadRecording(source, dir)
  const events = runs.find((r) => r.name === source)?.events ?? []
  const paid = events.find((e) => e.event === 'settling')
  const denied = events.find((e) => e.event === 'blocked')
  const first = saved.first
  const supplied = saved.calls[0]
  if (
    !first ||
    saved.batch !== batch ||
    saved.calls.length !== 1 ||
    saved.settings.experiment !== 'plaq-cached-primary-8000' ||
    saved.settings.extraction.tokens !== 8000 ||
    saved.settings.review.tokens !== 16000 ||
    supplied.role !== 'MODEL_PRIMARY' ||
    supplied.target !== target ||
    !paid ||
    supplied.wireDigest !== paid.wireDigest ||
    supplied.chargedMicros !== paid.chargedMicros ||
    supplied.micros !== paid.micros ||
    supplied.servedModel !== paid.servedModel ||
    supplied.servedModel !== 'gemini-4-neon' ||
    !isDeepStrictEqual(events.at(-1)?.totals, saved.totals)
  )
    return unsafe()
  const original = await proofOfTriage(
    packet,
    first,
    beforeRun(runs, source),
    loadRecording(first, dir),
  )
  if (!isDeepStrictEqual(saved.prior, original.prior)) return unsafe()
  try {
    activate(original)
    await replay(saved, [packet])
  } finally {
    deactivate()
  }
  const result = parse(extractionResult, saved.recordings[0].answer)
  if (result.receipts.length !== 1 || result.emptyReason?.trim())
    return unsafe()
  const draft = normalizeDraft(result.receipts[0])
  const problems = checkDraft(draft, packet.items[0].text)
  if (
    Number(draftLimits.maxQuote) !== 600 ||
    draft.citations[2]?.quote.length !== 735 ||
    draft.videoBrief.beats[2]?.citationIndex !== 2 ||
    !isDeepStrictEqual(problems, [
      'Citation 3 quote must be 8 to 600 characters.',
    ])
  )
    return unsafe()
  const failed = [{ draft, problems }]
  const fence = '0000000000000000'
  const messages = [
    ...buildExtractionMessages(
      { ...original.input, publishedDate: null, textTruncated: false },
      fence,
    ),
    buildRepairMessage(failed, fence),
  ]
  const required = reservationMicros(
    'google/gemini-4-neon',
    JSON.stringify({ messages, schema: EXTRACTION_JSON_SCHEMA }),
    8000,
  )
  const packetSpend = prior.packets[packet.packet]
  if (
    required !== denied?.micros ||
    required !== saved.blocked[0]?.micros ||
    required + packetSpend > LIMITS.packetMicros ||
    required + prior.item > LIMITS.armMicros ||
    required + prior.item + prior.document > LIMITS.totalMicros
  )
    return unsafe()
  return {
    original,
    prior,
    packetSpend,
    required,
    failed,
    result,
    first,
    modelId: supplied.servedModel,
    reportDigest: events.at(-1)?.reportDigest,
  }
}
function activateRepair(proof: Awaited<ReturnType<typeof proofOfRepair>>) {
  activate(proof.original)
  const invoke = calls.extractItem
  let reused = false
  let sent = false
  vi.spyOn(calls, 'extractItem').mockImplementation(
    async (session, role, failed = []) => {
      if (
        session.input.itemKey !== target ||
        role !== 'MODEL_PRIMARY' ||
        !isDeepStrictEqual(session.identity, proof.original.bounded)
      )
        return unsafe()
      if (!reused && !failed.length) {
        reused = true
        return { modelId: proof.modelId, result: proof.result }
      }
      if (!reused || sent || !isDeepStrictEqual(failed, proof.failed))
        return unsafe()
      sent = true
      return invoke(session, role, failed)
    },
  )
}
async function prepareRepair() {
  configure()
  const source = process.env.V2_MODEL_REPAIR_FROM
  if (!source) return unsafe()
  const packet = await targetOnly()
  const proof = await proofOfRepair(packet, source, readRuns())
  return { packet, proof, source }
}
test.runIf(mode === 'repair-preflight')(
  'proves the Plaquemines repair was never sent',
  async () => {
    const { proof } = await prepareRepair()
    console.log(
      'Replayed both recorded answers and verified the unsent repair in micros',
      {
        packetSpent: proof.packetSpend,
        required: proof.required,
        afterReservation:
          LIMITS.packetMicros - proof.packetSpend - proof.required,
        prior: proof.prior,
      },
    )
  },
  120_000,
)
test.runIf(mode === 'repair-dev')(
  'runs one approved Plaquemines repair with independent review',
  async () => {
    if (
      process.env.RUN_V2_MODEL_COMPARISON !== 'dev' ||
      process.env.RUN_V2_MODEL_PSC
    )
      return unsafe()
    const { source, proof, packet } = await prepareRepair()
    await live([packet], repairBatch, source, (prior) => {
      const runs = readRuns()
      const reportDigest = (name: string) =>
        runs.find((r) => r.name === name)?.events.at(-1)?.reportDigest
      if (
        !isDeepStrictEqual(prior, proof.prior) ||
        reportDigest(source) !== proof.reportDigest ||
        reportDigest(proof.first) !== proof.original.reportDigest
      )
        return unsafe()
      activateRepair(proof)
    })
  },
  3_600_000,
)
test.runIf(mode === 'repair-replay')(
  'replays the Plaquemines repair without a provider',
  async () => {
    configure()
    const name = process.env.V2_MODEL_COMPARISON_ID
    if (!name) return unsafe()
    const saved = loadRecording(name)
    if (!saved.first || saved.batch !== repairBatch) return unsafe()
    const packet = await targetOnly()
    const proof = await proofOfRepair(
      packet,
      saved.first,
      beforeRun(readRuns(), name),
    )
    if (!isDeepStrictEqual(saved.prior, proof.prior)) return unsafe()
    activateRepair(proof)
    const result = await replay(saved, [packet])
    console.log(
      'Offline repair result',
      result.observations[0].candidate[0].disposition,
      result.totals,
    )
  },
  120_000,
)
