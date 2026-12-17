// Poppler sees a read-only descriptor, never a URL or a user-selected path.
// Retain page boundaries even if a batch fails. Missing text is a hold.
import { spawnSync } from 'node:child_process'
import { check, hash } from './v2-oversize-source'

export const BATCH = 10
export const PAGE_LIMIT = 2048
const MIB = 1024 * 1024
const TEXT_LIMIT = 16 * MIB
export const REPORT_LIMIT = 32 * MIB

type Tool = 'pdfinfo' | 'pdftotext' | 'pdfimages'
type ToolRun = (
  tool: Tool,
  args: string[],
  bytes: number,
) => { output: Buffer; warned: boolean }
type Issue =
  | 'blank_or_scanned'
  | 'image_without_text'
  | 'thin_text'
  | 'damaged_text'
  | 'batch_failed'
  | 'output_limit'
  | 'reader_warning'
  | 'time_limit'
type Page = {
  page: number
  locator: string
  text: string
  textSha256: string
  hold?: Issue
}

function tools(fd: number): ToolRun {
  const deadline = performance.now() + 180_000
  return (tool, args, bytes) => {
    const timeout = Math.ceil(Math.min(20_000, deadline - performance.now()))
    check(timeout > 0, 'time_limit')
    const result = spawnSync(
      '/usr/bin/prlimit',
      [
        '--as=536870912',
        '--cpu=15',
        '--core=0',
        '--fsize=0',
        '--',
        '/usr/bin/' + tool,
        ...args,
      ],
      {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe', fd],
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' },
        maxBuffer: bytes,
        timeout,
        killSignal: 'SIGKILL',
      },
    )
    check(
      !result.error && result.status === 0 && result.stdout.length <= bytes,
      'poppler_failed',
    )
    if (args[0] === '-v') return { output: result.stderr, warned: false }
    return { output: result.stdout, warned: result.stderr.length > 0 }
  }
}

export function parseCount(raw: string) {
  const count = [...raw.matchAll(/^Pages:[ \t]+(\d+)[ \t]*$/gm)]
  const encrypted = [...raw.matchAll(/^Encrypted:[ \t]+([^\n]+)$/gm)]
  check(
    encrypted.length === 1 && encrypted[0][1].trim() === 'no',
    'encrypted_or_unknown',
  )
  const pages = Number(count.at(0)?.[1])
  check(
    count.length === 1 && Number.isSafeInteger(pages) && pages > 0,
    'unknown_page_count',
  )
  return pages
}

function parseImages(raw: string, first: number, last: number) {
  const images = new Set<number>()
  const lines = raw.trimEnd().split('\n')
  check(
    /^page\s+num\s+type\b/.test(lines[0]) && /^-+$/.test(lines[1]),
    'unknown_image_list',
  )
  for (const line of lines.slice(2)) {
    const match = /^\s*(\d+)\s+\d+\s+\S+\s+(\d+)\s+(\d+)\s/.exec(line)
    check(
      match && Number(match[1]) >= first && Number(match[1]) <= last,
      'unknown_image_page',
    )
    if (Number(match[2]) * Number(match[3]) >= 100000)
      images.add(Number(match[1]))
  }
  return images
}

export function splitPages(bytes: Uint8Array, expected: number) {
  const pages = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes)
    .split('\f')
  check(
    pages.pop() === '' && pages.length === expected,
    'page_boundary_mismatch',
  )
  return pages
}

function issue(text: string, image: boolean): Issue | undefined {
  if (!text.trim()) return image ? 'image_without_text' : 'blank_or_scanned'
  if (/[\p{Cc}\ufffd]/u.test(text.replace(/[\n\r\t]/g, '')))
    return 'damaged_text'
  const visible = text.replace(/[^\p{L}\p{N}]/gu, '').length
  return visible < (image ? 160 : 40) ? 'thin_text' : undefined
}

export function readPages(fd: number, run: ToolRun = tools(fd)) {
  const version = run('pdfinfo', ['-v'], 8192)
    .output.toString('utf8')
    .split('\n')[0]
  check(/^pdfinfo version [0-9.]+$/.test(version), 'unknown_poppler')
  const path = '/proc/self/fd/3'
  const info = run('pdfinfo', [path], 128 * 1024)
  const count = parseCount(info.output.toString('utf8'))
  const pages: Page[] = []
  let total = 0
  let stop: Issue | undefined
  const append = (page: number, text: string, hold?: Issue) => {
    check(pages.length + 1 === page, 'page_discontinuity')
    if (stop) {
      text = ''
      hold = stop
    }
    const bytes = Buffer.byteLength(text)
    if (bytes > 256 * 1024 || total + bytes > TEXT_LIMIT) {
      if (total + bytes > TEXT_LIMIT) stop = 'output_limit'
      text = ''
      hold = 'output_limit'
    } else total += bytes
    pages.push({
      page,
      locator: 'Page ' + page,
      text,
      textSha256: hash(text),
      ...(hold ? { hold } : {}),
    })
  }
  for (let first = 1; count <= PAGE_LIMIT && first <= count; first += BATCH) {
    const last = Math.min(first + BATCH - 1, count)
    if (stop) {
      for (let page = first; page <= last; page++) append(page, '', stop)
      continue
    }
    const range = ['-f', String(first), '-l', String(last)]
    let batch: string[], images: Set<number>, warned: boolean
    try {
      const extracted = run(
        'pdftotext',
        [...range, '-layout', '-enc', 'UTF-8', '-eol', 'unix', path, '-'],
        MIB,
      )
      batch = splitPages(extracted.output, last - first + 1)
      const raster = run('pdfimages', [...range, '-list', path], 256 * 1024)
      images = parseImages(raster.output.toString('utf8'), first, last)
      warned = info.warned || extracted.warned || raster.warned
    } catch (error) {
      if (error instanceof Error && error.message === 'time_limit')
        stop = 'time_limit'
      for (let page = first; page <= last; page++)
        append(page, '', stop ?? 'batch_failed')
      continue
    }
    for (const [i, text] of batch.entries()) {
      const page = first + i
      append(
        page,
        text,
        issue(text, images.has(page)) ??
          (warned ? 'reader_warning' : undefined),
      )
    }
  }
  const held = pages.filter((p) => p.hold).length
  return {
    version,
    pageCount: count,
    batchSize: BATCH,
    measuredPages: pages.length,
    ...(count > PAGE_LIMIT ? { packetHold: 'page_limit' } : {}),
    textBytes: total,
    heldPages: held + count - pages.length,
    pages,
  }
}
