import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { buildWriterRunners } from './cli.js'
import { BulkTierRunner } from './models/bulkTier.js'
import { ASTRA, SubscriptionCodexRunner, SubscriptionExtractionError } from './models/subscriptionCodex.js'

const input = {
  schemaName: 'public_parish_frontier_ingest',
  systemPrompt: 'Extract an item',
  userPrompt: 'Agenda',
  jsonSchema: { type: 'object' },
}

it.each([undefined, 'meta/muse-ember-1.1'])(
  'requests high reasoning without an output cap and records only billing metadata for %s',
  async (model) => {
    const onUsage = vi.fn()
    const runner = new BulkTierRunner({
      apiKey: 'fixture',
      model,
      onUsage,
      fetchFn: async (_, options) => {
        const body = JSON.parse(String(options?.body))
        expect(body.model).toBe(model ?? 'google/gemini-helium')
        expect(body.reasoning).toEqual({ effort: 'high' })
        expect(body).not.toHaveProperty('max_tokens')
        expect(body).not.toHaveProperty('max_completion_tokens')
        expect(body).not.toHaveProperty('max_output_tokens')
        return Response.json({
          choices: [{ message: { content: '{"items":[]}' } }],
          usage: { prompt_tokens: 56, completion_tokens: 100, cost: 0.001 },
        })
      },
    })
    await runner.runStructured(input)
    expect(onUsage).toHaveBeenCalledWith({
      model: runner.model,
      effort: 'high',
      task: input.schemaName,
      inputTokens: 56,
      outputTokens: 100,
      costUsd: 0.001,
    })
  },
)

const dev = {
  CONVEX_SITE_URL: 'https://woozy-wren-227.convex.site',
  BULK_MODEL_ID: ASTRA,
}
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }

it('never falls back to a paid writer or uses the subscription outside dev', async () => {
  await expect(buildWriterRunners({ ...dev, OPENROUTER_API_KEY: 'fixture' }, logger))
    .rejects.toThrow('requires the dev Codex subscription socket')
  await expect(buildWriterRunners({
    ...dev,
    NEWSROOM_CODEX_SOCKET: '/unused',
    CONVEX_SITE_URL: 'https://other.convex.site',
  }, logger)).rejects.toThrow('restricted to Public Parish dev')
})

it('still allows the standalone OpenRouter setup when explicitly selected', async () => {
  const { bulkRunner, frontierRunner } = await buildWriterRunners({
    BULK_MODEL_ID: 'google/gemini-helium',
    OPENROUTER_API_KEY: 'fixture',
    FRONTIER_PROVIDER: 'none',
  }, logger)
  expect(bulkRunner).toBeInstanceOf(BulkTierRunner)
  expect(frontierRunner).toBeUndefined()
})

it('routes both writing stages and minutes searches to Astra medium with no OpenRouter key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'newsroom-'))
  const socket = join(dir, 'codex.sock')
  let failure = 0
  const server = createServer((req, res) => {
    if (failure) return void res.writeHead(failure).end('sensitive failure detail')
    if (req.url === '/ready') return void res.end('gpt-6.3-astra medium')
    let text = ''
    req.on('data', (chunk) => {
      text += chunk
    })
    req.on('end', () => {
      res.end(JSON.stringify({ task: JSON.parse(text).schemaName }))
    })
  })
  try {
    server.listen(socket)
    await once(server, 'listening')
    const config = { ...dev, NEWSROOM_CODEX_SOCKET: socket }
    const { bulkRunner: runner, frontierRunner } = await buildWriterRunners(config, logger)
    expect(runner).toBeInstanceOf(SubscriptionCodexRunner)
    expect(frontierRunner).toBe(runner)
    expect(logger.info).toHaveBeenCalledWith('newsroom.cli.writer_runtime_ready',
      expect.objectContaining({ bulkModel: ASTRA, bulkEffort: 'medium', frontierModel: ASTRA }))
    for (const schemaName of [
      'public_parish_decision_inventory',
      'public_parish_bulk_ingest',
      'public_parish_hunter_step2_minutes',
      'public_parish_frontier_ingest',
      'public_parish_frontier_repair',
      'public_parish_hunter_step3_deep',
    ]) {
      expect(await runner.runStructured({ ...input, schemaName })).toMatchObject({
        model: ASTRA,
        provider: 'openai',
        data: { task: schemaName },
      })
    }
    failure = 502
    await expect(runner.runStructured(input)).rejects.toBeInstanceOf(SubscriptionExtractionError)
    await expect(runner.verifyRuntimeReady?.()).rejects.not.toBeInstanceOf(SubscriptionExtractionError)
    failure = 503
    await expect(runner.runStructured(input)).rejects.not.toBeInstanceOf(SubscriptionExtractionError)
    await expect(runner.runStructured(input)).rejects.toThrow('503')
    await expect(buildWriterRunners({ ...config, OPENROUTER_API_KEY: 'fixture' }, logger))
      .rejects.toThrow('503')
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
