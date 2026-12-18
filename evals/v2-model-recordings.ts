// Store only validated public draft and review data in the private report.
// The ledger journal receives no response text. Offline playback has neither
// the dev CLI nor a network fallback.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse } from 'convex-helpers/validators'
import { vi } from 'vitest'

import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
} from '../convex/ai/chatCompletions'
import { hasPaymentDetails } from '../convex/pipeline/segmentsSensitive'
import { extractionResult } from '../convex/receipts/extractionPrompt'
import { reviewResult } from '../convex/receipts/reviewPrompt'
import {
  ComparisonMeter,
  devConfiguration,
  devLedger,
  digest,
  ROLES,
} from './v2-model-budget'
import type { Journal, Mirror, Spend } from './v2-model-budget'
import { compare } from './v2-model-comparison'
import { fixtures } from './v2-model-fixtures'
import type { Packet } from './v2-model-fixtures'
import { exclusive, modelDirectory, readRuns } from './v2-model-journal'

type Report = Awaited<ReturnType<typeof compare>>
type Recording = {
  url: string
  canonical: string
  wireDigest: string
  answer: unknown
  answerDigest: string
}
type Saved = Report & {
  format: string
  batch: string
  first?: string
  recordings: Recording[]
}
const format = 'local-model-comparison/2'
const secondaryTokens = 8_000

// Replacing just the fresh fence allows an otherwise identical request to
// match. The journal retains the digest of the actual original wire bytes.
function canonical(body: string) {
  const marker = body.match(
    /BEGIN (?:DOCUMENT DETAILS|RECORD) ([a-f0-9]{16})\\n/,
  )
  return digest(marker ? body.replaceAll(marker[1], '0000000000000000') : body)
}

function recorder(
  send: typeof fetch,
  recordings: Recording[],
  secondary: boolean,
): typeof fetch {
  return async (url, init) => {
    const body = String(init?.body)
    if (secondary && url === GEMINI_CHAT_URL) {
      const request = JSON.parse(body)
      if (
        request.max_completion_tokens !== secondaryTokens ||
        request.model !== 'gemini-4-neon' ||
        request.reasoning_effort !== 'low'
      )
        throw new Error(
          'The secondary wire request did not use the approved bound.',
        )
    }
    const response = await send(url, init)
    if (response.ok) {
      try {
        const data = await response.clone().json()
        const answer =
          url === GEMINI_DECISIONS_URL
            ? data.answers
            : parse(
                url === GEMINI_CHAT_URL ? extractionResult : reviewResult,
                JSON.parse(data.choices[0].message.content),
              )
        if (hasPaymentDetails(answer)) return response
        recordings.push({
          url: String(url),
          canonical: canonical(body),
          wireDigest: digest(body),
          answer,
          answerDigest: digest(JSON.stringify(answer)),
        })
      } catch {
        // The provider interface still needs the original response to settle
        // any malformed reply. A missing recording fails the check below.
      }
    }
    return response
  }
}

export function configure(credentials?: ReturnType<typeof devConfiguration>) {
  for (const [key, value] of Object.entries({
    ...ROLES,
    AI_SPENDING_GUARD_ENABLED: 'true',
    GEMINI_API_KEY: 'fake-gemini',
    OPENROUTER_API_KEY: 'fake-openrouter',
    MUSE_OPENROUTER_MODEL:
      process.env.MUSE_OPENROUTER_MODEL || ROLES.MODEL_REVIEW_ID,
    ...credentials,
  }))
    vi.stubEnv(key, value)
}

export async function capture(
  packets: Packet[],
  batch: string,
  journal: Journal,
  prior: Spend,
  mirror: Mirror,
  send: typeof fetch,
  first?: string,
): Promise<Saved> {
  const recordings: Recording[] = []
  const meter = new ComparisonMeter(
    mirror,
    journal,
    recorder(send, recordings, !!first),
    prior,
    !!first,
  )
  vi.stubGlobal('fetch', meter.dispatch)
  const report = await compare(packets, meter, journal)
  if (
    recordings.length !== meter.calls.length ||
    meter.calls.some((call, i) => call.wireDigest !== recordings[i].wireDigest)
  )
    throw new Error('Incomplete provider recording.')
  return { ...report, format, batch, first, recordings }
}

export async function live(
  packets: Packet[],
  batch: string,
  approved?: (prior: Spend) => void,
) {
  configure(devConfiguration())
  const result = await exclusive(
    process.env.V2_MODEL_COMPARISON_ID,
    packets,
    async (journal, prior) => {
      approved?.(prior)
      return capture(
        packets,
        batch,
        journal,
        prior,
        devLedger,
        globalThis.fetch,
      )
    },
  )
  console.log(
    'Prior charges in micros and new comparison totals',
    result.prior,
    result.totals,
  )
}

// Confirm the digest written at the end of the ledger before parsing any
// local model output. A report with no complete recording cannot play back.
export function loadRecording(
  name: string | undefined,
  directory = modelDirectory,
): Saved {
  if (!name || !/^[a-z0-9-]{1,60}$/.test(name))
    throw new Error('Choose the ID of a completed comparison.')
  const journal = readRuns(directory).find((r) => r.name === name)
  const last = journal?.events.at(-1)
  const file = readFileSync(join(directory, name + '.json'), 'utf8')
  if (last?.event !== 'finished' || last.reportDigest !== digest(file))
    throw new Error('No matching completed report digest.')
  const saved = JSON.parse(file) as Saved
  if (
    saved.format !== format ||
    !saved.recordings.length ||
    saved.calls.length !== saved.recordings.length
  )
    throw new Error('Missing complete provider recordings.')
  return saved
}

export async function replay(saved: Saved, packets: Packet[]) {
  let index = 0
  let mismatch: Error | undefined
  const replayProvider: typeof fetch = async (url, init) => {
    const row = saved.recordings.at(index)
    const call = saved.calls.at(index++)
    if (
      !row ||
      !call ||
      url !== row.url ||
      row.wireDigest !== call.wireDigest ||
      digest(JSON.stringify(row.answer)) !== row.answerDigest ||
      canonical(String(init?.body)) !== row.canonical
    ) {
      // The provider wraps transport failures. Preserve the first divergence
      // without logging a request, response or credentials.
      const expected = call
        ? [call.packet, call.target, call.role].join('/')
        : 'end of recording'
      mismatch ??= new Error(
        `Offline replay diverged at call ${index}. Expected ${expected}.`,
      )
      throw mismatch
    }
    if (url === GEMINI_DECISIONS_URL)
      return Response.json({
        answers: row.answer,
        usage: { total_input_tokens: call.promptTokens },
      })
    return Response.json({
      model: call.servedModel,
      choices: [
        {
          finish_reason: 'stop',
          message: { content: JSON.stringify(row.answer) },
        },
      ],
      usage: {
        prompt_tokens: call.promptTokens,
        completion_tokens: call.completionTokens,
        cost: call.gatewayReportedUsd,
        prompt_tokens_details: {
          cached_tokens: call.cachedPromptTokens,
          cache_write_tokens: call.cacheWritePromptTokens,
        },
        completion_tokens_details: { reasoning_tokens: call.reasoningTokens },
      },
    })
  }
  const offline: Mirror = { reserve: () => 'offline', settle: () => {} }
  const meter = new ComparisonMeter(
    offline,
    () => {},
    replayProvider,
    saved.prior,
    !!saved.first,
  )
  vi.stubGlobal('fetch', meter.dispatch)
  const actual = await compare(packets, meter, () => {}).catch((error) => {
    throw mismatch ?? error
  })
  if (mismatch) throw mismatch
  const same = (a: unknown, b: unknown) =>
    isDeepStrictEqual(
      JSON.parse(JSON.stringify(a)),
      JSON.parse(JSON.stringify(b)),
    )
  if (
    index !== saved.calls.length ||
    !same(actual.settings, saved.settings) ||
    !same(actual.observations, saved.observations) ||
    !same(actual.totals, saved.totals) ||
    !same(actual.blocked, saved.blocked)
  )
    throw new Error(
      'The recorded settings, evidence, dispositions or costs did not reproduce.',
    )
  return actual
}

export async function rehearse(secondary = false, activate?: () => void) {
  configure()
  const saved = loadRecording(process.env.V2_MODEL_COMPARISON_ID)
  if (secondary !== !!saved.first)
    throw new Error('Use the matching experiment runner.')
  const packets = await fixtures(saved.batch)
  activate?.()
  const result = await replay(saved, packets)
  console.log(
    'Replayed item outcomes with zero network calls',
    result.observations.flatMap((o) =>
      o.candidate.map((c) => [c.id, c.disposition]),
    ),
  )
}
