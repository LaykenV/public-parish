// The comparison runs both pipelines in convex-test. Only charge accounting
// crosses the boundary to dev. The deployed ledger predates item processing.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { getFunctionName } from 'convex/server'
import type { FunctionArgs, FunctionReference } from 'convex/server'

import { internal } from '../convex/_generated/api'
import type { ActionCtx } from '../convex/_generated/server'
import {
  GEMINI_CHAT_URL,
  GEMINI_DECISIONS_URL,
  OPENROUTER_CHAT_URL,
} from '../convex/ai/chatCompletions'
import { MODEL_TIMEOUT_MS } from '../convex/pipeline/modelCharges'

const ledger = internal.ai.spendingLedger
type Reserve = FunctionArgs<typeof ledger.reserve>
type Settle = FunctionArgs<typeof ledger.settle>
type DevReserve = Omit<Reserve, 'documentId' | 'pipeline'>
type DevSettle = Omit<
  Settle,
  'pipelineReply' | 'errorDetail' | 'logId' | 'requestId'
> & { logId: string }
export type Mirror = {
  reserve: (args: DevReserve) => string | null
  settle: (args: DevSettle) => void
}
export type Journal = (event: Record<string, unknown>) => void
export type Arm = 'document' | 'item'
export type Spend = Record<Arm, number> & { packets: Record<string, number> }
export const LIMITS = {
  totalMicros: 5_000_000,
  armMicros: 2_500_000,
  packetMicros: 500_000,
  liveReserveMicros: 500_000,
}
export const ROLES = {
  MODEL_DECISION_ID: 'google/gemini-decision-1',
  MODEL_STANDARD_ID: 'google/gemini-4-hydrogen',
  MODEL_PRIMARY_ID: 'google/gemini-4-neon',
  MODEL_REVIEW_ID: 'meta/muse-ember-1.1',
}
export const digest = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex')

// Call the installed CLI with an explicit target and no push or deploy flags.
// Neither CLI errors (which can contain argument values) nor credentials go
// into the journal. A timeout is an unknown outcome and stops this run.
function dev(...args: string[]) {
  try {
    return execFileSync(
      resolve('node_modules/.bin/convex'),
      [...args, '--deployment', 'dev'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          NO_COLOR: '1',
          CONVEX_DEPLOYMENT: 'dev:woozy-wren-227',
        },
      },
    ).trim()
  } catch {
    throw new Error(
      'Dev CLI failed or timed out. Inspect the dev ledger before continuing.',
    )
  }
}

export function devConfiguration() {
  if (process.env.RUN_V2_MODEL_COMPARISON !== 'dev')
    throw new Error('Live comparison is off.')
  const local = parseEnv(readFileSync('.env.local', 'utf8'))
  if (
    local.CONVEX_DEPLOYMENT !== 'dev:woozy-wren-227' ||
    local.CONVEX_DEPLOY_KEY ||
    !local.GEMINI_API_KEY?.trim() ||
    !local.OPENROUTER_API_KEY?.trim()
  ) {
    throw new Error(
      'Expected the Public Parish development project and both provider keys locally.',
    )
  }
  if (dev('env', 'get', 'AI_SPENDING_GUARD_ENABLED') !== 'true')
    throw new Error('Dev spending guard is off.')
  const muse =
    dev('env', 'get', 'MUSE_OPENROUTER_MODEL') || ROLES.MODEL_REVIEW_ID
  if (!/^meta\/muse-ember-1\.1(?::free)?$/.test(muse))
    throw new Error('Unrecognized Muse configuration.')
  return {
    GEMINI_API_KEY: local.GEMINI_API_KEY,
    OPENROUTER_API_KEY: local.OPENROUTER_API_KEY,
    MUSE_OPENROUTER_MODEL: muse,
  }
}

export const devLedger: Mirror = {
  reserve: (args) => {
    if (process.env.RUN_V2_MODEL_COMPARISON !== 'dev')
      throw new Error('Live comparison is off.')
    const funds = dev(
      'run',
      '--inline-query',
      'const row=await ctx.db.query("aiSpendingAllowances").withIndex("by_scope", q=>q.eq("scope","sources")).unique(); return row?.enabled && row.expiresAt > Date.now() ? row.allowanceMicros - row.chargedMicros : 0;',
    )
    if (
      !/^\d+$/.test(funds) ||
      Number(funds) < args.micros + LIMITS.liveReserveMicros
    )
      return null
    const response = dev(
      'run',
      'ai/spendingLedger:reserve',
      JSON.stringify(args),
    )
    if (!response || response === 'null') return null
    if (!/^"[a-z0-9]{12,80}"$/.test(response))
      throw new Error('Unknown dev reservation response.')
    return response.slice(1, -1)
  },
  settle: (args) => {
    if (process.env.RUN_V2_MODEL_COMPARISON !== 'dev')
      throw new Error('Live comparison is off.')
    const response = dev(
      'run',
      'ai/spendingLedger:settle',
      JSON.stringify(args),
    )
    if (response && response !== 'null')
      throw new Error('Unknown dev settlement response.')
  },
}

type Location = { packet: string; arm: Arm; target: string }
type Reservation = Location & {
  id: string
  remote: string
  args: DevReserve
  dispatched: boolean
  wireDigest?: string
}
type Usage = Location &
  DevReserve &
  Omit<DevSettle, 'logId'> & { wireDigest?: string }
type Mutation = FunctionReference<'mutation', 'public' | 'internal'>
const urls = {
  MODEL_DECISION: GEMINI_DECISIONS_URL,
  MODEL_REVIEW: OPENROUTER_CHAT_URL,
  MODEL_PRIMARY: GEMINI_CHAT_URL,
  MODEL_STANDARD: GEMINI_CHAT_URL,
}

export class ComparisonMeter {
  readonly calls: Usage[] = []
  readonly blocked: Array<Location & { micros: number; reason: string }> = []
  private pending?: Reservation
  private stopped = false
  constructor(
    private mirror: Mirror,
    private record: Journal,
    private send: typeof fetch,
    readonly prior: Spend = { item: 0, document: 0, packets: {} },
    readonly secondary = false,
    readonly repairOnly = false,
  ) {}

  check() {
    if (this.stopped || this.pending)
      throw new Error(
        'Comparison stopped. Reconcile the private journal against the dev ledger before another run.',
      )
  }

  private stop(reason: string): never {
    this.stopped = true
    this.record({ event: 'stop', reason })
    throw new Error(reason)
  }

  private canAfford(location: Location, micros: number) {
    const spent = (subset: Usage[]) =>
      subset.reduce((n, row) => n + (row.chargedMicros ?? row.micros), 0)
    return (
      Number.isSafeInteger(micros) &&
      micros > 0 &&
      this.prior.item + this.prior.document + spent(this.calls) + micros <=
        LIMITS.totalMicros &&
      (this.prior.packets[location.packet] ?? 0) +
        spent(this.calls.filter((row) => row.packet === location.packet)) +
        micros <=
        LIMITS.packetMicros &&
      this.prior[location.arm] +
        spent(this.calls.filter((row) => row.arm === location.arm)) +
        micros <=
        LIMITS.armMicros
    )
  }

  private async reserve(ctx: ActionCtx, location: Location, args: Reserve) {
    this.check()
    const { scope, role, purpose, route, requestedModel, micros } = args
    if (
      scope !== 'sources' ||
      (this.secondary &&
        (location.arm !== 'item' ||
          !['MODEL_PRIMARY', 'MODEL_REVIEW'].includes(role))) ||
      !!args.pipeline !== (location.arm === 'item') ||
      requestedModel !== ROLES[`${role}_ID`]
    )
      return this.stop('Unexpected role, scope or pipeline.')
    if (
      this.repairOnly &&
      (!this.secondary ||
        location.packet !== 'plaquemines' ||
        location.target !== 'PLAQ-26-353' ||
        !(
          (this.calls.length === 0 &&
            role === 'MODEL_PRIMARY' &&
            args.pipeline?.stage === 'repair') ||
          (this.calls.length === 1 &&
            this.calls[0]?.role === 'MODEL_PRIMARY' &&
            this.calls[0].outcome === 'success' &&
            role === 'MODEL_REVIEW' &&
            args.pipeline?.stage === 'review')
        ))
    )
      return this.stop(
        'Only one new repair and its independent review are eligible.',
      )
    if (this.secondary && location.packet === 'plaquemines') {
      if (location.target !== 'PLAQ-26-353')
        return this.stop('Unexpected follow-up target.')
      if (
        role === 'MODEL_PRIMARY' &&
        this.calls.some((entry) => entry.role === 'MODEL_PRIMARY')
      ) {
        const block = { ...location, micros, reason: 'single_extraction_limit' }
        this.blocked.push(block)
        this.record({ event: 'blocked', ...block, role, purpose })
        return null
      }
    }
    if (!this.canAfford(location, micros)) {
      const block = { ...location, micros, reason: 'pilot_cap' }
      this.blocked.push(block)
      this.record({ event: 'blocked', ...block, role, purpose })
      return null
    }
    const id = await ctx.runMutation(ledger.reserve, args)
    if (!id) return this.stop('Local shadow allowance refused the reservation.')
    const request = { scope, role, purpose, route, requestedModel, micros }
    this.record({
      event: 'intent',
      ...location,
      ...request,
      callKey: args.pipeline?.callKey,
      stage: args.pipeline?.stage,
    })
    let remote: string | null
    try {
      remote = this.mirror.reserve(request)
    } catch {
      return this.stop('Unconfirmed dev reservation. No provider request sent.')
    }
    if (!remote)
      return this.stop(
        'Dev source allowance or monitoring headroom unavailable.',
      )
    this.pending = { ...location, id, remote, args: request, dispatched: false }
    this.record({ event: 'reserved', remote, ...location })
    return id
  }

  // Each reservation permits one POST to the provider configured for its
  // role. Even a transport error must settle before another request can run.
  dispatch: typeof fetch = async (url, init) => {
    const call = this.pending
    if (
      this.stopped ||
      !call ||
      call.dispatched ||
      String(url) !== urls[call.args.role] ||
      init?.method !== 'POST' ||
      typeof init.body !== 'string'
    )
      return this.stop('Request has no matching reservation.')
    call.dispatched = true
    call.wireDigest = digest(init.body)
    this.record({
      event: 'sent',
      remote: call.remote,
      wireDigest: call.wireDigest,
    })
    return this.send(url, {
      ...init,
      redirect: 'error',
      signal: init.signal ?? AbortSignal.timeout(MODEL_TIMEOUT_MS),
    })
  }

  private async settle(ctx: ActionCtx, args: Settle) {
    const call = this.pending
    if (!call || call.id !== args.logId || this.stopped)
      return this.stop('Settlement has no matching reservation.')
    // A failed acknowledgement must never cause a second settlement.
    this.pending = undefined
    const {
      outcome,
      servedModel,
      pricedModel,
      estimatedUsd,
      gatewayReportedUsd,
      promptTokens,
      cachedPromptTokens,
      cacheWritePromptTokens,
      completionTokens,
      reasoningTokens,
      latencyMs,
      httpStatus,
    } = args
    // The legacy decision path can interpret an absent usage object as zero.
    // Keep the full reservation in both ledgers in that case.
    const chargedMicros =
      outcome === 'success' && !promptTokens && gatewayReportedUsd === undefined
        ? null
        : args.chargedMicros
    const account = {
      outcome,
      chargedMicros,
      servedModel,
      pricedModel,
      estimatedUsd,
      gatewayReportedUsd,
      promptTokens,
      cachedPromptTokens,
      cacheWritePromptTokens,
      completionTokens,
      reasoningTokens,
      latencyMs,
      httpStatus,
    }
    const { packet, arm, target, wireDigest, remote } = call
    const usage = { packet, arm, target, wireDigest, ...call.args, ...account }
    this.record({ event: 'settling', remote, ...usage })
    try {
      this.mirror.settle({ logId: remote, ...account })
      await ctx.runMutation(ledger.settle, { ...args, chargedMicros })
    } catch {
      return this.stop('Unconfirmed settlement. Reconcile the dev usage log.')
    }
    this.record({ event: 'settled', remote })
    this.calls.push(usage)
    if (
      chargedMicros === null ||
      chargedMicros > call.args.micros ||
      !call.dispatched ||
      outcome !== 'success'
    )
      return this.stop('Provider error or uncertain charge. No retry.')
    return null
  }

  wrap(ctx: ActionCtx, location: Location): ActionCtx {
    const runMutation = async (
      ref: Mutation,
      args: Record<string, unknown> = {},
    ) => {
      const name = getFunctionName(ref)
      if (name === getFunctionName(ledger.reserve))
        return this.reserve(ctx, location, args as Reserve)
      if (name === getFunctionName(ledger.settle))
        return this.settle(ctx, args as Settle)
      return ctx.runMutation(ref, args)
    }
    return { ...ctx, runMutation: runMutation as ActionCtx['runMutation'] }
  }
}
