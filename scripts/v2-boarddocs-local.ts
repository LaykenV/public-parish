import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  boards,
  boardKey,
  publicUrl,
  requireBoardDocs as check,
} from '../convex/pipeline/coverage/boarddocs'
import type { Board } from '../convex/pipeline/coverage/boarddocs'
import { BLOCKED_PAGE, isPdfBytes } from '../convex/sources/http'
import { officialHttps } from './v2-local-html-parser'
import { hash } from './v2-evidence'

export const MAX_RENDER = 1024 * 1024

function target(board: Board, url: string) {
  check(boardKey(board) && officialHttps(url, ['go.boarddocs.com']))
  check(url === boards[board].index || url === publicUrl(board, url.slice(-12)))
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// The rawHtml/local-fetch path in v2-local-html is deliberately separate.
// Firecrawl's html here is a serialization of the rendered public DOM.
export function parseRendered(board: Board, url: string, payload: unknown) {
  target(board, url)
  const result = fields(payload)
  const data = fields(result.data)
  const meta = fields(data.metadata)
  const parts = [result, data, meta]
  if (
    parts.some(
      (part) =>
        [part.status, part.statusCode, part.code].some(
          (code) => code === 429 || code === '429' || code === 'RATE_LIMITED',
        ) ||
        (typeof part.error === 'string' &&
          /\b429\b|too many requests/i.test(part.error)),
    ) ||
    (typeof meta.title === 'string' && /too many requests/i.test(meta.title))
  ) {
    throw new Error('http_429')
  }
  if (meta.statusCode === 403 || meta.statusCode === 401 || data.blocked)
    throw new Error('blocked')
  check(result.success === true && data.source === 'local')
  check(!parts.some((p) => p.error || p.warning || p.blocked || p.truncated))
  check(
    meta.engine === 'local-browser' &&
      meta.creditsUsed === 0 &&
      meta.statusCode === 200,
  )
  check(!meta.redirected && meta.sourceURL === url && meta.url === url)
  check(
    [meta.ogUrl, meta['og:url'], meta.canonical, meta.finalUrl].every(
      (value) => value === undefined || value === url,
    ),
  )
  const type = meta.contentType
  check(
    typeof type === 'string' && /^text\/html(?:; ?charset=utf-8)?$/i.test(type),
  )
  const title = meta.title
  check(
    typeof title === 'string' &&
      title.length < 240 &&
      title.includes(boards[board].name + ' BoardDocs®'),
  )
  const html = data.html
  check(typeof html === 'string' && Buffer.byteLength(html) <= MAX_RENDER)
  check(
    !html.includes('\u0000') &&
      !/[\uFFFD\uD800-\uDFFF]/u.test(html) &&
      !isPdfBytes(Buffer.from(html)),
  )
  check(/<body[\s>]/i.test(html) && /<\/body\s*>\s*<\/html\s*>\s*$/i.test(html))
  if (/\b429 too many requests\b/i.test(html)) throw new Error('http_429')
  if (
    BLOCKED_PAGE.test(html) ||
    /__cf_chl|cf-chl-|challenge-form|<meta\b[^>]*http-equiv\s*=\s*["']?refresh\b/i.test(
      html,
    )
  )
    throw new Error('blocked')
  return {
    html,
    file: {
      mechanism: 'firecrawl-local:html',
      engine: meta.engine,
      creditsUsed: meta.creditsUsed,
      httpArchive: false,
      sourceUrl: meta.sourceURL,
      finalUrl: meta.url,
      status: meta.statusCode,
      title,
      reportedContentType: type,
      contentType: 'text/html; charset=utf-8',
      bytes: Buffer.byteLength(html),
      digest: hash(html),
    } as const,
  }
}

export function scrape(board: Board, url: string, home: string) {
  target(board, url)
  const child = spawnSync(
    join(homedir(), '.cargo/bin/firecrawl-local'),
    [
      'scrape',
      '--public-only',
      '--browser',
      'always',
      '--timeout',
      '18000',
      '--full-page',
      '--format',
      'html',
      url,
    ],
    {
      cwd: home,
      env: {
        HOME: home,
        TMPDIR: join(homedir(), '.cache/public-parish-v2/tmp'),
        FIRECRAWL_CLOUD: 'off',
      },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 26_000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * MAX_RENDER,
    },
  )
  if (child.error || child.signal) throw new Error('local_command_failed')
  const result: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(child.stdout),
  )
  const page = parseRendered(board, url, result)
  if (child.status !== 0) throw new Error('local_command_failed')
  return page
}
