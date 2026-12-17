import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import {
  boardKey,
  requireBoardDocs as check,
} from '../convex/pipeline/coverage/boarddocs'
import type { Board } from '../convex/pipeline/coverage/boarddocs'
import { hash } from './v2-evidence'
import { MAX_RENDER, parseRendered, scrape } from './v2-boarddocs-local'

export type Plan = {
  board: Board
  meetings: number
  items: number
  from?: string
}
type File = ReturnType<typeof scrape>['file']
const issues = [
  'http_429',
  'blocked',
  'local_fetch_failed',
  'unverified_page',
  'missing_capture',
] as const
type Request = {
  url: string
  checkedAt: string | null
} & ({ file: File } | { issue: (typeof issues)[number] })

const limit = 64 * 1024 * 1024
const safeName = /^[a-z0-9][a-z0-9_-]{0,63}$/

function directory(name: string, replay: boolean, input = false) {
  check(typeof name === 'string' && safeName.test(name))
  const root = join(homedir(), '.cache', 'public-parish-v2', 'boarddocs')
  const dir = join(root, name)
  const paths = input ? [root, dir] : [root, dir, join(dir, 'objects')]
  for (const path of paths) {
    if (
      !replay &&
      (path !== root || !lstatSync(path, { throwIfNoEntry: false }))
    )
      mkdirSync(path, { mode: 0o700 })
    const stat = lstatSync(path)
    check(
      realpathSync(path) === path && stat.isDirectory() && !(stat.mode & 0o077),
    )
  }
  return dir
}

function read(path: string, max: number) {
  const stat = lstatSync(path)
  check(
    stat.isFile() &&
      stat.nlink === 1 &&
      !(stat.mode & 0o077) &&
      stat.size <= max,
  )
  return readFileSync(path)
}

function save(path: string, value: string) {
  writeFileSync(path, value, { flag: 'wx', mode: 0o600 })
}

function recovered(file: Record<string, unknown>, dir: string, url: string) {
  check(file.mechanism === 'firecrawl-local:html' && file.httpArchive === false)
  check(file.sourceUrl === url && file.finalUrl === url && file.status === 200)
  check(file.engine === 'local-browser' && file.creditsUsed === 0)
  check(
    file.contentType === 'text/html; charset=utf-8' &&
      typeof file.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(file.digest),
  )
  const bytes = read(join(dir, 'objects', file.digest), MAX_RENDER)
  check(hash(bytes) === file.digest && bytes.length === file.bytes)
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function isStop(request?: Request) {
  return (
    !!request &&
    'issue' in request &&
    (request.issue === 'http_429' || request.issue === 'blocked')
  )
}

// Each saved URL must be rediscovered from the index. Match by URL so a
// change in the order of the sample cannot turn a prior hold into a fetch.
function archive(
  dir: string,
  board: Board,
  home: string,
  input: string | undefined,
  previous?: Request[],
) {
  const requests: Request[] = previous ?? []
  const pending = new Map(requests.map((request) => [request.url, request]))
  check(pending.size === requests.length && !requests.slice(0, -1).some(isStop))
  const stoppedEarly = isStop(requests.at(-1))
  let stopped = false
  let size = 0
  const saved = new Set<string>()

  function get<T>(url: string, parse: (html: string) => T) {
    if (stopped) return null
    let capture: ReturnType<typeof scrape>
    if (previous) {
      const request = pending.get(url)
      if (!request && stoppedEarly) return null
      check(request && pending.delete(url))
      check(
        input !== undefined
          ? request.checkedAt === null
          : typeof request.checkedAt === 'string' &&
              new Date(request.checkedAt).toISOString() === request.checkedAt,
      )
      if ('issue' in request) {
        check(issues.includes(request.issue) && !('file' in request))
        return null
      }
      const html = recovered(request.file, dir, url)
      return { html, file: request.file, result: parse(html) }
    }
    try {
      if (input !== undefined) {
        // A missing input is a hold. This branch never falls through to
        // the network and never reads a user-supplied URL or list of IDs.
        const path = join(input, hash(url) + '.json')
        if (!lstatSync(path, { throwIfNoEntry: false })) {
          requests.push({ url, checkedAt: null, issue: 'missing_capture' })
          return null
        }
        const bytes = read(path, 2 * MAX_RENDER)
        const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        capture = parseRendered(board, url, JSON.parse(json))
      } else {
        capture = scrape(board, url, home)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const issue =
        message === 'http_429' || message === 'blocked'
          ? message
          : 'local_fetch_failed'
      stopped = issue !== 'local_fetch_failed'
      requests.push({
        url,
        checkedAt: input ? null : new Date().toISOString(),
        issue,
      })
      return null
    }
    const checkedAt = input ? null : new Date().toISOString()
    let result: T
    try {
      result = parse(capture.html)
    } catch {
      requests.push({ url, checkedAt, issue: 'unverified_page' })
      return null
    }
    const { html, file } = capture
    if (!saved.has(file.digest)) {
      size += file.bytes
      check(size <= limit)
      save(join(dir, 'objects', file.digest), html)
      saved.add(file.digest)
    }
    requests.push({ url, checkedAt, file })
    return { html, file, result }
  }

  return { get, requests, pending }
}

export type Archive = ReturnType<typeof archive>

function validate(plan: Plan) {
  check(boardKey(plan.board))
  check(
    Number.isInteger(plan.meetings) && plan.meetings >= 1 && plan.meetings <= 4,
  )
  check(Number.isInteger(plan.items) && plan.items >= 0 && plan.items <= 50)
  check(plan.items * plan.meetings <= 80)
  check(
    plan.from === undefined ||
      (typeof plan.from === 'string' && safeName.test(plan.from)),
  )
}

export async function withArchive<T>(
  run: string,
  plan: Plan | undefined,
  collect: (config: Plan, store: Archive) => Promise<T>,
) {
  const replay = !plan
  if (plan) validate(plan)
  const input = plan?.from ? directory(plan.from, true, true) : undefined
  const dir = directory(run, replay)
  const path = join(dir, 'report.json')
  const digestPath = join(dir, 'report.sha256')
  let prior: { plan: Plan; requests: Request[] } | undefined
  if (replay) {
    const bytes = read(path, 8 * MAX_RENDER)
    check(hash(bytes) === read(digestPath, 64).toString('ascii'))
    prior = JSON.parse(bytes.toString('utf8')) as typeof prior
    check(prior && Array.isArray(prior.requests))
    plan = prior.plan
    validate(plan)
  }
  check(plan)
  const home = replay || input ? '' : mkdtempSync(join(dir, 'empty-home-'))
  try {
    const store = archive(
      dir,
      plan.board,
      home,
      input ?? plan.from,
      prior?.requests,
    )
    const result = await collect(plan, store)
    check(!store.pending.size)
    const report = { plan, requests: store.requests, result }
    const serialized = JSON.stringify(report) + '\n'
    check(Buffer.byteLength(serialized) <= 8 * MAX_RENDER)
    const digest = hash(serialized)
    if (prior) {
      check(isDeepStrictEqual(prior, report))
    } else {
      save(path, serialized)
      save(digestPath, digest)
    }
    return {
      result,
      digest,
      origin: plan.from ? 'offline_capture' : 'live_render',
      requestedMeetings: plan.meetings,
      accessBlocked: store.requests.some(
        (r) => 'issue' in r && r.issue === 'blocked',
      ),
      missingCaptures: store.requests.filter(
        (r) => 'issue' in r && r.issue === 'missing_capture',
      ).length,
    }
  } finally {
    if (home) rmSync(home, { recursive: true, force: true })
  }
}
