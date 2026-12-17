import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  realpath,
  statfs,
  link,
  unlink,
} from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { MAX_PDF_BYTES } from '../convex/sources/http'
import { MAX_HTML } from './v2-read-links-lib'
import { readPages, REPORT_LIMIT } from './v2-oversize-pdf'
import {
  check,
  chooseRecord,
  download,
  hash,
  MAX_DOWNLOAD,
  MAX_RECORD,
  pinned,
} from './v2-oversize-source'
import type { OversizeSource } from './v2-oversize-source'

const cache = join(homedir(), '.cache', 'public-parish-v2')
const root = join(cache, 'oversize')
const FILE = 0o600
const DIR = 0o700
const noFollow = constants.O_NOFOLLOW | constants.O_NONBLOCK

export async function openRegular(
  location: string,
  limit: number,
  privateOnly = true,
) {
  const path = resolve(location)
  check((await realpath(path)) === path, 'symlink')
  const file = await open(path, constants.O_RDONLY | noFollow)
  try {
    const stat = await file.stat()
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'invalid_file')
    if (privateOnly)
      check(
        stat.uid === process.getuid?.() &&
          (stat.mode & 0o777) === FILE &&
          stat.nlink === 1,
        'insecure_file',
      )
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}
async function boundedBytes(file: FileHandle, limit: number) {
  const length = (await file.stat()).size
  check(length > 0 && length <= limit, 'invalid_file')
  const bytes = Buffer.alloc(length)
  check(
    (await file.read(bytes, 0, length, 0)).bytesRead === length &&
      (await file.stat()).size === length,
    'input_changed',
  )
  return bytes
}
async function input(path: string, limit: number) {
  check(resolve(path).startsWith(cache + sep), 'outside_cache')
  const file = await openRegular(path, limit, false)
  try {
    return await boundedBytes(file, limit)
  } finally {
    await file.close()
  }
}
export async function loadSource(opts: {
  record?: string
  sha256?: string
  entry?: string
  ref?: string
  original?: string
}) {
  check(opts.record && opts.sha256, 'missing_record_or_digest')
  const record = await input(opts.record, MAX_RECORD)
  if (opts.entry !== undefined) {
    check(
      opts.original === undefined && opts.ref === undefined,
      'ambiguous_input',
    )
    return chooseRecord(record, opts.sha256, { entry: opts.entry })
  }
  check(
    opts.original &&
      opts.ref !== undefined &&
      /^(?:0|[1-9]\d?)$/.test(opts.ref),
    'missing_original_or_reference',
  )
  return chooseRecord(record, opts.sha256, {
    ref: Number(opts.ref),
    html: await input(opts.original, MAX_HTML),
  })
}

async function privateDir(path: string) {
  const stat = await lstat(path)
  check(
    stat.isDirectory() &&
      (await realpath(path)) === path &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o777) === DIR,
    'insecure_directory',
  )
}
async function runDir(name: string, create: boolean) {
  check(
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(name) && (await realpath(cache)) === cache,
    'unsafe_destination',
  )
  if (create)
    await mkdir(root, { mode: DIR }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
  await privateDir(root)
  const dir = join(root, name)
  if (create)
    await mkdir(dir, { mode: DIR }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('destination_exists')
      throw error
    })
  await privateDir(dir)
  return dir
}
export function requireSpace(free: number) {
  check(
    Number.isSafeInteger(free) &&
      free >= 4 * 1024 ** 3 + MAX_DOWNLOAD + REPORT_LIMIT,
    'insufficient_space',
  )
}
async function checkSpace(dir: string) {
  const fs = await statfs(dir)
  requireSpace(fs.bavail * fs.bsize)
}
async function createFile(path: string) {
  return open(
    path,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow,
    FILE,
  )
}
export async function identifyPdf(file: FileHandle) {
  const size = (await file.stat()).size
  check(size > MAX_PDF_BYTES && size <= MAX_DOWNLOAD, 'invalid_pdf_size')
  const digest = createHash('sha256')
  const buffer = Buffer.alloc(128 * 1024)
  let end = Buffer.alloc(0)
  for (let pos = 0; pos < size;) {
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(buffer.length, size - pos),
      pos,
    )
    check(bytesRead > 0, 'source_changed')
    if (!pos)
      check(
        /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(
          buffer.subarray(0, bytesRead).toString('latin1'),
        ),
        'invalid_pdf_header',
      )
    const chunk = buffer.subarray(0, bytesRead)
    digest.update(chunk)
    end = Buffer.concat([end, chunk.subarray(-2048)]).subarray(-2048)
    pos += bytesRead
  }
  check(/%%EOF[ \r\n\t]*$/.test(end.toString('latin1')), 'invalid_pdf_end')
  check((await file.stat()).size === size, 'source_changed')
  return { sha256: digest.digest('hex'), bytes: size }
}

type Identity = { bytes: number; sha256: string }
async function inspect(
  path: string,
  source: OversizeSource,
  original: Identity,
  capturedAt: string,
) {
  const file = await openRegular(path, MAX_DOWNLOAD)
  const validate = async () => {
    const identity = await identifyPdf(file)
    check(
      identity.sha256 === original.sha256 &&
        identity.bytes === original.bytes &&
        (source.declared === undefined || source.declared === identity.bytes),
      'original_changed',
    )
  }
  try {
    await validate()
    const reading = readPages(file.fd)
    await validate()
    const report = {
      format: 'oversize-pdf-1',
      source,
      original,
      capturedAt,
      reading,
      status: 'held',
      reviewRequired: true,
      publishable: false,
      modelEligible: false,
    }
    const data = Buffer.from(JSON.stringify(report) + '\n')
    check(data.length <= REPORT_LIMIT, 'report_limit')
    const summary = {
      source: source.sourceSlug,
      original,
      reportSha256: hash(data),
      pages: reading.pageCount,
      heldPages: reading.heldPages,
      textBytes: reading.textBytes,
      status: report.status,
      reviewRequired: report.reviewRequired,
      publishable: report.publishable,
      modelEligible: report.modelEligible,
      issues: Object.fromEntries(
        [...new Set(reading.pages.map((p) => p.hold ?? 'text'))].map(
          (issue) => [
            issue,
            reading.pages.filter((p) => (p.hold ?? 'text') === issue).length,
          ],
        ),
      ),
    }
    return { data, summary }
  } finally {
    await file.close()
  }
}

export async function capture(source: OversizeSource, name: string) {
  const dir = await runDir(name, true)
  const pending = join(dir, 'incoming.part')
  const file = await createFile(pending)
  let original: Identity
  try {
    original = await download(
      source,
      (chunk) => file.writeFile(chunk),
      () => checkSpace(dir),
    )
    await file.sync()
  } finally {
    await file.close()
  }
  const { data, summary } = await inspect(
    pending,
    source,
    original,
    new Date().toISOString(),
  )
  // Do not leave an incomplete transfer named original.pdf. Linking
  // fails if another file already occupies the destination.
  await link(pending, join(dir, 'original.pdf'))
  await unlink(pending)
  const report = await createFile(join(dir, 'audit.json'))
  try {
    await report.writeFile(data)
    await report.sync()
  } finally {
    await report.close()
  }
  return summary
}

// Replay is network-free. Regenerate the entire report with the same
// original and Poppler, including all hold reasons and page text hashes.
export async function verify(
  source: OversizeSource,
  name: string,
  reportSha256: string,
) {
  const dir = await runDir(name, false)
  const report = await openRegular(join(dir, 'audit.json'), REPORT_LIMIT)
  try {
    const data = await boundedBytes(report, REPORT_LIMIT)
    pinned(data, reportSha256)
    const { capturedAt, original } = JSON.parse(data.toString('utf8')) as {
      capturedAt: string
      original: Identity
    }
    check(
      new Date(capturedAt).toISOString() === capturedAt,
      'invalid_capture_time',
    )
    const replay = await inspect(
      join(dir, 'original.pdf'),
      source,
      original,
      capturedAt,
    )
    check(replay.data.equals(data), 'replay_mismatch')
    return replay.summary
  } finally {
    await report.close()
  }
}
