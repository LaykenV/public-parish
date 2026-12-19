#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ReviewerClient, WriterClient } from './convexClient.js'
import type { NewsroomWriterApi } from './convexClient.js'
import { createJsonLogger } from './logger.js'
import type { Logger } from './logger.js'
import { ASTRA, ASTRA_EFFORT, SubscriptionCodexRunner } from './models/subscriptionCodex.js'
import { BulkTierRunner } from './models/bulkTier.js'
import { ReviewerDaemon } from './models/cleanRoomReviewer.js'
import { ClaudeCodeRunner, CodexCliRunner } from './models/frontierTier.js'
import type { ModelRunner, RuntimeReadinessResult } from './models/provider.js'
import type { ExistingMatter, SourceCategory } from './types.js'
import {
  createFirecrawlPortalProbeFetcher,
  generateBodyAdapterPatch,
} from './workflows/adapterFactory.js'
import {
  createFirecrawlOutcomeSourceFetcher,
  runOutcomeHunterLadder,
} from './workflows/hunterLadder.js'
import type { FetchedVideoTranscript } from './workflows/hunterLadder.js'
import { fetchAndArchiveVideoTranscript } from './workflows/videoWatcher.js'
import type { VideoCliRunner } from './workflows/videoWatcher.js'
import { NewsroomWorker } from './worker.js'

export interface ParsedCliCommand {
  command:
    | 'start'
    | 'run-once'
    | 'reviewer'
    | 'reviewer-once'
    | 'scout'
    | 'hunt'
    | 'help'
  target?: string
  flags: Record<string, string>
}

export function parseCliArgs(argv: ReadonlyArray<string>): ParsedCliCommand {
  const args = [...argv]
  const rawCommand = args.shift() ?? 'help'
  const flags: Record<string, string> = {}
  let target: string | undefined

  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=')
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1)
      } else {
        const key = token.slice(2)
        const next = args[i + 1]
        if (next && !next.startsWith('--')) {
          flags[key] = next
          i++
        } else {
          flags[key] = 'true'
        }
      }
    } else if (!target) {
      target = token
    }
  }

  switch (rawCommand) {
    case 'start':
    case 'run-once':
    case 'reviewer':
    case 'reviewer-once':
    case 'scout':
    case 'hunt':
      return { command: rawCommand, target, flags }
    default:
      return { command: 'help', target, flags }
  }
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export interface FrontierSelectionResult {
  frontierRunner?: ModelRunner
  checks: Array<{ provider: string; model: string; result: RuntimeReadinessResult }>
}

/**
 * Selects an available frontier escalation runner from configured candidates
 * (Claude Code or Codex) and verifies startup readiness via `verifyRuntimeReady()`.
 * Never hardcodes Claude as the only escalation runner.
 */
export async function verifyAndSelectFrontierRunner(
  candidates: ReadonlyArray<ModelRunner>,
  preferredProvider: string = 'auto',
): Promise<FrontierSelectionResult> {
  const mode = preferredProvider.trim().toLowerCase() || 'auto'
  const checks: Array<{
    provider: string
    model: string
    result: RuntimeReadinessResult
  }> = []

  if (mode === 'none') {
    return { frontierRunner: undefined, checks }
  }

  const orderedCandidates =
    mode === 'claude' || mode === 'anthropic'
      ? candidates.filter((c) => c.providerFamily === 'anthropic')
      : mode === 'codex' || mode === 'openai'
        ? candidates.filter((c) => c.providerFamily === 'openai')
        : [...candidates]

  if (orderedCandidates.length === 0) {
    throw new Error(
      `Configured FRONTIER_PROVIDER="${preferredProvider}" does not match any frontier runner`,
    )
  }

  let selected: ModelRunner | undefined
  for (const runner of orderedCandidates) {
    const result: RuntimeReadinessResult = runner.verifyRuntimeReady
      ? await runner.verifyRuntimeReady()
      : { ready: true, detail: `${runner.provider}:${runner.model} ready` }
    checks.push({
      provider: runner.provider,
      model: runner.model,
      result,
    })
    if (result.ready && !selected) {
      selected = runner
    }
  }

  if (!selected && (mode === 'claude' || mode === 'anthropic' || mode === 'codex' || mode === 'openai')) {
    const details = checks
      .map((c) => `${c.provider} (${c.model}): ${c.result.detail}`)
      .join('; ')
    throw new Error(
      `Configured frontier CLI "${preferredProvider}" failed startup readiness check: ${details}`,
    )
  }

  return { frontierRunner: selected, checks }
}

export async function buildWriterRunners(
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<{
  bulkRunner: ModelRunner
  frontierRunner?: ModelRunner
}> {
  const bulkModel = env.BULK_MODEL_ID ?? 'google/gemini-helium'
  if (env.NEWSROOM_CODEX_SOCKET && env.CONVEX_SITE_URL !== 'https://woozy-wren-227.convex.site') {
    throw new Error('The Codex subscription socket is restricted to Public Parish dev')
  }
  const useAstra = bulkModel === ASTRA
  if (useAstra && !env.NEWSROOM_CODEX_SOCKET) {
    throw new Error('Astra requires the dev Codex subscription socket')
  }
  const claudeRunner = new ClaudeCodeRunner({
    binary: env.CLAUDE_CLI_BIN ?? 'claude',
  })
  const codexRunner = env.NEWSROOM_CODEX_SOCKET
    ? new SubscriptionCodexRunner(env.NEWSROOM_CODEX_SOCKET)
    : new CodexCliRunner({ binary: env.CODEX_CLI_BIN ?? 'codex' })

  const bulkRunner = useAstra
    ? codexRunner
    : new BulkTierRunner({
        apiKey: env.OPENROUTER_API_KEY ?? '',
        baseUrl: env.OPENROUTER_BASE_URL,
        model: bulkModel,
        onUsage: (usage) => logger.info('newsroom.model.usage', usage),
      })
  if (!useAstra) {
    const bulkReady = await bulkRunner.verifyRuntimeReady()
    if (!bulkReady.ready) {
      throw new Error(`Bulk runner failed startup readiness: ${bulkReady.detail}`)
    }
  }
  // The explicit Codex selection checks the shared socket and fails closed.
  const preferredFrontier = useAstra ? 'codex' : (env.FRONTIER_PROVIDER ?? 'auto')
  const selection = await verifyAndSelectFrontierRunner(
    [claudeRunner, codexRunner],
    preferredFrontier,
  )

  if (!selection.frontierRunner && env.REQUIRE_FRONTIER_CLI === 'true') {
    const details = selection.checks
      .map((c) => `${c.provider}: ${c.result.detail}`)
      .join('; ')
    throw new Error(
      `REQUIRE_FRONTIER_CLI=true but no frontier CLI passed readiness check: ${details}`,
    )
  }

  logger.info('newsroom.cli.writer_runtime_ready', {
    bulkProvider: bulkRunner.provider,
    bulkModel: bulkRunner.model,
    bulkEffort: useAstra ? ASTRA_EFFORT : 'high',
    frontierProvider: selection.frontierRunner?.provider ?? null,
    frontierModel: selection.frontierRunner?.model ?? null,
    frontierChecks: selection.checks.map((c) => ({
      provider: c.provider,
      ready: c.result.ready,
      detail: c.result.detail,
    })),
  })

  return {
    bulkRunner,
    frontierRunner: selection.frontierRunner,
  }
}

async function buildReviewerRunners(
  env: NodeJS.ProcessEnv,
  logger: Logger,
): Promise<ModelRunner[]> {
  const baseUrl = env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1'
  const apiKey = env.OPENROUTER_API_KEY
  const candidates: ModelRunner[] = []

  if (apiKey) {
    const onUsage = (usage: Record<string, unknown>) => logger.info('newsroom.model.usage', usage)
    const primaryModel = env.REVIEWER_PRIMARY_MODEL_ID ?? 'meta/muse-ember-1.1'
    const secondaryModel =
      env.REVIEWER_SECONDARY_MODEL_ID ?? 'deepseek/deepseek-v4.1-flash'
    candidates.push(
      new BulkTierRunner({ apiKey, baseUrl, onUsage, model: primaryModel }),
    )
    if (secondaryModel !== primaryModel) {
      candidates.push(
        new BulkTierRunner({ apiKey, baseUrl, onUsage, model: secondaryModel }),
      )
    }
  }

  candidates.push(
    new CodexCliRunner({ binary: env.CODEX_CLI_BIN ?? 'codex' }),
    new ClaudeCodeRunner({ binary: env.CLAUDE_CLI_BIN ?? 'claude' }),
  )

  const readyRunners: ModelRunner[] = []
  const checks: Array<{ provider: string; model: string; ready: boolean; detail: string }> = []

  for (const runner of candidates) {
    const res = runner.verifyRuntimeReady
      ? await runner.verifyRuntimeReady()
      : { ready: true, detail: `${runner.provider}:${runner.model} ready` }
    checks.push({
      provider: runner.provider,
      model: runner.model,
      ready: res.ready,
      detail: res.detail,
    })
    if (res.ready) {
      readyRunners.push(runner)
    }
  }

  if (readyRunners.length === 0) {
    const detail = checks
      .map((c) => `${c.provider} (${c.model}): ${c.detail}`)
      .join('; ')
    throw new Error(
      `Reviewer daemon startup readiness failed — no reviewer model is available: ${detail}`,
    )
  }

  logger.info('newsroom.cli.reviewer_runtime_ready', {
    openRouterEffort: 'high',
    readyFamilies: [...new Set(readyRunners.map((r) => r.providerFamily))],
    checks,
  })

  return readyRunners
}

function buildWriterClient(env: NodeJS.ProcessEnv): WriterClient {
  const siteUrl = env.CONVEX_SITE_URL
  const newsroomToken = env.V3_NEWSROOM_TOKEN
  if (!siteUrl) {
    throw new Error('CONVEX_SITE_URL is required')
  }
  if (!newsroomToken) {
    throw new Error('V3_NEWSROOM_TOKEN is required for writer commands')
  }
  return new WriterClient({
    siteUrl,
    newsroomToken,
  })
}

function buildReviewerClient(env: NodeJS.ProcessEnv): ReviewerClient {
  const siteUrl = env.CONVEX_SITE_URL
  const reviewerToken = env.V3_REVIEWER_TOKEN
  if (!siteUrl) {
    throw new Error('CONVEX_SITE_URL is required')
  }
  if (!reviewerToken) {
    throw new Error('V3_REVIEWER_TOKEN is required for reviewer commands')
  }
  return new ReviewerClient({
    siteUrl,
    reviewerToken,
  })
}

export function createOutcomeVideoTranscriptFetcher(options: {
  writerClient: Pick<NewsroomWriterApi, 'archiveDoc'>
  harnessVersion: string
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof globalThis.fetch
  cliRunner?: VideoCliRunner
}): (
  url: string,
  matter?: ExistingMatter,
) => Promise<FetchedVideoTranscript | null> {
  const env = options.env ?? process.env
  const enableCliExtractor = env.NEWSROOM_VIDEO_CLI_ENABLED === 'true'

  return async (
    url: string,
    matter?: ExistingMatter,
  ): Promise<FetchedVideoTranscript | null> => {
    const allowedVideoHosts = matter?.allowedVideoHosts ?? []
    const title = matter
      ? `${matter.title} — Meeting Video`
      : `Meeting Video (${url})`
    const bodySlug = matter?.bodySlug ?? ''

    const result = await fetchAndArchiveVideoTranscript(
      {
        bodySlug,
        title,
        videoUrl: url,
        allowedVideoHosts,
        publishedDate: matter?.scheduledDay,
        meetingDay: matter?.scheduledDay,
        matterKey: matter?.matterKey,
        harnessVersion: options.harnessVersion,
      },
      options.writerClient,
      {
        enableCliExtractor,
        env,
        fetchImpl: options.fetchImpl,
        cliRunner: options.cliRunner,
      },
    )

    return {
      title,
      url,
      ...(matter?.scheduledDay ? { publishedDay: matter.scheduledDay } : {}),
      format: result.detectedFormat,
      rawContent: result.rawContent,
      archived: {
        sourceDocumentId: result.archive.sourceDocumentId,
        contentHash: result.archive.contentHash,
        normalizedText: result.normalizedText,
      },
    }
  }
}

export function formatCliUsage(): string {
  return [
    'Public Parish V3 Newsroom CLI',
    '',
    'Commands:',
    '  start                     Run the isolated writer worker daemon (V3_NEWSROOM_TOKEN only)',
    '  run-once                  Claim and process one writer batch (V3_NEWSROOM_TOKEN only)',
    '  reviewer                  Run the isolated clean-room reviewer daemon (V3_REVIEWER_TOKEN only)',
    '  reviewer-once             Claim and attest one clean-room review batch (V3_REVIEWER_TOKEN only)',
    '  scout <slug> --url <url>  Probe a parish portal and generate a PR-ready v3Bodies patch',
    '  hunt <matterKey>          Run the 4-step active outcome hunter for a matter',
    '',
    'Options for scout:',
    '  --url <url>               Portal URL to inspect (required)',
    '  --jurisdiction <slug>     Louisiana jurisdiction slug (default: louisiana)',
    '  --category <category>     Source category (default: parish)',
    '  --name <displayName>      Human-readable body name',
    '  --out <dir>               Optional directory to write fixture + test files',
    '',
    'Options for hunt:',
    '  --body <bodySlug>         Optional body slug hint',
    '  --job-id <jobId>          Leased work-queue jobId (required for gate submission)',
    '  --lease-token <token>     Leased work-queue leaseToken (required for gate submission)',
  ].join('\n')
}

export async function runCli(
  argv: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const parsed = parseCliArgs(argv)
  const logger = createJsonLogger()
  const harnessVersion = env.HARNESS_VERSION ?? 'v3.0.0'

  if (parsed.command === 'help') {
    process.stdout.write(`${formatCliUsage()}\n`)
    return 0
  }

  if (parsed.command === 'scout') {
    const slug = parsed.target
    const portalUrl = parsed.flags.url
    if (!slug || !portalUrl) {
      process.stderr.write(
        'Usage: newsroom scout <slug> --url <portalUrl> [--jurisdiction <slug>] [--out <dir>]\n',
      )
      return 1
    }
    const probeFetcher = createFirecrawlPortalProbeFetcher({
      firecrawlLocalUrl: env.FIRECRAWL_LOCAL_URL,
    })
    const result = await generateBodyAdapterPatch(
      {
        mode: 'scout_body',
        bodySlug: slug,
        portalUrl,
        displayName: parsed.flags.name,
        jurisdictionSlug: parsed.flags.jurisdiction || 'louisiana',
        category:
          (parsed.flags.category as SourceCategory | undefined) ?? 'parish',
      },
      { probeFetcher },
    )

    if (parsed.flags.out) {
      const outDir = resolve(parsed.flags.out)
      await mkdir(outDir, { recursive: true })
      await writeFile(
        join(outDir, result.fixtureFilename),
        result.fixtureJson,
        'utf8',
      )
      await writeFile(
        join(outDir, result.fixtureTestFilename),
        result.fixtureTestSource,
        'utf8',
      )
      logger.info('newsroom.cli.scout_written', {
        bodySlug: slug,
        outDir,
        fixtureFilename: result.fixtureFilename,
        fixtureTestFilename: result.fixtureTestFilename,
      })
    } else {
      process.stdout.write(`${JSON.stringify(result.contractPatch, null, 2)}\n`)
    }
    return 0
  }

  // Isolated clean-room reviewer commands: hold ONLY V3_REVIEWER_TOKEN.
  if (parsed.command === 'reviewer' || parsed.command === 'reviewer-once') {
    const reviewerClient = buildReviewerClient(env)
    const reviewers = await buildReviewerRunners(env, logger)
    const daemon = new ReviewerDaemon({
      reviewerId: env.NEWSROOM_REVIEWER_ID ?? `newsroom-reviewer-${process.pid}`,
      harnessVersion,
      reviewerClient,
      reviewers,
      logger,
      pollIntervalMs: parsePositiveInt(
        env.NEWSROOM_REVIEWER_POLL_INTERVAL_MS,
        5_000,
      ),
    })

    if (parsed.command === 'reviewer-once') {
      const summary = await daemon.runOnce()
      logger.info('newsroom.cli.reviewer_once_complete', { ...summary })
      return 0
    }

    const onSignal = (signal: NodeJS.Signals) => {
      logger.info('newsroom.cli.signal_received', { signal })
      void daemon.stop()
    }

    process.once('SIGTERM', onSignal)
    process.once('SIGINT', onSignal)

    try {
      await daemon.start()
    } finally {
      process.off('SIGTERM', onSignal)
      process.off('SIGINT', onSignal)
    }
    return 0
  }

  // Isolated writer commands: hold ONLY V3_NEWSROOM_TOKEN.
  const writerClient = buildWriterClient(env)
  const { bulkRunner, frontierRunner } = await buildWriterRunners(env, logger)
  const outcomeSourceFetcher = createFirecrawlOutcomeSourceFetcher({
    firecrawlLocalUrl: env.FIRECRAWL_LOCAL_URL,
    fetchVideoTranscript: createOutcomeVideoTranscriptFetcher({
      writerClient,
      harnessVersion,
      env,
    }),
  })
  const portalProbeFetcher = createFirecrawlPortalProbeFetcher({
    firecrawlLocalUrl: env.FIRECRAWL_LOCAL_URL,
  })

  if (parsed.command === 'hunt') {
    const matterKey = parsed.target
    const jobId = parsed.flags['job-id']
    const leaseToken = parsed.flags['lease-token']
    if (!matterKey || !jobId || !leaseToken) {
      process.stderr.write(
        'Usage: newsroom hunt <matterKey> --job-id <jobId> --lease-token <leaseToken> [--body <bodySlug>]\n',
      )
      return 1
    }
    const result = await runOutcomeHunterLadder(
      {
        matterKey,
        bodySlug: parsed.flags.body,
        jobId,
        leaseToken,
      },
      {
        writerClient,
        sourceFetcher: outcomeSourceFetcher,
        bulkRunner,
        frontierRunner: frontierRunner ?? bulkRunner,
        harnessVersion,
        reviewPollIntervalMs: parsePositiveInt(
          env.NEWSROOM_REVIEW_POLL_INTERVAL_MS,
          2_000,
        ),
        reviewWaitTimeoutMs: parsePositiveInt(
          env.NEWSROOM_REVIEW_WAIT_TIMEOUT_MS,
          120_000,
        ),
      },
    )
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return result.disposition.outcome === 'rejected' ? 1 : 0
  }

  const worker = new NewsroomWorker({
    workerId: env.NEWSROOM_WORKER_ID ?? `newsroom-writer-${process.pid}`,
    harnessVersion,
    writerClient,
    bulkRunner,
    frontierRunner,
    outcomeSourceFetcher,
    portalProbeFetcher,
    firecrawlLocalUrl: env.FIRECRAWL_LOCAL_URL,
    enablePdftotextFallback: env.NEWSROOM_OCR_PDFTOTEXT_FALLBACK === 'true',
    logger,
    claimLimit: parsePositiveInt(env.NEWSROOM_CLAIM_LIMIT, 1),
    pollIntervalMs: parsePositiveInt(env.NEWSROOM_POLL_INTERVAL_MS, 15_000),
    heartbeatIntervalMs: parsePositiveInt(
      env.NEWSROOM_HEARTBEAT_INTERVAL_MS,
      20_000,
    ),
    reviewPollIntervalMs: parsePositiveInt(
      env.NEWSROOM_REVIEW_POLL_INTERVAL_MS,
      2_000,
    ),
    reviewWaitTimeoutMs: parsePositiveInt(
      env.NEWSROOM_REVIEW_WAIT_TIMEOUT_MS,
      120_000,
    ),
  })

  if (parsed.command === 'run-once') {
    const summary = await worker.runOnce()
    logger.info('newsroom.cli.run_once_complete', { ...summary })
    return 0
  }

  const onSignal = (signal: NodeJS.Signals) => {
    logger.info('newsroom.cli.signal_received', { signal })
    void worker.stop()
  }

  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)

  try {
    await worker.start()
  } finally {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
  }
  return 0
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isDirectEntrypoint) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      const logger = createJsonLogger()
      logger.error('newsroom.cli.fatal', {
        error: err instanceof Error ? err.message : String(err),
      })
      process.exitCode = 1
    })
}
