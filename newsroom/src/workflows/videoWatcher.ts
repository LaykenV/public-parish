import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { NewsroomWriterApi } from '../convexClient.js'
import { computeContentHash } from '../hash.js'
import type { ArchiveDocResponse } from '../types.js'

const execFileAsync = promisify(execFile)
const MAX_CAPTION_BYTES = 10 * 1024 * 1024
const DEFAULT_CAPTION_TIMEOUT_MS = 30_000
const DEFAULT_CLI_TIMEOUT_MS = 120_000

export interface TranscriptSegment {
  startSec: number
  endSec?: number
  text: string
  speaker?: string
}

export interface WhisperJsonTranscript {
  text?: string
  segments?: Array<{
    start: number
    end?: number
    text: string
    speaker?: string
  }>
}

export interface NormalizeTranscriptOptions {
  /** Merge consecutive segments into a single [[Section HH:MM:SS]] block up to this span. Default: 30s. */
  groupWindowSec?: number
}

export interface ArchiveVideoTranscriptInput {
  bodySlug: string
  title: string
  url: string
  publishedDate?: string
  meetingDay?: string
  matterKey?: string
  harnessVersion?: string
  format: 'vtt' | 'srt' | 'whisper_json' | 'plain'
  rawContent: string | WhisperJsonTranscript
  groupWindowSec?: number
}

export interface ArchiveVideoTranscriptResult {
  archive: ArchiveDocResponse
  normalizedText: string
  contentHash: string
  segmentCount: number
}

export function formatTimestampSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(clamped / 3600)
  const minutes = Math.floor((clamped % 3600) / 60)
  const seconds = clamped % 60
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(seconds).padStart(2, '0'),
  ].join(':')
}

export function parseTimestampToSeconds(timestamp: string): number {
  const cleaned = timestamp.trim().replace(',', '.')
  const parts = cleaned.split(':').map((p) => Number.parseFloat(p))
  if (parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Invalid timestamp "${timestamp}"`)
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1]
  }
  if (parts.length === 1) {
    return parts[0]
  }
  throw new Error(`Unsupported timestamp format "${timestamp}"`)
}

function cleanCaptionLine(line: string): string {
  return line
    .replace(/<v\s+([^>]+)>/gi, '$1: ')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\[\[Section\s+[^\]]+\]\]/gi, '')
    .replace(/\[(?=\[)/g, '[ ')
    .replace(/\](?=\])/g, '] ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Parses WebVTT (.vtt) or SRT (.srt) captions into timestamped segments.
 */
export function parseVttOrSrtTranscript(raw: string): TranscriptSegment[] {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const segments: TranscriptSegment[] = []

  const cueRegex =
    /^(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/

  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    const match = line.match(cueRegex)
    if (!match) {
      i++
      continue
    }

    const startSec = parseTimestampToSeconds(match[1])
    const endSec = parseTimestampToSeconds(match[2])
    i++

    const textLines: string[] = []
    while (i < lines.length && lines[i].trim() !== '') {
      const cleaned = cleanCaptionLine(lines[i])
      if (cleaned) {
        textLines.push(cleaned)
      }
      i++
    }

    const text = textLines.join(' ').trim()
    if (!text) continue

    // Deduplicate rolling YouTube auto-captions where the previous line repeats.
    const prev = segments.at(-1)
    if (prev !== undefined && prev.text === text) {
      prev.endSec = endSec
      continue
    }

    segments.push({ startSec, endSec, text })
  }

  return segments
}

export function parseWhisperJsonTranscript(
  raw: string | WhisperJsonTranscript,
): TranscriptSegment[] {
  const parsed: WhisperJsonTranscript =
    typeof raw === 'string' ? (JSON.parse(raw) as WhisperJsonTranscript) : raw

  if (!Array.isArray(parsed.segments)) {
    return []
  }

  const segments: TranscriptSegment[] = []
  for (const seg of parsed.segments) {
    const text = cleanCaptionLine(seg.text || '')
    if (!text) continue
    const speaker = seg.speaker ? cleanCaptionLine(seg.speaker) : ''
    segments.push({
      startSec: Math.max(0, Number(seg.start) || 0),
      ...(seg.end !== undefined ? { endSec: Number(seg.end) } : {}),
      ...(speaker ? { speaker } : {}),
      text,
    })
  }
  return segments
}

export function parsePlainTimestampedTranscript(
  raw: string,
): TranscriptSegment[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const segments: TranscriptSegment[] = []
  const lineRegex =
    /^(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?)\s*[-–—:]?\s*(.+)$/

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    const match = trimmed.match(lineRegex)
    if (match) {
      const startSec = parseTimestampToSeconds(match[1])
      const text = cleanCaptionLine(match[2])
      if (text) {
        segments.push({ startSec, text })
      }
    } else if (segments.length > 0) {
      const cleaned = cleanCaptionLine(trimmed)
      if (cleaned) {
        segments[segments.length - 1].text =
          `${segments[segments.length - 1].text} ${cleaned}`.trim()
      }
    }
  }
  return segments
}

/**
 * Normalizes transcript segments into marker-safe archived text using standalone
 * `[[Section HH:MM:SS]]` marker lines (matching `convex/receipts/locators.ts:35`)
 * so quotes and citations bind deterministically to their exact timestamp segment.
 */
export function normalizeTranscriptToMarkerText(
  segments: ReadonlyArray<TranscriptSegment>,
  options: NormalizeTranscriptOptions = {},
): string {
  const groupWindowSec = options.groupWindowSec ?? 30
  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec)
  if (sorted.length === 0) {
    return ''
  }

  const blocks: Array<{ startSec: number; parts: string[] }> = []

  for (const seg of sorted) {
    const safeSpeaker = seg.speaker ? cleanCaptionLine(seg.speaker) : ''
    const prefixed = safeSpeaker ? `${safeSpeaker}: ${seg.text}` : seg.text
    const current = blocks.at(-1)
    if (
      current === undefined ||
      groupWindowSec <= 0 ||
      seg.startSec - current.startSec >= groupWindowSec
    ) {
      blocks.push({ startSec: seg.startSec, parts: [prefixed] })
    } else {
      const lastPart = current.parts[current.parts.length - 1]
      if (lastPart !== prefixed) {
        current.parts.push(prefixed)
      }
    }
  }

  return blocks
    .map(
      (block) =>
        `[[Section ${formatTimestampSeconds(block.startSec)}]]\n${block.parts.join(' ')}`,
    )
    .join('\n\n')
}

export function parseAndNormalizeTranscript(
  format: ArchiveVideoTranscriptInput['format'],
  rawContent: string | WhisperJsonTranscript,
  options: NormalizeTranscriptOptions = {},
): { normalizedText: string; segments: TranscriptSegment[] } {
  let segments: TranscriptSegment[]
  switch (format) {
    case 'vtt':
    case 'srt':
      segments = parseVttOrSrtTranscript(
        typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent),
      )
      break
    case 'whisper_json':
      segments = parseWhisperJsonTranscript(rawContent)
      break
    case 'plain':
      segments = parsePlainTimestampedTranscript(
        typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent),
      )
      break
  }

  const normalizedText = normalizeTranscriptToMarkerText(segments, options)
  return { normalizedText, segments }
}

/**
 * Normalizes a local meeting video transcript into marker-safe archived text,
 * hashes it with SHA-256, and uploads it via `/api/v3/newsroom/archive-doc`.
 */
export async function archiveVideoTranscript(
  input: ArchiveVideoTranscriptInput,
  client: Pick<NewsroomWriterApi, 'archiveDoc'>,
): Promise<ArchiveVideoTranscriptResult> {
  const { normalizedText, segments } = parseAndNormalizeTranscript(
    input.format,
    input.rawContent,
    { groupWindowSec: input.groupWindowSec },
  )

  if (!normalizedText) {
    throw new Error(
      `No transcript segments could be parsed for video "${input.title}" (${input.url})`,
    )
  }

  const contentHash = computeContentHash(normalizedText)
  const archive = await client.archiveDoc({
    bodySlug: input.bodySlug,
    docKind: 'video_transcript',
    title: input.title,
    url: input.url,
    extractedText: normalizedText,
    ...(input.publishedDate ? { publishedDate: input.publishedDate } : {}),
    ...(input.meetingDay ? { meetingDay: input.meetingDay } : {}),
    ...(input.matterKey ? { matterKey: input.matterKey } : {}),
    ...(input.harnessVersion ? { harnessVersion: input.harnessVersion } : {}),
  })

  return {
    archive,
    normalizedText,
    contentHash,
    segmentCount: segments.length,
  }
}

export type VideoTranscriptFormat = ArchiveVideoTranscriptInput['format']

export interface VideoCliRunRequest {
  binary: string
  args: string[]
  timeoutMs: number
  cwd?: string
}

export interface VideoCliRunResult {
  stdout: string
  stderr?: string
  transcript?: {
    format: VideoTranscriptFormat
    rawContent: string | WhisperJsonTranscript
  }
}

export type VideoCliRunner = (
  req: VideoCliRunRequest,
) => Promise<VideoCliRunResult>

export interface FetchAndArchiveVideoTranscriptInput {
  bodySlug: string
  title: string
  /** Canonical official meeting video URL (archived as source URL; checked against allowedVideoHosts). */
  videoUrl: string
  /** Direct VTT, SRT, or Whisper JSON caption URL (optional; also checked against allowedVideoHosts). */
  captionUrl?: string
  /** Explicit caption format; auto-detected when omitted. */
  format?: VideoTranscriptFormat
  /** Fail-closed host allowlist (exact hostnames or `*.domain.tld` wildcards). Empty allowlist rejects all URLs. */
  allowedVideoHosts: ReadonlyArray<string>
  publishedDate?: string
  meetingDay?: string
  matterKey?: string
  harnessVersion?: string
  groupWindowSec?: number
  /** Local audio/media file path when using `cliExtractor: 'whisper'`. */
  localAudioPath?: string
}

export interface FetchAndArchiveVideoTranscriptOptions {
  fetchImpl?: typeof globalThis.fetch
  captionTimeoutMs?: number
  /**
   * Explicitly opt in to local CLI extraction (`yt-dlp` or `whisper`).
   * Strictly disabled unless true or `env.NEWSROOM_VIDEO_CLI_ENABLED === 'true'`.
   */
  enableCliExtractor?: boolean
  cliExtractor?: 'yt-dlp' | 'whisper'
  ytDlpBinary?: string
  whisperBinary?: string
  subtitleLanguage?: string
  cliTimeoutMs?: number
  cliRunner?: VideoCliRunner
  env?: NodeJS.ProcessEnv
}

export interface FetchAndArchiveVideoTranscriptResult
  extends ArchiveVideoTranscriptResult {
  acquisitionMethod: 'caption_url' | 'yt_dlp' | 'whisper_cli'
  sourceUrl: string
  detectedFormat: VideoTranscriptFormat
  rawContent: string | WhisperJsonTranscript
}

function isPrivateOrLocalVideoHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0:0:0:0:0:0:0:1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:') ||
    lower.startsWith('::ffff:')
  ) {
    return true
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower)
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number.parseInt(n, 10))
    if (octets.some((n) => n < 0 || n > 255)) return true
    const [a, b] = octets
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true
    }
  }
  return false
}

/**
 * Fail-closed HTTPS allowlist check for meeting video and caption URLs.
 * Returns `false` if `allowedVideoHosts` is empty, the scheme is not `https:`,
 * credentials are embedded, the host is private/loopback, or the hostname is
 * not explicitly allowlisted.
 */
export function isVideoHostAllowed(
  rawUrl: string,
  allowedVideoHosts: ReadonlyArray<string>,
): boolean {
  if (!Array.isArray(allowedVideoHosts) || allowedVideoHosts.length === 0) {
    return false
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return false
    }
    if (isPrivateOrLocalVideoHost(parsed.hostname)) {
      return false
    }
    const hostname = parsed.hostname.toLowerCase()
    return allowedVideoHosts.some((entry) => {
      const normalized = entry.trim().toLowerCase()
      if (!normalized) return false
      if (normalized.startsWith('*.')) {
        const suffix = normalized.slice(1)
        return (
          hostname.endsWith(suffix) &&
          hostname.length > suffix.length &&
          !hostname.startsWith('.')
        )
      }
      return hostname === normalized
    })
  } catch {
    return false
  }
}

function detectCaptionFormat(
  rawText: string,
  url: string,
  contentType?: string | null,
  explicit?: VideoTranscriptFormat,
): VideoTranscriptFormat {
  if (explicit) return explicit
  const lowerUrl = url.toLowerCase().split('?')[0] ?? ''
  const lowerType = (contentType ?? '').toLowerCase()
  const trimmed = rawText.trimStart()

  if (
    lowerType.includes('application/json') ||
    lowerUrl.endsWith('.json') ||
    trimmed.startsWith('{')
  ) {
    return 'whisper_json'
  }
  if (
    lowerType.includes('text/vtt') ||
    lowerUrl.endsWith('.vtt') ||
    /^WEBVTT\b/i.test(trimmed)
  ) {
    return 'vtt'
  }
  if (
    lowerType.includes('application/x-subrip') ||
    lowerUrl.endsWith('.srt') ||
    /^\d+\r?\n\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}\s*-->/m.test(trimmed)
  ) {
    return 'srt'
  }
  return 'plain'
}

function defaultExecFileRunner(): VideoCliRunner {
  return async (req) => {
    const { stdout, stderr } = await execFileAsync(req.binary, req.args, {
      cwd: req.cwd,
      timeout: req.timeoutMs,
      maxBuffer: MAX_CAPTION_BYTES,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: process.env.LANG ?? 'C.UTF-8',
      },
    })
    return {
      stdout: String(stdout),
      stderr: String(stderr),
    }
  }
}

async function fetchDirectCaption(
  captionUrl: string,
  explicitFormat: VideoTranscriptFormat | undefined,
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
): Promise<{ format: VideoTranscriptFormat; rawContent: string }> {
  const response = await fetchImpl(captionUrl, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      accept: 'text/vtt, application/x-subrip, application/json, text/plain;q=0.8',
    },
  })
  if (!response.ok) {
    throw new Error(
      `Failed to fetch video caption URL (${captionUrl}): HTTP ${response.status}`,
    )
  }
  const arrayBuffer = await response.arrayBuffer()
  if (arrayBuffer.byteLength === 0) {
    throw new Error(`Video caption response was empty for ${captionUrl}`)
  }
  if (arrayBuffer.byteLength > MAX_CAPTION_BYTES) {
    throw new Error(
      `Video caption response exceeded ${MAX_CAPTION_BYTES} byte limit for ${captionUrl}`,
    )
  }
  const rawContent = new TextDecoder('utf-8').decode(arrayBuffer)
  const format = detectCaptionFormat(
    rawContent,
    captionUrl,
    response.headers.get('content-type'),
    explicitFormat,
  )
  return { format, rawContent }
}

async function readTranscriptFileFromDir(
  dir: string,
  preferredExtensions: ReadonlyArray<string>,
): Promise<{ format: VideoTranscriptFormat; rawContent: string } | null> {
  const entries = await readdir(dir)
  for (const ext of preferredExtensions) {
    const matched = entries.find((name) => name.toLowerCase().endsWith(ext))
    if (matched) {
      const content = await readFile(join(dir, matched), 'utf8')
      const format = detectCaptionFormat(content, matched)
      return { format, rawContent: content }
    }
  }
  return null
}

async function extractWithYtDlp(
  videoUrl: string,
  options: FetchAndArchiveVideoTranscriptOptions,
  explicitFormat?: VideoTranscriptFormat,
): Promise<{ format: VideoTranscriptFormat; rawContent: string | WhisperJsonTranscript }> {
  const binary = options.ytDlpBinary ?? options.env?.YT_DLP_BIN ?? 'yt-dlp'
  const subLang = options.subtitleLanguage ?? 'en'
  const timeoutMs = options.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  const runner = options.cliRunner ?? defaultExecFileRunner()
  const tempDir = await mkdtemp(join(tmpdir(), 'pp-video-ytdlp-'))

  try {
    const args = [
      '--ignore-config',
      '--skip-download',
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      subLang,
      '--sub-format',
      'vtt/srt',
      '--no-playlist',
      '--output',
      join(tempDir, 'meeting.%(ext)s'),
      '--',
      videoUrl,
    ]
    const result = await runner({
      binary,
      args,
      timeoutMs,
      cwd: tempDir,
    })

    if (result.transcript) {
      return result.transcript
    }

    const fromDisk = await readTranscriptFileFromDir(tempDir, ['.vtt', '.srt', '.json'])
    if (fromDisk) {
      return {
        format: explicitFormat ?? fromDisk.format,
        rawContent: fromDisk.rawContent,
      }
    }

    if (result.stdout.trim()) {
      return {
        format: detectCaptionFormat(result.stdout, videoUrl, null, explicitFormat),
        rawContent: result.stdout,
      }
    }

    throw new Error(`yt-dlp produced no caption file or transcript output for ${videoUrl}`)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

async function extractWithWhisperCli(
  input: FetchAndArchiveVideoTranscriptInput,
  options: FetchAndArchiveVideoTranscriptOptions,
): Promise<{ format: VideoTranscriptFormat; rawContent: string | WhisperJsonTranscript }> {
  const binary = options.whisperBinary ?? options.env?.WHISPER_CLI_BIN ?? 'whisper'
  const timeoutMs = options.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  const runner = options.cliRunner ?? defaultExecFileRunner()
  const mediaTarget = input.localAudioPath?.trim() || input.videoUrl
  const tempDir = await mkdtemp(join(tmpdir(), 'pp-video-whisper-'))

  try {
    const args = [
      '--output_format',
      'json',
      '--output_dir',
      tempDir,
      '--',
      mediaTarget,
    ]
    const result = await runner({
      binary,
      args,
      timeoutMs,
      cwd: tempDir,
    })

    if (result.transcript) {
      return result.transcript
    }

    const fromDisk = await readTranscriptFileFromDir(tempDir, ['.json', '.vtt', '.srt'])
    if (fromDisk) {
      return {
        format: input.format ?? fromDisk.format,
        rawContent: fromDisk.rawContent,
      }
    }

    if (result.stdout.trim()) {
      return {
        format: detectCaptionFormat(
          result.stdout,
          mediaTarget,
          'application/json',
          input.format,
        ),
        rawContent: result.stdout,
      }
    }

    throw new Error(`whisper CLI produced no transcript output for ${input.videoUrl}`)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

/**
 * Fetches an allowlisted meeting video transcript (either via a direct VTT/SRT/Whisper JSON
 * caption URL or via an explicitly opted-in local CLI extractor using `execFile`), normalizes
 * it into `[[Section HH:MM:SS]]` marker lines, and archives it via `archiveVideoTranscript`.
 */
export async function fetchAndArchiveVideoTranscript(
  input: FetchAndArchiveVideoTranscriptInput,
  client: Pick<NewsroomWriterApi, 'archiveDoc'>,
  options: FetchAndArchiveVideoTranscriptOptions = {},
): Promise<FetchAndArchiveVideoTranscriptResult> {
  if (!isVideoHostAllowed(input.videoUrl, input.allowedVideoHosts)) {
    throw new Error(
      `Video URL "${input.videoUrl}" is not on the allowlisted video hosts`,
    )
  }

  if (
    input.captionUrl &&
    !isVideoHostAllowed(input.captionUrl, input.allowedVideoHosts)
  ) {
    throw new Error(
      `Caption URL "${input.captionUrl}" is not on the allowlisted video hosts`,
    )
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const captionTimeoutMs = options.captionTimeoutMs ?? DEFAULT_CAPTION_TIMEOUT_MS
  const env = options.env ?? process.env
  const cliEnabled =
    options.enableCliExtractor === true ||
    env.NEWSROOM_VIDEO_CLI_ENABLED === 'true'

  let extracted: {
    format: VideoTranscriptFormat
    rawContent: string | WhisperJsonTranscript
  }
  let acquisitionMethod: FetchAndArchiveVideoTranscriptResult['acquisitionMethod']
  let sourceUrl = input.videoUrl

  const directCaptionUrl =
    input.captionUrl ??
    (/\.(?:vtt|srt|json)(?:\?|$)/i.test(input.videoUrl)
      ? input.videoUrl
      : undefined)

  if (directCaptionUrl) {
    extracted = await fetchDirectCaption(
      directCaptionUrl,
      input.format,
      fetchImpl,
      captionTimeoutMs,
    )
    acquisitionMethod = 'caption_url'
    sourceUrl = directCaptionUrl
  } else if (cliEnabled) {
    const cliMode = options.cliExtractor ?? 'yt-dlp'
    if (cliMode === 'whisper') {
      extracted = await extractWithWhisperCli(input, options)
      acquisitionMethod = 'whisper_cli'
    } else {
      extracted = await extractWithYtDlp(input.videoUrl, options, input.format)
      acquisitionMethod = 'yt_dlp'
    }
  } else {
    throw new Error(
      `No captionUrl provided for "${input.videoUrl}" and local CLI video extraction is disabled`,
    )
  }

  const archived = await archiveVideoTranscript(
    {
      bodySlug: input.bodySlug,
      title: input.title,
      url: input.videoUrl,
      publishedDate: input.publishedDate,
      meetingDay: input.meetingDay,
      matterKey: input.matterKey,
      harnessVersion: input.harnessVersion,
      format: extracted.format,
      rawContent: extracted.rawContent,
      groupWindowSec: input.groupWindowSec,
    },
    client,
  )

  return {
    ...archived,
    acquisitionMethod,
    sourceUrl,
    detectedFormat: extracted.format,
    rawContent: extracted.rawContent,
  }
}
