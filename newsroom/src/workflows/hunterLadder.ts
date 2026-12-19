import { selectOutcomeLinks } from './outcomeLinks.js'
import { scrapePortal } from '../firecrawlLocal.js'
import type {
  NewsroomReviewerApi,
  NewsroomWriterApi,
} from '../convexClient.js'
import {
  V3_CANDIDATE_DRAFT_JSON_SCHEMA,
  validateCandidateShape,
} from '../models/candidateSchema.js'
import { obtainCleanRoomReview } from '../models/cleanRoomReviewer.js'
import type { CleanRoomReviewOutput } from '../models/cleanRoomReviewer.js'
import type { ModelRunner } from '../models/provider.js'
import type {
  ArchivedSourceDocument,
  DocKind,
  ExistingMatter,
  SubmitCandidateResponse,
  V3CandidatePayload,
  V3CheckedSource,
  V3PublicRecordsDraftInput,
  WorkflowDisposition,
} from '../types.js'
import { archiveVideoTranscript } from './videoWatcher.js'
import type { WhisperJsonTranscript } from './videoWatcher.js'

export interface FetchedPortalDocument {
  title: string
  url: string
  docKind: DocKind
  publishedDay?: string
  text?: string
  fetchMethod?: 'direct_pdf' | 'firecrawl' | 'http' | 'official_link'
}

export interface FetchedVideoTranscript {
  title: string
  url: string
  publishedDay?: string
  format: 'vtt' | 'srt' | 'whisper_json' | 'plain'
  rawContent: string | WhisperJsonTranscript
  /** When the fetcher already archived the normalized transcript, reuse it without re-archiving. */
  archived?: {
    sourceDocumentId: string
    contentHash: string
    normalizedText: string
  }
}

export interface OutcomeSourceFetcher {
  pollOutcomeSource: (url: string) => Promise<FetchedPortalDocument[]>
  fetchVideoTranscript?: (
    url: string,
    matter?: ExistingMatter,
  ) => Promise<FetchedVideoTranscript | null>
}

export interface HuntOutcomeInput {
  matterKey: string
  bodySlug?: string
  matter?: ExistingMatter
  existingBodyDocs?: ArchivedSourceDocument[]
  now?: Date
  jobId: string
  leaseToken: string
}

export interface HuntOutcomeDeps {
  writerClient: Pick<
    NewsroomWriterApi,
    'listMatters' | 'archiveDoc' | 'submitCandidate'
  > &
    Partial<
      Pick<
        NewsroomWriterApi,
        'fetchOfficialUrl' | 'getDoc' | 'stageReview' | 'getReviewStatus'
      >
    >
  /**
   * Optional inline reviewer dependencies (unit tests only).
   * Production split-container mode leaves `reviewerClient` unset and stages
   * candidates via `writerClient.stageReview` / `writerClient.getReviewStatus`.
   */
  reviewerClient?: Pick<NewsroomReviewerApi, 'attest'>
  sourceFetcher: OutcomeSourceFetcher
  bulkRunner: ModelRunner
  frontierRunner: ModelRunner
  reviewers?: ReadonlyArray<ModelRunner>
  harnessVersion: string
  reviewPollIntervalMs?: number
  reviewWaitTimeoutMs?: number
  sleepFn?: (ms: number) => Promise<void>
  onPortalCheck?: (counts: {
    discovered: number
    selected: number
    complete: boolean
    failure?: 'host' | 'listing' | 'selection' | 'archive' | 'unreadable'
    code?: string
  }) => void
}

export interface HuntOutcomeResult {
  matterKey: string
  resolutionStep: 2 | 3 | 4
  outcome:
    | 'resolved_minutes'
    | 'resolved_video'
    | 'record_missing_drafted'
    | 'still_awaiting'
    | 'review_rejected'
    | 'gate_rejected'
    | 'staged_pending_review'
  checkedSources: V3CheckedSource[]
  expectedDeadlineDay?: string
  prrDraft?: V3PublicRecordsDraftInput
  review?: CleanRoomReviewOutput
  submission?: SubmitCandidateResponse
  disposition: WorkflowDisposition
}

interface HunterScanResponse {
  found: boolean
  matchedApprovalMinutes?: boolean
  candidate?: Omit<
    V3CandidatePayload,
    'writerModel' | 'writerProvider' | 'harnessVersion'
  >
}

const HUNTER_SCAN_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['found'],
  properties: {
    found: { type: 'boolean' },
    matchedApprovalMinutes: { type: 'boolean' },
    candidate: V3_CANDIDATE_DRAFT_JSON_SCHEMA,
  },
}

const CHICAGO_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * Formats a Date into Louisiana's local America/Chicago ISO calendar day (YYYY-MM-DD).
 * Never uses UTC `toISOString().slice(0, 10)` so late-evening Central Time meetings
 * do not roll prematurely onto the next day.
 */
export function toChicagoIsoDay(date: Date): string {
  return CHICAGO_DAY_FORMATTER.format(date)
}

function addDaysToIsoDay(isoDay: string, days: number): string {
  const base = new Date(`${isoDay}T00:00:00Z`)
  if (Number.isNaN(base.getTime())) {
    throw new Error(`Invalid ISO day "${isoDay}"`)
  }
  base.setUTCDate(base.getUTCDate() + days)
  return base.toISOString().slice(0, 10)
}

function isHostAllowedForBody(
  rawUrl: string,
  allowedHosts: ReadonlyArray<string> | undefined,
): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    if (!allowedHosts || allowedHosts.length === 0) return true
    const hostname = parsed.hostname.toLowerCase()
    return allowedHosts.some((entry) => {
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

/**
 * Checks whether a document mentions either the matter's anchor/title or an
 * "Approve minutes of [meetingDate]" attachment pattern.
 */
export function documentMatchesMatterOrMinutesApproval(
  docText: string,
  matter: ExistingMatter,
): boolean {
  const lower = docText.toLowerCase()
  if (matter.anchorValue && lower.includes(matter.anchorValue.toLowerCase())) {
    return true
  }
  if (matter.scheduledDay) {
    const isoDate = matter.scheduledDay
    const [year, month, day] = isoDate.split('-')
    const monthNames = [
      'january',
      'february',
      'march',
      'april',
      'may',
      'june',
      'july',
      'august',
      'september',
      'october',
      'november',
      'december',
    ]
    const monthIndex = Number(month) - 1
    const monthName = monthNames[monthIndex] ?? ''
    const dayNum = Number(day)
    if (
      lower.includes('minutes') &&
      (lower.includes(isoDate) ||
        (monthName &&
          (lower.includes(`${monthName} ${dayNum}, ${year}`) ||
            lower.includes(`${monthName} ${dayNum} ${year}`))))
    ) {
      return true
    }
  }
  const titleTokens = matter.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 5)
  if (titleTokens.length >= 2) {
    const matched = titleTokens.filter((token) => lower.includes(token))
    if (matched.length >= Math.min(3, titleTokens.length)) {
      return true
    }
  }
  return false
}

/**
 * Drafts a polite, specific Louisiana Public Records Request under La. R.S. 44:1 et seq.
 * Always intended for Layken to review and send — never auto-sent by agents.
 */
export function draftLouisianaPublicRecordsRequest(params: {
  matter: ExistingMatter
  checkedSources: ReadonlyArray<V3CheckedSource>
  todayDay: string
}): V3PublicRecordsDraftInput {
  const bodyDisplay = params.matter.bodyName ?? params.matter.bodySlug
  const recipientName =
    params.matter.custodianName ?? `Custodian of Public Records, ${bodyDisplay}`
  const anchorSuffix = params.matter.anchorValue
    ? ` (${params.matter.anchorType}: ${params.matter.anchorValue})`
    : ''
  const meetingText = params.matter.scheduledDay
    ? ` from the ${params.matter.scheduledDay} meeting`
    : ''

  const checkedList =
    params.checkedSources.length > 0
      ? params.checkedSources
          .map((s) => `- ${s.name}${s.url ? ` (${s.url})` : ''}`)
          .join('\n')
      : '- Official public meeting portal'

  const subject = `Louisiana Public Records Request (La. R.S. 44:1): Minutes & Vote Record — ${params.matter.title}${anchorSuffix}`

  const bodyText = [
    `Dear ${recipientName},`,
    '',
    `Pursuant to the Louisiana Public Records Law (La. R.S. 44:1 et seq.), I am respectfully requesting electronic copies of the official public records showing the outcome of the following matter${meetingText}:`,
    '',
    `- Public Body: ${bodyDisplay}`,
    `- Matter: ${params.matter.title}${anchorSuffix}`,
    `- Scheduled / Meeting Date: ${params.matter.scheduledDay ?? params.matter.latestEventDay}`,
    '- Requested Records: Approved or draft meeting minutes, roll-call vote record, and any adopted ordinance, resolution, or formal disposition related to this item.',
    '',
    `As of ${params.todayDay}, we checked the following public sources and did not find the posted outcome record:`,
    checkedList,
    '',
    'If these records are available electronically, please provide them by email in PDF or text format. Under La. R.S. 44:32(D), please notify me within three business days (exclusive of Saturdays, Sundays, and legal public holidays) if any clarification is needed or if any portion of the record is not yet available.',
    '',
    'Thank you for your time and assistance.',
    '',
    'Sincerely,',
    '[Layken Varholdt — review and confirm contact details before sending]',
  ].join('\n')

  return {
    recipientName,
    subject,
    bodyText,
  }
}

function classifyDiscoveredDocKind(href: string, label: string): DocKind | null {
  // A directory name can describe every file as "minutes". Use the
  // document label and filename, and never default an unknown PDF to a vote record.
  const filename = href.split(/[?#]/)[0].split('/').pop() ?? ''
  const combined = `${filename} ${label}`.replace(/_/g, ' ').toLowerCase()
  if (/\bagendas?\b/.test(combined)) return 'agenda'
  const isPdf = /\.pdf(?:$|[?#])/i.test(href)
  if (/\bminutes\b|approved.?minutes|synopsis|proceedings/i.test(combined)) {
    return 'minutes'
  }
  if (/\bordinance/i.test(combined)) {
    return 'ordinance'
  }
  if (/\bresolution/i.test(combined)) {
    return 'resolution'
  }
  if (/\bvote|roll.?call|tally|action.?summary/i.test(combined)) {
    return 'minutes'
  }
  if (/\bcontract|award|bid/i.test(combined)) {
    return 'contract'
  }
  if (/\baudit/i.test(combined)) {
    return 'audit'
  }
  if (/\border\b|docket/i.test(combined)) {
    return 'order'
  }
  // Some portals use a numeric download path and a date-only label.
  // A directory can suggest relevance, but can't establish the document type.
  if (isPdf || /\b(minutes?|agendas?|votes?|proceedings|resolutions?|ordinances?)\b/i.test(new URL(href).pathname)) {
    return 'other'
  }
  return null
}

function discoverOfficialLinksFromHtml(
  baseUrl: string,
  html: string,
): FetchedPortalDocument[] {
  const discovered: FetchedPortalDocument[] = []
  const seen = new Set<string>()
  const anchorRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null

  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[1].trim()
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) {
      continue
    }
    let resolvedUrl: string
    try {
      resolvedUrl = new URL(rawHref, baseUrl).toString()
    } catch {
      continue
    }
    if (seen.has(resolvedUrl) || resolvedUrl === baseUrl) {
      continue
    }
    const label = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const docKind = classifyDiscoveredDocKind(resolvedUrl, label)
    if (!docKind) {
      continue
    }
    seen.add(resolvedUrl)
    discovered.push({
      title: label || `Official ${docKind} document (${resolvedUrl})`,
      url: resolvedUrl,
      docKind,
      fetchMethod: 'official_link',
    })
  }

  return discovered
}

/**
 * Default Firecrawl Local / direct HTTP implementation of OutcomeSourceFetcher.
 * Discovers official PDF/document links on portal listing pages (to be fetched and
 * verified server-side via `/api/v3/newsroom/fetch-official-url`) instead of
 * uploading raw listing HTML as `minutes`. Supports an injectable video transcript
 * fetcher for meeting video URLs.
 */
export function createFirecrawlOutcomeSourceFetcher(options: {
  firecrawlLocalUrl?: string
  fetchFn?: typeof globalThis.fetch
  fetchVideoTranscript?: (url: string) => Promise<FetchedVideoTranscript | null>
}): OutcomeSourceFetcher {
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const firecrawlBase = options.firecrawlLocalUrl?.replace(/\/+$/, '')

  return {
    async pollOutcomeSource(url: string): Promise<FetchedPortalDocument[]> {
      // Direct PDF links go straight to server-side fetchOfficialUrl.
      if (/\.pdf(?:$|[?#])/i.test(url)) {
        return [
          {
            title: `Official PDF (${url})`,
            url,
            docKind: classifyDiscoveredDocKind(url, '') ?? 'other',
            fetchMethod: 'direct_pdf',
          },
        ]
      }

      if (firecrawlBase) {
        const page = await scrapePortal(firecrawlBase, url, fetchFn)
        const html = page.html ?? ''
        const fromHtml = html ? discoverOfficialLinksFromHtml(url, html) : []
        const seen = new Set(fromHtml.map(doc => doc.url))
        const fromLinks = [...fromHtml]
        for (const rawLink of page.links ?? []) {
          let resolved: string
          try {
            resolved = new URL(rawLink, url).toString()
          } catch {
            continue
          }
          if (seen.has(resolved) || resolved === url) continue
          const docKind = classifyDiscoveredDocKind(resolved, '')
          if (!docKind) continue
          seen.add(resolved)
          fromLinks.push({
            title: `Official ${docKind} (${resolved})`,
            url: resolved,
            docKind,
            fetchMethod: 'official_link',
          })
        }
        if (!fromLinks.length) throw new Error('No identifiable record links on the portal')
        return fromLinks
      }

      const res = await fetchFn(url, { method: 'GET' })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} polling outcome source ${url}`)
      }
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
      if (contentType.includes('application/pdf')) {
        return [
          {
            title: `Official PDF (${url})`,
            url,
            docKind: classifyDiscoveredDocKind(url, '') ?? 'other',
            fetchMethod: 'direct_pdf',
          },
        ]
      }
      const bodyText = await res.text()
      return discoverOfficialLinksFromHtml(url, bodyText)
    },
    ...(options.fetchVideoTranscript
      ? { fetchVideoTranscript: options.fetchVideoTranscript }
      : {}),
  }
}

/**
 * Implements the 4-Step Active Outcome Hunter Ladder for `hunt_outcome` jobs:
 * 1. Re-poll the body's minutes/vote sources and archive discovered official docs
 *    preferring server-verified `fetchOfficialUrl`.
 * 2. Bulk-tier scan of newly archived docs for matter anchors & "Approve minutes of [date]" attachments.
 * 3. Frontier-tier deep hunt across related portals & meeting video transcripts ([[Section HH:MM:SS]]).
 * 4. If past expectedMinutesLagDays + graceDays (in America/Chicago time) with all listed
 *    sources checked, emit a `record_missing` candidate + polite La. R.S. 44:1 Public Records Request draft.
 */
export async function runOutcomeHunterLadder(
  input: HuntOutcomeInput,
  deps: HuntOutcomeDeps,
): Promise<HuntOutcomeResult> {
  const now = input.now ?? new Date()
  const nowMs = now.getTime()
  const todayDay = toChicagoIsoDay(now)

  let matter = input.matter
  if (!matter) {
    const { matters } = await deps.writerClient.listMatters({
      matterKey: input.matterKey,
      bodySlug: input.bodySlug,
      limit: 5,
    })
    matter = matters.find((m) => m.matterKey === input.matterKey)
  }

  if (!matter) {
    throw new Error(`Matter "${input.matterKey}" not found for outcome hunt`)
  }

  const outcomeSources = matter.outcomeSources ?? []
  const allowedHosts = matter.allowedHosts
  const checkedSources: V3CheckedSource[] = [...matter.checkedSources]
  const newlyArchivedDocs: ArchivedSourceDocument[] = []

  const getReviewForCandidate = async (
    candidate: V3CandidatePayload,
    evidenceDocs: ReadonlyArray<ArchivedSourceDocument>,
  ) => {
    if (
      !deps.reviewerClient &&
      (!deps.writerClient.stageReview || !deps.writerClient.getReviewStatus)
    ) {
      throw new Error(
        'Split-mode clean-room review requires writerClient.stageReview and writerClient.getReviewStatus',
      )
    }
    return obtainCleanRoomReview(
      {
        candidate,
        archivedEvidenceDocs: evidenceDocs,
        existingMatter: matter,
        jobId: input.jobId,
        bodySlug: matter.bodySlug,
      },
      {
        writerClient: {
          stageReview: deps.writerClient.stageReview
            ? (req) => deps.writerClient.stageReview!(req)
            : async () => ({}),
          getReviewStatus: deps.writerClient.getReviewStatus
            ? (req) => deps.writerClient.getReviewStatus!(req)
            : async () => ({ status: 'not_found' }),
        },
        reviewerClient: deps.reviewerClient,
        reviewers: deps.reviewers,
        harnessVersion: deps.harnessVersion,
        reviewPollIntervalMs: deps.reviewPollIntervalMs,
        reviewWaitTimeoutMs: deps.reviewWaitTimeoutMs,
        sleepFn: deps.sleepFn,
      },
    )
  }

  // STEP 1: Re-poll the body's minutes/vote sources and archive discovered docs,
  // preferring server-side verified `fetchOfficialUrl` over raw worker-supplied HTML.
  let allListedSourcesChecked = outcomeSources.length > 0
  let failedSources = 0
  for (const source of outcomeSources) {
    if (!isHostAllowedForBody(source.url, allowedHosts)) {
      deps.onPortalCheck?.({ discovered: 0, selected: 0, complete: false, failure: 'host' })
      allListedSourcesChecked = false
      continue
    }
    let phase: 'listing' | 'selection' | 'archive' = 'listing'
    let discovered = 0
    let selectedCount = 0
    try {
      const listing = await deps.sourceFetcher.pollOutcomeSource(source.url)
      discovered = listing.length
      const allowed = listing.filter(doc => isHostAllowedForBody(doc.url, allowedHosts))
      phase = 'selection'
      const selected = await selectOutcomeLinks(deps.bulkRunner, matter, allowed)
      selectedCount = selected.documents.length
      phase = 'archive'
      let unreadable = false
      for (const fetched of selected.documents) {
        if (
          deps.writerClient.fetchOfficialUrl &&
          fetched.docKind !== 'video_transcript'
        ) {
          const archived = await deps.writerClient.fetchOfficialUrl({
            bodySlug: matter.bodySlug,
            url: fetched.url,
            docKind: fetched.docKind,
            title: fetched.title,
            ...(fetched.publishedDay
              ? { publishedDate: fetched.publishedDay }
              : {}),
          })
          let serverDoc: ArchivedSourceDocument | null = null
          if (deps.writerClient.getDoc) {
            try {
              const res = await deps.writerClient.getDoc({
                sourceDocumentId: archived.sourceDocumentId,
              })
              serverDoc = res.document
            } catch {
              serverDoc = null
            }
          }
          const resolvedText =
            serverDoc?.reparsedText ??
            serverDoc?.extractedText ??
            fetched.text ??
            ''
          if (!resolvedText.trim()) {
            unreadable = true
            continue
          }
          newlyArchivedDocs.push(
            serverDoc ?? {
              sourceDocumentId: archived.sourceDocumentId,
              bodySlug: matter.bodySlug,
              jurisdictionSlug: matter.jurisdictionSlug,
              docKind: fetched.docKind,
              sourceBasis: 'official_record',
              title: fetched.title,
              url: fetched.url,
              publishedDate: fetched.publishedDay,
              fetchedAt: nowMs,
              contentHash: archived.contentHash,
              extractedText: resolvedText,
            },
          )
        } else if (fetched.text && fetched.text.trim().length > 0) {
          const archived = await deps.writerClient.archiveDoc({
            bodySlug: matter.bodySlug,
            docKind: fetched.docKind,
            title: fetched.title,
            url: fetched.url,
            extractedText: fetched.text,
            ...(fetched.publishedDay
              ? { publishedDate: fetched.publishedDay }
              : {}),
            ...(matter.scheduledDay ? { meetingDay: matter.scheduledDay } : {}),
            matterKey: matter.matterKey,
            harnessVersion: deps.harnessVersion,
          })
          newlyArchivedDocs.push({
            sourceDocumentId: archived.sourceDocumentId,
            bodySlug: matter.bodySlug,
            jurisdictionSlug: matter.jurisdictionSlug,
            docKind: fetched.docKind,
            sourceBasis: 'official_record',
            title: fetched.title,
            url: fetched.url,
            publishedDate: fetched.publishedDay,
            fetchedAt: nowMs,
            contentHash: archived.contentHash,
            extractedText: fetched.text,
          })
        } else {
          unreadable = true
        }
      }
      const complete = selected.complete && !unreadable
      deps.onPortalCheck?.({
        discovered, selected: selectedCount, complete,
        ...(unreadable ? { failure: 'unreadable' as const } : {}),
      })
      if (complete) {
        checkedSources.push({ name: source.label, url: source.url, checkedAt: nowMs })
      } else {
        allListedSourcesChecked = false
      }
    } catch (error) {
      // Do not log URLs, response bodies, prompts or provider errors.
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        && /^(ECONNREFUSED|ENOENT|EACCES|ETIMEDOUT|ECONNRESET|ABORT_ERR)$/.test(error.code)
        ? error.code : undefined
      deps.onPortalCheck?.({ discovered, selected: selectedCount, complete: false, failure: phase, code })
      failedSources++
      allListedSourcesChecked = false
    }
  }

  // STEP 2: Bulk-tier scan of newly archived + body docs for matter anchors
  // and "Approve minutes of [date]" attachments.
  const candidateMinutesDocs = [
    ...newlyArchivedDocs,
    ...(input.existingBodyDocs ?? []),
  ].filter((doc) =>
    documentMatchesMatterOrMinutesApproval(
      doc.reparsedText ?? doc.extractedText,
      matter,
    ),
  )

  if (candidateMinutesDocs.length > 0) {
    const bulkScan = await deps.bulkRunner.runStructured<HunterScanResponse>({
      schemaName: 'public_parish_hunter_step2_minutes',
      jsonSchema: HUNTER_SCAN_SCHEMA,
      temperature: 0,
      systemPrompt: [
        'You are the Public Parish V3 Step-2 outcome hunter.',
        'Inspect the archived body documents for a verified outcome on the target matter, including "Approve minutes of [date]" attachments.',
        'If verified in official minutes/ordinance/resolution text, return found=true with a complete V3 candidate payload (sourceBasis="official_record"), exact citations, and Typed Visual Blocks.',
        'Never guess or infer approval from an agenda.',
      ].join(' '),
      userPrompt: JSON.stringify({
        targetMatter: matter,
        documents: candidateMinutesDocs.map((d) => ({
          sourceDocumentId: d.sourceDocumentId,
          docKind: d.docKind ?? 'minutes',
          title: d.title,
          url: d.url,
          contentHash: d.contentHash,
          text: d.reparsedText ?? d.extractedText,
        })),
      }),
    })

    if (bulkScan.data.found && bulkScan.data.candidate) {
      const rawCandidate = {
        ...bulkScan.data.candidate,
        sourceBasis: 'official_record',
        checkedSources,
        writerModel: bulkScan.model,
        writerProvider: bulkScan.provider,
        harnessVersion: deps.harnessVersion,
      }
      const shape = validateCandidateShape(rawCandidate)
      if (shape.valid) {
        const reviewOutcome = await getReviewForCandidate(
          shape.candidate,
          candidateMinutesDocs,
        )

        if (reviewOutcome.status === 'pending') {
          return {
            matterKey: matter.matterKey,
            resolutionStep: 2,
            outcome: 'staged_pending_review',
            checkedSources,
            disposition: {
              outcome: 'staged_pending_review',
              reasons: [reviewOutcome.notes],
              submittedCount: 0,
              rejectedCount: 0,
            },
          }
        }

        const review = reviewOutcome.review
        if (review.verdict === 'approved') {
          const submission = await deps.writerClient.submitCandidate({
            candidate: review.sanitizedCandidate,
            jobId: input.jobId,
            leaseToken: input.leaseToken,
          })
          if (submission.outcome === 'accepted') {
            return {
              matterKey: matter.matterKey,
              resolutionStep: 2,
              outcome: 'resolved_minutes',
              checkedSources,
              review,
              submission,
              disposition: {
                outcome: 'published',
                submittedCount: 1,
                rejectedCount: 0,
              },
            }
          }
          const reasons =
            submission.reasons.length > 0
              ? submission.reasons
              : ['Gate rejected Step-2 minutes submission']
          return {
            matterKey: matter.matterKey,
            resolutionStep: 2,
            outcome: 'gate_rejected',
            checkedSources,
            review,
            submission,
            disposition: {
              outcome: 'rejected',
              reasons,
              submittedCount: 0,
              rejectedCount: 1,
            },
          }
        }
      }
    }
  }

  // STEP 3: Frontier-tier deep hunt + meeting video transcript verification
  // (`sourceBasis: 'meeting_video'`, standalone `[[Section HH:MM:SS]]` locators).
  const videoDocs: ArchivedSourceDocument[] = []
  if (
    deps.sourceFetcher.fetchVideoTranscript &&
    matter.videoSources &&
    matter.videoSources.length > 0
  ) {
    for (const videoSource of matter.videoSources) {
      try {
        const fetchedVideo = await deps.sourceFetcher.fetchVideoTranscript(
          videoSource.url,
          matter,
        )
        checkedSources.push({
          name: videoSource.label,
          url: videoSource.url,
          checkedAt: nowMs,
        })
        if (fetchedVideo) {
          const archivedVideo = fetchedVideo.archived
            ? {
                archive: {
                  sourceDocumentId: fetchedVideo.archived.sourceDocumentId,
                  contentHash: fetchedVideo.archived.contentHash,
                },
                normalizedText: fetchedVideo.archived.normalizedText,
              }
            : await archiveVideoTranscript(
                {
                  bodySlug: matter.bodySlug,
                  title: fetchedVideo.title,
                  url: fetchedVideo.url,
                  publishedDate: fetchedVideo.publishedDay,
                  meetingDay: matter.scheduledDay,
                  matterKey: matter.matterKey,
                  harnessVersion: deps.harnessVersion,
                  format: fetchedVideo.format,
                  rawContent: fetchedVideo.rawContent,
                },
                deps.writerClient,
              )
          videoDocs.push({
            sourceDocumentId: archivedVideo.archive.sourceDocumentId,
            bodySlug: matter.bodySlug,
            jurisdictionSlug: matter.jurisdictionSlug,
            docKind: 'video_transcript',
            sourceBasis: 'meeting_video',
            title: fetchedVideo.title,
            url: fetchedVideo.url,
            publishedDate: fetchedVideo.publishedDay,
            fetchedAt: nowMs,
            contentHash: archivedVideo.archive.contentHash,
            extractedText: archivedVideo.normalizedText,
          })
        }
      } catch {
        // Video source failure does not abort step 4 overdue evaluation.
      }
    }
  }

  const deepHuntDocs = [...videoDocs, ...newlyArchivedDocs]
  if (deepHuntDocs.length > 0) {
    const frontierHunt =
      await deps.frontierRunner.runStructured<HunterScanResponse>({
        schemaName: 'public_parish_hunter_step3_deep',
        jsonSchema: HUNTER_SCAN_SCHEMA,
        temperature: 0,
        systemPrompt: [
          'You are the Public Parish V3 Step-3 frontier outcome hunter.',
          'Verify whether the target matter outcome appears in archived meeting video transcripts or related portal records.',
          'When citing a video transcript, set sourceBasis="meeting_video" and use the exact Section HH:MM:SS locator plus timestampSec.',
          'Return found=true only if an explicit motion, vote, deferral, or withdrawal is directly observed.',
        ].join(' '),
        userPrompt: JSON.stringify({
          targetMatter: matter,
          documents: deepHuntDocs.map((d) => ({
            sourceDocumentId: d.sourceDocumentId,
            docKind: d.docKind ?? 'other',
            sourceBasis: d.sourceBasis ?? 'official_record',
            title: d.title,
            url: d.url,
            contentHash: d.contentHash,
            text: d.reparsedText ?? d.extractedText,
          })),
        }),
      })

    if (frontierHunt.data.found && frontierHunt.data.candidate) {
      const citations = Array.isArray(frontierHunt.data.candidate.citations)
        ? frontierHunt.data.candidate.citations
        : []
      const usesVideo =
        videoDocs.length > 0 &&
        citations.some((c) => c.docKind === 'video_transcript')
      const rawCandidate = {
        ...frontierHunt.data.candidate,
        sourceBasis: usesVideo ? 'meeting_video' : 'official_record',
        checkedSources,
        writerModel: frontierHunt.model,
        writerProvider: frontierHunt.provider,
        harnessVersion: deps.harnessVersion,
      }

      const shape = validateCandidateShape(rawCandidate)
      if (!shape.valid) {
        return {
          matterKey: matter.matterKey,
          resolutionStep: 3,
          outcome: 'review_rejected',
          checkedSources,
          disposition: {
            outcome: 'rejected',
            reasons: [
              `Step-3 candidate failed schema validation: ${shape.errors.join('; ')}`,
            ],
            submittedCount: 0,
            rejectedCount: 1,
          },
        }
      }

      const reviewOutcome = await getReviewForCandidate(
        shape.candidate,
        deepHuntDocs,
      )

      if (reviewOutcome.status === 'pending') {
        return {
          matterKey: matter.matterKey,
          resolutionStep: 3,
          outcome: 'staged_pending_review',
          checkedSources,
          disposition: {
            outcome: 'staged_pending_review',
            reasons: [reviewOutcome.notes],
            submittedCount: 0,
            rejectedCount: 0,
          },
        }
      }

      const review = reviewOutcome.review
      if (review.verdict === 'approved') {
        const submission = await deps.writerClient.submitCandidate({
          candidate: review.sanitizedCandidate,
          jobId: input.jobId,
          leaseToken: input.leaseToken,
        })
        if (submission.outcome === 'accepted') {
          return {
            matterKey: matter.matterKey,
            resolutionStep: 3,
            outcome: usesVideo ? 'resolved_video' : 'resolved_minutes',
            checkedSources,
            review,
            submission,
            disposition: {
              outcome: 'published',
              submittedCount: 1,
              rejectedCount: 0,
            },
          }
        }
        const reasons =
          submission.reasons.length > 0
            ? submission.reasons
            : ['Gate rejected Step-3 submission']
        return {
          matterKey: matter.matterKey,
          resolutionStep: 3,
          outcome: 'gate_rejected',
          checkedSources,
          review,
          submission,
          disposition: {
            outcome: 'rejected',
            reasons,
            submittedCount: 0,
            rejectedCount: 1,
          },
        }
      }

      return {
        matterKey: matter.matterKey,
        resolutionStep: 3,
        outcome: 'review_rejected',
        checkedSources,
        review,
        disposition: {
          outcome: 'rejected',
          reasons: [review.notes || 'Clean-room review rejected Step-3 candidate'],
          submittedCount: 0,
          rejectedCount: 1,
        },
      }
    }
  }

  // STEP 4: Overdue check (America/Chicago) -> emit `record_missing` + La. R.S. 44:1 PRR draft for Layken.
  const baseMeetingDay = matter.scheduledDay ?? matter.latestEventDay
  const lagDays = matter.expectedMinutesLagDays ?? 14
  const graceDays = matter.graceDays ?? 7
  const expectedDeadlineDay = addDaysToIsoDay(
    baseMeetingDay,
    lagDays + graceDays,
  )

  if (failedSources > 0) {
    throw new Error('Outcome check incomplete: ' + failedSources + ' of ' + outcomeSources.length + ' portal checks failed')
  }
  if (!allListedSourcesChecked || todayDay < expectedDeadlineDay) {
    return {
      matterKey: matter.matterKey,
      resolutionStep: 4,
      outcome: 'still_awaiting',
      checkedSources,
      expectedDeadlineDay,
      disposition: {
        outcome: 'no_actionable_items',
        submittedCount: 0,
        rejectedCount: 0,
      },
    }
  }

  const prrDraft = draftLouisianaPublicRecordsRequest({
    matter,
    checkedSources,
    todayDay,
  })

  const missingCandidate: V3CandidatePayload = {
    matterKey: matter.matterKey,
    slug: matter.slug,
    bodySlug: matter.bodySlug,
    jurisdictionSlug: matter.jurisdictionSlug,
    category: matter.category,
    title: matter.title,
    plainSummary: `Official outcome record is overdue past ${expectedDeadlineDay} after checking all listed ${matter.bodyName ?? matter.bodySlug} sources. A Louisiana Public Records Request draft (La. R.S. 44:1) is ready for review.`,
    proposedState: 'record_missing',
    eventKind: 'missing_record',
    eventDay: todayDay,
    ...(matter.scheduledDay ? { scheduledDay: matter.scheduledDay } : {}),
    anchorType: matter.anchorType,
    ...(matter.anchorValue ? { anchorValue: matter.anchorValue } : {}),
    sourceBasis: 'official_record',
    citations: [],
    visualBlocks: [
      {
        kind: 'missing_record',
        expectedRecord: `Official minutes or vote record for ${matter.title} (${baseMeetingDay})`,
        checkedSources,
        nextCheckDay: addDaysToIsoDay(todayDay, 7),
        publicRecordsDraftReady: true,
      },
    ],
    priorityScore: Math.max(matter.priorityScore, 65),
    priorityRationale: `Expected official record overdue past ${expectedDeadlineDay} (${lagDays}d lag + ${graceDays}d grace).`,
    alertRecommended: false,
    trackerSlugs: matter.trackerSlugs,
    checkedSources,
    missingRecordReason: `Checked all ${outcomeSources.length} listed outcome source(s); no minutes or vote record found by ${expectedDeadlineDay}.`,
    publicRecordsDraft: prrDraft,
    writerModel: deps.frontierRunner.model,
    writerProvider: deps.frontierRunner.provider,
    harnessVersion: deps.harnessVersion,
  }

  const missingShape = validateCandidateShape(missingCandidate)
  if (!missingShape.valid) {
    return {
      matterKey: matter.matterKey,
      resolutionStep: 4,
      outcome: 'review_rejected',
      checkedSources,
      expectedDeadlineDay,
      prrDraft,
      disposition: {
        outcome: 'rejected',
        reasons: [
          `Step-4 missing_record candidate failed schema validation: ${missingShape.errors.join('; ')}`,
        ],
        submittedCount: 0,
        rejectedCount: 1,
      },
    }
  }

  const reviewOutcome = await getReviewForCandidate(
    missingShape.candidate,
    newlyArchivedDocs,
  )

  if (reviewOutcome.status === 'pending') {
    return {
      matterKey: matter.matterKey,
      resolutionStep: 4,
      outcome: 'staged_pending_review',
      checkedSources,
      expectedDeadlineDay,
      prrDraft,
      disposition: {
        outcome: 'staged_pending_review',
        reasons: [reviewOutcome.notes],
        submittedCount: 0,
        rejectedCount: 0,
      },
    }
  }

  const review = reviewOutcome.review
  if (review.verdict !== 'approved') {
    return {
      matterKey: matter.matterKey,
      resolutionStep: 4,
      outcome: 'review_rejected',
      checkedSources,
      expectedDeadlineDay,
      prrDraft,
      review,
      disposition: {
        outcome: 'rejected',
        reasons: [review.notes || 'Clean-room review rejected missing_record candidate'],
        submittedCount: 0,
        rejectedCount: 1,
      },
    }
  }

  const submission = await deps.writerClient.submitCandidate({
    candidate: review.sanitizedCandidate,
    jobId: input.jobId,
    leaseToken: input.leaseToken,
  })

  if (submission.outcome !== 'accepted') {
    const reasons =
      submission.reasons.length > 0
        ? submission.reasons
        : ['Gate rejected Step-4 missing_record submission']
    return {
      matterKey: matter.matterKey,
      resolutionStep: 4,
      outcome: 'gate_rejected',
      checkedSources,
      expectedDeadlineDay,
      prrDraft,
      review,
      submission,
      disposition: {
        outcome: 'rejected',
        reasons,
        submittedCount: 0,
        rejectedCount: 1,
      },
    }
  }

  return {
    matterKey: matter.matterKey,
    resolutionStep: 4,
    outcome: 'record_missing_drafted',
    checkedSources,
    expectedDeadlineDay,
    prrDraft,
    review,
    submission,
    disposition: {
      outcome: 'published',
      submittedCount: 1,
      rejectedCount: 0,
    },
  }
}
