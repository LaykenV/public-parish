import { spawn } from 'node:child_process'
import type { ProviderFamily } from '../types.js'
import {
  parseJsonObjectFromText
  
  
  
} from './provider.js'
import type {
  ModelRunner,
  RuntimeReadinessResult,
  StructuredModelRequest,
  StructuredModelResult,
} from './provider.js'

export interface CliExecRequest {
  command: string
  args: string[]
  stdin: string
  env: Record<string, string>
  timeoutMs: number
  cwd?: string
}

export interface CliExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export type CliExecutor = (request: CliExecRequest) => Promise<CliExecResult>

const SAFE_BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TERM',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
] as const

const BLOCKED_SECRET_KEY_FRAGMENTS = [
  'V3_NEWSROOM_TOKEN',
  'V3_REVIEWER_TOKEN',
  'CONVEX_DEPLOY_KEY',
  'CONVEX_ADMIN_KEY',
  'OPENROUTER_API_KEY',
  'AGENTMAIL',
  'DATABASE_URL',
  'AWS_SECRET',
  'GITHUB_TOKEN',
  'GH_TOKEN',
] as const

/**
 * Builds a minimal, sanitized environment for isolated Frontier CLI subprocesses.
 * Explicitly strips Convex/newsroom/reviewer/repo secrets so a CLI agent cannot
 * read or exfiltrate host credentials.
 */
export function buildSanitizedCliEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  extraAllowedKeys: ReadonlyArray<string> = [],
): Record<string, string> {
  const allowed = new Set<string>([...SAFE_BASE_ENV_KEYS, ...extraAllowedKeys])
  const sanitized: Record<string, string> = {}

  for (const key of allowed) {
    const upper = key.toUpperCase()
    if (
      BLOCKED_SECRET_KEY_FRAGMENTS.some((blocked) => upper.includes(blocked))
    ) {
      continue
    }
    const value = sourceEnv[key]
    if (typeof value === 'string' && value.length > 0) {
      sanitized[key] = value
    }
  }

  return sanitized
}

export const defaultCliExecutor: CliExecutor = (request) =>
  new Promise<CliExecResult>((resolve, reject) => {
    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      env: request.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
    }, request.timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')
      if (timedOut) {
        reject(
          new Error(
            `Frontier CLI "${request.command}" timed out after ${request.timeoutMs}ms`,
          ),
        )
        return
      }
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
      })
    })

    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') {
        clearTimeout(timer)
        reject(err)
      }
    })

    if (request.stdin.length > 0) {
      child.stdin.write(request.stdin)
    }
    child.stdin.end()
  })

function buildStructuredCliPrompt(request: StructuredModelRequest): string {
  return [
    'SYSTEM INSTRUCTIONS:',
    request.systemPrompt,
    '',
    'REQUIRED JSON SCHEMA:',
    JSON.stringify(request.jsonSchema),
    '',
    'Return ONLY a single valid JSON object matching the schema above. No markdown fences or commentary.',
    '',
    'TASK INPUT:',
    request.userPrompt,
  ].join('\n')
}

export interface FrontierCliRunnerOptions {
  binary?: string
  model?: string
  timeoutMs?: number
  cwd?: string
  executor?: CliExecutor
  sourceEnv?: NodeJS.ProcessEnv
  extraAllowedEnvKeys?: string[]
}

/**
 * Local isolated Claude Code CLI adapter (`claude -p --output-format json --tools ""`).
 * Prompt is piped exclusively via stdin (never passed on argv) to prevent E2BIG on large
 * meeting packets, and `--tools ""` disables shell/filesystem tools.
 */
export class ClaudeCodeRunner implements ModelRunner {
  readonly model: string
  readonly provider: ProviderFamily = 'anthropic'
  readonly providerFamily: ProviderFamily = 'anthropic'
  private readonly binary: string
  private readonly timeoutMs: number
  private readonly cwd?: string
  private readonly executor: CliExecutor
  private readonly sourceEnv: NodeJS.ProcessEnv
  private readonly extraAllowedEnvKeys: string[]

  constructor(options: FrontierCliRunnerOptions = {}) {
    this.binary = options.binary ?? 'claude'
    this.model = options.model ?? 'claude-code'
    this.timeoutMs = options.timeoutMs ?? 120_000
    this.cwd = options.cwd
    this.executor = options.executor ?? defaultCliExecutor
    this.sourceEnv = options.sourceEnv ?? process.env
    this.extraAllowedEnvKeys = options.extraAllowedEnvKeys ?? [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CONFIG_DIR',
    ]
  }

  async verifyRuntimeReady(): Promise<RuntimeReadinessResult> {
    const env = buildSanitizedCliEnv(this.sourceEnv, this.extraAllowedEnvKeys)
    try {
      const result = await this.executor({
        command: this.binary,
        args: ['--version'],
        stdin: '',
        env,
        timeoutMs: Math.min(this.timeoutMs, 10_000),
        cwd: this.cwd,
      })
      if (result.exitCode === 0) {
        return {
          ready: true,
          detail: result.stdout.trim() || `${this.binary} ready`,
        }
      }
      return {
        ready: false,
        detail: `${this.binary} --version exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`,
      }
    } catch (err) {
      return {
        ready: false,
        detail: `Claude CLI binary "${this.binary}" is unavailable: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  async runStructured<T>(
    request: StructuredModelRequest,
  ): Promise<StructuredModelResult<T>> {
    const prompt = buildStructuredCliPrompt(request)
    const args = ['-p', '--output-format', 'json', '--tools', '']
    if (this.model && this.model !== 'claude-code') {
      args.push('--model', this.model)
    }

    const env = buildSanitizedCliEnv(this.sourceEnv, this.extraAllowedEnvKeys)
    const result = await this.executor({
      command: this.binary,
      args,
      stdin: prompt,
      env,
      timeoutMs: request.timeoutMs ?? this.timeoutMs,
      cwd: this.cwd,
    })

    if (result.exitCode !== 0) {
      throw new Error(
        `ClaudeCodeRunner exited with code ${result.exitCode}: ${result.stderr.slice(0, 300)}`,
      )
    }

    const parsedEnvelope = parseJsonObjectFromText<Record<string, unknown>>(
      result.stdout,
    )
    let rawPayloadText = result.stdout
    let data: T

    if (
      'structured_output' in parsedEnvelope &&
      parsedEnvelope.structured_output !== undefined
    ) {
      data = parsedEnvelope.structured_output as T
      rawPayloadText = JSON.stringify(data)
    } else if (typeof parsedEnvelope.result === 'string') {
      rawPayloadText = parsedEnvelope.result
      data = parseJsonObjectFromText<T>(parsedEnvelope.result)
    } else {
      data = parsedEnvelope as unknown as T
    }

    return {
      data,
      model: this.model,
      provider: this.provider,
      providerFamily: this.providerFamily,
      rawText: rawPayloadText,
    }
  }
}

/**
 * Local isolated Codex CLI adapter (`codex exec --sandbox read-only -`).
 * Prompt is piped exclusively via stdin (never passed on argv) inside a strict
 * read-only sandbox.
 */
export class CodexCliRunner implements ModelRunner {
  readonly model: string
  readonly provider: ProviderFamily = 'openai'
  readonly providerFamily: ProviderFamily = 'openai'
  private readonly binary: string
  private readonly timeoutMs: number
  private readonly cwd?: string
  private readonly executor: CliExecutor
  private readonly sourceEnv: NodeJS.ProcessEnv
  private readonly extraAllowedEnvKeys: string[]

  constructor(options: FrontierCliRunnerOptions = {}) {
    this.binary = options.binary ?? 'codex'
    this.model = options.model ?? 'codex-cli'
    this.timeoutMs = options.timeoutMs ?? 120_000
    this.cwd = options.cwd
    this.executor = options.executor ?? defaultCliExecutor
    this.sourceEnv = options.sourceEnv ?? process.env
    this.extraAllowedEnvKeys = options.extraAllowedEnvKeys ?? [
      'OPENAI_API_KEY',
      'CODEX_HOME',
    ]
  }

  async verifyRuntimeReady(): Promise<RuntimeReadinessResult> {
    const env = buildSanitizedCliEnv(this.sourceEnv, this.extraAllowedEnvKeys)
    try {
      const result = await this.executor({
        command: this.binary,
        args: ['--version'],
        stdin: '',
        env,
        timeoutMs: Math.min(this.timeoutMs, 10_000),
        cwd: this.cwd,
      })
      if (result.exitCode === 0) {
        return {
          ready: true,
          detail: result.stdout.trim() || `${this.binary} ready`,
        }
      }
      return {
        ready: false,
        detail: `${this.binary} --version exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`,
      }
    } catch (err) {
      return {
        ready: false,
        detail: `Codex CLI binary "${this.binary}" is unavailable: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  async runStructured<T>(
    request: StructuredModelRequest,
  ): Promise<StructuredModelResult<T>> {
    const prompt = buildStructuredCliPrompt(request)
    const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check']
    if (this.model && this.model !== 'codex-cli') {
      args.push('--model', this.model)
    }
    args.push('-')

    const env = buildSanitizedCliEnv(this.sourceEnv, this.extraAllowedEnvKeys)
    const result = await this.executor({
      command: this.binary,
      args,
      stdin: prompt,
      env,
      timeoutMs: request.timeoutMs ?? this.timeoutMs,
      cwd: this.cwd,
    })

    if (result.exitCode !== 0) {
      throw new Error(
        `CodexCliRunner exited with code ${result.exitCode}: ${result.stderr.slice(0, 300)}`,
      )
    }

    const data = parseJsonObjectFromText<T>(result.stdout)
    return {
      data,
      model: this.model,
      provider: this.provider,
      providerFamily: this.providerFamily,
      rawText: result.stdout,
    }
  }
}
